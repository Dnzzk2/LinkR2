//! Batch copy/move execution as a standalone service.
//!
//! The API layer parses the request and records usage/thumbnail side effects;
//! everything that decides what happened to each key lives here so partial
//! failures can be exercised with a fake storage client.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;

use serde::Serialize;

use crate::{s3, vault};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BatchTransferStatus {
    Copied,
    Moved,
    CopyFailed,
    SourceDeleteFailed,
}

impl BatchTransferStatus {
    /// The target object was written, even if deleting the source failed.
    pub fn target_written(self) -> bool {
        matches!(self, Self::Copied | Self::Moved | Self::SourceDeleteFailed)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchTransferItem {
    pub from: String,
    pub to: String,
    pub status: BatchTransferStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BatchTransferCopied {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BatchTransferFailure {
    pub key: String,
    pub error: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchTransferOutput {
    pub items: Vec<BatchTransferItem>,
    pub copied: Vec<BatchTransferCopied>,
    pub failed: Vec<BatchTransferFailure>,
    pub deleted: usize,
    pub delete_failed: usize,
    #[serde(rename = "move")]
    pub move_requested: bool,
    pub target_bucket: String,
}

impl BatchTransferOutput {
    fn from_items(items: Vec<BatchTransferItem>, move_requested: bool, target_bucket: &str) -> Self {
        let copied = items
            .iter()
            .filter(|item| item.status.target_written())
            .map(|item| BatchTransferCopied {
                from: item.from.clone(),
                to: item.to.clone(),
            })
            .collect();
        let failed = items
            .iter()
            .filter(|item| item.status == BatchTransferStatus::CopyFailed)
            .map(|item| BatchTransferFailure {
                key: item.from.clone(),
                error: item.error.clone().unwrap_or_default(),
            })
            .collect();
        let deleted = items
            .iter()
            .filter(|item| item.status == BatchTransferStatus::Moved)
            .count();
        let delete_failed = items
            .iter()
            .filter(|item| item.status == BatchTransferStatus::SourceDeleteFailed)
            .count();
        Self {
            items,
            copied,
            failed,
            deleted,
            delete_failed,
            move_requested,
            target_bucket: target_bucket.to_string(),
        }
    }
}

/// The storage operations batch transfer needs. Tests replace this with a fake
/// that fails selected keys without touching the network.
pub trait BatchTransferClient: Sync {
    fn copy<'a>(
        &'a self,
        source_bucket: &'a str,
        source_key: &'a str,
        target_bucket: &'a str,
        target_key: &'a str,
        if_none_match: bool,
    ) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>>;

    fn delete<'a>(
        &'a self,
        bucket: &'a str,
        key: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>>;
}

/// Production adapter over the existing S3 client.
pub struct S3BatchTransferClient<'a> {
    pub target: &'a vault::Target,
}

impl BatchTransferClient for S3BatchTransferClient<'_> {
    fn copy<'a>(
        &'a self,
        source_bucket: &'a str,
        source_key: &'a str,
        target_bucket: &'a str,
        target_key: &'a str,
        if_none_match: bool,
    ) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>> {
        let target = self.target;
        Box::pin(async move {
            s3::guarded_copy(
                target,
                source_bucket,
                source_key,
                target_bucket,
                target_key,
                if_none_match,
            )
            .await
            .map_err(s3::CopyError::message)
        })
    }

    fn delete<'a>(
        &'a self,
        bucket: &'a str,
        key: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>> {
        let _ = (bucket, key);
        Box::pin(async { Err("无法确认源文件版本，已保留源文件。".into()) })
    }
}

fn destination_for(key: &str, target_prefix: &str) -> String {
    let name = key.rsplit('/').next().unwrap_or(key);
    format!("{target_prefix}{name}")
}

/// One logical copy/move with an explicit destination. Drag-to-folder can
/// resolve a same-name conflict to a new key before this layer, while explicit
/// overwrite keeps destination conditions off for that item only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BatchTransferInput {
    pub from: String,
    pub to: String,
    pub if_none_match: bool,
}

/// Execute a copy or move. Every input key receives exactly one item result;
/// colliding destinations are rejected before any write or delete happens.
pub async fn execute_batch_transfer(
    client: &dyn BatchTransferClient,
    source_bucket: &str,
    source_keys: &[String],
    target_bucket: &str,
    target_prefix: &str,
    move_requested: bool,
) -> BatchTransferOutput {
    let mut keys: Vec<&str> = Vec::new();
    for key in source_keys {
        if !keys.contains(&key.as_str()) {
            keys.push(key.as_str());
        }
    }
    let inputs: Vec<BatchTransferInput> = keys
        .into_iter()
        .map(|key| BatchTransferInput {
            from: key.to_string(),
            to: destination_for(key, target_prefix),
            if_none_match: false,
        })
        .collect();
    execute_batch_transfer_inputs(client, source_bucket, &inputs, target_bucket, move_requested)
        .await
}

pub async fn execute_batch_transfer_inputs(
    client: &dyn BatchTransferClient,
    source_bucket: &str,
    inputs: &[BatchTransferInput],
    target_bucket: &str,
    move_requested: bool,
) -> BatchTransferOutput {
    let mut groups: HashMap<String, Vec<&str>> = HashMap::new();
    for input in inputs {
        groups
            .entry(input.to.clone())
            .or_default()
            .push(input.from.as_str());
    }
    let collisions: HashMap<String, Vec<&str>> = groups
        .into_iter()
        .filter(|(_, sources)| sources.len() > 1)
        .collect();

    let mut items: Vec<BatchTransferItem> = Vec::new();
    for input in inputs {
        let key = input.from.as_str();
        let destination = input.to.as_str();
        if let Some(sources) = collisions.get(destination) {
            let sources = sources
                .iter()
                .map(|source| format!("`{source}`"))
                .collect::<Vec<_>>()
                .join("、");
            items.push(BatchTransferItem {
                from: key.to_string(),
                to: destination.to_string(),
                status: BatchTransferStatus::CopyFailed,
                error: Some(format!(
                    "多个源文件映射到同一目标 `{destination}`：{sources}。已阻止写入与删除，请调整目标目录。"
                )),
            });
            continue;
        }

        if target_bucket == source_bucket && destination == key {
            items.push(BatchTransferItem {
                from: key.to_string(),
                to: destination.to_string(),
                status: BatchTransferStatus::CopyFailed,
                error: Some("目标路径与源文件相同。".to_string()),
            });
            continue;
        }

        match client
            .copy(
                source_bucket,
                key,
                target_bucket,
                destination,
                input.if_none_match,
            )
            .await
        {
            Err(error) => {
                let error = if input.if_none_match
                    && is_precondition_failure(&error)
                    && !error.contains("未覆盖目标")
                {
                    format!(
                        "目标 {target_bucket}/{destination} 在检查后出现同名对象（412 PreconditionFailed），未覆盖目标，已保留源文件；请重新检查冲突后再试。原始错误：{error}"
                    )
                } else {
                    error
                };
                items.push(BatchTransferItem {
                    from: key.to_string(),
                    to: destination.to_string(),
                    status: BatchTransferStatus::CopyFailed,
                    error: Some(error),
                });
            }
            Ok(()) => {
                if !move_requested {
                    items.push(BatchTransferItem {
                        from: key.to_string(),
                        to: destination.to_string(),
                        status: BatchTransferStatus::Copied,
                        error: None,
                    });
                    continue;
                }
                match client.delete(source_bucket, key).await {
                    Ok(()) => items.push(BatchTransferItem {
                        from: key.to_string(),
                        to: destination.to_string(),
                        status: BatchTransferStatus::Moved,
                        error: None,
                    }),
                    Err(error) => items.push(BatchTransferItem {
                        from: key.to_string(),
                        to: destination.to_string(),
                        status: BatchTransferStatus::SourceDeleteFailed,
                        error: Some(format!(
                            "目标副本已创建，但未能确认原文件是否已删除：{error}"
                        )),
                    }),
                }
            }
        }
    }

    BatchTransferOutput::from_items(items, move_requested, target_bucket)
}

fn is_precondition_failure(error: &str) -> bool {
    error.contains("PreconditionFailed") || error.contains("412")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    struct FakeClient {
        copies: Mutex<Vec<(String, String, bool)>>,
        deletes: Mutex<Vec<String>>,
        fail_copy: Mutex<Vec<String>>,
        fail_delete: Mutex<Vec<String>>,
        copy_errors: Mutex<HashMap<String, String>>,
    }

    impl FakeClient {
        fn with_failures(copy_keys: &[&str], delete_keys: &[&str]) -> Self {
            Self {
                fail_copy: Mutex::new(copy_keys.iter().map(|key| key.to_string()).collect()),
                fail_delete: Mutex::new(delete_keys.iter().map(|key| key.to_string()).collect()),
                ..Self::default()
            }
        }

        fn copies(&self) -> Vec<(String, String, bool)> {
            self.copies.lock().unwrap().clone()
        }

        fn deletes(&self) -> Vec<String> {
            self.deletes.lock().unwrap().clone()
        }
    }

    impl BatchTransferClient for FakeClient {
        fn copy<'a>(
            &'a self,
            _source_bucket: &'a str,
            source_key: &'a str,
            _target_bucket: &'a str,
            target_key: &'a str,
            if_none_match: bool,
        ) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>> {
            Box::pin(async move {
                self.copies
                    .lock()
                    .unwrap()
                    .push((source_key.to_string(), target_key.to_string(), if_none_match));
                if let Some(error) = self
                    .copy_errors
                    .lock()
                    .unwrap()
                    .get(source_key)
                    .cloned()
                {
                    return Err(error);
                }
                if self
                    .fail_copy
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|key| key == source_key)
                {
                    return Err("simulated copy failure".to_string());
                }
                Ok(())
            })
        }

        fn delete<'a>(
            &'a self,
            _bucket: &'a str,
            key: &'a str,
        ) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>> {
            Box::pin(async move {
                self.deletes.lock().unwrap().push(key.to_string());
                if self
                    .fail_delete
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|failed| failed == key)
                {
                    return Err("simulated delete failure".to_string());
                }
                Ok(())
            })
        }
    }

    fn keys(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| item.to_string()).collect()
    }

    #[tokio::test]
    async fn move_reports_copy_failure_and_source_delete_failure_separately() {
        let client = FakeClient::with_failures(&["b.txt"], &["c.txt"]);
        let result = execute_batch_transfer(
            &client,
            "src",
            &keys(&["a.txt", "b.txt", "c.txt"]),
            "dst",
            "out/",
            true,
        )
        .await;

        assert_eq!(result.deleted, 1);
        assert_eq!(result.delete_failed, 1);
        assert_eq!(result.copied.len(), 2);
        assert_eq!(result.failed.len(), 1);
        assert_eq!(result.items.len(), 3);
        assert_eq!(result.items[0].status, BatchTransferStatus::Moved);
        assert_eq!(result.items[1].status, BatchTransferStatus::CopyFailed);
        assert_eq!(result.items[2].status, BatchTransferStatus::SourceDeleteFailed);
        // B never reached the delete step; C's source is kept because deletion failed.
        assert_eq!(client.deletes(), vec!["a.txt".to_string(), "c.txt".to_string()]);
        assert_eq!(result.items[2].to, "out/c.txt");
        assert!(result.items[2]
            .error
            .as_deref()
            .unwrap()
            .contains("未能确认原文件是否已删除"));
    }

    #[tokio::test]
    async fn ambiguous_delete_failure_is_not_retried_or_counted_as_moved() {
        let client = FakeClient::with_failures(&[], &["a.txt"]);
        let result = execute_batch_transfer(
            &client,
            "src",
            &keys(&["a.txt"]),
            "dst",
            "out/",
            true,
        )
        .await;

        assert_eq!(
            client.deletes(),
            vec!["a.txt".to_string()],
            "an ambiguous delete response must be sent exactly once"
        );
        assert_eq!(result.deleted, 0);
        assert_eq!(result.delete_failed, 1);
        assert_eq!(result.items.len(), 1);
        assert_eq!(
            result.items[0].status,
            BatchTransferStatus::SourceDeleteFailed
        );
        assert_eq!(result.items[0].to, "out/a.txt");
    }

    #[tokio::test]
    async fn copy_leaves_sources_alone_and_reports_zero_moves() {
        let client = FakeClient::default();
        let result = execute_batch_transfer(
            &client,
            "src",
            &keys(&["a.txt", "b.txt"]),
            "dst",
            "",
            false,
        )
        .await;

        assert_eq!(result.deleted, 0);
        assert_eq!(result.delete_failed, 0);
        assert!(client.deletes().is_empty());
        assert_eq!(result.copied.len(), 2);
        assert!(!result.move_requested);
        assert!(result
            .items
            .iter()
            .all(|item| item.status == BatchTransferStatus::Copied));
    }

    #[tokio::test]
    async fn colliding_destinations_are_blocked_before_copy_or_delete() {
        let client = FakeClient::default();
        let result = execute_batch_transfer(
            &client,
            "src",
            &keys(&["a/photo.jpg", "b/photo.jpg"]),
            "dst",
            "out/",
            true,
        )
        .await;

        assert!(client.copies().is_empty());
        assert!(client.deletes().is_empty());
        assert_eq!(result.failed.len(), 2);
        assert_eq!(result.copied.len(), 0);
        for item in &result.items {
            assert_eq!(item.status, BatchTransferStatus::CopyFailed);
            let error = item.error.as_deref().unwrap();
            assert!(error.contains("a/photo.jpg"));
            assert!(error.contains("b/photo.jpg"));
            assert!(error.contains("out/photo.jpg"));
        }
    }

    #[tokio::test]
    async fn unchanged_destination_is_not_copied() {
        let client = FakeClient::default();
        let result = execute_batch_transfer(
            &client,
            "src",
            &keys(&["a.txt"]),
            "src",
            "",
            true,
        )
        .await;
        assert!(client.copies().is_empty());
        assert_eq!(result.items[0].status, BatchTransferStatus::CopyFailed);
    }

    #[tokio::test]
    async fn unconfirmed_copy_result_never_deletes_any_source() {
        let client = FakeClient::default();
        client.copy_errors.lock().unwrap().insert(
            "a.txt".to_string(),
            "无法确认复制成功：S3 返回了 Error: InternalError。已保留源文件".to_string(),
        );
        client.copy_errors.lock().unwrap().insert(
            "b.txt".to_string(),
            "无法确认复制成功：响应 XML 被截断。已保留源文件".to_string(),
        );
        let result = execute_batch_transfer(
            &client,
            "src",
            &keys(&["a.txt", "b.txt"]),
            "dst",
            "out/",
            true,
        )
        .await;

        assert_eq!(client.deletes().len(), 0, "unconfirmed copies must not delete sources");
        assert!(client.deletes().is_empty());
        assert_eq!(result.deleted, 0);
        assert_eq!(result.copied.len(), 0);
        assert_eq!(result.failed.len(), 2);
        assert!(result
            .items
            .iter()
            .all(|item| item.status == BatchTransferStatus::CopyFailed));
    }

    #[tokio::test]
    async fn explicit_inputs_carry_conditional_writes_per_item() {
        let client = FakeClient::default();
        let result = execute_batch_transfer_inputs(
            &client,
            "src",
            &[
                BatchTransferInput {
                    from: "a.txt".to_string(),
                    to: "out/a.txt".to_string(),
                    if_none_match: true,
                },
                BatchTransferInput {
                    from: "b.txt".to_string(),
                    to: "out/b.txt".to_string(),
                    if_none_match: false,
                },
            ],
            "dst",
            true,
        )
        .await;

        assert_eq!(
            client.copies(),
            vec![
                ("a.txt".to_string(), "out/a.txt".to_string(), true),
                ("b.txt".to_string(), "out/b.txt".to_string(), false),
            ]
        );
        assert!(result.items.iter().all(|item| item.status == BatchTransferStatus::Moved));
    }

    #[tokio::test]
    async fn precondition_failure_keeps_the_source_and_explains_the_conflict() {
        let client = FakeClient::default();
        client.copy_errors.lock().unwrap().insert(
            "a.txt".to_string(),
            "S3 412 (PreconditionFailed): destination exists".to_string(),
        );
        let result = execute_batch_transfer_inputs(
            &client,
            "src",
            &[BatchTransferInput {
                from: "a.txt".to_string(),
                to: "out/a.txt".to_string(),
                if_none_match: true,
            }],
            "dst",
            true,
        )
        .await;

        assert!(client.deletes().is_empty());
        assert_eq!(result.items[0].status, BatchTransferStatus::CopyFailed);
        let error = result.items[0].error.as_deref().unwrap();
        assert!(error.contains("412"), "{error}");
        assert!(error.contains("未覆盖目标"), "{error}");
        assert!(error.contains("已保留源文件"), "{error}");
    }
}
