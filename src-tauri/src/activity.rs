//! Append-only JSONL activity log, compatible with the Node sidecar's
//! activity.jsonl (same fields, same ordering: newest first, capped at 200).

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;

use serde_json::{json, Map, Value};

use crate::sigv4;

const TYPES: [&str; 8] = [
    "upload", "download", "delete", "rename", "copy", "move", "mkdir", "archive",
];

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

    let file = path();
    if let Some(parent) = file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut handle) = OpenOptions::new().create(true).append(true).open(&file) {
        let _ = writeln!(handle, "{}", serde_json::to_string(&event).unwrap_or_default());
    }
    Some(event)
}

pub fn list(limit: usize, connection: Option<&str>, bucket: Option<&str>, kind: Option<&str>) -> Vec<Value> {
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
