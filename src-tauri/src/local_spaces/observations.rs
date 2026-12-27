//! Cached observations are display hints only. Actions involving deletion,
//! publishing or archive cleanup always verify the file independently.
use super::*;
use std::sync::{Arc, OnceLock, RwLock};

const MAX_FILES: usize = 32_768;
const EAGER_FILE_LIMIT: usize = 128;
const EAGER_HASH_BUDGET: u64 = 8 * 1024 * 1024;

type IndexSnapshot = (PathBuf, String, Arc<LocalIndexFile>);
static INDEX: RwLock<Option<IndexSnapshot>> = RwLock::new(None);

pub(super) fn snapshot() -> Result<Arc<LocalIndexFile>, String> {
    let _guard = INDEX_LOCK.lock().map_err(|_| "本地索引不可用。")?;
    let path = index_path();
    let revision = || {
        fs::symlink_metadata(&path)
            .ok()
            .filter(|meta| meta.is_file())
            .map(|meta| entry_version(&meta))
    };
    let Some(version) = revision() else {
        return read_index_unlocked().map(Arc::new);
    };
    if let Ok(cache) = INDEX.read() {
        if let Some((_, _, index)) = cache
            .as_ref()
            .filter(|(p, v, _)| *p == path && *v == version)
        {
            return Ok(index.clone());
        }
    }
    let index = Arc::new(read_index_unlocked()?);
    if revision().as_ref() == Some(&version) {
        *INDEX.write().unwrap_or_else(|err| err.into_inner()) =
            Some((path, version, index.clone()));
    }
    Ok(index)
}

#[derive(Clone, Default)]
struct Observation {
    fingerprint: Option<String>,
    dimensions: Option<(u32, u32)>,
    probed: bool,
}

fn cache() -> &'static RwLock<HashMap<String, Observation>> {
    static CACHE: OnceLock<RwLock<HashMap<String, Observation>>> = OnceLock::new();
    CACHE.get_or_init(RwLock::default)
}

pub(crate) fn clear() {
    *INDEX.write().unwrap_or_else(|e| e.into_inner()) = None;
    cache().write().unwrap_or_else(|e| e.into_inner()).clear();
}

// The leading UUID consumes stale Trash confirmations and changes on restart.
// The remaining identity includes inode, size, mtime and ctime with nanoseconds,
// and also includes the full digest when the filesystem has coarse timestamps.
pub(super) fn identity(snapshot: &str) -> Option<&str> {
    snapshot
        .split_once(':')
        .map(|(_, id)| id)
        .filter(|id| !id.is_empty())
}

fn unchanged(path: &Path, version: &str) -> bool {
    fs::symlink_metadata(path)
        .ok()
        .filter(|m| m.is_file())
        .and_then(|m| snapshot_version(path, &m))
        .as_deref()
        == Some(version)
}

pub(super) fn verified_identity(path: &Path, fingerprint: &str) -> Option<String> {
    let version = snapshot_version(path, &fs::symlink_metadata(path).ok()?)?;
    if fingerprint_file(path).as_deref() == Some(fingerprint) && unchanged(path, &version) {
        return identity(&version).map(str::to_owned);
    }
    None
}

pub(super) struct Budget {
    eager: bool,
    remaining: u64,
}

impl Budget {
    pub(super) fn for_directory(files: usize) -> Self {
        Self {
            eager: files <= EAGER_FILE_LIMIT,
            remaining: EAGER_HASH_BUDGET,
        }
    }

    pub(super) fn inspect(
        &mut self,
        path: &Path,
        version: &str,
        size: u64,
        content_type: &str,
        indexed: Option<&LocalAssetMeta>,
        rename_candidate: bool,
    ) -> Inspection {
        let Some(id) = identity(version) else {
            return Inspection::default();
        };
        let mut entry = cache()
            .read()
            .ok()
            .and_then(|map| map.get(version).cloned())
            .unwrap_or_default();
        if entry.fingerprint.is_none() {
            entry.fingerprint = indexed
                .filter(|item| item.verified_version.as_deref() == Some(id))
                .and_then(|item| item.fingerprint.clone());
        }
        let possible = indexed
            .and_then(|e| e.fingerprint.as_deref())
            .and_then(|fp| fp.split_once(':'))
            .and_then(|(n, _)| n.parse::<u64>().ok())
            == Some(size);
        let needs_hash = (possible || rename_candidate)
            && size <= MAX_LOCAL_UPLOAD_BYTES as u64
            && entry.fingerprint.is_none();
        let hash = needs_hash && (rename_candidate || self.eager) && self.remaining >= size;
        let probe = self.eager
            && !entry.probed
            && content_type.starts_with("image/")
            && !content_type.contains("svg");
        if hash || probe {
            if hash {
                self.remaining = self.remaining.saturating_sub(size);
                entry.fingerprint = fingerprint_file(path);
            }
            if probe {
                entry.probed = true;
                entry.dimensions = probe_image_dimensions(path, content_type);
            }
            if unchanged(path, version) {
                let mut map = cache().write().unwrap_or_else(|err| err.into_inner());
                if map.len() >= MAX_FILES {
                    map.clear();
                }
                map.insert(version.to_string(), entry.clone());
            } else {
                return Inspection::default();
            }
        }
        Inspection {
            fingerprint: entry.fingerprint,
            dimensions: entry.dimensions,
            pending: possible && needs_hash && !hash,
        }
    }
}

#[derive(Default)]
pub(super) struct Inspection {
    pub fingerprint: Option<String>,
    pub dimensions: Option<(u32, u32)>,
    pub pending: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestedFile {
    pub relative_path: String,
    pub version: String,
}

/// Verify only displayed legacy or externally changed files. Both the file
/// snapshot and the directory request generation must still match on delivery.
pub fn inspect_visible(
    space: &LocalSpace,
    files: Vec<RequestedFile>,
) -> Result<Vec<LocalFileEntry>, String> {
    if files.len() > 32 {
        return Err("一次最多校验 32 个文件。".into());
    }
    let index = snapshot()?;
    let by_path: HashMap<_, _> = index
        .entries
        .iter()
        .filter(|e| e.space_id == space.id)
        .map(|e| (e.relative_path.as_str(), e))
        .collect();
    let mut out = Vec::new();
    let mut budget = Budget {
        eager: true,
        remaining: u64::MAX,
    };
    for item in files {
        let Some(&indexed) = by_path.get(item.relative_path.as_str()) else {
            continue;
        };
        let Ok((path, rel)) = resolve_safe_path(space, &item.relative_path) else {
            continue;
        };
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file()
            || item.version.is_empty()
            || snapshot_version(&path, &meta).as_ref() != Some(&item.version)
        {
            continue;
        }
        let content_type = guess_content_type(&path);
        let checked = budget.inspect(
            &path,
            &item.version,
            meta.len(),
            content_type,
            Some(indexed),
            false,
        );
        if !unchanged(&path, &item.version) {
            continue;
        }
        let matched = checked
            .fingerprint
            .as_deref()
            .is_some_and(|fp| same_version(indexed.fingerprint.as_deref(), fp));
        let name = rel.rsplit('/').next().unwrap_or_default().to_owned();
        let modified = meta
            .modified()
            .map(system_time_iso)
            .unwrap_or_else(|_| sigv4::now_iso());
        out.push(file_entry(
            (rel, name, meta.len(), modified, path, item.version),
            checked,
            matched.then_some(indexed),
            Some(indexed),
        ));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(bytes: &[u8]) -> (tempfile::TempDir, LocalSpace) {
        let dir = tempfile::tempdir().unwrap();
        let space = LocalSpace {
            id: uuid::Uuid::new_v4().to_string(),
            name: "Test".into(),
            root_path: dir.path().to_str().unwrap().to_string(),
            created_at: sigv4::now_iso(),
        };
        let path = dir.path().join("item.bin");
        fs::write(&path, bytes).unwrap();
        let fp = fingerprint_bytes(bytes);
        let entry = LocalAssetMeta {
            space_id: space.id.clone(),
            relative_path: "item.bin".into(),
            verified_version: verified_identity(&path, &fp),
            fingerprint: Some(fp),
            source_title: Some("Original".into()),
            ..Default::default()
        };
        write_index_unlocked(&LocalIndexFile {
            version: 1,
            entries: vec![entry],
            ..Default::default()
        })
        .unwrap();
        (dir, space)
    }

    #[test]
    fn same_length_replacement_rejects_old_inspection_and_restores_by_content() {
        let (dir, space) = fixture(b"original");
        let file = dir.path().join("item.bin");
        let saved = list_directory(&space, "").unwrap().files.remove(0);
        assert_eq!(saved.source_title.as_deref(), Some("Original"));
        let new = dir.path().join("replacement.bin");
        fs::write(&new, b"modified").unwrap();
        fs::rename(new, &file).unwrap();
        let changed = list_directory(&space, "").unwrap().files.remove(0);
        assert_ne!(saved.version, changed.version);
        assert!(changed.source_title.is_none());
        let old = RequestedFile {
            relative_path: saved.relative_path,
            version: saved.version,
        };
        assert!(inspect_visible(&space, vec![old]).unwrap().is_empty());
        fs::write(file, b"original").unwrap();
        let restored = list_directory(&space, "").unwrap().files.remove(0);
        assert_eq!(restored.source_title.as_deref(), Some("Original"));
    }

    #[test]
    fn external_rename_needs_one_unambiguous_destination() {
        let (dir, space) = fixture(b"original");
        let renamed = dir.path().join("renamed.bin");
        let other = dir.path().join("copy.bin");
        fs::rename(dir.path().join("item.bin"), &renamed).unwrap();
        fs::copy(&renamed, &other).unwrap();
        assert!(list_directory(&space, "")
            .unwrap()
            .files
            .iter()
            .all(|f| f.source_title.is_none()));
        assert_eq!(snapshot().unwrap().entries[0].relative_path, "item.bin");
        fs::remove_file(other).unwrap();
        let single = list_directory(&space, "").unwrap().files.remove(0);
        assert_eq!(single.source_title.as_deref(), Some("Original"));
        assert_eq!(snapshot().unwrap().entries[0].relative_path, "renamed.bin");
        assert_eq!(
            snapshot().unwrap().entries[0].verified_version.as_deref(),
            identity(&single.version)
        );
    }

    #[test]
    fn partial_fingerprint_scan_never_heals_or_exceeds_directory_budget() {
        let (dir, space) = fixture(&vec![3; 5 * 1024 * 1024]);
        let renamed = dir.path().join("renamed.bin");
        fs::rename(dir.path().join("item.bin"), &renamed).unwrap();
        fs::copy(&renamed, dir.path().join("other.bin")).unwrap();
        benchmark::HASHES.set(0);
        let listing = list_directory(&space, "").unwrap();
        assert!(listing.files.iter().all(|f| f.source_title.is_none()));
        assert_eq!(snapshot().unwrap().entries[0].relative_path, "item.bin");
        #[cfg(unix)]
        assert!(benchmark::HASHES.get() <= 1);
    }

    #[test]
    fn visible_inspections_require_a_current_version_and_a_small_batch() {
        let (dir, space) = fixture(b"original");
        let mut index = read_index_unlocked().unwrap();
        index.entries[0].verified_version = None;
        write_index_unlocked(&index).unwrap();
        for i in 0..EAGER_FILE_LIMIT {
            fs::write(dir.path().join(format!("f{i}")), b"").unwrap();
        }
        let listing = list_directory(&space, "").unwrap();
        let item = listing.files.iter().find(|f| f.name == "item.bin").unwrap();
        assert!(item.metadata_pending);
        let request = || RequestedFile {
            relative_path: item.relative_path.clone(),
            version: item.version.clone(),
        };
        assert!(inspect_visible(&space, (0..33).map(|_| request()).collect()).is_err());
        let checked = inspect_visible(&space, vec![request()]).unwrap().remove(0);
        assert_eq!(checked.source_title.as_deref(), Some("Original"));
        assert!(!checked.metadata_pending);
    }
}
