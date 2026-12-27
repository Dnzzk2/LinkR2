//! Disk policy for LinkR2's own state only. Never chmod a linked workspace,
//! download destination, or an existing shared parent selected via *_PATH.
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};

fn parent(path: &Path) -> &Path {
    path.parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
}

fn create_dirs(dir: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o700);
    builder.create(dir)
}

fn ensure_private_dir(dir: &Path) -> io::Result<()> {
    create_dirs(dir)?;
    #[cfg(unix)]
    {
        let meta = fs::symlink_metadata(dir)?;
        if !meta.is_dir() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "expected application directory",
            ));
        }
        if meta.mode() & 0o777 != 0o700 {
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
        }
    }
    Ok(())
}

fn secure_file(file: &File) -> io::Result<()> {
    #[cfg(unix)]
    {
        let meta = file.metadata()?;
        if !meta.is_file() || meta.nlink() != 1 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "expected private regular file",
            ));
        }
        if meta.mode() & 0o777 != 0o600 {
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
        }
    }
    Ok(())
}

fn private_options() -> OpenOptions {
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    options
        .mode(0o600)
        .custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32);
    options
}

fn tighten_existing_file(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => secure_file(&private_options().read(true).open(path)?),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "expected state file",
        )),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

fn overridden(name: &str) -> bool {
    std::env::var(name).is_ok_and(|v| !v.trim().is_empty())
}

/// Run once before exposing the listener. Older releases used the process umask.
pub(crate) fn initialize() -> io::Result<()> {
    let vault = crate::vault::vault_path();
    let dir = parent(&vault);
    if overridden("VAULT_PATH") {
        create_dirs(dir)?;
    } else {
        ensure_private_dir(dir)?;
    }
    for path in [
        vault.clone(),
        vault.with_extension("json.pre-restore.bak"),
        dir.join("local-index.json"),
        dir.join("local-index.pre-0.1.1.json"),
        dir.join("window-state.json"),
        dir.join("quick-upload-history.json"),
        crate::ledger::ledger_path(),
        crate::activity::path(),
    ] {
        tighten_existing_file(&path)?;
    }
    let cache = crate::thumbnails::cache_dir();
    if cache.is_dir() {
        ensure_private_dir(&cache)?;
        tighten_existing_file(&cache.join("index.json"))?;
    }
    Ok(())
}

/// NamedTempFile uses exclusive creation and mode 0600 on Unix. Make the
/// data durable before replacing the destination. Dropping on error removes
/// the temporary file and leaves the last valid snapshot untouched.
pub(crate) fn persist(
    path: &Path,
    replace: bool,
    durable: bool,
    write: impl FnOnce(&mut File) -> io::Result<()>,
) -> io::Result<()> {
    let dir = parent(path);
    create_dirs(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    secure_file(tmp.as_file())?;
    write(tmp.as_file_mut())?;
    if durable {
        tmp.as_file().sync_all()?;
    }
    if replace {
        tmp.persist(path)?;
    } else {
        tmp.persist_noclobber(path)?;
    }
    // Some filesystems do not support syncing directory handles. The rename
    // has already succeeded, so never tell callers to replay the mutation.
    #[cfg(unix)]
    if durable {
        let _ = File::open(dir).and_then(|directory| directory.sync_all());
    }
    Ok(())
}

pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    persist(path, true, true, |file| file.write_all(bytes))
}

pub(crate) fn write_cache(path: &Path, bytes: &[u8]) -> io::Result<()> {
    persist(path, true, false, |file| file.write_all(bytes))
}

pub(crate) fn append(path: &Path, bytes: &[u8]) -> io::Result<()> {
    create_dirs(parent(path))?;
    let mut file = private_options().create(true).append(true).open(path)?;
    secure_file(&file)?;
    file.write_all(bytes)?;
    file.sync_data()
}

/// Lock a stable sibling: locking the destination inode would lose exclusion
/// as soon as a writer replaces it. Closing this file releases the OS lock.
pub(crate) fn lock(path: &Path) -> io::Result<File> {
    create_dirs(parent(path))?;
    let mut name = path.as_os_str().to_owned();
    name.push(".lock");
    let file = private_options()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(name)?;
    secure_file(&file)?;
    #[cfg(unix)]
    rustix::fs::flock(&file, rustix::fs::FlockOperation::LockExclusive)?;
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interrupted_or_conflicting_writes_leave_the_previous_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state");
        write_atomic(&path, b"initial").unwrap();
        let result = persist(&path, true, true, |tmp| {
            tmp.write_all(b"partial")?;
            Err(io::Error::other("simulated disk failure"))
        });
        assert!(result.is_err());
        assert_eq!(
            persist(&path, false, true, |tmp| tmp.write_all(b"conflict"))
                .unwrap_err()
                .kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(fs::read(path).unwrap(), b"initial");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn private_from_creation_and_repairs_legacy_permissions() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        let log = data.join("activity.jsonl");
        append(&log, b"event\n").unwrap();
        assert_eq!(fs::metadata(&data).unwrap().mode() & 0o777, 0o700);
        assert_eq!(fs::metadata(&log).unwrap().mode() & 0o777, 0o600);
        fs::set_permissions(&data, fs::Permissions::from_mode(0o755)).unwrap();
        fs::set_permissions(&log, fs::Permissions::from_mode(0o644)).unwrap();
        ensure_private_dir(&data).unwrap();
        tighten_existing_file(&log).unwrap();
        assert_eq!(fs::metadata(&data).unwrap().mode() & 0o777, 0o700);
        assert_eq!(fs::metadata(&log).unwrap().mode() & 0o777, 0o600);
        persist(&data.join("vault.json"), true, true, |tmp| {
            assert_eq!(tmp.metadata()?.mode() & 0o777, 0o600);
            tmp.write_all(b"private")
        })
        .unwrap();
        let link = data.join("link");
        std::os::unix::fs::symlink(&log, &link).unwrap();
        assert!(append(&link, b"bad").is_err());
        assert_eq!(fs::read(log).unwrap(), b"event\n");
    }
}
