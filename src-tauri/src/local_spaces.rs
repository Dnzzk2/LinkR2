//! Decoupled local inspiration folders + lightweight Upload Receipt index.
//!
//! Real files live transparently on disk inside user-selected or LinkR2-created
//! directories (no proprietary database lock-in). Upload receipts and capture
//! source URLs live in `local-index.json` inside LinkR2's app data directory so
//! user folders stay spotless, while enabling:
//! - One-click "copy image host link" without re-uploading duplicates
//! - Version-bound deletion plans (linked deletion requires a verified endpoint)
//! - "Archive to bucket & trash local" after verified 200 OK upload
//! - Fingerprint matching so Finder renames preserve receipts

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use image::imageops::FilterType;
use image::{ImageFormat, ImageReader};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::vault::{self, LocalSpace};
use crate::{desktop_native, quick_upload, sigv4};

const MAX_LOCAL_UPLOAD_BYTES: usize = 50 * 1024 * 1024;
const LEGACY_SAMPLE_BYTES: u64 = 64 * 1024;

#[cfg(test)]
mod benchmark;
mod observations;

pub(crate) use observations::{clear as clear_observations, inspect_visible, RequestedFile};
use observations::{snapshot as index_snapshot, Budget, Inspection};

static INDEX_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadReceipt {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub processed: bool,
    pub connection_id: String,
    pub bucket: String,
    pub key: String,
    pub url: String,
    pub formatted_link: String,
    pub is_presigned: bool,
    pub is_public_host: bool,
    pub uploaded_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub etag: Option<String>,
    // Older etags may have been overwritten by HEAD. Never promote one on read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upload_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LocalAssetMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verified_version: Option<String>,
    pub space_id: String,
    pub relative_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_page_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub captured_at: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub uploads: Vec<UploadReceipt>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct LocalIndexFile {
    version: u32,
    entries: Vec<LocalAssetMeta>,
    /// Per-directory custom file order keyed by "{spaceId}::{subpath}" -> ordered filenames.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    folder_orders: HashMap<String, Vec<String>>,
}

fn folder_order_key(space_id: &str, subpath: &str) -> String {
    format!("{space_id}::{subpath}")
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFolderEntry {
    pub version: String,
    pub relative_path: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFileEntry {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub metadata_pending: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    pub version: String,
    pub relative_path: String,
    pub name: String,
    pub size: u64,
    pub last_modified: String,
    pub content_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_page_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub captured_at: Option<String>,
    pub locally_modified: bool,
    pub uploads: Vec<UploadReceipt>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalListing {
    pub space: LocalSpace,
    pub subpath: String,
    pub exists: bool,
    pub folders: Vec<LocalFolderEntry>,
    pub files: Vec<LocalFileEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub manual_order: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSpaceSummary {
    pub id: String,
    pub name: String,
    pub root_path: String,
    pub created_at: String,
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedLocalAsset {
    pub space_id: String,
    pub space_name: String,
    pub relative_path: String,
    pub name: String,
    pub size: usize,
    pub content_type: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalReceiptMatch {
    pub space_id: String,
    pub space_name: String,
    pub relative_path: String,
    pub name: String,
    pub exists: bool,
    pub keys: Vec<String>,
    pub fingerprint: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromotedLocalItem {
    pub relative_path: String,
    pub connection_id: String,
    pub bucket: String,
    pub key: String,
    pub url: String,
    pub formatted_link: String,
    pub is_presigned: bool,
    pub is_public_host: bool,
    pub trashed_local: bool,
    pub reused_existing: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub etag: Option<String>,
}

pub fn default_inspiration_root() -> PathBuf {
    if let Some(custom) = std::env::var_os("R2LAB_LOCAL_ROOT") {
        let path = PathBuf::from(custom);
        if !path.as_os_str().is_empty() {
            return path;
        }
    }
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home).join("Pictures").join("LinkR2");
    }
    vault::data_dir().join("local-spaces")
}

#[cfg(not(test))]
fn index_path() -> PathBuf {
    vault::data_dir().join("local-index.json")
}

#[cfg(test)]
fn index_path() -> PathBuf {
    // Never mutate a developer's active index, even when cargo test runs in the repo.
    thread_local! {
        static INDEX_DIR: tempfile::TempDir = tempfile::tempdir().expect("test index");
    }
    INDEX_DIR.with(|dir| dir.path().join("local-index.json"))
}

fn read_index_unlocked() -> Result<LocalIndexFile, String> {
    match fs::read(index_path()) {
        Ok(raw) => {
            let index: LocalIndexFile = serde_json::from_slice(&raw)
                .map_err(|_| "本地索引损坏，已保留原文件。".to_string())?;
            // Legacy indexes can omit the version. Never round-trip a newer
            // schema through serde defaults and lose its unknown fields.
            if index.version > 1 {
                return Err("本地索引来自新版 LinkR2，已保留原文件。".to_string());
            }
            Ok(index)
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(LocalIndexFile {
            version: 1,
            ..Default::default()
        }),
        Err(err) => Err(format!("读取本地索引失败：{err}")),
    }
}

fn write_index_unlocked(index: &LocalIndexFile) -> Result<(), String> {
    let path = index_path();
    let parent = path.parent().unwrap_or(Path::new("."));
    let persist = || -> std::io::Result<()> {
        // Keep a single rollback snapshot before the first write of 0.1.1.
        let backup = parent.join("local-index.pre-0.1.1.json");
        if path.try_exists()? && !backup.try_exists()? {
            let mut original = File::open(&path)?;
            crate::private_fs::persist(&backup, false, true, |file| {
                std::io::copy(&mut original, file).map(|_| ())
            })?;
        }
        crate::private_fs::persist(&path, true, true, |file| {
            serde_json::to_writer_pretty(file, index).map_err(Into::into)
        })
    };
    persist().map_err(|err| format!("写入本地索引失败：{err}"))
}

pub fn normalize_rel_path(raw: &str) -> Result<String, String> {
    if raw.contains('\0') {
        return Err("路径包含非法字符。".to_string());
    }
    // Paths from read_dir are identities. Spaces and Unix backslashes are literal.
    #[cfg(windows)]
    let raw = raw.replace('\\', "/");
    let mut parts = Vec::new();
    for s in raw.split('/') {
        if s.is_empty() || s == "." {
            continue;
        }
        if s == ".." {
            return Err("路径不允许包含上级目录跳转。".to_string());
        }
        parts.push(s);
    }
    Ok(parts.join("/"))
}

pub fn sanitize_entry_name(raw: &str) -> Result<String, String> {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control() && *c != '/' && *c != '\\' && *c != '\0')
        .take(120)
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        return Err("名称无效，请换一个名称。".to_string());
    }
    Ok(cleaned)
}

fn canonical_space_root(space: &LocalSpace) -> Result<PathBuf, String> {
    let root = PathBuf::from(&space.root_path);
    if !root.is_dir() {
        return Err("该本地文件夹不存在或已被移走。".to_string());
    }
    fs::canonicalize(&root).map_err(|_| "无法访问该本地文件夹。".to_string())
}

/// Strictly confines any path access inside `space.root_path` and blocks symlink escapes.
pub fn resolve_safe_path(space: &LocalSpace, relative: &str) -> Result<(PathBuf, String), String> {
    let canonical_root = canonical_space_root(space)?;
    let normalized = normalize_rel_path(relative)?;
    let mut full = canonical_root.clone();
    if !normalized.is_empty() {
        for part in normalized.split('/') {
            let candidate = Path::new(part);
            if matches!(
                candidate.components().next(),
                Some(Component::ParentDir | Component::RootDir | Component::Prefix(_))
            ) {
                return Err("路径不合法。".to_string());
            }
            full.push(part);
            if fs::symlink_metadata(&full).is_ok_and(|m| m.file_type().is_symlink()) {
                return Err("请在 Finder 中操作符号链接。".to_string());
            }
        }
    }

    if full.exists() {
        let canonical = fs::canonicalize(&full).map_err(|_| "无法访问目标路径。".to_string())?;
        if !canonical.starts_with(&canonical_root) {
            return Err("目标路径超出了当前本地空间范围。".to_string());
        }
        return Ok((canonical, normalized));
    }

    // For not-yet-created targets, verify nearest existing ancestor is inside root.
    let mut probe = full.parent();
    while let Some(ancestor) = probe {
        if ancestor.exists() {
            let canonical_ancestor =
                fs::canonicalize(ancestor).map_err(|_| "无法访问目标目录。".to_string())?;
            if !canonical_ancestor.starts_with(&canonical_root) {
                return Err("目标目录超出了当前本地空间范围。".to_string());
            }
            break;
        }
        probe = ancestor.parent();
    }
    Ok((full, normalized))
}

pub fn fingerprint_bytes(bytes: &[u8]) -> String {
    format!("{}:{}", bytes.len(), sigv4::sha256_hex(bytes))
}

pub fn fingerprint_file(path: &Path) -> Option<String> {
    #[cfg(test)]
    benchmark::HASHES.set(benchmark::HASHES.get()+1);
    let file = File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_LOCAL_UPLOAD_BYTES as u64 {
        return None;
    }
    let mut hasher = Sha256::new();
    let n = std::io::copy(&mut file.take(MAX_LOCAL_UPLOAD_BYTES as u64 + 1), &mut hasher).ok()?;
    (n == meta.len()).then(|| format!("{n}:{:x}", hasher.finalize()))
}

// Pre-upgrade fingerprints covered only the first 64 KiB. For larger files
// they can't prove that the current contents are the uploaded version.
fn same_version(stored: Option<&str>, current: &str) -> bool {
    let Some(previous) = stored else { return false };
    if previous == current {
        return true;
    }
    let Some((size, digest)) = current.split_once(':') else { return false };
    size.parse::<u64>().is_ok_and(|size| size <= LEGACY_SAMPLE_BYTES)
        && digest.len() == 64 && previous == format!("{size}:{}", &digest[..16])
}

fn matching_meta<'a>(index: &'a LocalIndexFile, space_id: &str, path: &str, fp: &str) -> Option<&'a LocalAssetMeta> {
    index.entries.iter().find(|entry| entry.space_id == space_id
        && entry.relative_path == path && same_version(entry.fingerprint.as_deref(), fp))
}

pub fn guess_content_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("avif") => "image/avif",
        Some("svg") => "image/svg+xml",
        Some("bmp") => "image/bmp",
        Some("ico") => "image/x-icon",
        Some("mp4" | "m4v") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("pdf") => "application/pdf",
        Some("md" | "markdown") => "text/markdown",
        Some("json") => "application/json",
        Some("txt") => "text/plain",
        Some("zip") => "application/zip",
        _ => "application/octet-stream",
    }
}

fn system_time_iso(time: std::time::SystemTime) -> String {
    let secs = time
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (year, month, day) = sigv4::civil_from_days((secs / 86_400) as i64);
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let minute = (rem % 3600) / 60;
    let second = rem % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

pub fn list_space_summaries() -> Vec<LocalSpaceSummary> {
    vault::list_local_spaces()
        .into_iter()
        .map(|space| {
            let exists = Path::new(&space.root_path).is_dir();
            LocalSpaceSummary {
                id: space.id,
                name: space.name,
                root_path: space.root_path,
                created_at: space.created_at,
                exists,
            }
        })
        .collect()
}

pub fn create_new_space(name: &str, custom_parent: Option<&str>) -> Result<LocalSpaceSummary, String> {
    let clean_name = sanitize_entry_name(name)?;
    let parent = match custom_parent.filter(|s| !s.trim().is_empty()) {
        Some(raw) => PathBuf::from(raw),
        None => default_inspiration_root(),
    };
    fs::create_dir_all(&parent).map_err(|e| format!("无法创建父目录：{e}"))?;
    let target = parent.join(&clean_name);
    fs::create_dir_all(&target).map_err(|e| format!("无法创建灵感文件夹：{e}"))?;
    let canonical = fs::canonicalize(&target).unwrap_or(target);
    let space = vault::add_local_space(clean_name, canonical.to_string_lossy().to_string())
        .map_err(|e| e.message())?;
    Ok(LocalSpaceSummary {
        id: space.id,
        name: space.name,
        root_path: space.root_path,
        created_at: space.created_at,
        exists: true,
    })
}

pub fn link_existing_space(root_path: &str, custom_name: Option<&str>) -> Result<LocalSpaceSummary, String> {
    if root_path.trim().is_empty() {
        return Err("请选择一个本地文件夹。".to_string());
    }
    let path = PathBuf::from(root_path);
    if !path.is_dir() {
        return Err("所选路径不是有效的本地文件夹。".to_string());
    }
    let canonical = fs::canonicalize(&path).map_err(|_| "无法访问所选文件夹。".to_string())?;
    let inferred_name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("本地灵感")
        .to_string();
    let final_name = custom_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&inferred_name)
        .to_string();
    let space = vault::add_local_space(final_name, canonical.to_string_lossy().to_string())
        .map_err(|e| e.message())?;
    Ok(LocalSpaceSummary {
        id: space.id,
        name: space.name,
        root_path: space.root_path,
        created_at: space.created_at,
        exists: true,
    })
}

// A cheap identity snapshot, also available for folders and files over 50 MiB.
pub fn entry_version(meta: &fs::Metadata) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        format!("{}:{}:{}:{}:{}:{}:{}", meta.dev(), meta.ino(), meta.len(),
            meta.mtime(), meta.mtime_nsec(), meta.ctime(), meta.ctime_nsec())
    }
    #[cfg(not(unix))]
    format!("{:?}:{}:{:?}", meta.created(), meta.len(), meta.modified())
}

// After a restore, HFS+ can return the exact same inode and second-resolution
// timestamps. Consume the old confirmation even if the bytes are identical.
// Bound memory and invalidate outstanding snapshots on restart or rollover.
struct TrashRevisions {
    initial: uuid::Uuid,
    removed: HashMap<String, uuid::Uuid>,
}

fn trash_revisions() -> &'static Mutex<TrashRevisions> {
    static REVISIONS: std::sync::OnceLock<Mutex<TrashRevisions>> = std::sync::OnceLock::new();
    REVISIONS.get_or_init(|| Mutex::new(TrashRevisions {
        initial: uuid::Uuid::new_v4(),
        removed: HashMap::new(),
    }))
}

impl TrashRevisions {
    fn snapshot(&self, identity: &str) -> String {
        let revision = self.removed.get(identity).unwrap_or(&self.initial);
        format!("{revision}:{identity}")
    }

    fn consume(&mut self, identity: String) {
        if self.removed.len() >= 16384 {
            self.initial = uuid::Uuid::new_v4();
            self.removed.clear();
        }
        self.removed.insert(identity, uuid::Uuid::new_v4());
    }
}

fn snapshot_identity(path: &Path, meta: &fs::Metadata) -> Option<String> {
    if !meta.is_file() && !meta.is_dir() {
        return None;
    }
    let mut identity = entry_version(meta);
    #[cfg(unix)]
    let coarse = {
        use std::os::unix::fs::MetadataExt;
        meta.ctime_nsec() == 0 && meta.mtime_nsec() == 0
    };
    #[cfg(not(unix))]
    let coarse = true;
    if coarse && meta.is_file() {
        // Do not hash arbitrarily large files on directory load. An unavailable
        // snapshot keeps the item browsable but cannot authorize removal.
        identity.push(':');
        identity.push_str(&fingerprint_file(path)?);
    }
    Some(identity)
}

pub fn snapshot_version(path: &Path, meta: &fs::Metadata) -> Option<String> {
    let identity = snapshot_identity(path, meta)?;
    Some(trash_revisions().lock().ok()?.snapshot(&identity))
}

type RawFile = (String, String, u64, String, PathBuf, String);

fn file_entry(
    raw: RawFile, inspection: Inspection, matched: Option<&LocalAssetMeta>, indexed: Option<&LocalAssetMeta>,
) -> LocalFileEntry {
    let (relative_path, name, size, last_modified, path, version) = raw;
    LocalFileEntry {
        version,
        metadata_pending: inspection.pending,
        fingerprint: matched.and_then(|m| m.fingerprint.clone()).filter(|fp| fp.split_once(':').is_some_and(|(_, digest)| digest.len() == 64)),
        relative_path,
        name,
        size,
        last_modified,
        content_type: guess_content_type(&path).to_string(),
        width: inspection.dimensions.map(|(w, _)| w),
        height: inspection.dimensions.map(|(_, h)| h),
        source_page_url: matched.and_then(|m| m.source_page_url.clone()),
        source_title: matched.and_then(|m| m.source_title.clone()),
        captured_at: matched.and_then(|m| m.captured_at.clone()),
        locally_modified: !inspection.pending && matched.is_none() && indexed.is_some_and(|m| !m.uploads.is_empty()),
        uploads: matched.map(|m| m.uploads.clone()).unwrap_or_default(),
    }
}

pub fn list_directory(space: &LocalSpace, subpath: &str) -> Result<LocalListing, String> {
    if !Path::new(&space.root_path).is_dir() {
        return Ok(LocalListing {
            space: space.clone(),
            subpath: String::new(),
            exists: false,
            folders: Vec::new(),
            files: Vec::new(),
            manual_order: Vec::new(),
        });
    }
    let (dir_path, normalized_sub) = resolve_safe_path(space, subpath)?;
    if !dir_path.is_dir() {
        return Err("目标目录不存在。".to_string());
    }

    let read_dir = fs::read_dir(&dir_path).map_err(|e| format!("读取目录失败：{e}"))?;
    let mut folders = Vec::new();
    let mut raw_files: Vec<RawFile> = Vec::new();

    for entry in read_dir.flatten() {
        let Ok(name) = entry.file_name().into_string() else { continue };
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        let rel = if normalized_sub.is_empty() {
            name.clone()
        } else {
            format!("{normalized_sub}/{name}")
        };
        if meta.is_dir() {
            folders.push(LocalFolderEntry {
                version: snapshot_version(&path, &meta).unwrap_or_default(),
                relative_path: rel,
                name,
            });
        } else if meta.is_file() {
            let modified = meta
                .modified()
                .map(system_time_iso)
                .unwrap_or_else(|_| sigv4::now_iso());
            let version = snapshot_version(&path, &meta).unwrap_or_default();
            raw_files.push((rel, name, meta.len(), modified, path, version));
        }
    }

    folders.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    // A corrupt index file must never make the user's real files inaccessible.
    let index = index_snapshot().unwrap_or_default();
    let existing_names: std::collections::HashSet<&str> = raw_files.iter()
        .map(|(_, name, _, _, _, _)| name.as_str()).collect();
    let manual_order = index.folder_orders.get(&folder_order_key(&space.id, &normalized_sub))
        .into_iter().flatten().filter(|n| existing_names.contains(n.as_str())).cloned().collect();
    let by_path: HashMap<_, _> = index.entries.iter()
        .filter(|item| item.space_id == space.id)
        .map(|item| (item.relative_path.as_str(), item)).collect();
    // Most listings have no unindexed candidates. Avoid resolving and
    // canonicalizing every indexed path (including unrelated subdirectories).
    let mut candidates = HashMap::<u64, usize>::new();
    for (rel, _, size, ..) in &raw_files {
        if !by_path.contains_key(rel.as_str()) {
            *candidates.entry(*size).or_default() += 1;
        }
    }
    // Bound both path probes and reads. Only heal sizes for which every old
    // path and every new candidate can be checked; a partial match could
    // attach the wrong receipt to a duplicate.
    const MAX_RENAME_PROBES: usize = 64;
    const MAX_CANDIDATES_PER_SIZE: usize = 32;
    candidates.retain(|_, n| *n <= MAX_CANDIDATES_PER_SIZE);
    let mut remaining_probes = MAX_RENAME_PROBES;
    let mut uncertain_sizes = std::collections::HashSet::new();
    let mut missing = HashMap::new();
    let mut missing_sizes = std::collections::HashSet::new();
    if !candidates.is_empty() {
        for &entry in by_path.values() {
            let Some(fp) = &entry.fingerprint else { continue };
            let Some(size) = fp.split_once(':').and_then(|(n, _)| n.parse::<u64>().ok()) else { continue };
            if !candidates.contains_key(&size) { continue; }
            let (parent, name) = entry.relative_path.rsplit_once('/').unwrap_or(("", &entry.relative_path));
            if parent == normalized_sub && existing_names.contains(name) { continue; }
            if remaining_probes == 0 {
                uncertain_sizes.insert(size);
                continue;
            }
            remaining_probes -= 1;
            let exists = resolve_safe_path(space, &entry.relative_path)
                .ok()
                .and_then(|(old, _)| old.try_exists().ok());
            match exists {
                Some(false) => {
                    missing_sizes.insert(size);
                    missing.entry(fp.as_str()).and_modify(|v| *v = None).or_insert(Some(entry));
                }
                None => { uncertain_sizes.insert(size); }
                Some(true) => {}
            }
        }
    }

    let mut budget = Budget::for_directory(raw_files.len());
    let mut files = Vec::with_capacity(raw_files.len());
    let mut healed = Vec::new();
    let mut pending_moves = HashMap::<String, Option<usize>>::new();
    let mut inspected = Vec::with_capacity(raw_files.len());
    for raw in raw_files {
        let (rel, _, size, _, path, version) = &raw;
        let at_path = by_path.get(rel.as_str()).copied();
        // Do not guess which of thousands of equally sized files was renamed.
        let candidate = at_path.is_none() && missing_sizes.contains(size)
            && !uncertain_sizes.contains(size);
        let checked = budget.inspect(path, version, *size, guess_content_type(path), at_path, candidate);
        if candidate {
            if let Some(fp) = &checked.fingerprint {
                pending_moves.entry(fp.clone()).and_modify(|v| *v = None).or_insert(Some(inspected.len()));
            } else {
                uncertain_sizes.insert(*size);
            }
        }
        inspected.push((raw, checked));
    }
    for (i, (raw, checked)) in inspected.into_iter().enumerate() {
        let rel = &raw.0;
        let at_path = by_path.get(rel.as_str()).copied();
        let mut matched = None;
        if let Some(fp) = &checked.fingerprint {
            matched = at_path.filter(|e| same_version(e.fingerprint.as_deref(), fp));
            if at_path.is_none() && !uncertain_sizes.contains(&raw.2) && pending_moves.get(fp) == Some(&Some(i)) {
                if let Some(entry) = missing.remove(fp.as_str()).flatten() {
                    healed.push((entry.relative_path.clone(), rel.clone(), fp.clone(), raw.5.clone()));
                    matched = Some(entry);
                }
            }
        }
        files.push(file_entry(raw, checked, matched, at_path));
    }
    if !healed.is_empty() {
        let _guard = INDEX_LOCK.lock().map_err(|_| "本地索引不可用。")?;
        if let Ok(mut fresh) = read_index_unlocked() {
            for (old, new, fp, version) in healed {
                if !resolve_safe_path(space, &old).is_ok_and(|(path, _)| matches!(path.try_exists(), Ok(false)))
                    || !resolve_safe_path(space, &new).is_ok_and(|(path, _)|
                        fs::symlink_metadata(&path).ok().and_then(|m| snapshot_version(&path, &m)).as_ref() == Some(&version))
                {
                    continue;
                }
                if fresh.entries.iter().any(|e| e.space_id == space.id && e.relative_path == new) {
                    continue;
                }
                if let Some(entry) = fresh.entries.iter_mut().find(|e| e.space_id == space.id
                    && e.relative_path == old && e.fingerprint.as_deref() == Some(&fp)) {
                    entry.relative_path = new;
                    entry.verified_version = observations::identity(&version).map(str::to_owned);
                }
            }
            write_index_unlocked(&fresh)?;
        }
    }

    // Default sort: newest modified first (best for inspiration collecting!)
    files.sort_by(|a, b| b.last_modified.cmp(&a.last_modified));

    Ok(LocalListing {
        space: space.clone(),
        subpath: normalized_sub,
        exists: true,
        folders,
        files,
        manual_order,
    })
}

/// Persist custom manual filename ordering for one directory inside LinkR2's
/// app-local index (keeps the user's real disk directory spotless without .DS_Store).
pub fn save_folder_order(
    space: &LocalSpace,
    subpath: &str,
    ordered_names: Vec<String>,
) -> Result<Vec<String>, String> {
    let (dir_path, normalized_sub) = resolve_safe_path(space, subpath)?;
    if !dir_path.is_dir() {
        return Err("目标目录不存在。".to_string());
    }
    let mut seen = std::collections::HashSet::new();
    let mut cleaned = Vec::with_capacity(ordered_names.len());
    for raw in ordered_names {
        if raw.is_empty() || raw.contains('/') || raw.contains('\0') {
            continue;
        }
        if seen.insert(raw.clone()) {
            cleaned.push(raw);
        }
    }

    let key = folder_order_key(&space.id, &normalized_sub);
    {
        let _guard = INDEX_LOCK.lock().map_err(|_| "本地索引不可用。")?;
        let mut index = read_index_unlocked()?;
        if cleaned.is_empty() {
            index.folder_orders.remove(&key);
        } else {
            index.folder_orders.insert(key, cleaned.clone());
        }
        write_index_unlocked(&index)?;
    }
    Ok(cleaned)
}

pub fn list_subfolders(space: &LocalSpace, subpath: &str) -> Result<Vec<String>, String> {
    let (directory, parent) = resolve_safe_path(space, subpath)?;
    let mut folders = Vec::new();
    for entry in fs::read_dir(directory).map_err(|e| format!("读取目录失败：{e}"))?.flatten() {
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) { continue; }
        let Ok(name) = entry.file_name().into_string() else { continue };
        if name.starts_with('.') { continue; }
        folders.push(if parent.is_empty() { format!("{name}/") } else { format!("{parent}/{name}/") });
    }
    folders.sort_by_cached_key(|name| name.to_lowercase());
    Ok(folders)
}

pub(crate) fn unique_file_path(dir: &Path, filename: &str) -> Result<(PathBuf, String), String> {
    // Only new imports are sanitized. Moving an existing entry preserves its name.
    let clean = filename.to_owned();
    let (stem, ext) = match clean.rfind('.') {
        Some(idx) if idx > 0 && idx + 1 < clean.len() => (&clean[..idx], &clean[idx..]),
        _ => (clean.as_str(), ""),
    };
    for attempt in 0..=999 {
        let candidate_name = if attempt == 0 {
            format!("{stem}{ext}")
        } else {
            format!("{stem}-{attempt}{ext}")
        };
        let candidate = dir.join(&candidate_name);
        if candidate.symlink_metadata().is_err() {
            return Ok((candidate, candidate_name));
        }
    }
    Err("同名文件过多，无法保存。".to_string())
}

pub fn save_bytes_to_space(
    space: &LocalSpace,
    subpath: &str,
    filename: &str,
    bytes: &[u8],
    source_page_url: Option<String>,
    source_title: Option<String>,
) -> Result<SavedLocalAsset, String> {
    if bytes.is_empty() {
        return Err("文件内容为空。".to_string());
    }
    if bytes.len() > MAX_LOCAL_UPLOAD_BYTES {
        return Err("文件超过 50 MB 上限。".to_string());
    }
    let (dir_path, normalized_sub) = resolve_safe_path(space, subpath)?;
    if !dir_path.exists() {
        fs::create_dir_all(&dir_path).map_err(|e| format!("无法创建子目录：{e}"))?;
        // Re-verify canonical path after create_dir_all.
        let _ = resolve_safe_path(space, &normalized_sub)?;
    }
    if !dir_path.is_dir() {
        return Err("目标不是有效目录。".to_string());
    }
    let clean = sanitize_entry_name(filename)?;
    let mut tmp = tempfile::Builder::new().prefix(".linkr2-tmp-").tempfile_in(&dir_path)
        .map_err(|e| format!("创建临时文件失败：{e}"))?;
    tmp.write_all(bytes).and_then(|_| tmp.as_file().sync_all())
        .map_err(|e| format!("写入本地文件失败：{e}"))?;
    let (dest_path, final_name) = loop {
        let (path, name) = unique_file_path(&dir_path, &clean)?;
        match tmp.persist_noclobber(&path) {
            Ok(_) => break (path, name),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => tmp = e.file,
            Err(e) => return Err(format!("保存本地文件失败：{}", e.error)),
        }
    };

    let relative_path = if normalized_sub.is_empty() {
        final_name.clone()
    } else {
        format!("{normalized_sub}/{final_name}")
    };
    let fp = fingerprint_bytes(bytes);
    let clean_url = source_page_url
        .map(|s| s.trim().to_string())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"));
    let clean_title = source_title
        .map(|s| s.trim().chars().take(160).collect::<String>())
        .filter(|s| !s.is_empty());

    if clean_url.is_some() || clean_title.is_some() {
        let identity = observations::verified_identity(&dest_path, &fp);
        record_capture_source(&space.id, &relative_path, fp, identity, clean_url, clean_title);
    }

    Ok(SavedLocalAsset {
        space_id: space.id.clone(),
        space_name: space.name.clone(),
        relative_path,
        name: final_name,
        size: bytes.len(),
        content_type: guess_content_type(&dest_path).to_string(),
    })
}

pub fn create_subfolder(space: &LocalSpace, subpath: &str, folder_name: &str) -> Result<LocalFolderEntry, String> {
    let clean = sanitize_entry_name(folder_name)?;
    let rel = if subpath.is_empty() {
        clean.clone()
    } else {
        format!("{}/{}", normalize_rel_path(subpath)?, clean)
    };
    let (target, normalized) = resolve_safe_path(space, &rel)?;
    if target.exists() {
        return Err("同名文件夹已存在。".to_string());
    }
    fs::create_dir_all(&target).map_err(|e| format!("创建文件夹失败：{e}"))?;
    Ok(LocalFolderEntry {
        version: snapshot_version(&target, &fs::metadata(&target).map_err(|e| e.to_string())?).unwrap_or_default(),
        relative_path: normalized,
        name: clean,
    })
}

pub fn rename_entry(space: &LocalSpace, relative_path: &str, new_name: &str) -> Result<String, String> {
    let clean_name = sanitize_entry_name(new_name)?;
    let (old_path, old_rel) = resolve_safe_path(space, relative_path)?;
    if old_rel.is_empty() || !old_path.exists() {
        return Err("找不到要重命名的项目。".to_string());
    }
    let parent_rel = match old_rel.rsplit_once('/') {
        Some((p, _)) => p.to_string(),
        None => String::new(),
    };
    let new_rel = if parent_rel.is_empty() {
        clean_name
    } else {
        format!("{parent_rel}/{clean_name}")
    };
    let (new_path, normalized_new) = resolve_safe_path(space, &new_rel)?;
    if new_path.exists() {
        return Err("目标名称已存在。".to_string());
    }
    fs::rename(&old_path, &new_path).map_err(|e| format!("重命名失败：{e}"))?;

    // Update index entries & per-directory custom order cleanly.
    rewrite_index_path_prefix(&space.id, &old_rel, &normalized_new);

    Ok(normalized_new)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MovedLocalItem {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveLocalError {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveLocalResult {
    pub moved: Vec<MovedLocalItem>,
    pub errors: Vec<MoveLocalError>,
}

fn rewrite_index_path_prefix(space_id: &str, old_rel: &str, new_rel: &str) {
    #[cfg(not(test))]
    crate::thumbnails::remove_local(space_id, old_rel);
    if let Ok(_guard) = INDEX_LOCK.lock() {
        let Ok(mut index) = read_index_unlocked() else { return };
        let old_prefix = format!("{old_rel}/");
        let new_prefix = format!("{new_rel}/");
        let mut changed = false;
        for entry in &mut index.entries {
            if entry.space_id != space_id {
                continue;
            }
            if entry.relative_path == old_rel {
                entry.relative_path = new_rel.to_string();
                changed = true;
            } else if let Some(rest) = entry.relative_path.strip_prefix(&old_prefix) {
                entry.relative_path = format!("{new_prefix}{rest}");
                changed = true;
            }
        }

        // Keep per-directory custom order aligned when files or folders are renamed/moved locally.
        let (old_parent, old_name) = match old_rel.rsplit_once('/') {
            Some((p, n)) => (p, n),
            None => ("", old_rel),
        };
        let (new_parent, new_name) = match new_rel.rsplit_once('/') {
            Some((p, n)) => (p, n),
            None => ("", new_rel),
        };
        let old_dir_key = folder_order_key(space_id, old_parent);
        if let Some(order) = index.folder_orders.get_mut(&old_dir_key) {
            if old_parent == new_parent {
                for item in order.iter_mut() {
                    if item == old_name {
                        *item = new_name.to_string();
                        changed = true;
                    }
                }
            } else {
                let before = order.len();
                order.retain(|item| item != old_name);
                if order.len() != before {
                    changed = true;
                }
            }
        }
        // Rewrite saved order keys if a folder itself was renamed or moved.
        let old_sub_exact = folder_order_key(space_id, old_rel);
        let old_sub_prefix = format!("{old_sub_exact}/");
        let rekey_pairs: Vec<(String, String)> = index
            .folder_orders
            .keys()
            .filter_map(|k| {
                if k == &old_sub_exact {
                    Some((k.clone(), folder_order_key(space_id, new_rel)))
                } else {
                    k.strip_prefix(&old_sub_prefix)
                        .map(|rest| (k.clone(), folder_order_key(space_id, &format!("{new_rel}/{rest}"))))
                }
            })
            .collect();
        for (from_k, to_k) in rekey_pairs {
            if let Some(val) = index.folder_orders.remove(&from_k) {
                index.folder_orders.insert(to_k, val);
                changed = true;
            }
        }

        if changed {
            let _ = write_index_unlocked(&index);
        }
    }
}

/// Move one or more local files/folders to another directory within the same local space.
/// Strictly local filesystem only — never touches R2 cloud objects.
pub fn move_entries(
    space: &LocalSpace,
    relative_paths: &[String],
    target_subpath: &str,
) -> Result<MoveLocalResult, String> {
    let (target_dir, norm_target) = resolve_safe_path(space, target_subpath)?;
    if !target_dir.exists() {
        fs::create_dir_all(&target_dir).map_err(|e| format!("无法创建目标目录：{e}"))?;
        let _ = resolve_safe_path(space, &norm_target)?;
    }
    if !target_dir.is_dir() {
        return Err("目标不是有效文件夹。".to_string());
    }

    let mut moved = Vec::new();
    let mut errors = Vec::new();

    for raw_rel in relative_paths {
        let (old_path, old_rel) = match resolve_safe_path(space, raw_rel) {
            Ok(v) => v,
            Err(message) => {
                errors.push(MoveLocalError {
                    path: raw_rel.clone(),
                    message,
                });
                continue;
            }
        };
        if old_rel.is_empty() || !old_path.exists() {
            errors.push(MoveLocalError {
                path: raw_rel.clone(),
                message: "找不到要移动的项目。".to_string(),
            });
            continue;
        }
        let (parent_rel, base_name) = match old_rel.rsplit_once('/') {
            Some((p, n)) => (p, n),
            None => ("", old_rel.as_str()),
        };
        if parent_rel == norm_target {
            continue;
        }
        if old_path.is_dir()
            && (norm_target == old_rel || norm_target.starts_with(&format!("{old_rel}/")))
        {
            errors.push(MoveLocalError {
                path: old_rel,
                message: "不能将文件夹移动到自身或其子目录中。".to_string(),
            });
            continue;
        }
        let (dest_path, final_name) = match unique_file_path(&target_dir, base_name) {
            Ok(v) => v,
            Err(message) => {
                errors.push(MoveLocalError {
                    path: old_rel,
                    message,
                });
                continue;
            }
        };
        let next_rel = if norm_target.is_empty() {
            final_name
        } else {
            format!("{norm_target}/{final_name}")
        };
        if let Err(err) = fs::rename(&old_path, &dest_path) {
            errors.push(MoveLocalError {
                path: old_rel,
                message: format!("移动失败：{err}"),
            });
            continue;
        }
        rewrite_index_path_prefix(&space.id, &old_rel, &next_rel);
        moved.push(MovedLocalItem {
            from: old_rel,
            to: next_rel,
        });
    }

    Ok(MoveLocalResult { moved, errors })
}

fn unique_copy_path(dir: &Path, base_name: &str, is_dir: bool) -> Result<(PathBuf, String), String> {
    let clean = sanitize_entry_name(base_name)?;
    let (stem, ext) = if !is_dir {
        match clean.rfind('.') {
            Some(idx) if idx > 0 && idx + 1 < clean.len() => (&clean[..idx], &clean[idx..]),
            _ => (clean.as_str(), ""),
        }
    } else {
        (clean.as_str(), "")
    };
    for attempt in 1..=999 {
        let candidate_name = if attempt == 1 {
            format!("{stem} 副本{ext}")
        } else {
            format!("{stem} 副本 {attempt}{ext}")
        };
        let candidate = dir.join(&candidate_name);
        if !candidate.exists() {
            return Ok((candidate, candidate_name));
        }
    }
    Err("同名副本过多，无法创建。".to_string())
}

fn copy_dir_recursive(src: &Path, dst: &Path, remaining: &mut usize) -> Result<(), String> {
    if *remaining == 0 {
        return Err("文件夹内项目过多（上限 1000 项），请在 Finder 中复制。".to_string());
    }
    fs::create_dir_all(dst).map_err(|e| format!("创建副本目录失败：{e}"))?;
    let entries = fs::read_dir(src).map_err(|e| format!("读取源目录失败：{e}"))?;
    for entry in entries.flatten() {
        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') {
            continue;
        }
        if *remaining == 0 {
            return Err("文件夹内项目过多（上限 1000 项），请在 Finder 中复制。".to_string());
        }
        *remaining -= 1;
        let from = entry.path();
        let to = dst.join(name);
        let Ok(meta) = fs::symlink_metadata(&from) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            copy_dir_recursive(&from, &to, remaining)?;
        } else if meta.is_file() {
            fs::copy(&from, &to).map_err(|e| format!("复制文件失败：{e}"))?;
        }
    }
    Ok(())
}

/// Create a strictly local duplicate of a file or folder (does not clone cloud upload receipts).
pub fn duplicate_entry(space: &LocalSpace, relative_path: &str) -> Result<(String, String), String> {
    let (src_path, src_rel) = resolve_safe_path(space, relative_path)?;
    if src_rel.is_empty() || !src_path.exists() {
        return Err("找不到要创建副本的项目。".to_string());
    }
    let (parent_rel, base_name) = match src_rel.rsplit_once('/') {
        Some((p, n)) => (p, n),
        None => ("", src_rel.as_str()),
    };
    let (parent_dir, _) = resolve_safe_path(space, parent_rel)?;
    let is_dir = src_path.is_dir();
    let (dest_path, final_name) = unique_copy_path(&parent_dir, base_name, is_dir)?;
    if is_dir {
        let mut budget = 1000usize;
        copy_dir_recursive(&src_path, &dest_path, &mut budget)?;
    } else {
        fs::copy(&src_path, &dest_path).map_err(|e| format!("创建副本失败：{e}"))?;
    }
    let next_rel = if parent_rel.is_empty() {
        final_name.clone()
    } else {
        format!("{parent_rel}/{final_name}")
    };
    Ok((next_rel, final_name))
}

/// Recursively collect subfolder paths inside a local space (for move-destination pickers).
pub fn list_all_subfolders(space: &LocalSpace) -> Result<Vec<String>, String> {
    let (root_dir, _) = resolve_safe_path(space, "")?;
    if !root_dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    let mut stack: Vec<(PathBuf, String, usize)> = vec![(root_dir, String::new(), 0)];
    while let Some((dir, prefix, depth)) = stack.pop() {
        if depth >= 6 || out.len() >= 300 {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        let mut children = Vec::new();
        for entry in entries.flatten() {
            let Ok(name) = entry.file_name().into_string() else { continue };
            if name.starts_with('.') {
                continue;
            }
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() || !meta.is_dir() {
                continue;
            }
            let rel = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            children.push((path, rel));
        }
        children.sort_by(|a, b| a.1.to_lowercase().cmp(&b.1.to_lowercase()));
        for (path, rel) in children.into_iter().rev() {
            if out.len() >= 300 {
                break;
            }
            out.push(rel.clone());
            stack.push((path, rel, depth + 1));
        }
    }
    out.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()));
    Ok(out)
}

pub fn trash_entry_checked(space: &LocalSpace, relative_path: &str, expected: Option<&str>, version: &str) -> Result<(), String> {
    let (full, normalized) = resolve_safe_path(space, relative_path)?;
    if normalized.is_empty() {
        return Err("不能直接删除根目录，请使用取消关联。".to_string());
    }
    let meta = fs::symlink_metadata(&full).map_err(|_| "文件不存在，请刷新。")?;
    let identity = snapshot_identity(&full, &meta).ok_or("无法确认文件版本，已保留。")?;
    if let Some(fp) = expected {
        if fingerprint_file(&full).as_deref() != Some(fp) {
            return Err("文件已变更或无法校验，已跳过本地删除。".to_string());
        }
    }
    if !full.exists() { return Err("目标已不存在，请刷新后重试。".to_string()); }
    {
        let mut revisions = trash_revisions().lock().map_err(|_| "无法确认文件版本，已保留。")?;
        if revisions.snapshot(&identity) != version {
            return Err("文件已变更，已保留。".into());
        }
        desktop_native::trash_item(&full, &meta)?;
        revisions.consume(identity);
    }
    #[cfg(not(test))]
    crate::thumbnails::remove_local(&space.id, &normalized);
    remove_local_meta(&space.id, &normalized);
    Ok(())
}

fn record_capture_source(
    space_id: &str,
    relative_path: &str,
    fingerprint: String,
    verified_version: Option<String>,
    source_page_url: Option<String>,
    source_title: Option<String>,
) {
    let Ok(_guard) = INDEX_LOCK.lock() else {
        return;
    };
    let Ok(mut index) = read_index_unlocked() else { return };
    let now = sigv4::now_iso();
    if let Some(existing) = index
        .entries
        .iter_mut()
        .find(|e| e.space_id == space_id && e.relative_path == relative_path)
    {
        if !same_version(existing.fingerprint.as_deref(), &fingerprint) {
            existing.uploads.clear();
            existing.source_page_url = None;
            existing.source_title = None;
            existing.captured_at = None;
        }
        existing.fingerprint = Some(fingerprint);
        existing.verified_version = verified_version;
        if source_page_url.is_some() {
            existing.source_page_url = source_page_url;
        }
        if source_title.is_some() {
            existing.source_title = source_title;
        }
        if existing.captured_at.is_none() {
            existing.captured_at = Some(now);
        }
    } else {
        index.entries.push(LocalAssetMeta {
            space_id: space_id.to_string(),
            relative_path: relative_path.to_string(),
            fingerprint: Some(fingerprint),
            verified_version,
            source_page_url,
            source_title,
            captured_at: Some(now),
            uploads: Vec::new(),
        });
    }
    let _ = write_index_unlocked(&index);
}

#[cfg(test)]
pub fn record_upload_receipt(
    space_id: &str, relative_path: &str, fingerprint: Option<String>, receipt: UploadReceipt,
) -> Result<(), String> {
    record_verified_upload(space_id, relative_path, fingerprint, receipt, None)
}

fn record_verified_upload(
    space_id: &str,
    relative_path: &str,
    fingerprint: Option<String>,
    receipt: UploadReceipt,
    verified_version: Option<String>,
) -> Result<(), String> {
    let _guard = INDEX_LOCK.lock().map_err(|_| "本地索引不可用。")?;
    let mut index = read_index_unlocked()?;
    let existing = index
        .entries
        .iter_mut()
        .find(|e| e.space_id == space_id && e.relative_path == relative_path);
    if let Some(meta) = existing {
        if let Some(fp) = fingerprint {
            if !same_version(meta.fingerprint.as_deref(), &fp) {
                meta.uploads.clear();
                meta.source_page_url = None;
                meta.source_title = None;
                meta.captured_at = None;
            }
            meta.fingerprint = Some(fp);
            meta.verified_version = verified_version;
        }
        meta.uploads.retain(|u| {
            !(u.connection_id == receipt.connection_id
                && u.bucket == receipt.bucket
                && u.key == receipt.key)
        });
        meta.uploads.insert(0, receipt);
    } else {
        index.entries.push(LocalAssetMeta {
            space_id: space_id.to_string(),
            relative_path: relative_path.to_string(),
            fingerprint,
            verified_version,
            source_page_url: None,
            source_title: None,
            captured_at: None,
            uploads: vec![receipt],
        });
    }
    write_index_unlocked(&index)
}

pub fn remove_local_meta(space_id: &str, relative_path: &str) {
    let Ok(_guard) = INDEX_LOCK.lock() else {
        return;
    };
    let Ok(mut index) = read_index_unlocked() else { return };
    let prefix = format!("{relative_path}/");
    let before = index.entries.len();
    index.entries.retain(|e| {
        !(e.space_id == space_id
            && (e.relative_path == relative_path || e.relative_path.starts_with(&prefix)))
    });
    if index.entries.len() != before {
        let _ = write_index_unlocked(&index);
    }
}

fn rebuild_receipt_link(
    connection_id: &str,
    bucket: &str,
    key: &str,
) -> Option<(String, String, bool, bool)> {
    let filename = key.rsplit('/').next().unwrap_or(key);
    let content_type = guess_content_type(Path::new(filename));
    let cfg = vault::quick_upload_config();
    let link_format = cfg
        .get("linkFormat")
        .and_then(|v| v.as_str())
        .unwrap_or("markdown");

    if let Some(public_base) = vault::connection_public_base_url(connection_id, bucket) {
        let url = quick_upload::build_public_url(&public_base, key);
        let formatted = quick_upload::format_share_link(&url, filename, content_type, link_format);
        return Some((url, formatted, false, true));
    }

    let target = vault::target(Some(connection_id))?;
    let scheme = crate::sigv4::scheme_of(&target.endpoint);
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
    let url = crate::sigv4::presign(crate::sigv4::PresignRequest {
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
    });
    let formatted = quick_upload::format_share_link(&url, filename, content_type, link_format);
    Some((url, formatted, true, false))
}

pub fn receipt_snapshot(space: &LocalSpace, path: &str, conn: &str, bucket: &str, key: &str) -> Option<UploadReceipt> {
    let index = index_snapshot().ok()?;
    let entry = index.entries.iter().find(|e| e.space_id == space.id && e.relative_path == path)?;
    let mut matches = entry.uploads.iter().filter(|u| u.connection_id == conn && u.bucket == bucket && u.key == key);
    let first = matches.next()?;
    matches.next().is_none().then(|| first.clone())
}

// Remove only the receipt that was actually checked. A later upload to the same
// key or a second local source must never lose its own receipt.
pub fn forget_receipt(space_id: &str, path: &str, receipt: &UploadReceipt) -> Result<(), String> {
    let _guard = INDEX_LOCK.lock().map_err(|_| "本地索引不可用。")?;
    let mut index = read_index_unlocked()?;
    let entry = index.entries.iter_mut().find(|e| e.space_id == space_id && e.relative_path == path)
        .ok_or("关联已变化。")?;
    let position = entry.uploads.iter().position(|u| u == receipt).ok_or("关联已变化。")?;
    entry.uploads.remove(position);
    write_index_unlocked(&index)
}

/// Reverse lookup: given an R2 object (connectionId, bucket, key), find local source files
/// that were uploaded from a registered local space for inspection.
pub fn find_local_sources_for_remote(
    connection_id: &str,
    bucket: &str,
    keys: &[String],
) -> Vec<LocalReceiptMatch> {
    if keys.is_empty() {
        return Vec::new();
    }
    let spaces: HashMap<String, LocalSpace> = vault::list_local_spaces()
        .into_iter()
        .map(|s| (s.id.clone(), s))
        .collect();
    let Ok(index) = index_snapshot() else { return Vec::new() };
    let requested: std::collections::HashSet<_> = keys.iter().collect();
    let mut out = Vec::new();
    for entry in &index.entries {
        let keys: Vec<_> = entry.uploads.iter()
            .filter(|u| u.connection_id == connection_id && u.bucket == bucket && requested.contains(&u.key))
            .map(|u| u.key.clone()).collect();
        if keys.is_empty() { continue; }
        let Some(space) = spaces.get(&entry.space_id) else { continue };
        let Ok((path, _)) = resolve_safe_path(space, &entry.relative_path) else { continue };
        let Some(fingerprint) = fingerprint_file(&path) else { continue };
        if !same_version(entry.fingerprint.as_deref(), &fingerprint) { continue; }
        out.push(LocalReceiptMatch {
            space_id: space.id.clone(),
            space_name: space.name.clone(),
            relative_path: entry.relative_path.clone(),
            name: entry.relative_path.rsplit('/').next().unwrap_or_default().to_owned(),
            exists: true,
            keys,
            fingerprint,
        });
    }
    out
}

/// Header-only image dimension probe (no pixel decoding) so masonry waterfall
/// layouts can reserve exact natural aspect ratios with zero layout shift.
fn probe_image_dimensions(path: &Path, content_type: &str) -> Option<(u32, u32)> {
    if !content_type.starts_with("image/") || content_type.contains("svg") {
        return None;
    }
    #[cfg(test)]
    benchmark::PROBES.set(benchmark::PROBES.get()+1);
    let reader = ImageReader::open(path).ok()?.with_guessed_format().ok()?;
    let (w, h) = reader.into_dimensions().ok()?;
    if w > 0 && h > 0 {
        Some((w, h))
    } else {
        None
    }
}

pub fn render_local_thumbnail(
    space_id: &str,
    rel: &str,
    path: &Path,
    max_dim: u32,
) -> Result<crate::thumbnails::ThumbOutcome, String> {
    let max_dim = max_dim.clamp(64, 960);
    let meta = fs::symlink_metadata(path).map_err(|_| "文件不存在。".to_string())?;
    if !meta.is_file() {
        return Err("文件不存在。".to_string());
    }
    let version = entry_version(&meta);
    crate::thumbnails::local_thumbnail(space_id, rel, max_dim, &version, || {
        if meta.len() > crate::thumbnails::MAX_SOURCE_BYTES {
            return Err("原图超过 25 MB 缩略图上限。".to_string());
        }
        let reader = ImageReader::open(path)
            .and_then(|r| r.with_guessed_format())
            .map_err(|_| "不支持缩略图格式。".to_string())?;
        let img = crate::thumbnails::decode_thumbnail(reader)
            .ok_or_else(|| "图片格式不支持或超过 3200 万像素缩略图上限。".to_string())?;
        let thumb = if img.width() > max_dim || img.height() > max_dim {
            img.resize(max_dim, max_dim, FilterType::Triangle)
        } else {
            img
        };
        let mut encoded = Vec::new();
        thumb
            .write_to(&mut Cursor::new(&mut encoded), ImageFormat::WebP)
            .map_err(|_| "缩略图编码失败。".to_string())?;
        if !fs::symlink_metadata(path).is_ok_and(|current| entry_version(&current) == version) {
            return Err("文件已变化，请刷新后重试。".to_string());
        }
        Ok(encoded)
    })
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PromoteBody {
    pub space_id: String,
    pub relative_paths: Vec<String>,
    pub target: Option<quick_upload::QuickUploadTarget>,
    pub trash_local_after: bool,
    pub publish_webp: bool,
    pub expected_versions: HashMap<String, String>,
    pub reuse_existing_link: bool,
    pub reuse_paths: Vec<String>,
    pub receipt_key: Option<String>,
    pub expected_upload_ids: HashMap<String, String>,
    pub copy_clipboard: bool,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromoteResult {
    pub items: Vec<PromotedLocalItem>,
    pub errors: Vec<MoveLocalError>,
    pub warnings: Vec<MoveLocalError>,
    pub clipboard_text: String,
    pub copied: bool,
    #[serde(skip)]
    pub uploads: Vec<quick_upload::QuickUploadHistoryItem>,
}

async fn reuse_receipt(space: &LocalSpace, rel: &str, body: &PromoteBody) -> Result<PromotedLocalItem, String> {
    let (path, normalized) = resolve_safe_path(space, rel)?;
    let version = snapshot_version(&path, &fs::symlink_metadata(&path).map_err(|e| e.to_string())?)
        .ok_or("无法确认本地文件版本。")?;
    if body.expected_versions.get(rel).is_some_and(|expected| expected != &version) {
        return Err("文件已变更，请刷新后再复制。".into());
    }
    let fp = tokio::task::spawn_blocking(move || fingerprint_file(&path)).await
        .ok().flatten().ok_or("无法确认本地文件版本。")?;
    let index = index_snapshot()?;
    let entry = matching_meta(&index, &space.id, &normalized, &fp)
        .ok_or("本地文件已修改或记录失效，请刷新后重新选择上传。")?;
    let receipt = entry.uploads.iter().find(|receipt| {
        // Mixed selections reuse each existing destination. Only new items go to the chosen target.
        (!body.reuse_existing_link || body.target.as_ref().map_or(true, |target| {
            receipt.connection_id == target.connection_id && receipt.bucket == target.bucket
        })) && body.receipt_key.as_ref().map_or(true, |key| key == &receipt.key)
    }).ok_or("未找到匹配的上传记录，请刷新后重试。")?;
    // A cached badge is only a hint. A new link must refer to the exact
    // receipt selected by the user and a currently matching remote object.
    if body.expected_upload_ids.get(rel).is_some_and(|id| receipt.upload_id.as_ref() != Some(id)) {
        return Err("上传记录已变化，请刷新后再复制。".into());
    }
    let expected = receipt.upload_id.as_deref().filter(|id| !id.is_empty())
        .and(receipt.etag.as_deref()).and_then(crate::s3::strong_tag)
        .ok_or("旧记录缺少版本信息，请重新上传后复制链接。")?;
    let target = vault::target(Some(&receipt.connection_id)).ok_or("对应的 R2 连接已不存在。")?;
    let remote = crate::s3::checked_head(&target, &receipt.bucket, &receipt.key).await.map_err(|e| {
        if e.starts_with("S3 404") { "云端对象已不存在，请重新上传后复制链接。" }
        else if e == crate::usage::CHECK_PAUSED { "额度保护已暂停校验，请检查账号额度后重试。" }
        else { "无法确认云端版本，请检查连接后重试。" }
    })?;
    if remote["etag"].as_str().and_then(crate::s3::strong_tag) != Some(expected) {
        return Err("云端版本已变化，请检查对象后重新上传。".into());
    }
    let (current, _) = resolve_safe_path(space, rel)?;
    if fs::symlink_metadata(&current).ok().and_then(|m| snapshot_version(&current, &m)).as_ref() != Some(&version)
        || receipt_snapshot(space, &normalized, &receipt.connection_id, &receipt.bucket, &receipt.key).as_ref() != Some(receipt) {
        return Err("上传记录已变化，请刷新后再复制。".into());
    }
    let (url, formatted_link, is_presigned, is_public_host) =
        rebuild_receipt_link(&receipt.connection_id, &receipt.bucket, &receipt.key)
            .ok_or("无法生成链接，请检查原连接。")?;
    Ok(PromotedLocalItem {
        relative_path: normalized,
        connection_id: receipt.connection_id.clone(),
        bucket: receipt.bucket.clone(),
        key: receipt.key.clone(),
        url, formatted_link, is_presigned, is_public_host,
        trashed_local: false,
        reused_existing: true,
        etag: receipt.etag.clone(),
    })
}

fn read_upload(space: &LocalSpace, rel: &str) -> Result<(String, String, Vec<u8>, String), String> {
    let (path, normalized) = resolve_safe_path(space, rel)?;
    let file = File::open(&path).map_err(|e| format!("读取文件失败：{e}"))?;
    let meta = file.metadata().map_err(|e| format!("读取文件信息失败：{e}"))?;
    if !meta.is_file() { return Err("只能上传普通文件。".to_string()); }
    if meta.len() > MAX_LOCAL_UPLOAD_BYTES as u64 { return Err("文件超过 50 MiB 上限。".to_string()); }
    // Avoid reserving the full 50 MiB limit up front. The upload API still
    // needs one file's bytes, but growing from a small bounded buffer keeps
    // ordinary files from causing a large transient allocation.
    let capacity = meta.len().min(1024 * 1024) as usize;
    let mut bytes = Vec::with_capacity(capacity);
    file.take(MAX_LOCAL_UPLOAD_BYTES as u64 + 1).read_to_end(&mut bytes)
        .map_err(|e| format!("读取文件失败：{e}"))?;
    if bytes.len() as u64 != meta.len() {
        return Err("文件正在修改，请稍后重试。".to_string());
    }
    let filename = normalized.rsplit('/').next().unwrap_or_default().to_owned();
    let fp = fingerprint_bytes(&bytes);
    Ok((normalized, filename, bytes, fp))
}

// Only a verified, newly uploaded original is eligible for cleanup. Keep
// receipt persistence ahead of the final version check and native Trash call.
fn finish_upload(
    space: &LocalSpace,
    path: &str,
    version: &str,
    fp: &str,
    receipt: UploadReceipt,
    archive_verified: Option<bool>,
    trash: impl FnOnce(&LocalSpace, &str, Option<&str>, &str) -> Result<(), String>,
) -> Result<bool, String> {
    let (current, _) = resolve_safe_path(space, path)?;
    if fs::symlink_metadata(&current).ok().and_then(|m| snapshot_version(&current, &m)).as_deref() != Some(version)
        || fingerprint_file(&current).as_deref() != Some(fp)
    {
        return Err("上传期间本地文件已变更，未移除文件或关联旧版本。".into());
    }
    let has_version = receipt.etag.as_deref().and_then(crate::s3::strong_tag).is_some();
    record_verified_upload(&space.id, path, Some(fp.to_owned()), receipt,
        observations::identity(version).map(str::to_owned))?;
    match archive_verified {
        None => Ok(false),
        Some(true) if has_version => {
            trash(space, path, Some(fp), version)?;
            Ok(true)
        }
        _ => Err("无法确认云端版本，已保留本地原图。".into()),
    }
}

async fn promote_one(space: &LocalSpace, rel: &str, body: &PromoteBody, result: &mut PromoteResult)
    -> Result<PromotedLocalItem, String> {
    if body.reuse_existing_link || body.reuse_paths.iter().any(|p| p == rel) {
        return reuse_receipt(space, rel, body).await;
    }
    let target = body.target.clone().ok_or("请选择目标连接与存储桶。")?;
    let (initial, _) = resolve_safe_path(space, rel)?;
    let meta = fs::symlink_metadata(&initial).map_err(|e| e.to_string())?;
    let version = snapshot_version(&initial, &meta).ok_or("无法确认文件版本，已保留。")?;
    if (body.trash_local_after && !body.expected_versions.contains_key(rel))
        || body.expected_versions.get(rel).is_some_and(|v| v != &version)
    {
        return Err("文件已变更，已保留。".into());
    }
    let source = space.clone();
    let relative = rel.to_owned();
    let (normalized, filename, bytes, fp) = tokio::task::spawn_blocking(move || read_upload(&source, &relative))
        .await.map_err(|_| "读取文件失败。")??;
    if fs::symlink_metadata(&initial).ok().and_then(|m| snapshot_version(&initial, &m)).as_ref() != Some(&version) {
        return Err("文件已变更，已保留。".into());
    }
    let item = quick_upload::upload_from_local_space(filename, bytes, target, body.publish_webp).await?;
    result.uploads.push(item.clone());
    let receipt = UploadReceipt {
        processed: body.publish_webp,
        upload_id: Some(uuid::Uuid::new_v4().to_string()),
        connection_id: item.connection_id.clone(), bucket: item.bucket.clone(), key: item.key.clone(),
        url: item.url.clone(), formatted_link: item.formatted_link.clone(), is_presigned: item.is_presigned,
        is_public_host: !item.is_presigned, uploaded_at: item.uploaded_at.clone(), etag: item.etag.clone(),
    };
    // A successful PUT may have been superseded before local cleanup.
    let archive_verified = if body.trash_local_after {
        match (vault::target(Some(&item.connection_id)), item.etag.as_deref()) {
            (Some(target), Some(tag)) => crate::s3::checked_head(&target, &item.bucket, &item.key)
                .await.ok().is_some_and(|meta| {
                    crate::s3::strong_tag(tag).is_some_and(|expected| {
                        meta["etag"].as_str().and_then(crate::s3::strong_tag) == Some(expected)
                    })
                }),
            _ => false,
        }
    } else { false };
    let source = space.clone();
    let saved_path = normalized.clone();
    let archive_check = body.trash_local_after.then_some(archive_verified);
    let trashed_local = tokio::task::spawn_blocking(move || finish_upload(
        &source, &saved_path, &version, &fp, receipt, archive_check, trash_entry_checked,
    )).await.unwrap_or_else(|_| Err("保存回执失败，请检查本地文件。".into())).unwrap_or_else(|message| {
        result.warnings.push(MoveLocalError { path: normalized.clone(), message });
        false
    });
    Ok(PromotedLocalItem {
        relative_path: normalized, connection_id: item.connection_id, bucket: item.bucket, key: item.key,
        url: item.url, formatted_link: item.formatted_link, is_presigned: item.is_presigned,
        is_public_host: !item.is_presigned, trashed_local, reused_existing: false, etag: item.etag,
    })
}

fn preflight_promotion(space: &LocalSpace, body: &PromoteBody) -> Result<(), String> {
    if body.relative_paths.is_empty() || body.relative_paths.len() > 20 {
        return Err("单次请选择 1 到 20 个本地文件。".to_string());
    }
    if body.publish_webp && (body.trash_local_after || body.reuse_existing_link || !body.reuse_paths.is_empty()) {
        return Err("发布处理版必须保留本地原件，不能复用旧链接。".into());
    }
    if body.trash_local_after && (body.reuse_existing_link || !body.reuse_paths.is_empty()) {
        return Err("归档必须上传原始文件，不能复用已有链接。".to_string());
    }
    // Validate the whole local selection before the first network write.
    // Each item is checked again right before reading and before cleanup.
    for rel in &body.relative_paths {
        if body.reuse_existing_link || body.reuse_paths.contains(rel) { continue; }
        let (path, _) = resolve_safe_path(space, rel)?;
        let meta = fs::symlink_metadata(&path).map_err(|_| format!("{rel}：文件已变更，已保留。"))?;
        if !meta.is_file() { return Err("只能上传普通文件。".into()); }
        if meta.len() > MAX_LOCAL_UPLOAD_BYTES as u64 {
            return Err(format!("{rel}：文件超过 50 MiB 上限。"));
        }
        if let Some(expected) = body.expected_versions.get(rel) {
            if snapshot_version(&path, &meta).as_ref() != Some(expected) {
                return Err(format!("{rel}：文件已变更，已保留。"));
            }
        } else if body.trash_local_after {
            return Err("归档前请刷新目录并重新选择原件。".into());
        }
        if body.publish_webp {
            let invalid = || format!("{rel}：处理版仅支持可解码的 PNG 和 JPEG 图片。");
            let reader = image::ImageReader::open(&path).and_then(|reader| reader.with_guessed_format())
                .map_err(|_| invalid())?;
            if !matches!(reader.format(), Some(image::ImageFormat::Jpeg | image::ImageFormat::Png)) {
                return Err(invalid());
            }
            let (width, height) = reader.into_dimensions().map_err(|_| invalid())?;
            if !quick_upload::image_dimensions_supported(width, height) {
                return Err(format!("{rel}：图片尺寸无效或超过 3200 万像素。"));
            }
        }
    }
    Ok(())
}

pub async fn promote_local_files(space: &LocalSpace, body: PromoteBody) -> Result<PromoteResult, String> {
    let source = space.clone();
    let body = tokio::task::spawn_blocking(move || preflight_promotion(&source, &body).map(|_| body))
        .await.map_err(|_| "读取文件失败。")??;
    let mut result = PromoteResult::default();
    let mut seen = std::collections::HashSet::new();
    for rel in &body.relative_paths {
        if !seen.insert(rel) { continue; }
        match promote_one(space, rel, &body, &mut result).await {
            Ok(item) => result.items.push(item),
            Err(message) => result.errors.push(MoveLocalError { path: rel.clone(), message }),
        }
    }
    if body.copy_clipboard {
        result.clipboard_text = result.items.iter()
            .map(|item| item.formatted_link.as_str()).collect::<Vec<_>>().join("\n");
        if !result.clipboard_text.is_empty() {
            result.copied = desktop_native::write_clipboard_text(&result.clipboard_text).is_ok();
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restored_identity_requires_fresh_confirmation_without_invalidating_other_files() {
        let mut revisions = TrashRevisions {
            initial: uuid::Uuid::new_v4(),
            removed: HashMap::new(),
        };
        let old = revisions.snapshot("restored");
        let other = revisions.snapshot("other");
        revisions.consume("restored".into());
        assert_ne!(revisions.snapshot("restored"), old);
        assert_eq!(revisions.snapshot("other"), other);
    }

    #[test]
    fn upgrade_backup_survives_multiple_updates_and_restores_old_order() {
        let path = index_path();
        let old = br#"{"version":1,"entries":[],"folderOrders":{"s::":["image.png"]}}"#;
        fs::write(&path,old).unwrap();
        let mut index=read_index_unlocked().unwrap();
        index.folder_orders.clear();
        write_index_unlocked(&index).unwrap();
        write_index_unlocked(&index).unwrap();
        let backup=path.with_file_name("local-index.pre-0.1.1.json");
        assert_eq!(fs::read(&backup).unwrap(),old);
        fs::copy(backup,&path).unwrap();
        assert_eq!(read_index_unlocked().unwrap().folder_orders["s::"],["image.png"]);
    }

    #[test]
    fn normalize_rel_path_blocks_traversal_and_nul() {
        assert_eq!(normalize_rel_path("/ui/refs/").unwrap(), "ui/refs");
        assert_eq!(normalize_rel_path("  /ui / refs/ ").unwrap(), "  /ui / refs/ ");
        #[cfg(windows)]
        assert_eq!(normalize_rel_path("a\\b\\c.png").unwrap(), "a/b/c.png");
        #[cfg(unix)]
        assert_eq!(normalize_rel_path(r"a\b.png").unwrap(), r"a\b.png");
        assert!(normalize_rel_path("../secret.txt").is_err());
        assert!(normalize_rel_path("a/../b").is_err());
        assert!(normalize_rel_path("bad\0name").is_err());
    }

    #[test]
    fn future_index_is_read_only_and_local_files_remain_browsable() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let space = LocalSpace {
            id: "future-index".into(),
            name: "Example".into(),
            root_path: root.to_string_lossy().into_owned(),
            created_at: String::new(),
        };
        fs::write(root.join("note.txt"), b"still here").unwrap();
        let bytes = br#"{"version":2,"entries":[],"unknownField":true}"#;
        fs::write(index_path(), bytes).unwrap();
        let listing = list_directory(&space, "").unwrap();
        assert_eq!(listing.files.len(), 1);
        assert_eq!(listing.files[0].name, "note.txt");
        assert!(save_folder_order(&space, "", vec!["note.txt".into()]).is_err());
        assert_eq!(fs::read(index_path()).unwrap(), bytes);
        fs::write(index_path(), br#"{"entries":[]}"#).unwrap();
        assert!(save_folder_order(&space, "", vec!["note.txt".into()]).is_ok());
    }

    #[test]
    fn corrupt_index_file_does_not_hide_real_local_files() {
        let tmp = std::env::temp_dir().join(format!("linkr2-ls-corrupt-{}", uuid::Uuid::new_v4()));
        let root = tmp.join("space");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("keep.txt"), b"still here").unwrap();
        fs::write(index_path(), b"{not-json").unwrap();
        let space = LocalSpace {
            id: format!("s-corrupt-{}", uuid::Uuid::new_v4()),
            name: "Corrupt".to_string(),
            root_path: root.to_string_lossy().to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
        };
        let listing = list_directory(&space, "").unwrap();
        assert!(listing.files.iter().any(|file| file.name == "keep.txt"));
        let _ = fs::remove_file(index_path());
        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn resolve_safe_path_blocks_symlink_escape() {
        let tmp = std::env::temp_dir().join(format!("linkr2-ls-test-{}", uuid::Uuid::new_v4()));
        let root = tmp.join("space");
        let outside = tmp.join("outside.txt");
        fs::create_dir_all(&root).unwrap();
        fs::write(&outside, b"secret").unwrap();

        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, root.join("escape.txt")).unwrap();

        let space = LocalSpace {
            id: "s1".to_string(),
            name: "Space".to_string(),
            root_path: root.to_string_lossy().to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
        };

        assert!(resolve_safe_path(&space, "sub/new.png").is_ok());
        #[cfg(unix)]
        assert!(resolve_safe_path(&space, "escape.txt").is_err());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn fingerprint_is_stable_and_distinct() {
        let a = fingerprint_bytes(b"hello world");
        let b = fingerprint_bytes(b"hello world");
        let c = fingerprint_bytes(b"hello world!");
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert!(a.starts_with("11:"));
    }

    #[test]
    fn move_duplicate_and_list_all_subfolders_work_strictly_locally() {
        let tmp = std::env::temp_dir().join(format!("linkr2-ls-ops-{}", uuid::Uuid::new_v4()));
        let root = tmp.join("space");
        fs::create_dir_all(root.join("sub/nested")).unwrap();
        fs::write(root.join("hero.png"), b"img-bytes").unwrap();

        let space = LocalSpace {
            id: format!("s-ops-{}", uuid::Uuid::new_v4()),
            name: "Ops".to_string(),
            root_path: root.to_string_lossy().to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
        };

        let folders = list_all_subfolders(&space).unwrap();
        assert_eq!(folders, vec!["sub".to_string(), "sub/nested".to_string()]);

        // Duplicate creates sibling copy with suffix
        let (dup_rel, dup_name) = duplicate_entry(&space, "hero.png").unwrap();
        assert_eq!(dup_name, "hero 副本.png");
        assert_eq!(dup_rel, "hero 副本.png");
        assert!(root.join("hero 副本.png").is_file());

        // Move files into subfolder
        let res = move_entries(&space, &["hero.png".to_string()], "sub").unwrap();
        assert_eq!(res.errors.len(), 0);
        assert_eq!(res.moved.len(), 1);
        assert_eq!(res.moved[0].to, "sub/hero.png");
        assert!(!root.join("hero.png").exists());
        assert!(root.join("sub/hero.png").is_file());

        // Prevent moving folder into itself/child
        let bad = move_entries(&space, &["sub".to_string()], "sub/nested").unwrap();
        assert_eq!(bad.moved.len(), 0);
        assert_eq!(bad.errors.len(), 1);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn list_directory_probes_image_dimensions_without_breaking_non_images() {
        let tmp = std::env::temp_dir().join(format!("linkr2-ls-dims-{}", uuid::Uuid::new_v4()));
        let root = tmp.join("space");
        fs::create_dir_all(&root).unwrap();

        let img = image::RgbaImage::new(320, 480);
        img.save(root.join("portrait.png")).unwrap();
        fs::write(root.join("note.txt"), b"plain text").unwrap();

        let space = LocalSpace {
            id: format!("s-dims-{}", uuid::Uuid::new_v4()),
            name: "Dims".to_string(),
            root_path: root.to_string_lossy().to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
        };

        let listing = list_directory(&space, "").unwrap();
        let portrait = listing.files.iter().find(|f| f.name == "portrait.png").unwrap();
        assert_eq!(portrait.width, Some(320));
        assert_eq!(portrait.height, Some(480));

        let note = listing.files.iter().find(|f| f.name == "note.txt").unwrap();
        assert_eq!(note.width, None);
        assert_eq!(note.height, None);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn save_folder_order_persists_and_follows_local_rename() {
        let tmp = std::env::temp_dir().join(format!("linkr2-ls-order-{}", uuid::Uuid::new_v4()));
        let root = tmp.join("space");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("a.png"), b"a").unwrap();
        fs::write(root.join("b.png"), b"b").unwrap();
        fs::write(root.join("c.png"), b"c").unwrap();

        let space = LocalSpace {
            id: format!("s-order-{}", uuid::Uuid::new_v4()),
            name: "Order".to_string(),
            root_path: root.to_string_lossy().to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
        };

        let saved = save_folder_order(
            &space,
            "",
            vec!["c.png".to_string(), "a.png".to_string(), "b.png".to_string()],
        )
        .unwrap();
        assert_eq!(saved, vec!["c.png", "a.png", "b.png"]);

        let listing = list_directory(&space, "").unwrap();
        assert_eq!(listing.manual_order, vec!["c.png", "a.png", "b.png"]);

        // Renaming a.png -> alpha.png preserves its exact slot in manual_order.
        rename_entry(&space, "a.png", "alpha.png").unwrap();
        let after_rename = list_directory(&space, "").unwrap();
        assert_eq!(after_rename.manual_order, vec!["c.png", "alpha.png", "b.png"]);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn archive_retains_original_on_unverified_upload_index_or_trash_failure() {
        let dir = tempfile::tempdir().unwrap();
        let space = LocalSpace { id: "archive".into(), name: "Archive".into(),
            root_path: dir.path().to_string_lossy().into_owned(), created_at: String::new() };
        let file = dir.path().join("a.jpg");
        fs::write(&file, b"first").unwrap();
        let version = snapshot_version(&file, &fs::metadata(&file).unwrap()).unwrap();
        let fp = fingerprint_file(&file).unwrap();
        let mut receipt = UploadReceipt {
            processed: false,
            connection_id: "test".into(), bucket: "bucket".into(), key: "a".into(),
            url: String::new(), formatted_link: String::new(), is_presigned: false,
            is_public_host: false, uploaded_at: String::new(), etag: None, upload_id: Some("id".into()),
        };
        let archive = |receipt, confirmed| finish_upload(
            &space, "a.jpg", &version, &fp, receipt, Some(confirmed), trash_entry_checked);
        assert!(archive(receipt.clone(), true).is_err());
        receipt.etag = Some("v1".into());
        assert!(archive(receipt.clone(), false).is_err());
        let failure = finish_upload(&space, "a.jpg", &version, &fp, receipt.clone(), Some(true),
            |_, _, _, _| Err("trash_failed".into()));
        assert_eq!(failure, Err("trash_failed".into()));
        assert_eq!(fs::read(&file).unwrap(), b"first");
        assert_eq!(receipt_snapshot(&space, "a.jpg", "test", "bucket", "a"), Some(receipt.clone()));
        fs::write(index_path(), b"{bad index").unwrap();
        assert!(archive(receipt.clone(), true).unwrap_err().contains("索引"));
        assert_eq!(fs::read(&file).unwrap(), b"first");
        fs::write(&file, b"newer").unwrap();
        assert!(archive(receipt, true).unwrap_err().contains("变更"));
        assert_eq!(fs::read(&file).unwrap(), b"newer");
        assert_eq!(fs::read(index_path()).unwrap(), b"{bad index");
    }

    #[test]
    fn observing_a_different_key_cannot_move_a_receipt() {
        let space_id = format!("s-reloc-{}", uuid::Uuid::new_v4());
        let conn_id = format!("c-reloc-{}", uuid::Uuid::new_v4());
        record_upload_receipt(
            &space_id,
            "hero.png",
            None,
            UploadReceipt {
                processed: false,
                connection_id: conn_id.clone(),
                bucket: "bucket-a".to_string(),
                key: "old/hero.png".to_string(),
                url: "https://old.example/old/hero.png".to_string(),
                formatted_link: "![hero.png](https://old.example/old/hero.png)".to_string(),
                is_presigned: false,
                is_public_host: true,
                uploaded_at: "2026-12-22T00:00:00Z".to_string(),
                etag: Some("abc123".to_string()),
                upload_id: None,
            },
        ).unwrap();

        let space = LocalSpace { id: space_id.clone(), root_path: String::new(),
            name: String::new(), created_at: String::new() };
        assert!(receipt_snapshot(&space, "hero.png", &conn_id, "bucket-b", "old/hero.png").is_none());
        assert!(receipt_snapshot(&space, "hero.png", &conn_id, "bucket-a", "archive/hero.png").is_none());
        let saved = receipt_snapshot(&space, "hero.png", &conn_id, "bucket-a", "old/hero.png").unwrap();
        assert_eq!(saved.etag.as_deref(), Some("abc123"));

        remove_local_meta(&space_id, "hero.png");
    }
}
