//! Encrypted, bounded thumbnail cache for local and cloud previews.
//!
//! Each cached thumbnail is sealed with AES-256-GCM under the unlocked vault key
//! so sensitive R2 previews never sit on disk in plaintext. Version changes,
//! deletions, moves, expired entries, orphan `.tmp`/`.thumb` files, and LRU
//! budgets are handled without scanning the directory on every write.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use axum::http::StatusCode;
use image::codecs::jpeg::JpegEncoder;
use image::{ImageDecoder, ImageFormat, ImageReader};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use tokio::sync::{watch, Semaphore};

use crate::{s3, sigv4, vault};

const INDEX_VERSION: u32 = 1;
const THUMB_MAX_DIM: u32 = 256;
pub const MAX_SOURCE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_SVG_BYTES: usize = 512 * 1024;
const MAX_ENTRIES: usize = 1000;
const MAX_TOTAL_BYTES: u64 = 50 * 1024 * 1024;
const MAX_AGE_SECS: u64 = 14 * 24 * 3600;
const MAX_CONCURRENT_FETCHES: usize = 6;
const ACCESS_TOUCH_INTERVAL_SECS: u64 = 300;
const SWEEP_INTERVAL_SECS: u64 = 15 * 60;
const NONCE_BYTES: usize = 12;
const LOCAL_SPACE: &str = "local-space";

#[derive(Debug, Clone, Copy)]
pub struct CacheLimits {
    pub max_entries: usize,
    pub max_total_bytes: u64,
    pub max_age_secs: u64,
}

impl Default for CacheLimits {
    fn default() -> Self {
        Self {
            max_entries: MAX_ENTRIES,
            max_total_bytes: MAX_TOTAL_BYTES,
            max_age_secs: MAX_AGE_SECS,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheEntry {
    id: String,
    connection_id: String,
    bucket: String,
    key: String,
    version: String,
    content_type: String,
    bytes: u64,
    created_at: u64,
    last_access: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CacheIndex {
    version: u32,
    entries: HashMap<String, CacheEntry>,
    #[serde(skip)]
    last_sweep: Option<u64>,
}

impl Default for CacheIndex {
    fn default() -> Self {
        Self {
            version: INDEX_VERSION,
            entries: HashMap::new(),
            last_sweep: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub count: usize,
    pub bytes: u64,
    pub max_bytes: u64,
    pub max_entries: usize,
    pub max_age_days: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearResult {
    pub removed_count: usize,
    pub freed_bytes: u64,
}

#[derive(Debug)]
pub struct ThumbFetchError {
    pub status: StatusCode,
    pub message: String,
}

pub struct ThumbOutcome {
    pub bytes: Vec<u8>,
    pub content_type: String,
    pub hit: bool,
}

pub fn cache_dir() -> PathBuf {
    if let Ok(value) = std::env::var("THUMB_CACHE_DIR") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            // The configured parent may already contain unrelated files,
            // including an index.json. Keep LinkR2's files in their own folder.
            return PathBuf::from(trimmed).join("linkr2-thumbnails");
        }
    }

    let vault = vault::vault_path();
    let vault_str = vault.to_string_lossy();
    if vault_str.contains("Library/Application Support") {
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home).join("Library/Caches/LinkR2/thumbnails");
        }
    }

    vault
        .parent()
        .map(|parent| parent.join("thumbnails"))
        .unwrap_or_else(|| PathBuf::from(".data/thumbnails"))
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn entry_map_key(connection_id: &str, bucket: &str, key: &str) -> String {
    format!("{connection_id}\0{bucket}\0{key}")
}

fn entry_id(connection_id: &str, bucket: &str, key: &str, version: &str) -> String {
    sigv4::sha256_hex(format!("{connection_id}\0{bucket}\0{key}\0{version}").as_bytes())
}

fn thumb_aad(connection_id: &str, bucket: &str, key: &str, version: &str) -> String {
    format!("thumb:{connection_id}:{bucket}:{key}:{version}")
}

fn seal_bytes(key_bytes: &[u8; 32], aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let cipher = Aes256Gcm::new_from_slice(key_bytes).map_err(|_| "密钥无效。".to_string())?;
    let mut nonce = [0u8; NONCE_BYTES];
    rand::thread_rng().fill_bytes(&mut nonce);
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| "缩略图加密失败。".to_string())?;
    let mut out = Vec::with_capacity(NONCE_BYTES + ciphertext.len());
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

fn open_bytes(key_bytes: &[u8; 32], aad: &[u8], blob: &[u8]) -> Option<Vec<u8>> {
    if blob.len() <= NONCE_BYTES + 16 {
        return None;
    }
    let (nonce, ciphertext) = blob.split_at(NONCE_BYTES);
    let cipher = Aes256Gcm::new_from_slice(key_bytes).ok()?;
    cipher
        .decrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: ciphertext,
                aad,
            },
        )
        .ok()
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    crate::private_fs::write_cache(path, bytes).map_err(|cause| cause.to_string())
}

fn is_blob_name(name: &str) -> bool {
    name.strip_suffix(".thumb").is_some_and(|id| {
        id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    })
}

fn is_legacy_temp(name: &str) -> bool {
    // Before NamedTempFile, the only names were <blob>.<pid>.tmp and index.json.<pid>.tmp.
    let Some((stem, pid)) = name.strip_suffix(".tmp").and_then(|s| s.rsplit_once('.')) else {
        return false;
    };
    (is_blob_name(stem) || stem == "index.json")
        && pid.bytes().all(|b| b.is_ascii_digit())
        && pid.parse::<u32>().is_ok_and(|n| n > 0)
}

fn regular_file(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|meta| meta.is_file())
}

pub struct Store {
    dir: PathBuf,
    limits: CacheLimits,
    index: Mutex<Option<CacheIndex>>,
}

impl Store {
    pub fn new(dir: PathBuf, limits: CacheLimits) -> Self {
        Self {
            dir,
            limits,
            index: Mutex::new(None),
        }
    }

    fn index_path(&self) -> PathBuf {
        self.dir.join("index.json")
    }

    fn blob_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.thumb"))
    }

    fn cache_dir_exists(&self) -> bool {
        self.dir.symlink_metadata().is_ok_and(|m| m.is_dir())
    }

    fn load_from_disk(&self) -> CacheIndex {
        let path = self.index_path();
        if !self.cache_dir_exists() || !regular_file(&path) {
            return CacheIndex::default();
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            return CacheIndex::default();
        };
        match serde_json::from_str::<CacheIndex>(&raw) {
            Ok(mut index) if index.version == INDEX_VERSION => {
                // Never use a path supplied by the on-disk index without
                // checking it against the identity we would have generated.
                index.entries.retain(|map_key, entry| {
                    *map_key == entry_map_key(&entry.connection_id, &entry.bucket, &entry.key)
                        && entry.id == entry_id(&entry.connection_id, &entry.bucket, &entry.key, &entry.version)
                        && entry.bytes <= self.limits.max_total_bytes
                        && matches!(entry.content_type.as_str(), "image/jpeg" | "image/png" | "image/webp" | "image/svg+xml")
                });
                index
            }
            _ => CacheIndex::default(),
        }
    }

    fn ensure_loaded<'a>(&self, guard: &'a mut Option<CacheIndex>) -> &'a mut CacheIndex {
        if guard.is_none() {
            *guard = Some(self.load_from_disk());
        }
        guard.as_mut().expect("index loaded")
    }

    fn persist(&self, index: &CacheIndex) {
        if !self.cache_dir_exists() {
            return;
        }
        if index.entries.is_empty() {
            if regular_file(&self.index_path()) {
                let _ = fs::remove_file(self.index_path());
            }
            let _ = fs::remove_dir(&self.dir);
            return;
        }
        if let Ok(body) = serde_json::to_vec(index) {
            let _ = write_atomic(&self.index_path(), &body);
        }
    }

    fn unlink_blob(&self, id: &str) {
        let path = self.blob_path(id);
        if self.cache_dir_exists() && regular_file(&path) {
            let _ = fs::remove_file(path);
        }
    }

    /// Remove only regular files with names produced by LinkR2. Unknown
    /// files, directories and symbolic links are not cache entries.
    fn remove_orphans(&self, live: &HashSet<&str>) -> ClearResult {
        let mut result = ClearResult { removed_count: 0, freed_bytes: 0 };
        if !self.cache_dir_exists() {
            return result;
        }
        let Ok(files) = fs::read_dir(&self.dir) else { return result };
        for item in files.flatten() {
            let name = item.file_name();
            let Some(name) = name.to_str() else { continue };
            let blob = is_blob_name(name);
            if blob {
                if live.contains(name.trim_end_matches(".thumb")) {
                    continue;
                }
            } else if !is_legacy_temp(name) {
                continue;
            }
            let Ok(meta) = item.path().symlink_metadata() else { continue };
            if meta.is_file() && fs::remove_file(item.path()).is_ok() && blob {
                result.removed_count += 1;
                result.freed_bytes = result.freed_bytes.saturating_add(meta.len());
            }
        }
        result
    }

    /// Full reconciliation on unlock, explicit stats and periodic maintenance.
    fn sweep_locked(&self, index: &mut CacheIndex, now: u64) -> bool {
        index.last_sweep = Some(now);
        let count = index.entries.len();
        let exists = self.cache_dir_exists();
        index.entries.retain(|_, entry| {
            exists && now.saturating_sub(entry.last_access) <= self.limits.max_age_secs
                && regular_file(&self.blob_path(&entry.id))
        });
        self.enforce_limits_locked(index);
        let live = index.entries.values().map(|entry| entry.id.as_str()).collect();
        self.remove_orphans(&live);
        count != index.entries.len()
    }

    fn enforce_limits_locked(&self, index: &mut CacheIndex) {
        let mut total_bytes = index.entries.values().fold(0u64, |sum, entry| sum.saturating_add(entry.bytes));
        if index.entries.len() > self.limits.max_entries || total_bytes > self.limits.max_total_bytes
        {
            let mut ordered: Vec<(String, u64, String, u64)> = index
                .entries
                .iter()
                .map(|(k, v)| (k.clone(), v.last_access, v.id.clone(), v.bytes))
                .collect();
            ordered.sort_by_key(|item| item.1);

            for (map_key, _, id, size) in ordered {
                if index.entries.len() <= self.limits.max_entries
                    && total_bytes <= self.limits.max_total_bytes
                {
                    break;
                }
                if index.entries.remove(&map_key).is_some() {
                    total_bytes = total_bytes.saturating_sub(size);
                    self.unlink_blob(&id);
                }
            }
        }
    }

    pub fn get(
        &self,
        key_bytes: &[u8; 32],
        connection_id: &str,
        bucket: &str,
        key: &str,
        version: &str,
    ) -> Option<(Vec<u8>, String)> {
        self.get_at(key_bytes, connection_id, bucket, key, version, now_secs())
    }

    fn get_at(
        &self,
        key_bytes: &[u8; 32],
        connection_id: &str,
        bucket: &str,
        key: &str,
        version: &str,
        now: u64,
    ) -> Option<(Vec<u8>, String)> {
        let map_key = entry_map_key(connection_id, bucket, key);
        let mut guard = self.index.lock().ok()?;
        let index = self.ensure_loaded(&mut guard);

        let entry = index.entries.get(&map_key)?.clone();
        let expired = now.saturating_sub(entry.last_access) > self.limits.max_age_secs;
        if entry.version != version || expired {
            index.entries.remove(&map_key);
            self.unlink_blob(&entry.id);
            self.persist(index);
            return None;
        }

        let blob_path = self.blob_path(&entry.id);
        if !self.cache_dir_exists() || !regular_file(&blob_path) {
            index.entries.remove(&map_key);
            self.persist(index);
            return None;
        }
        let Ok(encrypted) = fs::read(&blob_path) else {
            index.entries.remove(&map_key);
            self.unlink_blob(&entry.id);
            self.persist(index);
            return None;
        };

        let aad = thumb_aad(connection_id, bucket, key, version);
        let Some(plaintext) = open_bytes(key_bytes, aad.as_bytes(), &encrypted) else {
            // Vault key changed or file corrupted: evict cleanly.
            index.entries.remove(&map_key);
            self.unlink_blob(&entry.id);
            self.persist(index);
            return None;
        };

        if let Some(live) = index.entries.get_mut(&map_key) {
            if now.saturating_sub(live.last_access) > ACCESS_TOUCH_INTERVAL_SECS {
                live.last_access = now;
                self.persist(index);
            }
        }

        Some((plaintext, entry.content_type))
    }

    pub fn put(
        &self,
        key_bytes: &[u8; 32],
        connection_id: &str,
        bucket: &str,
        key: &str,
        version: &str,
        content_type: &str,
        plaintext: &[u8],
    ) {
        self.put_at(
            key_bytes,
            connection_id,
            bucket,
            key,
            version,
            content_type,
            plaintext,
            now_secs(),
        );
    }

    fn put_at(
        &self,
        key_bytes: &[u8; 32],
        connection_id: &str,
        bucket: &str,
        key: &str,
        version: &str,
        content_type: &str,
        plaintext: &[u8],
        now: u64,
    ) {
        let id = entry_id(connection_id, bucket, key, version);
        let aad = thumb_aad(connection_id, bucket, key, version);
        let Ok(sealed) = seal_bytes(key_bytes, aad.as_bytes(), plaintext) else {
            return;
        };
        let blob_path = self.blob_path(&id);
        // Publish the blob and the corresponding index entry under one lock.
        // An overlapping sweep must never see a just-written blob as an orphan.
        let Ok(mut guard) = self.index.lock() else { return; };
        let index = self.ensure_loaded(&mut guard);
        if self.dir.symlink_metadata().is_ok_and(|meta| !meta.is_dir()) {
            return;
        }
        if write_atomic(&blob_path, &sealed).is_err() {
            return;
        }
        let map_key = entry_map_key(connection_id, bucket, key);
        if let Some(prev) = index.entries.get(&map_key) {
            if prev.id != id {
                self.unlink_blob(&prev.id);
            }
        }
        index.entries.insert(
            map_key,
            CacheEntry {
                id,
                connection_id: connection_id.to_string(),
                bucket: bucket.to_string(),
                key: key.to_string(),
                version: version.to_string(),
                content_type: content_type.to_string(),
                bytes: sealed.len() as u64,
                created_at: now,
                last_access: now,
            },
        );
        if index.last_sweep.map_or(true, |last| now.saturating_sub(last) >= SWEEP_INTERVAL_SECS) {
            self.sweep_locked(index, now);
        } else {
            self.enforce_limits_locked(index);
        }
        self.persist(index);
    }

    fn remove_where<F>(&self, mut predicate: F)
    where
        F: FnMut(&CacheEntry) -> bool,
    {
        let Ok(mut guard) = self.index.lock() else {
            return;
        };
        let index = self.ensure_loaded(&mut guard);
        let mut removed_ids = Vec::new();
        index.entries.retain(|_, entry| {
            if predicate(entry) {
                removed_ids.push(entry.id.clone());
                false
            } else {
                true
            }
        });
        if removed_ids.is_empty() {
            return;
        }
        for id in removed_ids {
            self.unlink_blob(&id);
        }
        self.persist(index);
    }

    pub fn remove_key(&self, connection_id: &str, bucket: &str, key: &str) {
        self.remove_where(|entry| {
            entry.connection_id == connection_id && entry.bucket == bucket && entry.key == key
        });
    }

    pub fn remove_prefix(&self, connection_id: &str, bucket: &str, prefix: &str) {
        self.remove_where(|entry| {
            entry.connection_id == connection_id
                && entry.bucket == bucket
                && entry.key.starts_with(prefix)
        });
    }

    pub fn remove_bucket(&self, connection_id: &str, bucket: &str) {
        self.remove_where(|entry| entry.connection_id == connection_id && entry.bucket == bucket);
    }

    pub fn remove_connection(&self, connection_id: &str) {
        self.remove_where(|entry| entry.connection_id == connection_id);
    }

    /// Remove cached entries under `prefix` whose remote object vanished, changed
    /// version, or lives inside a subfolder that no longer exists in the listing.
    pub fn reconcile_listing(
        &self,
        connection_id: &str,
        bucket: &str,
        prefix: &str,
        live_files: &HashMap<String, String>,
        live_folders: &HashSet<String>,
    ) {
        self.remove_where(|entry| {
            if entry.connection_id != connection_id
                || entry.bucket != bucket
                || !entry.key.starts_with(prefix)
            {
                return false;
            }
            let rest = &entry.key[prefix.len()..];
            if rest.is_empty() {
                return false;
            }
            if let Some((folder_seg, _)) = rest.split_once('/') {
                let child_prefix = format!("{prefix}{folder_seg}/");
                !live_folders.contains(&child_prefix)
            } else {
                live_files.get(&entry.key).map(String::as_str) != Some(entry.version.as_str())
            }
        });
    }

    pub fn prune_unknown_connections(&self, valid_ids: &HashSet<String>) {
        let Ok(mut guard) = self.index.lock() else {
            return;
        };
        let index = self.ensure_loaded(&mut guard);
        let mut removed = Vec::new();
        index.entries.retain(|_, entry| {
            if entry.connection_id != LOCAL_SPACE && !valid_ids.contains(&entry.connection_id) {
                removed.push(entry.id.clone());
                false
            } else {
                true
            }
        });
        let had_removed = !removed.is_empty();
        for id in removed {
            self.unlink_blob(&id);
        }
        let swept = self.sweep_locked(index, now_secs());
        if had_removed || swept {
            self.persist(index);
        }
    }

    pub fn stats(&self) -> CacheStats {
        let Ok(mut guard) = self.index.lock() else {
            return CacheStats {
                count: 0,
                bytes: 0,
                max_bytes: self.limits.max_total_bytes,
                max_entries: self.limits.max_entries,
                max_age_days: self.limits.max_age_secs / 86_400,
            };
        };
        let index = self.ensure_loaded(&mut guard);
        if self.sweep_locked(index, now_secs()) {
            self.persist(index);
        }
        let bytes: u64 = index.entries.values().map(|entry| entry.bytes).sum();
        CacheStats {
            count: index.entries.len(),
            bytes,
            max_bytes: self.limits.max_total_bytes,
            max_entries: self.limits.max_entries,
            max_age_days: self.limits.max_age_secs / 86_400,
        }
    }

    pub fn clear_all(&self) -> ClearResult {
        let Ok(mut guard) = self.index.lock() else {
            return ClearResult {
                removed_count: 0,
                freed_bytes: 0,
            };
        };
        let index = self.ensure_loaded(&mut guard);
        let cleared = self.remove_orphans(&HashSet::new());
        index.entries.clear();
        self.persist(index);
        cleared
    }
}

fn store() -> &'static Store {
    static STORE: OnceLock<Store> = OnceLock::new();
    STORE.get_or_init(|| Store::new(cache_dir(), CacheLimits::default()))
}

fn inflight_map() -> &'static Mutex<HashMap<String, watch::Sender<bool>>> {
    static INFLIGHT: OnceLock<Mutex<HashMap<String, watch::Sender<bool>>>> = OnceLock::new();
    INFLIGHT.get_or_init(|| Mutex::new(HashMap::new()))
}

fn fetch_semaphore() -> &'static Semaphore {
    static SEM: OnceLock<Semaphore> = OnceLock::new();
    SEM.get_or_init(|| Semaphore::new(MAX_CONCURRENT_FETCHES))
}

struct InflightGuard {
    key: String,
    tx: watch::Sender<bool>,
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = inflight_map().lock() {
            map.remove(&self.key);
        }
        let _ = self.tx.send(true);
    }
}

fn ext_lower(key: &str) -> String {
    let filename = key.rsplit('/').next().unwrap_or(key);
    filename
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default()
}

/// Bound the decoded image as well as its compressed source. Both local
/// and R2 previews must apply the camera orientation before resizing.
pub(crate) fn decode_thumbnail<R: std::io::BufRead + std::io::Seek>(
    reader: ImageReader<R>,
) -> Option<image::DynamicImage> {
    let mut decoder = reader.into_decoder().ok()?;
    let (width, height) = decoder.dimensions();
    if !crate::quick_upload::image_dimensions_supported(width, height) {
        return None;
    }
    let orientation = decoder.orientation().ok();
    let mut image = image::DynamicImage::from_decoder(decoder).ok()?;
    if let Some(orientation) = orientation {
        image.apply_orientation(orientation);
    }
    Some(image)
}

pub fn build_thumbnail(key: &str, raw: Vec<u8>) -> Result<(Vec<u8>, String), ThumbFetchError> {
    let ext = ext_lower(key);
    if ext == "svg" {
        if raw.len() <= MAX_SVG_BYTES {
            return Ok((raw, "image/svg+xml".to_string()));
        }
        return Err(ThumbFetchError {
            status: StatusCode::UNSUPPORTED_MEDIA_TYPE,
            message: "SVG 体积超过缩略图上限。".to_string(),
        });
    }

    let img = ImageReader::new(Cursor::new(&raw))
        .with_guessed_format()
        .ok()
        .and_then(decode_thumbnail)
        .ok_or_else(|| ThumbFetchError {
            status: StatusCode::UNSUPPORTED_MEDIA_TYPE,
            message: "图片格式不支持或超过 3200 万像素缩略图上限。".to_string(),
        })?;
    let thumb = img.thumbnail(THUMB_MAX_DIM, THUMB_MAX_DIM);
    let has_alpha = thumb.color().has_alpha()
        && thumb.to_rgba8().pixels().any(|pixel| pixel.0[3] < 250);
    let mut out = Vec::new();
    let encode_error = |cause: image::ImageError| ThumbFetchError {
        status: StatusCode::INTERNAL_SERVER_ERROR,
        message: cause.to_string(),
    };
    if has_alpha {
        thumb.write_to(&mut Cursor::new(&mut out), ImageFormat::Png).map_err(encode_error)?;
        Ok((out, "image/png".to_string()))
    } else {
        JpegEncoder::new_with_quality(&mut out, 82)
            .encode_image(&thumb.to_rgb8())
            .map_err(encode_error)?;
        Ok((out, "image/jpeg".to_string()))
    }
}

pub async fn get_or_fetch(
    target: &vault::Target,
    bucket: &str,
    key: &str,
    version: &str,
) -> Result<ThumbOutcome, ThumbFetchError> {
    let key_bytes = vault::active_key().ok_or_else(|| ThumbFetchError {
        status: StatusCode::UNAUTHORIZED,
        message: "Vault 未解锁。".to_string(),
    })?;
    let conn_id = target.connection_id.as_str();

    if let Some((bytes, content_type)) = store().get(&key_bytes, conn_id, bucket, key, version) {
        return Ok(ThumbOutcome {
            bytes,
            content_type,
            hit: true,
        });
    }

    let inflight_key = format!("{conn_id}\0{bucket}\0{key}\0{version}");
    loop {
        let existing = {
            let mut map = inflight_map().lock().map_err(|_| ThumbFetchError {
                status: StatusCode::INTERNAL_SERVER_ERROR,
                message: "缩略图队列锁定失败。".to_string(),
            })?;
            if let Some(tx) = map.get(&inflight_key) {
                Err(tx.subscribe())
            } else {
                let (tx, _rx) = watch::channel(false);
                map.insert(inflight_key.clone(), tx.clone());
                Ok(InflightGuard {
                    key: inflight_key.clone(),
                    tx,
                })
            }
        };

        match existing {
            Err(mut rx) => {
                let _ = rx.wait_for(|done| *done).await;
                if let Some((bytes, content_type)) =
                    store().get(&key_bytes, conn_id, bucket, key, version)
                {
                    return Ok(ThumbOutcome {
                        bytes,
                        content_type,
                        hit: true,
                    });
                }
            }
            Ok(_guard) => {
                let _permit = fetch_semaphore().acquire().await.map_err(|_| ThumbFetchError {
                    status: StatusCode::SERVICE_UNAVAILABLE,
                    message: "缩略图加载被取消。".to_string(),
                })?;

                if let Some((bytes, content_type)) =
                    store().get(&key_bytes, conn_id, bucket, key, version)
                {
                    return Ok(ThumbOutcome {
                        bytes,
                        content_type,
                        hit: true,
                    });
                }

                let raw = s3::get_object_bytes_limited(target, bucket, key, MAX_SOURCE_BYTES)
                    .await
                    .map_err(|cause| {
                        let (status, message) = cause.into_parts();
                        ThumbFetchError { status, message }
                    })?;

                let key_owned = key.to_string();
                let (bytes, content_type) =
                    tokio::task::spawn_blocking(move || build_thumbnail(&key_owned, raw))
                        .await
                        .map_err(|cause| ThumbFetchError {
                            status: StatusCode::INTERNAL_SERVER_ERROR,
                            message: cause.to_string(),
                        })??;

                store().put(
                    &key_bytes,
                    conn_id,
                    bucket,
                    key,
                    version,
                    &content_type,
                    &bytes,
                );

                return Ok(ThumbOutcome {
                    bytes,
                    content_type,
                    hit: false,
                });
            }
        }
    }
}

pub fn remove_key(connection_id: &str, bucket: &str, key: &str) {
    store().remove_key(connection_id, bucket, key);
}

pub fn remove_prefix(connection_id: &str, bucket: &str, prefix: &str) {
    store().remove_prefix(connection_id, bucket, prefix);
}

pub fn remove_bucket(connection_id: &str, bucket: &str) {
    store().remove_bucket(connection_id, bucket);
}

pub fn remove_connection(connection_id: &str) {
    store().remove_connection(connection_id);
}

pub fn reconcile_listing(
    connection_id: &str,
    bucket: &str,
    prefix: &str,
    live_files: &HashMap<String, String>,
    live_folders: &HashSet<String>,
) {
    store().reconcile_listing(connection_id, bucket, prefix, live_files, live_folders);
}

pub fn prune_unknown_connections(valid_ids: &HashSet<String>) {
    store().prune_unknown_connections(valid_ids);
    clear_legacy_thumbnails(&vault::data_dir().join("local-thumbs"));
}

fn local_key(relative: &str) -> String {
    // Keep local filenames out of the cache's plain metadata, including parent names.
    relative.split('/').map(|segment| sigv4::sha256_hex(segment.as_bytes()))
        .collect::<Vec<_>>().join("/")
}

pub fn remove_local(space: &str, relative: &str) {
    store().remove_prefix(LOCAL_SPACE, space, &format!("{}/", local_key(relative)));
}

pub fn remove_local_space(space: &str) {
    store().remove_bucket(LOCAL_SPACE, space);
}

pub fn local_thumbnail(
    space: &str, relative: &str, size: u32, version: &str,
    render: impl FnOnce() -> Result<Vec<u8>, String>,
) -> Result<ThumbOutcome, String> {
    let key = format!("{}/{size}", local_key(relative));
    let key_bytes = vault::active_key().ok_or("请先解锁 LinkR2。")?;
    if let Some((bytes, content_type)) = store().get(&key_bytes, LOCAL_SPACE, space, &key, version) {
        return Ok(ThumbOutcome { bytes, content_type, hit: true });
    }
    let bytes = render()?;
    store().put(&key_bytes, LOCAL_SPACE, space, &key, version, "image/webp", &bytes);
    Ok(ThumbOutcome { bytes, content_type: "image/webp".into(), hit: false })
}

fn clear_legacy_thumbnails(dir: &Path) -> ClearResult {
    let mut result = ClearResult { removed_count: 0, freed_bytes: 0 };
    if !dir.symlink_metadata().is_ok_and(|m| m.is_dir()) { return result; }
    let Ok(files) = fs::read_dir(dir) else { return result };
    for entry in files.flatten() {
        let name = entry.file_name();
        let Some(stem) = name.to_str().and_then(|s| s.strip_suffix(".webp")) else { continue };
        if stem.len() != 24 || !stem.bytes().all(|b| b.is_ascii_hexdigit()) { continue; }
        let Ok(meta) = entry.path().symlink_metadata() else { continue };
        if meta.is_file() && fs::remove_file(entry.path()).is_ok() {
            result.removed_count += 1;
            result.freed_bytes += meta.len();
        }
    }
    result
}

pub fn stats() -> CacheStats {
    store().stats()
}

pub fn clear_all() -> ClearResult {
    let mut result = store().clear_all();
    let old = clear_legacy_thumbnails(&vault::data_dir().join("local-thumbs"));
    result.removed_count += old.removed_count;
    result.freed_bytes += old.freed_bytes;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{GenericImageView, ImageBuffer, Rgba};

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "linkr2-thumb-test-{}-{}-{}",
            label,
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn count_thumb_files(dir: &Path) -> usize {
        fs::read_dir(dir)
            .map(|iter| {
                iter.flatten()
                    .filter(|entry| entry.file_name().to_string_lossy().ends_with(".thumb"))
                    .count()
            })
            .unwrap_or(0)
    }

    #[test]
    fn removes_only_known_legacy_local_thumbnails() {
        let tmp = tempfile::tempdir().unwrap();
        let generated = tmp.path().join("1234567890abcdef12345678.webp");
        let other = tmp.path().join("wallpaper.webp");
        fs::write(&generated, b"cache").unwrap();
        fs::write(&other, b"photo").unwrap();
        let removed = clear_legacy_thumbnails(tmp.path());
        assert_eq!((removed.removed_count, removed.freed_bytes), (1, 5));
        assert!(!generated.exists());
        assert_eq!(fs::read(&other).unwrap(), b"photo");
    }

    #[test]
    fn encrypted_roundtrip_and_version_overwrite_unlinks_old_file() {
        let dir = temp_dir("encrypt-overwrite");
        let store = Store::new(dir.clone(), CacheLimits::default());
        let vault_key = [7u8; 32];
        let payload_v1 = b"SECRET_THUMB_V1_MARKER";
        let payload_v2 = b"SECRET_THUMB_V2_MARKER";

        store.put_at(
            &vault_key,
            "conn-1",
            "photos",
            "a/pic.png",
            "etag-1",
            "image/png",
            payload_v1,
            1000,
        );
        assert_eq!(count_thumb_files(&dir), 1);

        // Verify on-disk bytes are encrypted (no plaintext leakage).
        let disk_blob = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .find(|entry| entry.file_name().to_string_lossy().ends_with(".thumb"))
            .map(|entry| fs::read(entry.path()).unwrap())
            .unwrap();
        assert!(!disk_blob
            .windows(payload_v1.len())
            .any(|w| w == payload_v1));

        let hit = store
            .get_at(&vault_key, "conn-1", "photos", "a/pic.png", "etag-1", 1010)
            .unwrap();
        assert_eq!(hit.0, payload_v1);
        assert_eq!(hit.1, "image/png");

        // Wrong vault key cannot decrypt and evicts cleanly.
        assert!(store
            .get_at(&[9u8; 32], "conn-1", "photos", "a/pic.png", "etag-1", 1020)
            .is_none());
        assert_eq!(count_thumb_files(&dir), 0);

        // Re-insert v1 then overwrite with v2 -> old `.thumb` is unlinked immediately.
        store.put_at(
            &vault_key,
            "conn-1",
            "photos",
            "a/pic.png",
            "etag-1",
            "image/png",
            payload_v1,
            1030,
        );
        store.put_at(
            &vault_key,
            "conn-1",
            "photos",
            "a/pic.png",
            "etag-2",
            "image/png",
            payload_v2,
            1040,
        );
        assert_eq!(count_thumb_files(&dir), 1);
        let hit2 = store
            .get_at(&vault_key, "conn-1", "photos", "a/pic.png", "etag-2", 1050)
            .unwrap();
        assert_eq!(hit2.0, payload_v2);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_key_prefix_bucket_connection_cleanup() {
        let dir = temp_dir("removals");
        let store = Store::new(dir.clone(), CacheLimits::default());
        let vault_key = [3u8; 32];

        for (conn, bucket, key) in [
            ("c1", "b1", "root.png"),
            ("c1", "b1", "folder/a.png"),
            ("c1", "b1", "folder/sub/b.png"),
            ("c1", "b2", "keep.png"),
            ("c2", "b1", "other.png"),
        ] {
            store.put_at(
                &vault_key,
                conn,
                bucket,
                key,
                "v1",
                "image/png",
                b"thumb",
                1000,
            );
        }
        assert_eq!(count_thumb_files(&dir), 5);

        store.remove_prefix("c1", "b1", "folder/");
        assert_eq!(count_thumb_files(&dir), 3);

        store.remove_key("c1", "b1", "root.png");
        assert_eq!(count_thumb_files(&dir), 2);

        store.remove_bucket("c1", "b2");
        assert_eq!(count_thumb_files(&dir), 1);

        store.remove_connection("c2");
        assert!(!dir.exists() || count_thumb_files(&dir) == 0);
    }

    #[test]
    fn reconcile_listing_drops_deleted_and_stale_versions() {
        let dir = temp_dir("reconcile");
        let store = Store::new(dir.clone(), CacheLimits::default());
        let vault_key = [5u8; 32];

        store.put_at(&vault_key, "c1", "b1", "a/live.png", "v1", "image/jpeg", b"1", 100);
        store.put_at(&vault_key, "c1", "b1", "a/changed.png", "v1", "image/jpeg", b"2", 100);
        store.put_at(&vault_key, "c1", "b1", "a/deleted.png", "v1", "image/jpeg", b"3", 100);
        store.put_at(&vault_key, "c1", "b1", "a/sub/keep.png", "v1", "image/jpeg", b"4", 100);
        store.put_at(&vault_key, "c1", "b1", "a/gone/drop.png", "v1", "image/jpeg", b"5", 100);
        store.put_at(&vault_key, "c1", "b1", "sibling/untouched.png", "v1", "image/jpeg", b"6", 100);

        let mut live_files = HashMap::new();
        live_files.insert("a/live.png".to_string(), "v1".to_string());
        live_files.insert("a/changed.png".to_string(), "v2".to_string());

        let mut live_folders = HashSet::new();
        live_folders.insert("a/sub/".to_string());

        store.reconcile_listing("c1", "b1", "a/", &live_files, &live_folders);

        assert!(store.get_at(&vault_key, "c1", "b1", "a/live.png", "v1", 200).is_some());
        assert!(store.get_at(&vault_key, "c1", "b1", "a/changed.png", "v1", 200).is_none());
        assert!(store.get_at(&vault_key, "c1", "b1", "a/deleted.png", "v1", 200).is_none());
        assert!(store.get_at(&vault_key, "c1", "b1", "a/sub/keep.png", "v1", 200).is_some());
        assert!(store.get_at(&vault_key, "c1", "b1", "a/gone/drop.png", "v1", 200).is_none());
        assert!(store.get_at(&vault_key, "c1", "b1", "sibling/untouched.png", "v1", 200).is_some());
        assert_eq!(count_thumb_files(&dir), 3);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sweep_removes_orphans_expired_and_enforces_lru_and_clear_all() {
        let dir = temp_dir("sweep");
        let limits = CacheLimits {
            max_entries: 2,
            max_total_bytes: 500,
            max_age_secs: 120,
        };
        let store = Store::new(dir.clone(), limits);
        let vault_key = [9u8; 32];
        let now = now_secs();

        store.put_at(&vault_key, "c1", "b1", "old.png", "v1", "image/jpeg", &[1u8; 40], now - 80);
        store.put_at(&vault_key, "c1", "b1", "mid.png", "v1", "image/jpeg", &[2u8; 40], now - 30);
        store.put_at(&vault_key, "c1", "b1", "new.png", "v1", "image/jpeg", &[3u8; 40], now - 10);

        // Max entries is 2, so old.png was evicted via LRU immediately.
        assert!(store.get_at(&vault_key, "c1", "b1", "old.png", "v1", now).is_none());
        assert!(store.get_at(&vault_key, "c1", "b1", "mid.png", "v1", now).is_some());
        assert!(store.get_at(&vault_key, "c1", "b1", "new.png", "v1", now).is_some());

        // Drop known orphaned blobs and legacy temp files into the cache.
        let orphan = dir.join(format!("{}.thumb", "d".repeat(64)));
        let temp = dir.join(format!("{}.thumb.781.tmp", "e".repeat(64)));
        fs::write(&orphan, b"junk").unwrap();
        fs::write(&temp, b"junk").unwrap();
        fs::write(dir.join("index.json.42.tmp"), b"junk").unwrap();
        let stats = store.stats();
        assert_eq!(stats.count, 2);
        assert!(!orphan.exists());
        assert!(!temp.exists());
        assert!(!dir.join("index.json.42.tmp").exists());

        // Expired entry is also evicted automatically on sweep.
        store.put_at(&vault_key, "c1", "b1", "expired.png", "v1", "image/jpeg", &[4u8; 40], now - 300);
        assert!(store.get_at(&vault_key, "c1", "b1", "expired.png", "v1", now).is_none());
        assert_eq!(store.stats().count, 2);

        let cleared = store.clear_all();
        assert_eq!(cleared.removed_count, 2);
        assert!(cleared.freed_bytes > 0);
        assert!(!dir.exists());
    }

    #[test]
    fn writes_enforce_byte_budget_but_only_periodically_scan_the_directory() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path().to_owned(), CacheLimits {
            max_total_bytes: 100,
            ..CacheLimits::default()
        });
        let put = |name: &str, now| {
            store.put_at(&[1; 32], "c", "b", name, "v", "image/png", &[0; 50], now);
        };
        let orphan = dir.path().join(format!("{}.thumb", "1".repeat(64)));
        put("first", 1000);
        fs::write(&orphan, b"orphan").unwrap();
        put("second", 1001);
        assert!(orphan.exists(), "normal writes must not scan the directory");
        assert!(store.get_at(&[1; 32], "c", "b", "first", "v", 1002).is_none());
        assert_eq!(count_thumb_files(dir.path()), 2);
        put("third", 1000 + SWEEP_INTERVAL_SECS);
        assert!(!orphan.exists());
        assert_eq!(count_thumb_files(dir.path()), 1);
    }

    #[test]
    fn clear_preserves_unrelated_files_and_rejects_untrusted_index_paths() {
        let parent = tempfile::tempdir().unwrap();
        let dir = parent.path().join("cache");
        let outside = parent.path().join("unrelated.thumb");
        fs::write(&outside, b"outside").unwrap();
        let store = Store::new(dir.clone(), CacheLimits::default());
        store.put(&[2; 32], "c", "b", "key", "v", "image/png", b"secret");
        let unrelated = ["orphan.thumb", "partial.tmp", "project.thumb.42.tmp", "index.json.note.tmp", "notes.txt"];
        for name in unrelated {
            fs::write(dir.join(name), b"mine").unwrap();
        }
        #[cfg(unix)]
        let link = dir.join(format!("{}.thumb", "a".repeat(64)));
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        let mut index = store.load_from_disk();
        index.entries.values_mut().next().unwrap().id = "../unrelated".into();
        store.persist(&index);
        let reopened = Store::new(dir.clone(), CacheLimits::default());
        assert!(reopened.load_from_disk().entries.is_empty());
        assert_eq!(reopened.stats().count, 0);
        reopened.put(&[2; 32], "c", "b", "other", "v", "image/png", b"cached");
        let cleared = reopened.clear_all();
        assert_eq!(cleared.removed_count, 1);
        assert_eq!(cleared.freed_bytes, 6 + NONCE_BYTES as u64 + 16);
        assert_eq!(fs::read(&outside).unwrap(), b"outside");
        for name in unrelated {
            assert_eq!(fs::read(dir.join(name)).unwrap(), b"mine");
        }
        #[cfg(unix)]
        assert!(link.is_symlink());
    }

    #[test]
    fn build_thumbnail_scales_opaque_to_jpeg_and_preserves_alpha_as_png() {
        // 600x400 opaque PNG -> JPEG <= 256px wide
        let opaque: ImageBuffer<Rgba<u8>, Vec<u8>> =
            ImageBuffer::from_pixel(600, 400, Rgba([20, 120, 220, 255]));
        let mut opaque_png = Vec::new();
        image::DynamicImage::ImageRgba8(opaque)
            .write_to(&mut Cursor::new(&mut opaque_png), ImageFormat::Png)
            .unwrap();
        let (thumb_jpg, ct_jpg) = build_thumbnail("photo.png", opaque_png).unwrap();
        assert_eq!(ct_jpg, "image/jpeg");
        let decoded_jpg = ImageReader::new(Cursor::new(&thumb_jpg))
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap();
        assert!(decoded_jpg.dimensions().0 <= 256);
        assert!(decoded_jpg.dimensions().1 <= 256);

        // 400x400 transparent PNG -> PNG <= 256px
        let mut transparent: ImageBuffer<Rgba<u8>, Vec<u8>> =
            ImageBuffer::from_pixel(400, 400, Rgba([0, 0, 0, 0]));
        transparent.put_pixel(100, 100, Rgba([255, 0, 0, 255]));
        let mut alpha_png = Vec::new();
        image::DynamicImage::ImageRgba8(transparent)
            .write_to(&mut Cursor::new(&mut alpha_png), ImageFormat::Png)
            .unwrap();
        let (thumb_png, ct_png) = build_thumbnail("logo.png", alpha_png).unwrap();
        assert_eq!(ct_png, "image/png");
        let decoded_png = ImageReader::new(Cursor::new(&thumb_png))
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap();
        assert!(decoded_png.dimensions().0 <= 256);
        assert!(decoded_png.dimensions().1 <= 256);
    }
}
