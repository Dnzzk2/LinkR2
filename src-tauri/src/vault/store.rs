//! One writer from before the snapshot is taken through durable publication.
//! Read-only callers share an immutable, encrypted snapshot. Metadata detects
//! a different process replacing the file without reparsing it on every read.
use super::{VaultError, VaultFile};
use crate::private_fs;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};
use std::time::SystemTime;

static WRITER: Mutex<()> = Mutex::new(());
static CACHE: RwLock<Option<Snapshot>> = RwLock::new(None);

#[derive(PartialEq, Eq)]
struct Revision {
    modified: SystemTime,
    len: u64,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
}

impl Revision {
    fn at(path: &Path) -> Result<Self, VaultError> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        let meta = fs::symlink_metadata(path).map_err(|err| match err.kind() {
            std::io::ErrorKind::NotFound => VaultError::Missing,
            _ => VaultError::Corrupt,
        })?;
        if !meta.is_file() {
            return Err(VaultError::Corrupt);
        }
        Ok(Self {
            modified: meta.modified().map_err(|_| VaultError::Corrupt)?,
            len: meta.len(),
            #[cfg(unix)]
            identity: (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()),
        })
    }
}

struct Snapshot {
    path: PathBuf,
    revision: Revision,
    file: Arc<VaultFile>,
}

pub(super) fn snapshot(path: &Path) -> Result<Arc<VaultFile>, VaultError> {
    let revision = Revision::at(path)?;
    {
        let cache = CACHE.read().map_err(|_| VaultError::Corrupt)?;
        if let Some(hit) = cache
            .as_ref()
            .filter(|hit| hit.path == path && hit.revision == revision)
        {
            return Ok(hit.file.clone());
        }
    }
    let mut cache = CACHE.write().map_err(|_| VaultError::Corrupt)?;
    let revision = Revision::at(path)?;
    if let Some(hit) = cache
        .as_ref()
        .filter(|hit| hit.path == path && hit.revision == revision)
    {
        return Ok(hit.file.clone());
    }
    let file = Arc::new(super::read_vault_at(path)?);
    // Never associate older bytes with the revision of a newer replace.
    if Revision::at(path)? == revision {
        *cache = Some(Snapshot {
            path: path.to_owned(),
            revision,
            file: file.clone(),
        });
    }
    Ok(file)
}

pub(super) fn exclusive() -> MutexGuard<'static, ()> {
    WRITER.lock().unwrap_or_else(|p| p.into_inner())
}

pub(super) struct Transaction {
    path: PathBuf,
    _disk: File,
    _process: MutexGuard<'static, ()>,
}

impl Transaction {
    pub(super) fn begin(path: PathBuf) -> Result<Self, VaultError> {
        let process = exclusive();
        let disk = private_fs::lock(&path).map_err(|_| VaultError::Corrupt)?;
        Ok(Self {
            path,
            _disk: disk,
            _process: process,
        })
    }

    pub(super) fn load(&self) -> Result<VaultFile, VaultError> {
        // Always update the latest committed bytes, never a stale cached copy.
        super::read_vault_at(&self.path)
    }

    pub(super) fn commit(&self, file: &VaultFile) -> Result<(), VaultError> {
        super::write_vault_at(&self.path, file)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::LocalSpace;

    #[test]
    fn concurrent_edits_keep_every_change_and_refresh_the_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vault.json");
        super::super::setup_at(&path, "store-test-only").unwrap();
        let before = snapshot(&path).unwrap();
        assert!(Arc::ptr_eq(&before, &snapshot(&path).unwrap()));
        let barrier = std::sync::Barrier::new(20);
        std::thread::scope(|scope| {
            for id in 0..20 {
                let barrier = &barrier;
                let path = path.clone();
                scope.spawn(move || {
                    barrier.wait();
                    let tx = Transaction::begin(path).unwrap();
                    let mut current = tx.load().unwrap();
                    std::thread::yield_now();
                    current.local_spaces.push(LocalSpace {
                        id: id.to_string(),
                        name: format!("Space {id}"),
                        root_path: format!("/test/{id}"),
                        created_at: String::new(),
                    });
                    tx.commit(&current).unwrap();
                });
            }
        });
        let after = snapshot(&path).unwrap();
        assert!(before.local_spaces.is_empty());
        let ids: std::collections::HashSet<_> = after.local_spaces.iter().map(|s| &s.id).collect();
        assert_eq!(ids.len(), 20);
        // Never serve stale configuration in place of a corrupt or missing vault.
        private_fs::write_atomic(&path, b"invalid").unwrap();
        assert!(matches!(snapshot(&path), Err(VaultError::Corrupt)));
        assert_eq!(fs::read(&path).unwrap(), b"invalid");
    }
}
