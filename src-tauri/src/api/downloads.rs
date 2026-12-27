//! Only the current session may ask Finder to select a recently saved file.
//! The renderer supplies an opaque ID. Never take a native path from this route.
use super::{authorized, desktop_native, error, session_from_headers};
use crate::{download_to_folder::DownloadOutcome, local_spaces, sigv4};
use axum::{
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::VecDeque,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};

const LIFETIME: Duration = Duration::from_secs(30 * 60);
const CAPACITY: usize = 1000;
static RECENT: Mutex<VecDeque<Record>> = Mutex::new(VecDeque::new());

#[derive(Clone)]
struct Record {
    id: String,
    owner: String,
    saved: Instant,
    path: PathBuf,
    version: String,
}

impl Record {
    fn matches(&self, id: &str, owner: &str) -> bool {
        self.id == id && self.owner == owner && self.saved.elapsed() < LIFETIME
    }

    fn current(&self) -> bool {
        self.path.canonicalize().is_ok_and(|path| path == self.path)
            && self.path.symlink_metadata().is_ok_and(|meta| {
                meta.is_file() && local_spaces::entry_version(&meta) == self.version
            })
    }
}

pub(crate) fn clear() {
    if let Ok(mut items) = RECENT.lock() {
        items.clear();
    }
}

fn owner(headers: &HeaderMap) -> Option<String> {
    session_from_headers(headers).map(|value| sigv4::sha256_hex(value.as_bytes()))
}

pub(super) fn remember(headers: &HeaderMap, outcome: &mut DownloadOutcome) {
    let Some(owner) = owner(headers) else { return };
    let Ok(mut items) = RECENT.lock() else { return };
    if !authorized(headers) {
        return;
    }
    items.retain(|item| item.saved.elapsed() < LIFETIME);
    for file in &mut outcome.saved {
        let Some(version) = file.version.take() else {
            continue;
        };
        let id = uuid::Uuid::new_v4().to_string();
        if items.len() == CAPACITY {
            items.pop_front();
        }
        items.push_back(Record {
            id: id.clone(),
            owner: owner.clone(),
            saved: Instant::now(),
            path: file.path.clone(),
            version,
        });
        file.reveal_id = Some(id);
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Reveal {
    id: String,
}

pub(super) async fn reveal(headers: HeaderMap, Json(body): Json<Reveal>) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    }
    let Some(owner) = owner(&headers) else {
        return error(StatusCode::UNAUTHORIZED, "请先解锁 LinkR2。");
    };
    let record = RECENT.lock().ok().and_then(|items| {
        items
            .iter()
            .find(|item| item.matches(&body.id, &owner))
            .cloned()
    });
    let Some(record) = record else {
        return error(StatusCode::GONE, "定位已过期，请复制文件路径。");
    };
    let result = tokio::task::spawn_blocking(move || {
        if !record.current() || !authorized(&headers) {
            return Err("文件已移动或更改，请核对路径。".to_string());
        }
        desktop_native::reveal_in_finder(&record.path)
    })
    .await;
    match result {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(message)) => error(StatusCode::CONFLICT, &message),
        Err(_) => error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "无法在 Finder 中打开该路径。",
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reveal_binds_owner_deadline_and_file_version() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().canonicalize().unwrap().join("saved");
        std::fs::write(&path, "one").unwrap();
        let mut item = Record {
            id: "saved-id".into(),
            owner: "session".into(),
            saved: Instant::now(),
            version: local_spaces::entry_version(&path.metadata().unwrap()),
            path: path.clone(),
        };
        assert!(item.matches("saved-id", "session"));
        assert!(!item.matches("wrong", "session"));
        assert!(!item.matches("saved-id", "other"));
        item.saved -= LIFETIME;
        assert!(!item.matches("saved-id", "session"));
        assert!(item.current());
        std::fs::write(&path, "replaced").unwrap();
        assert!(!item.current());
        std::fs::remove_file(&path).unwrap();
        assert!(!item.current());
        #[cfg(unix)]
        {
            std::fs::write(folder.path().join("other"), "one").unwrap();
            std::os::unix::fs::symlink("other", &path).unwrap();
            assert!(!item.current());
        }
    }
}
