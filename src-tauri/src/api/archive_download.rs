//! A slow or failed upstream never produces a partial HTTP 200 archive.
//! Bound both outstanding chunks and the number of concurrent encoders.
use super::{archive, error, s3, vault};
use axum::body::{Body, Bytes};
use axum::http::StatusCode;
use axum::response::Response;
use futures_util::stream;
use std::{collections::HashSet, fs::File, io};
use tokio::{io::AsyncReadExt, sync::mpsc};

fn archive_error(issue: io::Error) -> Response {
    if issue.kind() == io::ErrorKind::InvalidData && issue.to_string() == archive::TOO_LARGE {
        return error(StatusCode::PAYLOAD_TOO_LARGE, archive::TOO_LARGE);
    }
    error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "无法创建 ZIP，请检查临时磁盘空间。",
    )
}

fn interrupted(_: tokio::task::JoinError) -> Response {
    error(StatusCode::INTERNAL_SERVER_ERROR, "ZIP 打包中断，请重试。")
}

pub(super) async fn stage(
    target: &vault::Target,
    bucket: &str,
    keys: &[String],
    prefix: &str,
) -> Result<(Body, u64), Response> {
    let _slot = crate::rate_limit::acquire_lane("archive:compress", 2).await;
    // On Unix tempfile() immediately unlinks its private file. Dropping any
    // request, encoder, or response closes its handle without a cleanup task.
    let file = tokio::task::spawn_blocking(tempfile::tempfile)
        .await
        .map_err(interrupted)?
        .map_err(archive_error)?;
    let mut builder = archive::ZipBuilder::new(file);
    let mut seen = HashSet::new();
    for key in keys {
        let (mut source, _permit) = s3::send_object_get(target, bucket, key, None)
            .await
            .map_err(|cause| {
                let (status, message) = cause.into_parts();
                error(status, &message)
            })?;
        if source.status() != StatusCode::OK {
            return Err(error(
                StatusCode::BAD_GATEWAY,
                "未收到完整文件，已停止打包。",
            ));
        }
        let remaining = builder.remaining();
        let expected = source.content_length();
        if expected.is_some_and(|size| size > remaining) {
            return Err(error(StatusCode::PAYLOAD_TOO_LARGE, archive::TOO_LARGE));
        }
        let name = archive::deduplicate_name(key, prefix, &mut seen);
        let (tx, mut rx) = mpsc::channel::<Bytes>(4);
        let worker = tokio::task::spawn_blocking(move || {
            builder.add_file(name, std::iter::from_fn(|| rx.blocking_recv()))?;
            Ok::<_, io::Error>(builder)
        });
        let mut received = 0u64;
        while let Some(bytes) = source
            .chunk()
            .await
            .map_err(|_| error(StatusCode::BAD_GATEWAY, "未收到完整文件，已停止打包。"))?
        {
            received = received.saturating_add(bytes.len() as u64);
            if received > remaining {
                return Err(error(StatusCode::PAYLOAD_TOO_LARGE, archive::TOO_LARGE));
            }
            if tx.send(bytes).await.is_err() {
                break;
            }
        }
        drop(tx);
        builder = worker.await.map_err(interrupted)?.map_err(archive_error)?;
        if expected.is_some_and(|len| received != len) {
            return Err(error(
                StatusCode::BAD_GATEWAY,
                "未收到完整文件，已停止打包。",
            ));
        }
    }
    let (file, size) = tokio::task::spawn_blocking(move || builder.finish())
        .await
        .map_err(interrupted)?
        .map_err(archive_error)?;
    Ok((file_body(file), size))
}

fn file_body(file: File) -> Body {
    let file = tokio::fs::File::from_std(file);
    Body::from_stream(stream::try_unfold(file, |mut file| async move {
        let mut buf = vec![0u8; 128 * 1024];
        let n = file.read(&mut buf).await?;
        buf.truncate(n);
        Ok::<_, io::Error>((n != 0).then_some((Bytes::from(buf), file)))
    }))
}
