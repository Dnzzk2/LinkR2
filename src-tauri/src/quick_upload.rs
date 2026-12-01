//! Clipboard & tray quick-upload pipeline with optional EXIF stripping,
//! resizing, WebP/JPEG transcoding, path templates, and automatic link copy.

use std::collections::VecDeque;
use std::fs;
use std::io::Cursor;
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{ImageDecoder, ImageFormat, ImageReader};
use serde::Serialize;
use serde_json::json;

use crate::desktop_native::{self, ClipboardPayload};
use crate::vault::{self, QuickUploadConfig};
use crate::{activity, s3, sigv4, usage};

const MAX_QUICK_UPLOAD_BYTES: usize = 50 * 1024 * 1024;
const MAX_HISTORY_ITEMS: usize = 20;

static HISTORY: Mutex<VecDeque<QuickUploadHistoryItem>> = Mutex::new(VecDeque::new());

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
    pub size: usize,
    pub original_size: usize,
    pub content_type: String,
    pub uploaded_at: String,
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

pub fn history() -> Vec<QuickUploadHistoryItem> {
    HISTORY
        .lock()
        .map(|guard| guard.iter().cloned().collect())
        .unwrap_or_default()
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
        "{yyyy}/{mm}/{hash8}.{ext}"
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

fn decode_image_with_format(bytes: &[u8]) -> Option<(image::DynamicImage, ImageFormat)> {
    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let fmt = reader.format()?;
    let decoder = reader.into_decoder().ok()?;
    let (w, h) = decoder.dimensions();
    if w == 0 || h == 0 {
        return None;
    }
    let img = image::DynamicImage::from_decoder(decoder).ok()?;
    Some((img, fmt))
}

pub fn process_asset_bytes(
    bytes: Vec<u8>,
    original_name: &str,
    cfg: &QuickUploadConfig,
) -> ProcessedAsset {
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
        return ProcessedAsset {
            bytes,
            content_type: content_type_for_ext(&orig_ext),
            ext: orig_ext,
        };
    };

    let want_webp = cfg.output_format == "webp";
    let want_jpeg = cfg.output_format == "jpeg";
    let needs_resize = cfg.max_width > 0;
    let is_gif = fmt == ImageFormat::Gif;

    if is_gif && !want_webp && !want_jpeg && !needs_resize {
        return ProcessedAsset {
            bytes,
            ext: "gif".to_string(),
            content_type: "image/gif".to_string(),
        };
    }

    if !want_webp && !want_jpeg && !needs_resize && !cfg.strip_exif {
        let ext = format_ext(fmt, &orig_ext);
        return ProcessedAsset {
            bytes,
            content_type: content_type_for_ext(&ext),
            ext,
        };
    }

    let Some((mut img, _)) = decode_image_with_format(&bytes) else {
        return ProcessedAsset {
            bytes,
            content_type: content_type_for_ext(&orig_ext),
            ext: orig_ext,
        };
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
            return ProcessedAsset {
                bytes: out,
                ext: "webp".to_string(),
                content_type: "image/webp".to_string(),
            };
        }
    }

    if want_jpeg {
        let mut out = Vec::new();
        let rgb = img.to_rgb8();
        let encoder = JpegEncoder::new_with_quality(&mut out, cfg.quality.clamp(50, 95));
        if rgb.write_with_encoder(encoder).is_ok() {
            return ProcessedAsset {
                bytes: out,
                ext: "jpg".to_string(),
                content_type: "image/jpeg".to_string(),
            };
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
        ProcessedAsset {
            bytes: out,
            content_type: content_type_for_ext(&ext),
            ext,
        }
    } else {
        ProcessedAsset {
            bytes,
            content_type: content_type_for_ext(&orig_ext),
            ext: orig_ext,
        }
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
    match link_format {
        "url" => url.to_string(),
        "html" => {
            if is_image {
                format!("<img src=\"{url}\" alt=\"{filename}\" />")
            } else {
                format!("<a href=\"{url}\">{filename}</a>")
            }
        }
        _ => {
            if is_image {
                format!("![{filename}]({url})")
            } else {
                format!("[{filename}]({url})")
            }
        }
    }
}

fn resolve_target_and_bucket(cfg: &QuickUploadConfig) -> Result<(vault::Target, String), String> {
    if !vault::is_unlocked() {
        return Err("保险库已锁定，请先解锁后再上传。".to_string());
    }
    let requested_conn = (!cfg.connection_id.trim().is_empty()).then_some(cfg.connection_id.trim());
    let target = vault::target(requested_conn)
        .or_else(|| vault::target(None))
        .ok_or_else(|| "还没有可用 R2 连接，请先添加连接。".to_string())?;

    let configured_bucket = cfg.bucket.trim();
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

    Ok((target, bucket))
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

fn read_paths_as_inputs(paths: Vec<std::path::PathBuf>, source_label: &str) -> Result<Vec<(String, Vec<u8>)>, String> {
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
        let bytes = fs::read(&path)
            .map_err(|_| format!("读取文件失败：{}", path.display()))?;
        let filename = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("file.bin")
            .to_string();
        items.push((filename, bytes));
    }
    if items.is_empty() {
        return Err(format!("{source_label}中没有可上传的文件（暂不支持直接拖入文件夹）。"));
    }
    Ok(items)
}

async fn upload_named_inputs(inputs: Vec<(String, Vec<u8>)>) -> Result<QuickUploadResult, String> {
    let cfg = vault::quick_upload_config_typed();
    if !cfg.enabled {
        return Err("快捷图床功能已在偏好设置中关闭。".to_string());
    }
    validate_raw_upload_inputs(&inputs)?;
    let (target, bucket) = resolve_target_and_bucket(&cfg)?;

    let mut uploaded = Vec::with_capacity(inputs.len());
    let public_base = vault::connection_public_base_url(&target.connection_id, &bucket);
    let date_parts = current_date_parts();

    for (original_name, raw_bytes) in inputs {
        let original_size = raw_bytes.len();
        let processed = process_asset_bytes(raw_bytes, &original_name, &cfg);
        let key = render_path_template(
            &cfg.prefix,
            &cfg.path_template,
            &original_name,
            &processed.ext,
            &processed.bytes,
            date_parts,
        );

        usage::assert_quota(
            Some(&target.connection_id),
            &bucket,
            usage::QuotaAction::Upload,
            processed.bytes.len() as u64,
        )
        .await?;

        let size = processed.bytes.len();
        let content_type = processed.content_type.clone();
        s3::put_object(&target, &bucket, &key, processed.bytes, &content_type).await?;
        usage::record_operation(Some(&target.connection_id), 'A', 1);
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
            size,
            original_size,
            content_type,
            uploaded_at: sigv4::now_iso(),
        };
        push_history(item.clone());
        uploaded.push(item);
    }

    let clipboard_text = uploaded
        .iter()
        .map(|item| item.formatted_link.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let _ = desktop_native::write_clipboard_text(&clipboard_text);

    Ok(QuickUploadResult {
        items: uploaded,
        clipboard_text,
    })
}

pub async fn upload_from_clipboard() -> Result<QuickUploadResult, String> {
    let payload = desktop_native::read_clipboard()?;
    let inputs: Vec<(String, Vec<u8>)> = match payload {
        ClipboardPayload::Empty => {
            return Err("剪贴板里没有可上传的图片或文件。".to_string());
        }
        ClipboardPayload::Image { bytes, filename } => vec![(filename, bytes)],
        ClipboardPayload::Files(paths) => read_paths_as_inputs(paths, "剪贴板")?,
    };
    upload_named_inputs(inputs).await
}

pub async fn upload_file_paths(paths: Vec<std::path::PathBuf>) -> Result<QuickUploadResult, String> {
    let inputs = read_paths_as_inputs(paths, "拖入")?;
    upload_named_inputs(inputs).await
}

pub async fn upload_raw_files(inputs: Vec<(String, Vec<u8>)>) -> Result<QuickUploadResult, String> {
    upload_named_inputs(inputs).await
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
        let webp_out = process_asset_bytes(png_bytes.clone(), "screen.png", &webp_cfg);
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
        let jpg_out = process_asset_bytes(png_bytes, "screen.png", &jpg_cfg);
        assert_eq!(jpg_out.ext, "jpg");
        assert_eq!(jpg_out.content_type, "image/jpeg");

        let plain_out =
            process_asset_bytes(b"plain text".to_vec(), "note.txt", &QuickUploadConfig::default());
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
}
