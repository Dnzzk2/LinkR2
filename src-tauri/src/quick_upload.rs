//! Clipboard & tray quick-upload pipeline with optional EXIF stripping,
//! resizing, WebP/JPEG transcoding, path templates, and automatic link copy.

use std::collections::{HashSet, VecDeque};
use std::future::Future;
use std::fs;
use std::io::{Cursor, Read};
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{ImageDecoder, ImageFormat, ImageReader};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::desktop_native::{self, ClipboardPayload};
use crate::vault::{self, QuickUploadConfig, DEFAULT_QUICK_UPLOAD_FILENAME_TEMPLATE};
use crate::{activity, s3, sigv4, usage};

const MAX_QUICK_UPLOAD_BYTES: usize = 50 * 1024 * 1024;
const MAX_IMAGE_PIXELS: u64 = 32_000_000;
const MAX_HISTORY_ITEMS: usize = 20;

static HISTORY: Mutex<VecDeque<QuickUploadHistoryItem>> = Mutex::new(VecDeque::new());

/// Per-upload destination override used by the tray popover. It is deliberately
/// never written to the vault: only the explicit "set as default" action
/// updates `QuickUploadConfig`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct QuickUploadTarget {
    pub connection_id: String,
    pub bucket: String,
    pub directory: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct EffectiveUploadTarget {
    connection_id: String,
    bucket: String,
    directory: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickUploadHistoryItem {
    pub id: String,
    pub connection_id: String,
    pub bucket: String,
    pub key: String,
    pub url: String,
    pub formatted_link: String,
    pub is_presigned: bool,
    pub link_format: String,
    pub size: usize,
    pub original_size: usize,
    pub content_type: String,
    pub uploaded_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub etag: Option<String>,
    /// Base directory chosen for this upload, before any legacy path template
    /// adds its own folders. The tray uses it to rebuild the recent-target list.
    pub target_directory: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickUploadResult {
    pub items: Vec<QuickUploadHistoryItem>,
    pub clipboard_text: String,
}

#[derive(Debug)]
pub struct ProcessedAsset {
    pub bytes: Vec<u8>,
    pub ext: String,
    pub content_type: String,
}

enum UploadInput {
    Bytes { name: String, bytes: Vec<u8> },
    Path {
        name: String,
        path: std::path::PathBuf,
        expected_size: u64,
    },
}

impl UploadInput {
    fn name(&self) -> &str {
        match self {
            Self::Bytes { name, .. } | Self::Path { name, .. } => name,
        }
    }

    fn size(&self) -> u64 {
        match self {
            Self::Bytes { bytes, .. } => bytes.len() as u64,
            Self::Path { expected_size, .. } => *expected_size,
        }
    }

    fn read(self) -> Result<(String, Vec<u8>), String> {
        match self {
            Self::Bytes { name, bytes } => Ok((name, bytes)),
            Self::Path {
                name,
                path,
                expected_size,
            } => {
                let file = fs::File::open(&path)
                    .map_err(|cause| format!("读取文件失败：{}：{cause}", path.display()))?;
                let actual_size = file
                    .metadata()
                    .map_err(|cause| format!("读取文件信息失败：{}：{cause}", path.display()))?
                    .len();
                if actual_size != expected_size || actual_size > MAX_QUICK_UPLOAD_BYTES as u64 {
                    return Err(format!("文件 {} 在上传前发生变化，请重试。", name));
                }
                let capacity = actual_size.min(1024 * 1024) as usize;
                let mut bytes = Vec::with_capacity(capacity);
                file.take(MAX_QUICK_UPLOAD_BYTES as u64 + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|cause| format!("读取文件失败：{}：{cause}", path.display()))?;
                if bytes.len() as u64 != expected_size {
                    return Err(format!("文件 {} 在读取期间发生变化，请重试。", name));
                }
                Ok((name, bytes))
            }
        }
    }
}

pub fn history() -> Vec<QuickUploadHistoryItem> {
    HISTORY
        .lock()
        .map(|guard| guard.iter().cloned().collect())
        .unwrap_or_default()
}

/// Return the latest usable formatted link for a history entry. Private bucket
/// links are re-signed at copy time so the history never hands out an expired
/// URL. Public URLs remain stable and can be copied as originally formatted.
pub fn refreshed_history_link(id: &str) -> Result<Option<String>, String> {
    let item = HISTORY
        .lock()
        .map_err(|_| "快捷上传记录暂不可用。".to_string())?
        .iter()
        .find(|item| item.id == id)
        .cloned();
    let Some(item) = item else {
        return Ok(None);
    };
    if !item.is_presigned {
        return Ok(Some(item.formatted_link));
    }

    let target = vault::target(Some(&item.connection_id))
        .ok_or_else(|| "对应的 R2 连接不可用，请检查连接或重新解锁。".to_string())?;
    let host = target
        .endpoint
        .trim()
        .split("://")
        .last()
        .unwrap_or("")
        .split('/')
        .next()
        .filter(|host| !host.is_empty())
        .ok_or_else(|| "R2 Endpoint 无效。".to_string())?;
    let s3_path = format!("/{}/{}", item.bucket, item.key.trim_start_matches('/'));
    let url = sigv4::presign(sigv4::PresignRequest {
        method: "GET",
        scheme: sigv4::scheme_of(&target.endpoint),
        host,
        path: &s3_path,
        region: &target.region,
        access_key_id: &target.access_key_id,
        secret_access_key: &target.secret_access_key,
        expires_in: 3600,
        content_length: None,
        query: Vec::new(),
    });
    let filename = Path::new(&item.key)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or(&item.key);
    Ok(Some(format_share_link(
        &url,
        filename,
        &item.content_type,
        &item.link_format,
    )))
}

pub fn clear_history() {
    if let Ok(mut guard) = HISTORY.lock() {
        guard.clear();
    }
}

fn push_history(item: QuickUploadHistoryItem) {
    if let Ok(mut guard) = HISTORY.lock() {
        guard.push_front(item);
        while guard.len() > MAX_HISTORY_ITEMS {
            guard.pop_back();
        }
    }
}

fn current_date_parts() -> (i64, u32, u32, u64) {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (year, month, day) = sigv4::civil_from_days((secs / 86_400) as i64);
    (year, month, day, secs)
}

fn normalize_upload_directory(raw: &str) -> String {
    let normalized = raw.trim().replace('\\', "/");
    let segments: Vec<&str> = normalized
        .split('/')
        .map(str::trim)
        .filter(|segment| !segment.is_empty() && *segment != "." && *segment != "..")
        .collect();
    if segments.is_empty() {
        String::new()
    } else {
        format!("{}/", segments.join("/"))
    }
}

fn effective_upload_target(
    cfg: &QuickUploadConfig,
    target_override: Option<&QuickUploadTarget>,
) -> EffectiveUploadTarget {
    let connection_id = target_override
        .map(|target| target.connection_id.trim())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| cfg.connection_id.trim())
        .to_string();
    let bucket = target_override
        .map(|target| target.bucket.trim())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| cfg.bucket.trim())
        .to_string();
    // An explicit override always wins, including an empty directory (root).
    // That is what makes a temporary switch independent from the saved prefix.
    let directory = match target_override {
        Some(target) => normalize_upload_directory(&target.directory),
        None => normalize_upload_directory(&cfg.prefix),
    };
    EffectiveUploadTarget {
        connection_id,
        bucket,
        directory,
    }
}

/// Returns the template that should be used for this upload and whether it is
/// the legacy directory+filename template. Legacy templates stay byte-for-byte
/// effective; new configs use a filename-only rule under the selected
/// directory. Taking the final segment keeps a new rule from silently adding
/// its own folders.
fn filename_only_template(cfg: &QuickUploadConfig) -> String {
    cfg.file_name_template
        .trim()
        .rsplit('/')
        .find(|segment| {
            let segment = segment.trim();
            !segment.is_empty() && segment != "." && segment != ".."
        })
        .map(str::trim)
        .unwrap_or(DEFAULT_QUICK_UPLOAD_FILENAME_TEMPLATE)
        .to_string()
}

fn active_upload_template(cfg: &QuickUploadConfig) -> (String, bool) {
    let legacy = cfg.path_template.trim();
    if !legacy.is_empty() {
        return (legacy.to_string(), true);
    }
    (filename_only_template(cfg), false)
}

fn generated_screenshot_name(original_name: &str) -> String {
    let ext = Path::new(original_name)
        .extension()
        .and_then(|value| value.to_str())
        .map(sanitize_ext)
        .unwrap_or_else(|| "png".to_string());
    let token = uuid::Uuid::new_v4().simple().to_string();
    format!("shot-{}.{}", &token[..6], ext)
}

fn suffixed_upload_key(key: &str, attempt: usize) -> String {
    if attempt == 0 {
        return key.to_string();
    }
    let (directory, name) = match key.rsplit_once('/') {
        Some((directory, name)) => (format!("{directory}/"), name),
        None => (String::new(), key),
    };
    let (stem, extension) = match name.rfind('.') {
        Some(index) if index > 0 && index + 1 < name.len() => {
            (&name[..index], &name[index..])
        }
        _ => (name, ""),
    };
    format!("{directory}{stem}-{attempt}{extension}")
}

async fn resolve_unique_key<F, Fut>(base: String, mut exists: F) -> Result<String, String>
where
    F: FnMut(String) -> Fut,
    Fut: Future<Output = Result<bool, String>>,
{
    for attempt in 0..=999 {
        let candidate = suffixed_upload_key(&base, attempt);
        if !exists(candidate.clone()).await? {
            return Ok(candidate);
        }
    }
    Err("同名文件过多，无法生成唯一的上传路径。".to_string())
}

fn sanitize_filename_stem(raw: &str) -> String {
    let stem = Path::new(raw)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("upload");
    let mut cleaned = String::with_capacity(stem.len());
    let mut last_dash = false;
    for ch in stem.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' || (!ch.is_ascii() && !ch.is_control()) {
            cleaned.push(ch);
            last_dash = false;
        } else if !last_dash && !cleaned.is_empty() {
            cleaned.push('-');
            last_dash = true;
        }
    }
    let trimmed = cleaned.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "upload".to_string()
    } else {
        trimmed.chars().take(64).collect()
    }
}

fn sanitize_ext(ext: &str) -> String {
    let clean: String = ext
        .trim()
        .trim_start_matches('.')
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(12)
        .collect();
    if clean.is_empty() {
        "bin".to_string()
    } else {
        clean.to_ascii_lowercase()
    }
}

pub fn render_path_template(
    prefix: &str,
    template: &str,
    original_name: &str,
    ext: &str,
    bytes: &[u8],
    date_parts: (i64, u32, u32, u64),
) -> String {
    let (year, month, day, timestamp) = date_parts;
    let hash_hex = sigv4::sha256_hex(bytes);
    let hash8 = &hash_hex[..8];
    let uuid8 = uuid::Uuid::new_v4().to_string();
    let rand6 = &uuid8[..6];
    let name_stem = sanitize_filename_stem(original_name);
    let clean_ext = sanitize_ext(ext);

    let raw_tpl = if template.trim().is_empty() {
        DEFAULT_QUICK_UPLOAD_FILENAME_TEMPLATE
    } else {
        template.trim()
    };

    let expanded = raw_tpl
        .replace("{yyyy}", &format!("{year:04}"))
        .replace("{mm}", &format!("{month:02}"))
        .replace("{dd}", &format!("{day:02}"))
        .replace("{timestamp}", &timestamp.to_string())
        .replace("{hash8}", hash8)
        .replace("{rand6}", rand6)
        .replace("{name}", &name_stem)
        .replace("{ext}", &clean_ext);

    let relative: String = expanded
        .split('/')
        .map(str::trim)
        .filter(|seg| !seg.is_empty() && *seg != "." && *seg != "..")
        .collect::<Vec<_>>()
        .join("/");

    let normalized_prefix = prefix.trim().trim_matches('/');
    let mut key = if normalized_prefix.is_empty() {
        relative
    } else if relative.is_empty() {
        format!("{normalized_prefix}/{hash8}.{clean_ext}")
    } else {
        format!("{normalized_prefix}/{relative}")
    };

    if key.is_empty() {
        key = format!("{hash8}.{clean_ext}");
    }
    key
}

fn content_type_for_ext(ext: &str) -> String {
    match ext.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "pdf" => "application/pdf",
        "txt" | "log" => "text/plain; charset=utf-8",
        "md" | "markdown" => "text/markdown; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
    .to_string()
}

pub(crate) fn image_dimensions_supported(width: u32, height: u32) -> bool {
    width > 0 && height > 0 && u64::from(width) * u64::from(height) <= MAX_IMAGE_PIXELS
}

fn decode_image_with_format(bytes: &[u8]) -> Result<Option<(image::DynamicImage, ImageFormat)>, String> {
    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok();
    let Some(reader) = reader else { return Ok(None) };
    let Some(fmt) = reader.format() else { return Ok(None) };
    let Ok(decoder) = reader.into_decoder() else { return Ok(None) };
    let (w, h) = decoder.dimensions();
    if w == 0 || h == 0 {
        return Ok(None);
    }
    if !image_dimensions_supported(w, h) {
        return Err(
            "图片超过 3200 万像素处理上限。为避免高内存占用，请先缩小图片或关闭图片转码与 EXIF 处理。".into(),
        );
    }
    let Ok(img) = image::DynamicImage::from_decoder(decoder) else {
        return Ok(None);
    };
    Ok(Some((img, fmt)))
}

pub fn process_asset_bytes(
    bytes: Vec<u8>,
    original_name: &str,
    cfg: &QuickUploadConfig,
) -> Result<ProcessedAsset, String> {
    let orig_ext = Path::new(original_name)
        .extension()
        .and_then(|s| s.to_str())
        .map(sanitize_ext)
        .unwrap_or_else(|| "bin".to_string());

    let guessed_fmt = ImageReader::new(Cursor::new(&bytes))
        .with_guessed_format()
        .ok()
        .and_then(|r| r.format());

    let Some(fmt) = guessed_fmt else {
        return Ok(ProcessedAsset {
            bytes,
            content_type: content_type_for_ext(&orig_ext),
            ext: orig_ext,
        });
    };

    let want_webp = cfg.output_format == "webp";
    let want_jpeg = cfg.output_format == "jpeg";
    let needs_resize = cfg.max_width > 0;
    let is_gif = fmt == ImageFormat::Gif;

    if is_gif && !want_webp && !want_jpeg && !needs_resize {
        return Ok(ProcessedAsset {
            bytes,
            ext: "gif".to_string(),
            content_type: "image/gif".to_string(),
        });
    }

    if !want_webp && !want_jpeg && !needs_resize && !cfg.strip_exif {
        let ext = format_ext(fmt, &orig_ext);
        return Ok(ProcessedAsset {
            bytes,
            content_type: content_type_for_ext(&ext),
            ext,
        });
    }

    let Some((mut img, _)) = decode_image_with_format(&bytes)? else {
        return Ok(ProcessedAsset {
            bytes,
            content_type: content_type_for_ext(&orig_ext),
            ext: orig_ext,
        });
    };

    let resized = cfg.max_width > 0 && img.width() > cfg.max_width;
    if resized {
        let target_h = ((img.height() as u64 * cfg.max_width as u64) / img.width().max(1) as u64)
            .max(1) as u32;
        img = img.resize_exact(cfg.max_width, target_h, FilterType::Lanczos3);
    }

    if want_webp {
        let mut out = Vec::new();
        if img.write_to(&mut Cursor::new(&mut out), ImageFormat::WebP).is_ok() {
            return Ok(ProcessedAsset {
                bytes: out,
                ext: "webp".to_string(),
                content_type: "image/webp".to_string(),
            });
        }
    }

    if want_jpeg {
        let mut out = Vec::new();
        let rgb = img.to_rgb8();
        let encoder = JpegEncoder::new_with_quality(&mut out, cfg.quality.clamp(50, 95));
        if rgb.write_with_encoder(encoder).is_ok() {
            return Ok(ProcessedAsset {
                bytes: out,
                ext: "jpg".to_string(),
                content_type: "image/jpeg".to_string(),
            });
        }
    }

    // Original format with EXIF stripped or resized.
    let target_fmt = fmt;
    let ext = format_ext(target_fmt, &orig_ext);
    let mut out = Vec::new();
    let encoded_ok = match target_fmt {
        ImageFormat::Jpeg => {
            let rgb = img.to_rgb8();
            let encoder = JpegEncoder::new_with_quality(&mut out, cfg.quality.clamp(50, 95));
            rgb.write_with_encoder(encoder).is_ok()
        }
        ImageFormat::Png | ImageFormat::WebP | ImageFormat::Gif | ImageFormat::Bmp | ImageFormat::Ico => {
            img.write_to(&mut Cursor::new(&mut out), target_fmt).is_ok()
        }
        _ => img.write_to(&mut Cursor::new(&mut out), ImageFormat::Png).is_ok(),
    };

    if encoded_ok && !out.is_empty() {
        Ok(ProcessedAsset {
            bytes: out,
            content_type: content_type_for_ext(&ext),
            ext,
        })
    } else {
        Ok(ProcessedAsset {
            bytes,
            content_type: content_type_for_ext(&orig_ext),
            ext: orig_ext,
        })
    }
}

fn format_ext(fmt: ImageFormat, fallback: &str) -> String {
    match fmt {
        ImageFormat::Png => "png".to_string(),
        ImageFormat::Jpeg => "jpg".to_string(),
        ImageFormat::WebP => "webp".to_string(),
        ImageFormat::Gif => "gif".to_string(),
        ImageFormat::Bmp => "bmp".to_string(),
        ImageFormat::Ico => "ico".to_string(),
        _ => fallback.to_string(),
    }
}

pub fn build_public_url(base: &str, key: &str) -> String {
    let trimmed = base.trim().trim_end_matches('/');
    let encoded_key = key
        .trim_start_matches('/')
        .split('/')
        .map(|seg| sigv4::uri_encode(seg, true))
        .collect::<Vec<_>>()
        .join("/");
    format!("{trimmed}/{encoded_key}")
}

pub fn format_share_link(url: &str, filename: &str, content_type: &str, link_format: &str) -> String {
    let is_image = content_type.starts_with("image/");
    let clean_label = filename.replace(['\n', '\r'], " ");
    match link_format {
        "url" => url.to_string(),
        "html" => {
            let escape = |text: &str| text.replace('&', "&amp;").replace('<', "&lt;")
                .replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;");
            let url = escape(url);
            let filename = escape(&clean_label);
            if is_image {
                format!("<img src=\"{url}\" alt=\"{filename}\" />")
            } else {
                format!("<a href=\"{url}\">{filename}</a>")
            }
        }
        _ => {
            let filename = clean_label.replace('\\', "\\\\")
                .replace('[', "\\[").replace(']', "\\]")
                .replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
                .replace('`', "\\`").replace('*', "\\*").replace('_', "\\_");
            let url = url.replace('(', "%28").replace(')', "%29")
                .replace(' ', "%20").replace('<', "%3C").replace('>', "%3E");
            if is_image {
                format!("![{filename}]({url})")
            } else {
                format!("[{filename}]({url})")
            }
        }
    }
}

fn resolve_target_and_bucket(
    cfg: &QuickUploadConfig,
    target_override: Option<&QuickUploadTarget>,
) -> Result<(vault::Target, String, EffectiveUploadTarget), String> {
    if !vault::is_unlocked() {
        return Err("应用已锁定，请先解锁后再上传。".to_string());
    }
    let effective = effective_upload_target(cfg, target_override);
    let override_connection = target_override
        .map(|target| target.connection_id.trim())
        .filter(|value| !value.is_empty());
    let target = if let Some(connection_id) = override_connection {
        vault::target(Some(connection_id))
            .ok_or_else(|| "所选上传连接不存在，请重新选择上传位置。".to_string())?
    } else {
        let requested_conn =
            (!effective.connection_id.is_empty()).then_some(effective.connection_id.as_str());
        vault::target(requested_conn)
            .or_else(|| vault::target(None))
            .ok_or_else(|| "还没有可用 R2 连接，请先添加连接。".to_string())?
    };

    let configured_bucket = effective.bucket.trim();
    let bucket = match target.bucket.as_deref() {
        Some(pinned) => {
            if !configured_bucket.is_empty() && configured_bucket != pinned {
                return Err(format!("所选连接仅限访问存储桶「{pinned}」。"));
            }
            pinned.to_string()
        }
        None => {
            if configured_bucket.is_empty() {
                return Err("请先在「偏好设置 → 快捷图床」中指定目标存储桶。".to_string());
            }
            configured_bucket.to_string()
        }
    };

    Ok((target, bucket, effective))
}

pub fn validate_raw_upload_inputs(inputs: &[(String, Vec<u8>)]) -> Result<(), String> {
    if inputs.is_empty() {
        return Err("没有可上传的文件。".to_string());
    }
    if inputs.len() > 10 {
        return Err("单次快捷上传最多支持 10 个文件。".to_string());
    }
    for (name, bytes) in inputs {
        if bytes.len() > MAX_QUICK_UPLOAD_BYTES {
            return Err(format!("{name} 超过 50 MiB 快捷上传上限。"));
        }
    }
    Ok(())
}

fn read_paths_as_inputs(paths: Vec<std::path::PathBuf>, source_label: &str) -> Result<Vec<UploadInput>, String> {
    let mut items = Vec::new();
    for path in paths.into_iter().take(10) {
        let meta = fs::metadata(&path)
            .map_err(|_| format!("无法读取{source_label}文件：{}", path.display()))?;
        if !meta.is_file() {
            continue;
        }
        if meta.len() as usize > MAX_QUICK_UPLOAD_BYTES {
            return Err(format!(
                "文件 {} 超过 50 MiB 快捷上传上限。",
                path.file_name().and_then(|s| s.to_str()).unwrap_or("file")
            ));
        }
        let filename = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("file.bin")
            .to_string();
        items.push(UploadInput::Path {
            name: filename,
            path,
            expected_size: meta.len(),
        });
    }
    if items.is_empty() {
        return Err(format!("{source_label}中没有可上传的文件（暂不支持直接拖入文件夹）。"));
    }
    Ok(items)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum UploadMode {
    Quick,
    Capture,
    Original,
    PublishWebp,
}

// Manual publishing has an explicit, fixed recipe, independent of tray
// preferences. Never fall back to uploading source bytes on decode failure.
fn publish_webp(bytes: &[u8]) -> Result<ProcessedAsset, String> {
    let invalid = || "处理版仅支持可解码的 PNG 和 JPEG 图片。".to_string();
    let reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(|_| invalid())?;
    if !matches!(reader.format(), Some(ImageFormat::Jpeg | ImageFormat::Png)) {
        return Err(invalid());
    }
    let mut decoder = reader.into_decoder().map_err(|_| invalid())?;
    let (width, height) = decoder.dimensions();
    if !image_dimensions_supported(width, height) {
        return Err("图片尺寸无效或超过 3200 万像素。".into());
    }
    let orientation = decoder.orientation().map_err(|_| invalid())?;
    let mut image = image::DynamicImage::from_decoder(decoder).map_err(|_| invalid())?;
    image.apply_orientation(orientation);
    if image.width() > 1920 {
        image = image.resize(1920, image.height(), FilterType::Lanczos3);
    }
    let mut output = Cursor::new(Vec::new());
    image.write_to(&mut output, ImageFormat::WebP).map_err(|_| "WebP 编码失败，未上传原件。")?;
    let bytes = output.into_inner();
    if bytes.is_empty() || bytes.len() > MAX_QUICK_UPLOAD_BYTES {
        return Err("处理后文件为空或超过 50 MiB 上限。".into());
    }
    Ok(ProcessedAsset { bytes, ext: "webp".into(), content_type: "image/webp".into() })
}

async fn upload_named_inputs(
    inputs: Vec<UploadInput>,
    target_override: Option<QuickUploadTarget>,
    copy_to_clipboard: bool,
    mode: UploadMode,
) -> Result<QuickUploadResult, String> {
    let cfg = vault::quick_upload_config_typed();
    if matches!(mode, UploadMode::Quick | UploadMode::Capture) && !cfg.enabled {
        return Err("快捷图床功能已在偏好设置中关闭。".to_string());
    }
    if inputs.is_empty() {
        return Err("没有可上传的文件。".to_string());
    }
    if inputs.len() > 10 {
        return Err("单次快捷上传最多支持 10 个文件。".to_string());
    }
    for input in &inputs {
        if input.size() > MAX_QUICK_UPLOAD_BYTES as u64 {
            return Err(format!("{} 超过 50 MiB 快捷上传上限。", input.name()));
        }
    }
    let (target, bucket, destination) = resolve_target_and_bucket(&cfg, target_override.as_ref())?;

    let mut uploaded = Vec::with_capacity(inputs.len());
    let public_base = vault::connection_public_base_url(&target.connection_id, &bucket);
    let date_parts = current_date_parts();
    let template = if mode != UploadMode::Quick {
        filename_only_template(&cfg)
    } else {
        active_upload_template(&cfg).0
    };
    let mut used_keys = HashSet::new();

    for input in inputs {
        // Path-backed inputs are read only when their upload begins. This keeps
        // a multi-file tray/drop upload from retaining every full file at once.
        let (original_name, raw_bytes) = tokio::task::spawn_blocking(move || input.read())
            .await.map_err(|_| "读取文件失败。")??;
        let original_size = raw_bytes.len();
        let processed = if mode == UploadMode::Original {
            let path = Path::new(&original_name);
            ProcessedAsset {
                bytes: raw_bytes,
                ext: path.extension().and_then(|e| e.to_str()).map(sanitize_ext).unwrap_or_default(),
                content_type: crate::local_spaces::guess_content_type(path).to_string(),
            }
        } else if mode == UploadMode::PublishWebp {
            tokio::task::spawn_blocking(move || publish_webp(&raw_bytes)).await
                .map_err(|_| "图片处理失败，未上传原件。")??
        } else {
            let name = original_name.clone();
            let settings = cfg.clone();
            tokio::task::spawn_blocking(move || process_asset_bytes(raw_bytes, &name, &settings))
                .await.map_err(|_| "图片处理失败，未上传原件。")??
        };
        let base_key = if matches!(mode, UploadMode::Original | UploadMode::PublishWebp) {
            let name = if mode == UploadMode::PublishWebp {
                format!("{}.webp", sanitize_filename_stem(&original_name))
            } else {
                original_name.clone()
            };
            let dir = destination.directory.trim_matches('/');
            if dir.is_empty() { name } else { format!("{dir}/{name}") }
        } else {
            render_path_template(
                &destination.directory, &template, &original_name, &processed.ext,
                &processed.bytes, date_parts,
            )
        };
        // Unlike passive receipt checks, an explicit upload may refresh a
        // cold storage estimate before the first budgeted name lookup.
        let policy = vault::quota_policy_typed();
        if policy.block_uploads && policy.block_on_storage && policy.unknown_usage == "block" {
            usage::for_connection(&target.connection_id, &bucket, false)
                .await.map_err(|_| usage::CHECK_PAUSED)?;
        }
        let key = resolve_unique_key(base_key, |candidate| {
            let local_hit = used_keys.contains(&candidate);
            let target_ref = &target;
            let bucket_ref = &bucket;
            async move {
                if local_hit {
                    Ok(true)
                } else {
                    match s3::checked_head(target_ref, bucket_ref, &candidate).await {
                        Ok(_) => Ok(true),
                        Err(reason) if reason == "S3 404" => Ok(false),
                        Err(reason) => Err(reason),
                    }
                }
            }
        })
        .await?;
        used_keys.insert(key.clone());

        let size = processed.bytes.len();
        let grant = usage::reserve_single(
            Some(&target.connection_id),
            &bucket,
            &key,
            size as u64,
        )
        .await?;
        let content_type = processed.content_type.clone();
        // Authenticated attempts (including a conflicting 412) can be billed.
        usage::record_operation(Some(&target.connection_id), 'A', 1);
        let uploaded_etag = match s3::put_object_conditional(
            &target,
            &bucket,
            &key,
            processed.bytes,
            &content_type,
            s3::PutCondition::IfNoneMatchStar,
        )
        .await
        {
            Ok(s3::ConditionalPutResult::Success { etag }) => {
                etag.map(|v| v.trim_matches('"').to_string()).filter(|v| !v.is_empty())
            }
            Ok(s3::ConditionalPutResult::PreconditionFailed) => {
                usage::release_reservation(&grant);
                return Err("目标路径冲突，请重试上传。".to_string());
            }
            Err(cause) => {
                usage::release_reservation(&grant);
                return Err(cause);
            }
        };
        usage::complete_single_upload(Some(&target.connection_id), &bucket, &key);
        activity::record(&json!({
            "type": "upload",
            "status": "success",
            "connectionId": target.connection_id,
            "bucket": bucket,
            "key": key,
            "size": size,
        }));

        let (url, is_presigned) = match &public_base {
            Some(base) => (build_public_url(base, &key), false),
            None => {
                let scheme = sigv4::scheme_of(&target.endpoint);
                let host = target
                    .endpoint
                    .trim()
                    .split("://")
                    .last()
                    .unwrap_or("")
                    .split('/')
                    .next()
                    .unwrap_or("");
                let s3_path = format!("/{bucket}/{}", key.trim_start_matches('/'));
                (
                    sigv4::presign(sigv4::PresignRequest {
                        method: "GET",
                        scheme,
                        host,
                        path: &s3_path,
                        region: &target.region,
                        access_key_id: &target.access_key_id,
                        secret_access_key: &target.secret_access_key,
                        expires_in: 3600,
                        content_length: None,
                        query: Vec::new(),
                    }),
                    true,
                )
            }
        };

        let display_name = Path::new(&key)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&original_name)
            .to_string();
        let formatted_link =
            format_share_link(&url, &display_name, &content_type, &cfg.link_format);

        let item = QuickUploadHistoryItem {
            id: uuid::Uuid::new_v4().to_string(),
            connection_id: target.connection_id.clone(),
            bucket: bucket.clone(),
            key,
            url,
            formatted_link,
            is_presigned,
            link_format: cfg.link_format.clone(),
            size,
            original_size,
            content_type,
            uploaded_at: sigv4::now_iso(),
            etag: uploaded_etag,
            target_directory: destination.directory.clone(),
        };
        push_history(item.clone());
        uploaded.push(item);
    }

    let clipboard_text = uploaded
        .iter()
        .map(|item| item.formatted_link.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if copy_to_clipboard {
        let _ = desktop_native::write_clipboard_text(&clipboard_text);
    }

    Ok(QuickUploadResult {
        items: uploaded,
        clipboard_text,
    })
}

pub async fn upload_from_clipboard() -> Result<QuickUploadResult, String> {
    upload_from_clipboard_with_target(None).await
}

pub async fn upload_from_clipboard_with_target(
    target_override: Option<QuickUploadTarget>,
) -> Result<QuickUploadResult, String> {
    let payload = desktop_native::read_clipboard()?;
    let inputs: Vec<UploadInput> = match payload {
        ClipboardPayload::Empty => {
            return Err("剪贴板里没有可上传的图片或文件。".to_string());
        }
        ClipboardPayload::Image { bytes, filename } => {
            vec![UploadInput::Bytes {
                name: generated_screenshot_name(&filename),
                bytes,
            }]
        }
        ClipboardPayload::Files(paths) => read_paths_as_inputs(paths, "剪贴板")?,
    };
    upload_named_inputs(inputs, target_override, true, UploadMode::Quick).await
}

pub async fn upload_file_paths(paths: Vec<std::path::PathBuf>) -> Result<QuickUploadResult, String> {
    let inputs = read_paths_as_inputs(paths, "拖入")?;
    upload_named_inputs(inputs, None, true, UploadMode::Quick).await
}

pub async fn upload_raw_files(inputs: Vec<(String, Vec<u8>)>) -> Result<QuickUploadResult, String> {
    upload_raw_files_with_target(inputs, None).await
}

pub async fn upload_raw_files_with_target(
    inputs: Vec<(String, Vec<u8>)>,
    target_override: Option<QuickUploadTarget>,
) -> Result<QuickUploadResult, String> {
    let inputs = inputs
        .into_iter()
        .map(|(name, bytes)| UploadInput::Bytes { name, bytes })
        .collect();
    upload_named_inputs(inputs, target_override, true, UploadMode::Quick).await
}

pub fn capture_target() -> Result<QuickUploadTarget, String> {
    let cfg = vault::quick_upload_config_typed();
    if !cfg.enabled || cfg.connection_id.is_empty() {
        return Err("请先启用快捷图床并保存上传目标。".into());
    }
    let mut target = QuickUploadTarget {
        connection_id: cfg.connection_id.clone(),
        bucket: cfg.bucket.clone(),
        directory: normalize_upload_directory(&cfg.prefix),
    };
    let (_, bucket, _) = resolve_target_and_bucket(&cfg, Some(&target))?;
    target.bucket = bucket;
    Ok(target)
}

pub fn validate_capture_image(name: &str, bytes: &[u8]) -> Result<String, String> {
    // Do not trust file extensions or Content-Type supplied by a website.
    let format = image::guess_format(bytes).map_err(|_| "无法识别图片格式。")?;
    if !matches!(
        format,
        ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP | ImageFormat::Gif
    ) {
        return Err("仅支持 PNG、JPEG、WebP 和 GIF。".into());
    }
    let (width, height) = ImageReader::with_format(Cursor::new(bytes), format)
        .into_dimensions()
        .map_err(|_| "图片已损坏。")?;
    if width == 0
        || height == 0
        || !image_dimensions_supported(width, height)
    {
        return Err("图片尺寸无效或超过 3200 万像素。".into());
    }
    Ok(format!(
        "{}.{}",
        sanitize_filename_stem(name),
        format_ext(format, "bin")
    ))
}

pub async fn upload_capture(
    name: &str,
    bytes: Vec<u8>,
    target: QuickUploadTarget,
) -> Result<QuickUploadResult, String> {
    let filename = validate_capture_image(name, &bytes)?;
    upload_named_inputs(
        vec![UploadInput::Bytes {
            name: filename,
            bytes,
        }],
        Some(target),
        false,
        UploadMode::Capture,
    )
    .await
}

pub async fn upload_from_local_space(
    filename: String,
    bytes: Vec<u8>,
    target: QuickUploadTarget,
    publish: bool,
) -> Result<QuickUploadHistoryItem, String> {
    if target.connection_id.trim().is_empty() || target.bucket.trim().is_empty() {
        return Err("请先选择目标连接与存储桶。".to_string());
    }
    let mode = if publish { UploadMode::PublishWebp } else { UploadMode::Original };
    let result = upload_named_inputs(
        vec![UploadInput::Bytes {
            name: filename,
            bytes,
        }],
        Some(target),
        false,
        mode,
    )
    .await?;
    result.items.into_iter().next().ok_or_else(|| "未收到上传结果。".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgba};

    #[test]
    fn render_path_template_expands_tokens_and_sanitizes_paths() {
        let key = render_path_template(
            "/blog/images/",
            "{yyyy}/{mm}/{dd}/{name}-{hash8}.{ext}",
            "My Photo (1).png",
            "webp",
            b"hello-world",
            (2026, 11, 5, 1796000000),
        );
        assert!(key.starts_with("blog/images/2026/11/05/My-Photo-1-"));
        assert!(key.ends_with(".webp"));

        let traversal = render_path_template(
            "",
            "../{yyyy}/./{name}.{ext}",
            "shot.png",
            ".PNG",
            b"data",
            (2026, 1, 2, 123),
        );
        assert_eq!(traversal, "2026/shot.png");
    }

    #[test]
    fn manual_webp_publishing_never_falls_back_to_source_data() {
        assert!(publish_webp(b"not an image").is_err());
        let mut png = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2048, 64).write_to(&mut png, ImageFormat::Png).unwrap();
        let webp = publish_webp(png.get_ref()).unwrap();
        assert_eq!(webp.content_type, "image/webp");
        let reader = ImageReader::new(Cursor::new(webp.bytes)).with_guessed_format().unwrap();
        assert_eq!(reader.format(), Some(ImageFormat::WebP));
        assert_eq!(reader.into_dimensions().unwrap(), (1920, 60));
    }

    #[test]
    fn process_asset_strips_exif_resizes_and_converts_webp_and_jpeg() {
        let img = ImageBuffer::from_fn(200, 100, |x, y| {
            Rgba([(x % 255) as u8, (y % 255) as u8, 120, 255])
        });
        let mut png_bytes = Vec::new();
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
            .unwrap();

        let webp_cfg = QuickUploadConfig {
            output_format: "webp".to_string(),
            max_width: 100,
            strip_exif: true,
            ..QuickUploadConfig::default()
        };
        let webp_out = process_asset_bytes(png_bytes.clone(), "screen.png", &webp_cfg).unwrap();
        assert_eq!(webp_out.ext, "webp");
        assert_eq!(webp_out.content_type, "image/webp");
        let decoded = ImageReader::new(Cursor::new(&webp_out.bytes))
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap();
        assert_eq!(decoded.width(), 100);
        assert_eq!(decoded.height(), 50);

        let jpg_cfg = QuickUploadConfig {
            output_format: "jpeg".to_string(),
            quality: 80,
            max_width: 0,
            ..QuickUploadConfig::default()
        };
        let jpg_out = process_asset_bytes(png_bytes, "screen.png", &jpg_cfg).unwrap();
        assert_eq!(jpg_out.ext, "jpg");
        assert_eq!(jpg_out.content_type, "image/jpeg");

        let plain_out = process_asset_bytes(
            b"plain text".to_vec(),
            "note.txt",
            &QuickUploadConfig::default(),
        )
        .unwrap();
        assert_eq!(plain_out.ext, "txt");
        assert_eq!(plain_out.bytes, b"plain text");
    }

    #[test]
    fn format_share_link_formats_url_markdown_and_html() {
        let url = "https://cdn.example.com/2026/11/pic.webp";
        assert_eq!(format_share_link(url, "pic.webp", "image/webp", "url"), url);
        assert_eq!(
            format_share_link(url, "pic.webp", "image/webp", "markdown"),
            "![pic.webp](https://cdn.example.com/2026/11/pic.webp)"
        );
        assert_eq!(
            format_share_link(url, "pic.webp", "image/webp", "html"),
            "<img src=\"https://cdn.example.com/2026/11/pic.webp\" alt=\"pic.webp\" />"
        );
        assert_eq!(
            format_share_link("https://cdn.example.com/doc.pdf", "doc.pdf", "application/pdf", "markdown"),
            "[doc.pdf](https://cdn.example.com/doc.pdf)"
        );
    }

    #[test]
    fn retained_filenames_are_escaped_in_share_formats() {
        let url = "https://cdn.example.test/asset(a)?x=1&y=2";
        let label = "a\"]\n<b>.png";
        assert_eq!(format_share_link(url, label, "image/png", "url"), url);
        assert_eq!(format_share_link(url, label, "image/png", "html"),
            r#"<img src="https://cdn.example.test/asset(a)?x=1&amp;y=2" alt="a&quot;] &lt;b&gt;.png" />"#);
        assert_eq!(format_share_link(url, label, "image/png", "markdown"),
            r#"![a"\] &lt;b&gt;.png](https://cdn.example.test/asset%28a%29?x=1&y=2)"#);
    }

    #[test]
    fn image_dimension_guard_stops_large_decodes_before_allocation() {
        assert!(image_dimensions_supported(6000, 5000));
        assert!(!image_dimensions_supported(6000, 6000));
        assert!(!image_dimensions_supported(0, 100));
    }

    #[test]
    fn validate_raw_upload_inputs_rejects_empty_and_oversized() {
        assert!(validate_raw_upload_inputs(&[]).is_err());

        let too_many: Vec<(String, Vec<u8>)> = (0..11)
            .map(|i| (format!("f{i}.png"), vec![1u8; 4]))
            .collect();
        assert!(validate_raw_upload_inputs(&too_many).is_err());

        let oversized = vec![("huge.bin".to_string(), vec![0u8; MAX_QUICK_UPLOAD_BYTES + 1])];
        assert!(validate_raw_upload_inputs(&oversized).is_err());

        let ok = vec![("ok.png".to_string(), vec![1u8; 64])];
        assert!(validate_raw_upload_inputs(&ok).is_ok());
    }

    #[test]
    fn new_defaults_separate_directory_from_a_filename_only_rule() {
        let cfg = QuickUploadConfig::default();
        assert!(cfg.path_template.is_empty());
        assert_eq!(cfg.file_name_template, "{name}.{ext}");
        let (template, legacy) = active_upload_template(&cfg);
        assert_eq!(template, "{name}.{ext}");
        assert!(!legacy);

        let key = render_path_template(
            "",
            &template,
            "Quarterly notes (final).pdf",
            "pdf",
            b"content",
            (2026, 12, 16, 0),
        );
        assert_eq!(key, "Quarterly-notes-final.pdf");
        assert!(!key.contains("2026/"));
    }

    #[test]
    fn legacy_directory_plus_filename_template_is_still_used_as_is() {
        let legacy = QuickUploadConfig {
            path_template: "{yyyy}/{mm}/{hash8}.{ext}".to_string(),
            ..QuickUploadConfig::default()
        };
        let (template, legacy_mode) = active_upload_template(&legacy);
        assert!(legacy_mode);
        assert_eq!(template, "{yyyy}/{mm}/{hash8}.{ext}");
        let key = render_path_template(
            "incoming/",
            &template,
            "photo.png",
            "png",
            b"legacy",
            (2026, 12, 16, 0),
        );
        assert!(key.starts_with("incoming/2026/12/"));
        assert!(key.ends_with(".png"));
    }

    #[test]
    fn screenshot_names_are_short_and_unique() {
        let first = generated_screenshot_name("clipboard.png");
        let second = generated_screenshot_name("clipboard.png");
        assert!(first.starts_with("shot-"));
        assert!(first.ends_with(".png"));
        assert!(first.len() <= 16);
        assert_ne!(first, second);
        assert!(generated_screenshot_name("clipboard.JPEG").ends_with(".jpeg"));
    }

    #[test]
    fn readable_clipboard_file_names_are_preserved() {
        let directory = std::env::temp_dir().join(format!(
            "linkr2-quick-name-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("readable name.txt");
        fs::write(&path, b"hello").unwrap();
        let inputs = read_paths_as_inputs(vec![path.clone()], "剪贴板").unwrap();
        assert_eq!(inputs.len(), 1);
        assert_eq!(inputs[0].name(), "readable name.txt");
        assert!(matches!(&inputs[0], UploadInput::Path { .. }));
        let (name, bytes) = inputs.into_iter().next().unwrap().read().unwrap();
        assert_eq!(name, "readable name.txt");
        assert_eq!(bytes, b"hello");
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn suffixed_keys_keep_directories_and_extensions() {
        assert_eq!(
            suffixed_upload_key("shots/photo.jpg", 1),
            "shots/photo-1.jpg"
        );
        assert_eq!(
            suffixed_upload_key("shots/photo.jpg", 2),
            "shots/photo-2.jpg"
        );
        assert_eq!(
            suffixed_upload_key("shots/README", 1),
            "shots/README-1"
        );
        assert_eq!(suffixed_upload_key("shots/.env", 1), "shots/.env-1");
    }

    #[tokio::test]
    async fn collision_resolution_chooses_a_free_name() {
        let existing = HashSet::from([
            "shots/photo.jpg".to_string(),
            "shots/photo-1.jpg".to_string(),
        ]);
        let key = resolve_unique_key("shots/photo.jpg".to_string(), |candidate| {
            let exists = existing.contains(&candidate);
            std::future::ready(Ok::<bool, String>(exists))
        })
        .await
        .unwrap();
        assert_eq!(key, "shots/photo-2.jpg");
    }

    #[tokio::test]
    async fn collision_resolution_checks_the_bucket_with_head() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = [0u8; 4096];
                let count = stream.read(&mut request).unwrap_or(0);
                let first_line = String::from_utf8_lossy(&request[..count])
                    .lines()
                    .next()
                    .unwrap_or("")
                    .to_string();
                let exists = first_line.contains("photo.jpg");
                let status = if exists { "200 OK" } else { "404 Not Found" };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                );
            }
        });

        let target = vault::Target {
            connection_id: "conn".to_string(),
            endpoint: format!("http://{address}"),
            region: "auto".to_string(),
            access_key_id: "access".to_string(),
            secret_access_key: "secret".to_string(),
            bucket: None,
        };
        let key = resolve_unique_key("photo.jpg".to_string(), |candidate| {
            let target_ref = &target;
            async move { s3::object_exists(target_ref, "bucket", &candidate).await }
        })
        .await
        .unwrap();
        server.join().unwrap();
        assert_eq!(key, "photo-1.jpg");
    }

    #[test]
    fn temporary_destination_is_for_this_upload_only() {
        let cfg = QuickUploadConfig {
            connection_id: "default-conn".to_string(),
            bucket: "default-bucket".to_string(),
            prefix: "incoming/".to_string(),
            ..QuickUploadConfig::default()
        };
        let temporary = QuickUploadTarget {
            connection_id: "temp-conn".to_string(),
            bucket: "temp-bucket".to_string(),
            directory: "/islands/2026/".to_string(),
        };

        let first = effective_upload_target(&cfg, Some(&temporary));
        assert_eq!(first.connection_id, "temp-conn");
        assert_eq!(first.bucket, "temp-bucket");
        assert_eq!(first.directory, "islands/2026/");

        // The next upload (for example the global hotkey) has no override and
        // must still resolve to the saved default. Nothing was written above.
        let next = effective_upload_target(&cfg, None);
        assert_eq!(next.connection_id, "default-conn");
        assert_eq!(next.bucket, "default-bucket");
        assert_eq!(next.directory, "incoming/");
        assert_eq!(cfg.prefix, "incoming/");
    }

    #[test]
    fn choosing_the_bucket_root_overrides_a_saved_prefix() {
        let cfg = QuickUploadConfig {
            prefix: "incoming/".to_string(),
            ..QuickUploadConfig::default()
        };
        let root = QuickUploadTarget {
            connection_id: "conn".to_string(),
            bucket: "bucket".to_string(),
            directory: String::new(),
        };
        let chosen = effective_upload_target(&cfg, Some(&root));
        assert_eq!(chosen.directory, "");
    }

    #[tokio::test]
    async fn local_batch_duplicates_can_share_a_source_name() {
        let mut used = HashSet::new();
        for _ in 0..2 {
            let key = resolve_unique_key("same.jpg".to_string(), |candidate| {
                let exists = used.contains(&candidate);
                std::future::ready(Ok::<bool, String>(exists))
            })
            .await
            .unwrap();
            used.insert(key);
        }
        assert!(used.contains("same.jpg"));
        assert!(used.contains("same-1.jpg"));
    }
}
