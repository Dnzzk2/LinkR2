//! Native image, PDF and media elements cannot send our desktop header.
//! The renderer exchanges it for a short-lived grant for one exact, read-only
//! resource. Both the session cookie and the grant are checked on every range.
use super::{authorized, config, error, session_from_headers};
use axum::extract::Request;
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use std::path::Path;

const TTL: u64 = 60 * 60;
const MAX_BATCH: usize = 128;
const APP_POLICY: &str = concat!(
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; ",
    "font-src 'self' data:; img-src 'self' blob: data: https: http://127.0.0.1:*; ",
    "media-src 'self' blob: https: http://127.0.0.1:*; frame-src 'self'; ",
    "connect-src 'self' ipc: http://ipc.localhost https: http://127.0.0.1:* http://localhost:*; ",
    "worker-src 'self' blob:; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'"
);
const FILE_POLICY: &str = "sandbox; default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

fn allowed_path(resource: &str) -> bool {
    let Some((path, query)) = resource.split_once('?') else {
        return false;
    };
    if query.is_empty()
        || resource.contains('#')
        || resource.len() > 16 * 1024
        || !resource.is_ascii()
        || resource.bytes().any(|b| b.is_ascii_control())
    {
        return false;
    }
    if matches!(
        path,
        "/preview-media/local/file" | "/preview-media/local/thumb"
    ) {
        return true;
    }
    let Some((bucket, action)) = path
        .strip_prefix("/preview-media/buckets/")
        .and_then(|s| s.split_once('/'))
    else {
        return false;
    };
    !bucket.is_empty()
        && !matches!(bucket, "." | "..")
        && matches!(action, "thumbnail" | "object/content")
        && query.split('&').any(|pair| {
            pair.strip_prefix("connection=")
                .is_some_and(|id| !id.is_empty())
        })
}

fn signature(session: &str, resource: &str, expires: u64) -> Hmac<Sha256> {
    let mut mac =
        Hmac::<Sha256>::new_from_slice(config().session_secret.as_bytes()).expect("HMAC key");
    mac.update(b"linkr2-media-v1\0");
    mac.update(&expires.to_be_bytes());
    mac.update(session.as_bytes());
    mac.update(b"\0");
    mac.update(resource.as_bytes());
    mac
}

fn sign(session: &str, resource: &str, expires: u64) -> String {
    let tag = signature(session, resource, expires)
        .finalize()
        .into_bytes();
    format!("{resource}&grant={expires}.{}", URL_SAFE_NO_PAD.encode(tag))
}

fn verify(session: &str, uri: &str, now: u64) -> bool {
    let Some((resource, grant)) = uri.rsplit_once("&grant=") else {
        return false;
    };
    let Some((expires, tag)) = grant.split_once('.') else {
        return false;
    };
    let Ok(expires) = expires.parse::<u64>() else {
        return false;
    };
    if expires <= now || !allowed_path(resource) {
        return false;
    }
    let Ok(tag) = URL_SAFE_NO_PAD.decode(tag) else {
        return false;
    };
    signature(session, resource, expires)
        .verify_slice(&tag)
        .is_ok()
}

pub(super) async fn grant(headers: HeaderMap, Json(resources): Json<Vec<String>>) -> Response {
    if !authorized(&headers) {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    }
    if resources.len() > MAX_BATCH || resources.iter().any(|url| !allowed_path(url)) {
        return error(StatusCode::BAD_REQUEST, "无效的媒体预览请求。");
    }
    let Some(session) = session_from_headers(&headers) else {
        return error(StatusCode::UNAUTHORIZED, "会话已失效，请重新解锁。");
    };
    let expires = crate::usage::now_secs() + TTL;
    Json(
        resources
            .iter()
            .map(|url| sign(&session, url, expires))
            .collect::<Vec<_>>(),
    )
    .into_response()
}

pub(super) fn valid_grant(request: &Request) -> bool {
    if !matches!(*request.method(), Method::GET | Method::HEAD)
        || request.headers().contains_key("x-r2-connection")
    {
        return false;
    }
    let Some(session) = session_from_headers(request.headers()) else {
        return false;
    };
    let Some(uri) = request.uri().path_and_query() else {
        return false;
    };
    // Each read handler also checks that the cookie is valid and the vault is unlocked.
    verify(&session, uri.as_str(), crate::usage::now_secs())
}

fn is_file(path: &str) -> bool {
    matches!(path, "/api/local/file" | "/api/local/thumb")
        || (path.starts_with("/api/buckets/")
            && (path.ends_with("/object/content") || path.ends_with("/thumbnail")))
        || path.starts_with("/preview-media/")
}

/// Headers belong on the loopback responses, including errors and SPA fallbacks.
pub(super) async fn security_headers(request: Request, next: Next) -> Response {
    let file = is_file(request.uri().path());
    let api = request.uri().path().starts_with("/api/");
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        "cross-origin-resource-policy",
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(if file { FILE_POLICY } else { APP_POLICY }),
    );
    if file
        || api
        || headers
            .get(header::CONTENT_TYPE)
            .is_some_and(|v| v.as_bytes().starts_with(b"text/html"))
    {
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        );
    }
    if file {
        let mime = headers
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("");
        let inline = matches!(
            mime,
            "image/jpeg"
                | "image/webp"
                | "image/gif"
                | "image/png"
                | "image/bmp"
                | "image/avif"
                | "image/x-icon"
                | "video/mp4"
                | "video/quicktime"
                | "video/webm"
                | "audio/mpeg"
                | "audio/wav"
                | "audio/ogg"
                | "audio/mp4"
                | "audio/flac"
                | "application/pdf"
        );
        // SVG loads as an image subresource. A direct navigation is an attachment
        // with its own no-script sandbox even on clients that ignore disposition.
        headers.insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_static(if inline { "inline" } else { "attachment" }),
        );
    }
    response
}

pub(super) fn single_range(value: &str) -> bool {
    let Some((start, end)) = value.strip_prefix("bytes=").and_then(|s| s.split_once('-')) else {
        return false;
    };
    let number = |s: &str| {
        s.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| s.parse::<u64>().ok())
            .flatten()
    };
    match (start, end) {
        ("", suffix) => number(suffix).is_some_and(|n| n > 0),
        (start, "") => number(start).is_some(),
        _ => number(start).zip(number(end)).is_some_and(|(a, b)| a <= b),
    }
}

/// Do not reflect an object owner's Content-Type or a file's executable MIME.
pub(super) fn content_type(path: &Path) -> HeaderValue {
    let kind = match crate::local_spaces::guess_content_type(path) {
        "application/octet-stream" => match path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "html" | "htm" | "xhtml" | "xml" | "css" | "js" | "mjs" => "text/plain; charset=utf-8",
            "ogg" | "oga" => "audio/ogg",
            "m4a" => "audio/mp4",
            "flac" => "audio/flac",
            _ => "application/octet-stream",
        },
        other => other,
    };
    HeaderValue::from_static(kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_grants_are_session_resource_and_time_bound() {
        let target = "/preview-media/local/file?spaceId=space&relativePath=folder%2Fpic.png";
        let uri = sign("session", target, 100);
        assert!(verify("session", &uri, 99));
        assert!(!verify("other", &uri, 99));
        assert!(!verify("session", &uri.replace("pic", "other"), 99));
        assert!(!verify("session", &uri, 100));
        assert!(!verify(
            "session",
            &sign("session", "/api/vault/backup?a=1", 100),
            99
        ));
        assert!(!allowed_path("/preview-media/buckets/test/thumbnail?key=x"));
        assert!(allowed_path(
            "/preview-media/buckets/test/thumbnail?key=x&connection=abc"
        ));
    }
}
