//! The desktop secret is never served by HTTP. The extension has a separate,
//! deliberately small set of routes and its own paired-origin authorization.
use super::{capture, error, media, random_hex};
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;
use std::sync::Arc;
use subtle::ConstantTimeEq;

const TOKEN_HEADER: &str = "x-linkr2-desktop-token";

#[derive(Clone)]
pub(super) struct Access {
    host: String,
    dev_origin: Option<String>,
    token: Arc<str>,
}

pub(super) fn token_matches(expected: &str, actual: &[u8]) -> bool {
    !expected.is_empty() && bool::from(expected.as_bytes().ct_eq(actual))
}

pub(crate) fn dev_origin() -> Option<String> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let url = std::env::var("R2LAB_URL").ok()?;
    let origin = url.trim().trim_end_matches('/');
    matches!(origin, "http://127.0.0.1:5173" | "http://127.0.0.1:5174").then(|| origin.to_string())
}

impl Access {
    pub(super) fn new(port: u16, token: &str, dev_origin: Option<String>) -> Self {
        Self {
            host: format!("127.0.0.1:{port}"),
            dev_origin,
            token: Arc::from(token),
        }
    }

    fn allows_site(&self, headers: &HeaderMap) -> bool {
        // WebKit can omit both headers on a same-origin GET. Neither header
        // substitutes for proof of possession of the per-launch secret.
        let mut origins = headers.get_all(header::ORIGIN).iter();
        if let Some(value) = origins.next() {
            let Ok(origin) = value.to_str() else {
                return false;
            };
            if origins.next().is_some()
                || !(origin.strip_prefix("http://") == Some(self.host.as_str())
                    || self.dev_origin.as_deref() == Some(origin))
            {
                return false;
            }
        }
        let mut sites = headers.get_all("sec-fetch-site").iter();
        sites.next().map_or(true, |site| {
            matches!(site.as_bytes(), b"same-origin" | b"none") && sites.next().is_none()
        })
    }

    fn allows_desktop(&self, headers: &HeaderMap) -> bool {
        let mut tokens = headers.get_all(TOKEN_HEADER).iter();
        tokens.next().is_some_and(|value| {
            token_matches(&self.token, value.as_bytes()) && tokens.next().is_none()
        })
    }
}

/// Standalone scripts opt in with a token they generate themselves. For manual
/// web development, write a fresh token only to the controlling terminal, never
/// to stdout/stderr logs, HTML, browser storage or a URL. Ignore this variable
/// in the packaged desktop application.
pub(super) fn standalone_token() -> String {
    if let Ok(token) = std::env::var("R2LAB_DESKTOP_TOKEN") {
        assert!(
            token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()),
            "R2LAB_DESKTOP_TOKEN must be 32 random bytes in hex"
        );
        return token;
    }
    let token = random_hex(32);
    #[cfg(unix)]
    {
        use std::io::Write;
        if let Ok(mut tty) = std::fs::OpenOptions::new().write(true).open("/dev/tty") {
            if writeln!(tty, "LinkR2 本次运行的浏览器访问码（请勿分享） {token}").is_ok()
            {
                return token;
            }
        }
    }
    eprintln!("LinkR2: no terminal. Set R2LAB_DESKTOP_TOKEN before starting the standalone API.");
    token
}

pub(super) async fn guard(State(access): State<Access>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    let mut hosts = headers.get_all(header::HOST).iter();
    if hosts.next().map(HeaderValue::as_bytes) != Some(access.host.as_bytes())
        || hosts.next().is_some()
    {
        return error(StatusCode::FORBIDDEN, "非法 Host 请求已被拒绝。");
    }
    let path = request.uri().path();
    if capture::is_capture_path(path) {
        if request.method() == Method::OPTIONS {
            return capture::preflight(&request);
        }
        if let Err(response) = capture::authorize(&request) {
            return capture::with_cors(&request, response);
        }
        let origin = capture::cors_origin(&request);
        let mut response = next.run(request).await;
        capture::with_cors_origin(origin.as_deref(), &mut response);
        return response;
    }

    if path.starts_with("/api/") || path.starts_with("/preview-media/") {
        if !access.allows_site(headers) {
            return error(StatusCode::FORBIDDEN, "跨站请求已被拒绝。");
        }
        if path.starts_with("/preview-media/") {
            if !media::valid_grant(&request) {
                return error(StatusCode::FORBIDDEN, "媒体预览授权已失效。");
            }
        } else if path != "/api/health" && !access.allows_desktop(headers) {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({
                    "code": "DESKTOP_AUTH_REQUIRED",
                    "error": "需要本次运行的桌面访问码。"
                })),
            )
                .into_response();
        }
    }
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use tower::ServiceExt;

    async fn status(path: &str, method: Method, headers: &[(&str, &str)]) -> StatusCode {
        let mut builder = Request::builder().method(method).uri(path);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        super::super::router(Access::new(8793, "test-token", None))
            .oneshot(builder.body(Body::empty()).unwrap())
            .await
            .unwrap()
            .status()
    }

    #[tokio::test]
    async fn only_the_bound_listener_and_same_origin_are_accepted() {
        let host = ("host", "127.0.0.1:8793");
        let token = (TOKEN_HEADER, "test-token");
        let health = "/api/health";
        for bad in [
            vec![],
            vec![("host", "127.0.0.1:8788")],
            vec![host, host],
            vec![host, ("origin", "http://127.0.0.1:5174")],
            vec![host, ("origin", "null")],
            vec![host, ("sec-fetch-site", "same-site")],
        ] {
            assert_eq!(
                status(health, Method::GET, &bad).await,
                StatusCode::FORBIDDEN
            );
        }
        assert_eq!(status(health, Method::GET, &[host]).await, StatusCode::OK);
        let valid = [
            host,
            token,
            ("origin", "http://127.0.0.1:8793"),
            ("sec-fetch-site", "same-origin"),
        ];
        assert_eq!(
            status("/api/test", Method::GET, &valid).await,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            status("/api/test", Method::GET, &[host, token, token]).await,
            StatusCode::FORBIDDEN
        );
        let dev = Access::new(8793, "test-token", Some("http://127.0.0.1:5174".into()));
        let mut headers = HeaderMap::new();
        headers.insert(
            header::ORIGIN,
            HeaderValue::from_static("http://127.0.0.1:5174"),
        );
        assert!(dev.allows_site(&headers));
    }

    #[tokio::test]
    async fn sensitive_routes_require_a_desktop_token_even_before_setup() {
        let host = ("host", "127.0.0.1:8793");
        for path in [
            "/api/vault/setup",
            "/api/vault/unlock",
            "/api/vault/unlock/biometrics",
            "/api/vault/lock",
            "/api/logout",
            "/api/vault/backup/restore",
            "/api/desktop/sync-session",
            "/api/desktop/window",
            "/api/quick-upload/pair",
            "/api/media",
            "/api/capture/unknown",
        ] {
            assert_eq!(
                status(path, Method::POST, &[host]).await,
                StatusCode::FORBIDDEN,
                "{path}"
            );
        }
        for path in [
            "/api/auth/status",
            "/api/vault/backup",
            "/api/local/file",
            "/api/local/thumb",
            "/api/buckets/test/thumbnail",
            "/preview-media/local/file",
        ] {
            assert_eq!(
                status(path, Method::GET, &[host, (TOKEN_HEADER, "invalid")]).await,
                StatusCode::FORBIDDEN,
                "{path}"
            );
        }
    }
}
