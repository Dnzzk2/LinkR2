//! Reverse download: stream cloud objects from S3 into a local folder chosen
//! by the user. Used by the bucket file browser's download actions.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tempfile::Builder;

use crate::local_spaces;
use crate::s3;
use crate::vault::Target;

const MAX_ITEMS_PER_REQUEST: usize = 100;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadItem {
    pub key: String,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedDownload {
    pub key: String,
    pub name: String,
    pub relative_path: String,
    pub path: PathBuf,
    #[serde(skip)]
    pub(crate) version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) reveal_id: Option<String>,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FailedDownload {
    pub key: String,
    pub code: &'static str,
    pub message: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadOutcome {
    pub saved: Vec<SavedDownload>,
    pub errors: Vec<FailedDownload>,
}

/// Resolve and validate the folder chosen by the user.
pub fn resolve_destination(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请选择要保存到的文件夹。".to_string());
    }
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err("下载目标必须是绝对路径。".to_string());
    }
    let metadata = fs::metadata(&path).map_err(|_| "目标文件夹不存在或无法访问。".to_string())?;
    if !metadata.is_dir() {
        return Err("下载目标不是文件夹。".to_string());
    }
    fs::canonicalize(&path).map_err(|_| "无法访问目标文件夹。".to_string())
}

fn strip_windows_drive(mut part: &str) -> &str {
    while part.len() >= 2 && part.as_bytes()[0].is_ascii_alphabetic() && part.as_bytes()[1] == b':'
    {
        part = &part[2..];
    }
    part
}

/// Turn a client-supplied relative name into safe path segments. Traversal and
/// absolute paths are rejected; each segment is cleaned before touching disk.
pub fn safe_relative_path(raw: &str) -> Result<String, String> {
    let normalized = raw.replace('\\', "/");
    let mut parts = Vec::new();
    for segment in normalized.split('/') {
        let segment = strip_windows_drive(segment);
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            return Err("下载文件名不允许包含上级目录跳转。".to_string());
        }
        let clean = local_spaces::sanitize_entry_name(segment)?;
        let clean = crate::archive::clean_component(&clean)
            .ok_or_else(|| "下载文件名无效。".to_string())?;
        parts.push(clean);
    }
    if parts.is_empty() {
        return Err("下载文件名无效。".to_string());
    }
    Ok(parts.join("/"))
}

fn ensure_relative_directory(root: &Path, relative_dir: &str) -> Result<PathBuf, String> {
    let mut current = root.to_path_buf();
    for part in relative_dir.split('/') {
        if part.is_empty() {
            continue;
        }
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(metadata) => {
                if metadata.file_type().is_symlink() {
                    return Err("目标文件夹包含符号链接，无法安全写入。".to_string());
                }
                if !metadata.is_dir() {
                    return Err(format!("目标路径不是文件夹：{}", current.display()));
                }
            }
            Err(cause) if cause.kind() == ErrorKind::NotFound => match fs::create_dir(&current) {
                Ok(()) => {}
                Err(create) if create.kind() == ErrorKind::AlreadyExists => {
                    let metadata = fs::symlink_metadata(&current)
                        .map_err(|_| "无法创建下载文件夹。".to_string())?;
                    if metadata.file_type().is_symlink() || !metadata.is_dir() {
                        return Err("下载目录不安全。".to_string());
                    }
                }
                Err(create) => return Err(format!("无法创建下载文件夹：{create}")),
            },
            Err(cause) => return Err(format!("无法访问下载文件夹：{cause}")),
        }
    }
    Ok(current)
}

fn target_name(item: &DownloadItem) -> String {
    item.name
        .as_deref()
        .filter(|name| !name.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            item.key
                .rsplit('/')
                .next()
                .filter(|name| !name.is_empty())
                .unwrap_or("file")
                .to_string()
        })
}

async fn save_one(
    target: &Target,
    bucket: &str,
    destination: &Path,
    key: &str,
    relative: &str,
) -> Result<SavedDownload, s3::ObjectReadError> {
    let (parent, filename) = match relative.rsplit_once('/') {
        Some((parent, filename)) => (parent, filename),
        None => ("", relative),
    };
    let directory = if parent.is_empty() {
        destination.to_path_buf()
    } else {
        ensure_relative_directory(destination, parent)?
    };
    let mut temporary = Builder::new()
        .prefix(".linkr2-download-")
        .tempfile_in(&directory)
        .map_err(|cause| format!("创建临时文件失败：{cause}"))?;
    let size = s3::download_object_to_file(target, bucket, key, temporary.as_file()).await?;
    let (path, final_name, file) = loop {
        let (candidate, candidate_name) = local_spaces::unique_file_path(&directory, filename)?;
        match temporary.persist_noclobber(&candidate) {
            Ok(file) => break (candidate, candidate_name, file),
            Err(error) if error.error.kind() == ErrorKind::AlreadyExists => {
                temporary = error.file;
            }
            Err(error) => return Err(format!("保存本地文件失败：{}", error.error).into()),
        }
    };
    let relative_path = if parent.is_empty() {
        final_name.clone()
    } else {
        format!("{parent}/{final_name}")
    };
    Ok(SavedDownload {
        key: key.to_string(),
        name: final_name,
        relative_path,
        path,
        version: file
            .metadata()
            .ok()
            .map(|meta| local_spaces::entry_version(&meta)),
        reveal_id: None,
        size,
    })
}

pub async fn download_items(
    target: &Target,
    bucket: &str,
    destination: &Path,
    items: &[DownloadItem],
) -> DownloadOutcome {
    let mut outcome = DownloadOutcome::default();
    for item in items.iter().take(MAX_ITEMS_PER_REQUEST) {
        let relative = match safe_relative_path(&target_name(item)) {
            Ok(relative) => relative,
            Err(message) => {
                outcome.errors.push(FailedDownload {
                    key: item.key.clone(),
                    code: "invalid_name",
                    message,
                });
                continue;
            }
        };
        match save_one(target, bucket, destination, &item.key, &relative).await {
            Ok(saved) => outcome.saved.push(saved),
            Err(cause) => {
                let code = if matches!(cause, s3::ObjectReadError::Quota(_)) {
                    "quota_blocked"
                } else {
                    "download_failed"
                };
                let (_, message) = cause.into_parts();
                outcome.errors.push(FailedDownload {
                    key: item.key.clone(),
                    code,
                    message,
                });
            }
        }
    }
    outcome
}

pub fn max_items_per_request() -> usize {
    MAX_ITEMS_PER_REQUEST
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::SocketAddr;
    use std::time::Duration;

    fn local_target(addr: SocketAddr) -> Target {
        Target {
            connection_id: "test".to_string(),
            endpoint: format!("http://{addr}"),
            region: "auto".to_string(),
            access_key_id: "test-access".to_string(),
            secret_access_key: "test-secret".to_string(),
            bucket: None,
        }
    }

    fn serve_once(body: &'static [u8]) -> (SocketAddr, std::thread::JoinHandle<()>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
            let mut request = Vec::new();
            let mut buf = [0u8; 4096];
            loop {
                let read = stream.read(&mut buf).unwrap_or(0);
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&buf[..read]);
                if request.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
            }
            let _ = stream.write_all(response.as_bytes());
            let _ = stream.write_all(body);
            let _ = stream.flush();
        });
        (addr, handle)
    }

    #[test]
    fn relative_names_reject_traversal_and_drive_prefixes() {
        assert_eq!(
            safe_relative_path("folder/sub/文件.txt").unwrap(),
            "folder/sub/文件.txt"
        );
        assert_eq!(safe_relative_path("C:/evil.txt").unwrap(), "evil.txt");
        assert_eq!(
            safe_relative_path("C:D:note.txt:ads").unwrap(),
            "note.txt_ads"
        );
        assert_eq!(safe_relative_path("CON.txt").unwrap(), "_CON.txt");
        assert!(safe_relative_path("C:D:../x").is_err());
        assert!(safe_relative_path("../secret.txt").is_err());
        assert!(safe_relative_path("a/../../b").is_err());
        assert!(safe_relative_path("   ").is_err());
    }

    #[test]
    fn destination_must_exist_and_be_absolute() {
        assert!(resolve_destination("").is_err());
        assert!(resolve_destination("relative/path").is_err());
        assert!(resolve_destination("/definitely/missing/linkr2/path").is_err());
    }

    #[tokio::test]
    async fn streams_files_with_relative_paths_and_unique_conflicts() {
        let root =
            std::env::temp_dir().join(format!("linkr2-download-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let destination = resolve_destination(&root.to_string_lossy()).unwrap();
        let (addr, server) = serve_once(b"cloud-bytes");
        let outcome = download_items(
            &local_target(addr),
            "bucket",
            &destination,
            &[DownloadItem {
                key: "folder/说明.txt".to_string(),
                name: Some("folder/说明.txt".to_string()),
            }],
        )
        .await;
        server.join().unwrap();
        assert!(outcome.errors.is_empty(), "{:?}", outcome.errors);
        assert_eq!(outcome.saved.len(), 1);
        assert_eq!(outcome.saved[0].relative_path, "folder/说明.txt");
        assert_eq!(
            fs::read(root.join("folder/说明.txt")).unwrap(),
            b"cloud-bytes"
        );

        let (addr, server) = serve_once(b"second-bytes");
        let outcome = download_items(
            &local_target(addr),
            "bucket",
            &destination,
            &[DownloadItem {
                key: "folder/说明.txt".to_string(),
                name: Some("folder/说明.txt".to_string()),
            }],
        )
        .await;
        server.join().unwrap();
        assert_eq!(outcome.saved[0].relative_path, "folder/说明-1.txt");
        fs::remove_dir_all(&root).unwrap();
    }
}
