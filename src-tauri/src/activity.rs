//! Append-only JSONL activity log, compatible with the Node sidecar's
//! activity.jsonl (same fields, same ordering: newest first, capped at 200).

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::{json, Map, Value};

use crate::sigv4;

const TYPES: [&str; 8] = [
    "upload", "download", "delete", "rename", "copy", "move", "mkdir", "archive",
];

/// Concurrent `logActivity` calls (for example a 100-item batch) arrive as
/// parallel HTTP requests. Serialize the append and write each JSON line with
/// one `write_all` so records cannot interleave inside a line and become
/// unreadable in the history.
static ACTIVITY_LOCK: Mutex<()> = Mutex::new(());

fn path() -> PathBuf {
    if let Ok(value) = std::env::var("ACTIVITY_PATH") {
        if !value.trim().is_empty() {
            return PathBuf::from(value);
        }
    }
    crate::vault::vault_path()
        .parent()
        .map(|parent| parent.join("activity.jsonl"))
        .unwrap_or_else(|| PathBuf::from("activity.jsonl"))
}

fn text(input: &Value, name: &str) -> Option<String> {
    input
        .get(name)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

pub fn record(input: &Value) -> Option<Value> {
    let kind = text(input, "type")?;
    if !TYPES.contains(&kind.as_str()) {
        return None;
    }
    let connection_id = text(input, "connectionId")?;
    let bucket = text(input, "bucket")?;

    let mut event = Map::new();
    event.insert("id".into(), json!(uuid::Uuid::new_v4().to_string()));
    event.insert("at".into(), json!(sigv4::now_iso()));
    event.insert("type".into(), json!(kind));
    event.insert(
        "status".into(),
        json!(if input.get("status").and_then(Value::as_str) == Some("failed") {
            "failed"
        } else {
            "success"
        }),
    );
    event.insert("connectionId".into(), json!(connection_id));
    event.insert("bucket".into(), json!(bucket));
    if let Some(key) = text(input, "key") {
        event.insert("key".into(), json!(key.chars().take(1024).collect::<String>()));
    }
    if let Some(source_bucket) = text(input, "sourceBucket") {
        event.insert(
            "sourceBucket".into(),
            json!(source_bucket.chars().take(256).collect::<String>()),
        );
    }
    if let Some(source_key) = text(input, "sourceKey") {
        event.insert(
            "sourceKey".into(),
            json!(source_key.chars().take(1024).collect::<String>()),
        );
    }
    if let Some(size) = input.get("size").and_then(Value::as_f64).filter(|value| *value >= 0.0) {
        event.insert("size".into(), json!(size.floor() as i64));
    }
    if let Some(count) = input.get("count").and_then(Value::as_f64).filter(|value| *value >= 0.0) {
        event.insert("count".into(), json!(count.floor() as i64));
    }
    if let Some(error) = text(input, "error") {
        event.insert("error".into(), json!(error.chars().take(500).collect::<String>()));
    }
    let event = Value::Object(event);
    let changes_content = matches!(
        kind.as_str(),
        "upload" | "delete" | "rename" | "copy" | "move" | "mkdir"
    ) && event.get("status").and_then(Value::as_str) == Some("success");
    crate::usage_overlay::record_activity(&event);
    if changes_content {
        crate::invalidation::content_changed();
    }

    let mut line = serde_json::to_vec(&event).unwrap_or_default();
    line.push(b'\n');
    let _guard = ACTIVITY_LOCK.lock().unwrap_or_else(|poison| poison.into_inner());
    let file = path();
    if let Some(parent) = file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut handle) = OpenOptions::new().create(true).append(true).open(&file) {
        let _ = handle.write_all(&line);
    }
    Some(event)
}

pub fn list(limit: usize, connection: Option<&str>, bucket: Option<&str>, kind: Option<&str>) -> Vec<Value> {
    let _guard = ACTIVITY_LOCK.lock().unwrap_or_else(|poison| poison.into_inner());
    let Ok(raw) = fs::read_to_string(path()) else {
        return Vec::new();
    };
    let mut events: Vec<Value> = raw
        .lines()
        .filter(|line| !line.trim().is_empty())
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter(|event| {
            event.get("id").is_some()
                && event.get("at").is_some()
                && event
                    .get("type")
                    .and_then(Value::as_str)
                    .is_some_and(|value| TYPES.contains(&value))
        })
        .filter(|event| match connection {
            Some(value) => event.get("connectionId").and_then(Value::as_str) == Some(value),
            None => true,
        })
        .filter(|event| match bucket {
            Some(value) => event.get("bucket").and_then(Value::as_str) == Some(value),
            None => true,
        })
        .filter(|event| match kind {
            Some(value) => event.get("type").and_then(Value::as_str) == Some(value),
            None => true,
        })
        .collect();

    let limit = limit.clamp(1, 200);
    if events.len() > limit {
        events = events.split_off(events.len() - limit);
    }
    events.reverse();
    events
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static PATH_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn preserves_explicit_failed_status_and_stage_error() {
        let _guard = PATH_LOCK.lock().unwrap();
        let path = std::env::temp_dir().join(format!(
            "linkr2-activity-test-{}.jsonl",
            uuid::Uuid::new_v4()
        ));
        std::env::set_var("ACTIVITY_PATH", &path);

        let failed = record(&json!({
            "type": "move",
            "connectionId": "conn-1",
            "bucket": "dst",
            "key": "out/a.txt",
            "status": "failed",
            "error": "目标副本已创建，源文件删除未确认：timeout",
        }))
        .expect("failed move must be recorded");
        assert_eq!(failed["status"], "failed");
        assert!(failed["error"]
            .as_str()
            .unwrap()
            .contains("源文件删除未确认"));

        let success = record(&json!({
            "type": "move",
            "connectionId": "conn-1",
            "sourceBucket": "src",
            "sourceKey": "in/b.txt",
            "bucket": "dst",
            "key": "out/b.txt",
        }))
        .expect("successful move must be recorded");
        assert_eq!(success["status"], "success");
        assert_eq!(success["sourceBucket"], "src");
        assert_eq!(success["sourceKey"], "in/b.txt");

        let events = list(10, Some("conn-1"), Some("dst"), Some("move"));
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["status"], "success");
        assert_eq!(events[1]["status"], "failed");
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn concurrent_record_writes_keep_every_json_line_valid() {
        let _guard = PATH_LOCK.lock().unwrap();
        let path = std::env::temp_dir().join(format!(
            "linkr2-activity-concurrent-{}.jsonl",
            uuid::Uuid::new_v4()
        ));
        std::env::set_var("ACTIVITY_PATH", &path);

        let mut handles = Vec::new();
        for worker in 0..40 {
            handles.push(std::thread::spawn(move || {
                for round in 0..3 {
                    record(&json!({
                        "type": "copy",
                        "connectionId": "conn-1",
                        "bucket": "dst",
                        "key": format!("out/{worker}-{round}.txt"),
                    }))
                    .expect("copy activity must be recorded");
                }
            }));
        }
        for handle in handles {
            handle.join().unwrap();
        }

        let raw = fs::read_to_string(&path).expect("activity file must exist");
        let lines: Vec<&str> = raw.lines().filter(|line| !line.trim().is_empty()).collect();
        assert_eq!(lines.len(), 120, "every record must stay on its own line");
        for line in &lines {
            serde_json::from_str::<Value>(line)
                .unwrap_or_else(|cause| panic!("interleaved activity line: {cause}: {line}"));
        }
        let events = list(200, Some("conn-1"), Some("dst"), Some("copy"));
        assert_eq!(events.len(), 120);
        let _ = fs::remove_file(&path);
    }
}
