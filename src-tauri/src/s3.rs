//! Minimal S3 client: signed GET/POST/DELETE plus presigned part URLs, with
//! responses reshaped into the JSON the UI expects.

use tokio::io::AsyncWriteExt;
use crate::http_clients;

use quick_xml::events::Event;
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::rate_limit;
use crate::sigv4;
use crate::vault::Target;

pub struct BucketInfo {
    pub name: String,
    pub creation_date: Option<String>,
}

pub struct ObjectEntry {
    pub key: String,
    pub size: u64,
    pub last_modified: String,
    pub etag: Option<String>,
}

pub struct ObjectListing {
    pub folders: Vec<String>,
    pub files: Vec<ObjectEntry>,
    pub next_token: Option<String>,
}

pub struct SearchPage {
    pub files: Vec<ObjectEntry>,
    pub scanned: usize,
    pub next_token: Option<String>,
}

pub struct UploadPart {
    pub part_number: u32,
    pub size: u64,
    pub etag: Option<String>,
}

pub struct IncompleteUpload {
    pub key: String,
    pub upload_id: String,
    pub initiated: String,
}

pub struct ObjectMetadataUpdate {
    pub content_type: Option<String>,
    pub cache_control: Option<String>,
    pub content_disposition: Option<String>,
    pub content_encoding: Option<String>,
    pub metadata: Vec<(String, String)>,
}

fn host_of(endpoint: &str) -> Option<String> {
    let rest = endpoint.trim().split("://").last()?;
    let host = rest.split('/').next()?;
    (!host.is_empty()).then(|| host.to_string())
}

/// Object keys are user data: they must be percent-encoded in both the URL and
/// the canonical request, or keys with spaces/brackets fail signature checks.
fn object_path(bucket: &str, key: &str) -> String {
    format!("/{bucket}/{}", sigv4::uri_encode(key, false))
}

fn query_string(params: &[(String, String)]) -> String {
    let mut encoded: Vec<(String, String)> = params
        .iter()
        .map(|(key, value)| (sigv4::uri_encode(key, true), sigv4::uri_encode(value, true)))
        .collect();
    encoded.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    encoded
        .iter()
        .map(|(key, value)| format!("{key}={value}"))
        .collect::<Vec<_>>()
        .join("&")
}

#[derive(Debug)]
struct RawS3Response {
    status: reqwest::StatusCode,
    retry_after: Option<String>,
    etag: Option<String>,
    body: String,
}

async fn send_once(
    method: &reqwest::Method,
    url: &str,
    headers: &[(String, String)],
    body: Option<&Vec<u8>>,
    is_write_body: bool,
) -> Result<RawS3Response, String> {
    let client = if body.is_some() { http_clients::transfer() } else { http_clients::metadata() };
    let mut request = client.request(method.clone(), url);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    if let Some(body) = body {
        request = request
            .header(reqwest::header::CONTENT_LENGTH, body.len())
            .body(body.clone());
    } else if is_write_body {
        request = request.header(reqwest::header::CONTENT_LENGTH, 0);
    }
    let response = request.send().await.map_err(|cause| cause.to_string())?;
    let status = response.status();
    let retry_after = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let etag = response
        .headers()
        .get("etag")
        .and_then(|value| value.to_str().ok())
        .and_then(strong_tag)
        .map(str::to_owned);
    let body = response.text().await.map_err(|cause| cause.to_string())?;
    Ok(RawS3Response {
        status,
        retry_after,
        etag,
        body,
    })
}

async fn send_response(
    target: &Target,
    method: &str,
    path: &str,
    params: &[(String, String)],
    body: Option<Vec<u8>>,
    extra_headers: &[(String, String)],
) -> Result<RawS3Response, String> {
    let host = host_of(&target.endpoint).ok_or_else(|| "Endpoint 无效。".to_string())?;
    let query = query_string(params);
    let payload_hash = sigv4::sha256_hex(body.as_deref().unwrap_or(b""));
    let extra = extra_headers.to_vec();

    let scheme = sigv4::scheme_of(&target.endpoint);
    let url = if query.is_empty() {
        format!("{scheme}://{host}{path}")
    } else {
        format!("{scheme}://{host}{path}?{query}")
    };

    let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| "方法无效。".to_string())?;
    let is_write_body = matches!(method, reqwest::Method::PUT | reqwest::Method::POST);
    let is_read = matches!(method, reqwest::Method::GET | reqwest::Method::HEAD);
    let is_write = matches!(
        method,
        reqwest::Method::PUT | reqwest::Method::POST | reqwest::Method::DELETE
    );
    let attempts = if is_read {
        rate_limit::MAX_ATTEMPTS
    } else {
        1
    };
    let account = rate_limit::account_key_for_connection(&target.connection_id);
    let lane = if is_read {
        format!("{account}:r2-object-read")
    } else {
        format!("{account}:r2-object-write")
    };
    let limit = if is_read {
        rate_limit::R2_READ_CONCURRENCY
    } else {
        rate_limit::R2_WRITE_CONCURRENCY
    };
    let write_key = format!("{account}:{}", path);
    let mut last_error = String::new();

    for attempt in 0..attempts {
        let permit = rate_limit::acquire_lane(&lane, limit).await;
        let write_guard = if is_write {
            Some(rate_limit::lock_write_key(&write_key).await)
        } else {
            None
        };
        let headers = sigv4::signed_headers(
            method.as_str(),
            &host,
            path,
            &query,
            &target.region,
            &target.access_key_id,
            &target.secret_access_key,
            &payload_hash,
            &extra,
        );
        let result = send_once(&method, &url, &headers, body.as_ref(), is_write_body).await;
        drop(write_guard);
        drop(permit);

        match result {
            Ok(response) => {
                if is_read
                    && rate_limit::retryable_status(response.status.as_u16())
                    && attempt + 1 < attempts
                {
                    let wait =
                        rate_limit::retry_delay(attempt as u32, response.retry_after.as_deref());
                    tokio::time::sleep(wait).await;
                    continue;
                }
                return Ok(response);
            }
            Err(cause) => {
                last_error = cause;
                if is_read && attempt + 1 < attempts {
                    let wait = rate_limit::backoff_delay(
                        attempt as u32,
                        rate_limit::BASE_RETRY_DELAY_MS,
                        rand::random::<f64>(),
                    );
                    tokio::time::sleep(wait).await;
                    continue;
                }
                return Err(last_error);
            }
        }
    }
    Err(last_error)
}

async fn send(
    target: &Target,
    method: &str,
    path: &str,
    params: &[(String, String)],
    body: Option<Vec<u8>>,
    extra_headers: &[(String, String)],
) -> Result<String, String> {
    let response =
        send_response(target, method, path, params, body, extra_headers).await?;
    if response.status.is_success() {
        return Ok(response.body);
    }
    let mut message = format_s3_error(response.status.as_u16(), &response.body);
    if let Some(value) = response.retry_after {
        message.push_str(&format!("（Retry-After: {value}）"));
    }
    Err(message)
}

/// Extract `<Code>` and `<Message>` from an S3 XML error body so the UI never
/// displays raw `<?xml ...>` tags.
pub fn format_s3_error(status: u16, body: &str) -> String {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        if status == 401 {
            return "R2 认证失败（401 Unauthorized）：请检查 S3 Access Key / Secret Key 或 Token 权限。".to_string();
        }
        return format!("S3 {status}");
    }
    let mut reader = Reader::from_str(trimmed);
    let mut current: Option<String> = None;
    let mut code: Option<String> = None;
    let mut message: Option<String> = None;
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                let tag = tag_name(event.name().as_ref());
                if tag == "Code" || tag == "Message" {
                    current = Some(tag);
                }
            }
            Ok(Event::Text(event)) => {
                if let Some(tag) = current.as_deref() {
                    let text = event.unescape().unwrap_or_default().trim().to_string();
                    if !text.is_empty() {
                        if tag == "Code" && code.is_none() {
                            code = Some(text);
                        } else if tag == "Message" && message.is_none() {
                            message = Some(text);
                        }
                    }
                }
            }
            Ok(Event::End(_)) => current = None,
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    match code.as_deref() {
        Some("AccessDenied") => {
            "访问被拒绝（403 AccessDenied）：当前 R2 密钥权限不足或受 Bucket 限制。".to_string()
        }
        Some("InvalidAccessKeyId") => "Access Key ID 无效（403 InvalidAccessKeyId）。".to_string(),
        Some("SignatureDoesNotMatch") => {
            "S3 签名校验失败（403 SignatureDoesNotMatch），请检查密钥或系统时间。".to_string()
        }
        Some("NoSuchBucket") => "存储桶不存在（404 NoSuchBucket）。".to_string(),
        Some("NoSuchKey") => "对象不存在（404 NoSuchKey）。".to_string(),
        Some("BucketNotEmpty") => "存储桶不是空的，请先删除里面的对象（409 BucketNotEmpty）。".to_string(),
        Some("PreconditionFailed") => {
            "目标对象在预检后已存在（412 PreconditionFailed），未覆盖目标，已保留源文件。请重新检查同名冲突后再试。".to_string()
        }
        Some("NoSuchCORSConfiguration") => format!("S3 {status}: NoSuchCORSConfiguration"),
        Some(c) => match message {
            Some(m) => format!("S3 {status} ({c}): {m}"),
            None => format!("S3 {status} ({c})"),
        },
        None => format!("S3 {status}: {}", trimmed.chars().take(200).collect::<String>()),
    }
}

fn tag_name(name: &[u8]) -> String {
    String::from_utf8_lossy(name).to_string()
}

/// Parse the complete XML body of a write operation that must identify its
/// result before the caller may treat the write as successful.
///
/// S3 can return an `<Error>` body with HTTP 200 for both CopyObject and
/// CompleteMultipartUpload. A bare status check is therefore not enough: the
/// root must match the operation and the document must be read to its closing
/// tag (with no trailing elements). Namespace prefixes are ignored by comparing
/// local names. Only a complete, expected result with an ETag confirms success.
fn parse_confirmed_etag(xml: &str, expected_root: &str) -> Result<String, String> {
    if xml.trim().is_empty() {
        return Err("S3 返回了空响应，无法确认操作是否成功".to_string());
    }

    let mut reader = Reader::from_str(xml);
    let mut stack: Vec<String> = Vec::new();
    let mut root: Option<String> = None;
    let mut closed = false;
    let mut etag: Option<String> = None;
    let mut error_code: Option<String> = None;
    let mut error_message: Option<String> = None;

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                if closed {
                    return Err("响应根节点后仍有多余的 XML 元素".to_string());
                }
                let name = String::from_utf8_lossy(event.local_name().as_ref()).into_owned();
                if root.is_none() {
                    root = Some(name.clone());
                }
                stack.push(name);
            }
            Ok(Event::Empty(event)) => {
                if closed {
                    return Err("响应根节点后仍有多余的 XML 元素".to_string());
                }
                let name = String::from_utf8_lossy(event.local_name().as_ref()).into_owned();
                if stack.is_empty() {
                    if root.is_some() {
                        return Err("响应包含多个根节点".to_string());
                    }
                    root = Some(name);
                    closed = true;
                }
            }
            Ok(Event::Text(event)) => {
                let text = event
                    .unescape()
                    .map_err(|cause| format!("响应 XML 文本转义无效：{cause}"))?
                    .trim()
                    .to_string();
                if text.is_empty() {
                    continue;
                }
                if closed || stack.is_empty() {
                    return Err("响应根节点外存在多余文本".to_string());
                }
                let in_error = stack.iter().any(|tag| tag == "Error");
                match stack.last().map(String::as_str) {
                    Some("ETag") if etag.is_none() => {
                        etag = Some(text.trim_matches('"').to_string());
                    }
                    Some("Code") if in_error && error_code.is_none() => error_code = Some(text),
                    Some("Message") if in_error && error_message.is_none() => {
                        error_message = Some(text)
                    }
                    _ => {}
                }
            }
            Ok(Event::End(event)) => {
                let name = String::from_utf8_lossy(event.local_name().as_ref()).into_owned();
                match stack.pop() {
                    Some(open) if open == name => {}
                    _ => return Err(format!("响应 XML 的闭合标签不匹配：{name}")),
                }
                if stack.is_empty() {
                    closed = true;
                }
            }
            Ok(Event::Eof) => break,
            Err(cause) => return Err(format!("响应 XML 不完整或格式错误：{cause}")),
            _ => {}
        }
    }

    if !closed || !stack.is_empty() {
        return Err("响应 XML 被截断，未读取到完整的根节点".to_string());
    }
    let root = root.ok_or_else(|| "响应中没有可识别的 XML 根节点".to_string())?;
    if root == "Error" {
        let detail = match (error_code.as_deref(), error_message.as_deref()) {
            (Some(code), Some(message)) => format!("{code}: {message}"),
            (Some(code), None) => code.to_string(),
            (None, Some(message)) => message.to_string(),
            (None, None) => "未知错误".to_string(),
        };
        return Err(format!("S3 返回了 Error 响应：{detail}"));
    }
    if root != expected_root {
        return Err(format!(
            "响应根节点为 `{root}`，不是预期的 `{expected_root}`"
        ));
    }
    let etag = etag.unwrap_or_default();
    if etag.is_empty() {
        return Err(format!("`{expected_root}` 响应缺少 ETag"));
    }
    Ok(etag)
}

fn parse_copy_confirmation(xml: &str) -> Result<String, String> {
    parse_confirmed_etag(xml, "CopyObjectResult")
}

fn parse_complete_confirmation(xml: &str) -> Result<String, String> {
    parse_confirmed_etag(xml, "CompleteMultipartUploadResult")
}

pub fn parse_list_buckets(xml: &str) -> Vec<BucketInfo> {
    let mut reader = Reader::from_str(xml);
    let mut stack: Vec<String> = Vec::new();
    let mut buckets = Vec::new();
    let (mut name, mut created) = (None::<String>, None::<String>);

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                let tag = tag_name(event.name().as_ref());
                if tag == "Bucket" {
                    name = None;
                    created = None;
                }
                stack.push(tag);
            }
            Ok(Event::Text(event)) => {
                let text = event.unescape().unwrap_or_default().to_string();
                if stack.iter().any(|tag| tag == "Bucket") {
                    match stack.last().map(String::as_str) {
                        Some("Name") => name = Some(text),
                        Some("CreationDate") => created = Some(text),
                        _ => {}
                    }
                }
            }
            Ok(Event::End(event)) => {
                if tag_name(event.name().as_ref()) == "Bucket" {
                    if let Some(name) = name.take() {
                        buckets.push(BucketInfo {
                            name,
                            creation_date: created.take(),
                        });
                    }
                }
                stack.pop();
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    buckets
}

pub fn parse_list_objects(xml: &str) -> ObjectListing {
    let mut reader = Reader::from_str(xml);
    let mut stack: Vec<String> = Vec::new();
    let mut folders = Vec::new();
    let mut files = Vec::new();
    let mut next_token = None;
    let mut in_contents = false;
    let (mut key, mut size, mut modified, mut etag) =
        (None::<String>, 0u64, None::<String>, None::<String>);

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                let tag = tag_name(event.name().as_ref());
                if tag == "Contents" {
                    in_contents = true;
                    key = None;
                    size = 0;
                    modified = None;
                    etag = None;
                }
                stack.push(tag);
            }
            Ok(Event::Text(event)) => {
                let text = event.unescape().unwrap_or_default().to_string();
                let last = stack.last().map(String::as_str);
                if in_contents {
                    match last {
                        Some("Key") => key = Some(text),
                        Some("Size") => size = text.parse().unwrap_or(0),
                        Some("LastModified") => modified = Some(text),
                        Some("ETag") => etag = Some(text.trim_matches('"').to_string()),
                        _ => {}
                    }
                } else if last == Some("Prefix") && stack.iter().any(|tag| tag == "CommonPrefixes") {
                    folders.push(text);
                } else if last == Some("NextContinuationToken") {
                    next_token = Some(text);
                }
            }
            Ok(Event::End(event)) => {
                if tag_name(event.name().as_ref()) == "Contents" {
                    in_contents = false;
                    if let Some(key) = key.take() {
                        files.push(ObjectEntry {
                            key,
                            size,
                            last_modified: modified.take().unwrap_or_default(),
                            etag: etag.take(),
                        });
                    }
                }
                stack.pop();
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    ObjectListing {
        folders,
        files,
        next_token,
    }
}

pub fn parse_upload_id(xml: &str) -> Option<String> {
    let mut reader = Reader::from_str(xml);
    let mut previous = String::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => previous = tag_name(event.name().as_ref()),
            Ok(Event::Text(event)) if previous == "UploadId" => {
                return Some(event.unescape().unwrap_or_default().to_string());
            }
            Ok(Event::Eof) | Err(_) => return None,
            _ => {}
        }
    }
}

pub fn parse_parts(xml: &str) -> Vec<UploadPart> {
    let mut reader = Reader::from_str(xml);
    let mut stack: Vec<String> = Vec::new();
    let mut parts = Vec::new();
    let (mut number, mut size, mut etag) = (0u32, 0u64, None::<String>);

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                let tag = tag_name(event.name().as_ref());
                if tag == "Part" {
                    number = 0;
                    size = 0;
                    etag = None;
                }
                stack.push(tag);
            }
            Ok(Event::Text(event)) => {
                let text = event.unescape().unwrap_or_default().to_string();
                match stack.last().map(String::as_str) {
                    Some("PartNumber") => number = text.parse().unwrap_or(0),
                    Some("Size") => size = text.parse().unwrap_or(0),
                    Some("ETag") => etag = Some(text.trim_matches('"').to_string()),
                    _ => {}
                }
            }
            Ok(Event::End(event)) => {
                if tag_name(event.name().as_ref()) == "Part" && number > 0 {
                    parts.push(UploadPart {
                        part_number: number,
                        size,
                        etag: etag.take(),
                    });
                }
                stack.pop();
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    parts
}

pub fn parse_complete_etag(xml: &str) -> Option<String> {
    let mut reader = Reader::from_str(xml);
    let mut previous = String::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => previous = tag_name(event.name().as_ref()),
            Ok(Event::Text(event)) if previous == "ETag" => {
                return Some(event.unescape().unwrap_or_default().trim_matches('"').to_string());
            }
            Ok(Event::Eof) | Err(_) => return None,
            _ => {}
        }
    }
}

pub async fn list_buckets(target: &Target) -> Result<Vec<BucketInfo>, String> {
    // A bucket-scoped token cannot call ListBuckets. With a pinned bucket,
    // LinkR2 HEADs it first; if Cloudflare rejects HeadBucket (e.g. 401/403 on
    // object-only tokens), fall back to a 1-key ListObjectsV2 which also yields
    // a descriptive XML error body if the credentials themselves are invalid.
    if let Some(bucket) = target.bucket.clone() {
        if let Err(head_err) = head_headers(target, &format!("/{bucket}"), &[], None).await {
            if head_err.contains("401") || head_err.contains("403") {
                let probe_params = vec![
                    ("list-type".to_string(), "2".to_string()),
                    ("max-keys".to_string(), "1".to_string()),
                ];
                send(target, "GET", &format!("/{bucket}"), &probe_params, None, &[]).await?;
            } else {
                return Err(head_err);
            }
        }
        return Ok(vec![BucketInfo {
            name: bucket,
            creation_date: None,
        }]);
    }
    let xml = send(target, "GET", "/", &[], None, &[]).await?;
    Ok(parse_list_buckets(&xml))
}

pub async fn list_objects(
    target: &Target,
    bucket: &str,
    prefix: &str,
    token: Option<&str>,
) -> Result<ObjectListing, String> {
    let mut params = vec![
        ("list-type".to_string(), "2".to_string()),
        ("prefix".to_string(), prefix.to_string()),
        ("delimiter".to_string(), "/".to_string()),
        ("max-keys".to_string(), "1000".to_string()),
    ];
    if let Some(token) = token {
        params.push(("continuation-token".to_string(), token.to_string()));
    }
    let xml = send(target, "GET", &format!("/{bucket}"), &params, None, &[]).await?;
    Ok(parse_list_objects(&xml))
}

/// Check whether a prefix currently has any object (including its own marker or children).
pub async fn prefix_has_objects(target: &Target, bucket: &str, prefix: &str) -> Result<bool, String> {
    let params = vec![
        ("list-type".to_string(), "2".to_string()),
        ("prefix".to_string(), prefix.to_string()),
        ("max-keys".to_string(), "1".to_string()),
    ];
    let xml = send(target, "GET", &format!("/{bucket}"), &params, None, &[]).await?;
    let listing = parse_list_objects(&xml);
    Ok(!listing.files.is_empty() || !listing.folders.is_empty())
}

/// One recursive page of a global search: ListObjectsV2 without a delimiter,
/// then filter keys that contain the query.
pub async fn search_objects(
    target: &Target,
    bucket: &str,
    query: &str,
    token: Option<&str>,
    prefix: Option<&str>,
) -> Result<SearchPage, String> {
    let mut params = vec![
        ("list-type".to_string(), "2".to_string()),
        ("max-keys".to_string(), "1000".to_string()),
    ];
    if let Some(prefix) = prefix.filter(|value| !value.is_empty()) {
        params.push(("prefix".to_string(), prefix.to_string()));
    }
    if let Some(token) = token.filter(|value| !value.is_empty()) {
        params.push(("continuation-token".to_string(), token.to_string()));
    }
    let xml = send(target, "GET", &format!("/{bucket}"), &params, None, &[]).await?;
    let mut listing = parse_list_objects(&xml);
    let scanned = listing.files.len();
    let needle = query.to_lowercase();
    listing.files.retain(|file| {
        !file.key.ends_with('/') && file.key.to_lowercase().contains(&needle)
    });
    Ok(SearchPage {
        files: listing.files,
        scanned,
        next_token: listing.next_token,
    })
}

pub async fn create_multipart(
    target: &Target,
    bucket: &str,
    key: &str,
    content_type: &str,
) -> Result<String, String> {
    let params = vec![("uploads".to_string(), String::new())];
    let xml = send(
        target,
        "POST",
        &object_path(bucket, key),
        &params,
        None,
        &[("content-type".to_string(), content_type.to_string())],
    )
    .await?;
    parse_upload_id(&xml).ok_or_else(|| "R2 没有返回 UploadId。".to_string())
}

pub struct BucketScan {
    pub bytes: u64,
    pub objects: u64,
    pub pages: u64,
}

/// Paginate ListObjectsV2 across the whole bucket for local storage fallback.
pub async fn bucket_usage(target: &Target, bucket: &str) -> Result<BucketScan, String> {
    let mut bytes = 0u64;
    let mut objects = 0u64;
    let mut pages = 0u64;
    let mut token: Option<String> = None;

    loop {
        let mut params = vec![
            ("list-type".to_string(), "2".to_string()),
            ("max-keys".to_string(), "1000".to_string()),
        ];
        if let Some(ref continuation) = token {
            params.push(("continuation-token".to_string(), continuation.clone()));
        }
        let xml = send(target, "GET", &format!("/{bucket}"), &params, None, &[]).await?;
        let listing = parse_list_objects(&xml);
        pages += 1;
        for file in &listing.files {
            bytes = bytes.saturating_add(file.size);
            objects += 1;
        }
        match listing.next_token {
            Some(next) if !next.is_empty() => token = Some(next),
            _ => break,
        }
    }

    Ok(BucketScan {
        bytes,
        objects,
        pages,
    })
}

#[derive(Debug)]
pub(crate) enum ObjectReadError {
    Quota(String),
    TooLarge,
    Failed(String),
}

impl From<String> for ObjectReadError {
    fn from(message: String) -> Self {
        Self::Failed(message)
    }
}

impl ObjectReadError {
    pub(crate) fn into_parts(self) -> (reqwest::StatusCode, String) {
        match self {
            Self::Quota(message) => (reqwest::StatusCode::FORBIDDEN, message),
            Self::TooLarge => (reqwest::StatusCode::PAYLOAD_TOO_LARGE, "原图超过缩略图大小上限。".into()),
            Self::Failed(message) => (reqwest::StatusCode::BAD_GATEWAY, message),
        }
    }
}

/// Download raw object bytes up to `max_bytes`, failing before buffering oversized objects.
pub(crate) async fn get_object_bytes_limited(
    target: &Target,
    bucket: &str,
    key: &str,
    max_bytes: u64,
) -> Result<Vec<u8>, ObjectReadError> {
    let (mut response, _permit) = send_object_get(target, bucket, key, None).await?;
    let limit = max_bytes;
    if response.content_length().is_some_and(|len| len > limit) {
        return Err(ObjectReadError::TooLarge);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|cause| cause.to_string())? {
        if (bytes.len() as u64).saturating_add(chunk.len() as u64) > limit {
            return Err(ObjectReadError::TooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

/// Send a signed GET and retry only the request while the response status is
/// retryable. The caller keeps the returned permit while consuming the body.
pub(crate) async fn send_object_get(
    target: &Target,
    bucket: &str,
    key: &str,
    range: Option<&str>,
) -> Result<(reqwest::Response, tokio::sync::OwnedSemaphorePermit), ObjectReadError> {
    let host = host_of(&target.endpoint).ok_or_else(|| "Endpoint 无效。".to_string())?;
    let path = object_path(bucket, key);
    let payload_hash = sigv4::sha256_hex(b"");
    let extra = range.map(|value| vec![("range".to_owned(), value.to_owned())]).unwrap_or_default();
    let scheme = sigv4::scheme_of(&target.endpoint);
    let url = format!("{scheme}://{host}{path}");
    let account = rate_limit::account_key_for_connection(&target.connection_id);
    let lane = format!("{account}:r2-object-read");
    for attempt in 0..rate_limit::MAX_ATTEMPTS {
        crate::usage::begin_download(&target.connection_id, bucket)
            .await
            .map_err(ObjectReadError::Quota)?;
        let permit =
            rate_limit::acquire_lane(&lane, rate_limit::R2_READ_CONCURRENCY).await;
        let headers = sigv4::signed_headers(
            "GET",
            &host,
            &path,
            "",
            &target.region,
            &target.access_key_id,
            &target.secret_access_key,
            &payload_hash,
            &extra,
        );
        let mut request = http_clients::transfer().get(&url);
        for (name, value) in &headers {
            request = request.header(name, value);
        }
        match request.send().await {
            Ok(response) => {
                let status = response.status();
                let retry_after = response
                    .headers()
                    .get(reqwest::header::RETRY_AFTER)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_string);
                if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && range.is_some() {
                    return Ok((response, permit));
                }
                if !status.is_success() {
                    let text = response.text().await.unwrap_or_default();
                    if rate_limit::retryable_status(status.as_u16())
                        && attempt + 1 < rate_limit::MAX_ATTEMPTS
                    {
                        let wait = rate_limit::retry_delay(
                            attempt as u32,
                            retry_after.as_deref(),
                        );
                        drop(permit);
                        tokio::time::sleep(wait).await;
                        continue;
                    }
                    let mut message = format_s3_error(status.as_u16(), &text);
                    if let Some(value) = retry_after {
                        message.push_str(&format!("（Retry-After: {value}）"));
                    }
                    return Err(ObjectReadError::Failed(message));
                }
                return Ok((response, permit));
            }
            Err(cause) => {
                if attempt + 1 < rate_limit::MAX_ATTEMPTS {
                    let wait = rate_limit::backoff_delay(
                        attempt as u32,
                        rate_limit::BASE_RETRY_DELAY_MS,
                        rand::random::<f64>(),
                    );
                    drop(permit);
                    tokio::time::sleep(wait).await;
                    continue;
                }
                return Err(ObjectReadError::Failed(cause.to_string()));
            }
        }
    }
    Err(ObjectReadError::Failed("S3 GET 读取失败。".into()))
}

/// Stream a signed GET directly into a local file instead of buffering the
/// whole object in memory. The caller owns the temp-file lifecycle.
pub(crate) async fn download_object_to_file(
    target: &Target,
    bucket: &str,
    key: &str,
    file: &std::fs::File,
) -> Result<u64, ObjectReadError> {
    let mut file = tokio::fs::File::from_std(file.try_clone().map_err(|e| e.to_string())?);
    let (mut response, _permit) = send_object_get(target, bucket, key, None).await?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(ObjectReadError::Failed("未收到完整文件，已停止下载。".into()));
    }
    let expected = response.content_length();
    let mut total = 0u64;
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                file.write_all(&chunk)
                    .await
                    .map_err(|cause| format!("写入本地文件失败：{cause}"))?;
                total += chunk.len() as u64;
            }
            Ok(None) => break,
            Err(cause) => return Err(ObjectReadError::Failed(format!("下载中断：{cause}"))),
        }
    }
    if expected.is_some_and(|size| size != total) {
        return Err(ObjectReadError::Failed("未收到完整文件，已停止下载。".into()));
    }
    file.flush().await
        .map_err(|cause| format!("写入本地文件失败：{cause}"))?;
    file.sync_all().await
        .map_err(|cause| format!("写入本地文件失败：{cause}"))?;
    Ok(total)
}

pub fn presign_part(
    target: &Target,
    bucket: &str,
    key: &str,
    upload_id: &str,
    part_number: u32,
    content_length: Option<u64>,
) -> Result<String, String> {
    let host = host_of(&target.endpoint).ok_or_else(|| "Endpoint 无效。".to_string())?;
    Ok(sigv4::presign(sigv4::PresignRequest {
        method: "PUT",
        scheme: sigv4::scheme_of(&target.endpoint),
        host: &host,
        path: &format!("/{bucket}/{key}"),
        region: &target.region,
        access_key_id: &target.access_key_id,
        secret_access_key: &target.secret_access_key,
        expires_in: 3600,
        content_length,
        query: vec![
            ("partNumber".to_string(), part_number.to_string()),
            ("uploadId".to_string(), upload_id.to_string()),
        ],
    }))
}

pub async fn complete_multipart(
    target: &Target,
    bucket: &str,
    key: &str,
    upload_id: &str,
    parts: &[(u32, String)],
) -> Result<String, String> {
    let mut body = String::from("<CompleteMultipartUpload>");
    for (number, etag) in parts {
        let quoted = if etag.starts_with('"') {
            etag.clone()
        } else {
            format!("\"{etag}\"")
        };
        body.push_str(&format!(
            "<Part><PartNumber>{number}</PartNumber><ETag>{}</ETag></Part>",
            quoted.replace('&', "&amp;").replace('<', "&lt;")
        ));
    }
    body.push_str("</CompleteMultipartUpload>");

    let params = vec![("uploadId".to_string(), upload_id.to_string())];
    let xml = send(
        target,
        "POST",
        &object_path(bucket, key),
        &params,
        Some(body.into_bytes()),
        &[],
    )
    .await
    .map_err(|cause| {
        format!(
            "无法确认分片上传是否完成：{cause}。已保留恢复记录，请核对目标 {bucket}/{key} 后再决定是否重试。"
        )
    })?;
    parse_complete_confirmation(&xml).map_err(|cause| {
        format!(
            "无法确认分片上传是否完成：{cause}。已保留恢复记录，请核对目标 {bucket}/{key}，不要自动标记为已完成。"
        )
    })
}

pub async fn abort_multipart(
    target: &Target,
    bucket: &str,
    key: &str,
    upload_id: &str,
) -> Result<(), String> {
    let params = vec![("uploadId".to_string(), upload_id.to_string())];
    send(target, "DELETE", &object_path(bucket, key), &params, None, &[]).await?;
    Ok(())
}

pub async fn list_parts(
    target: &Target,
    bucket: &str,
    key: &str,
    upload_id: &str,
) -> Result<Vec<UploadPart>, String> {
    let params = vec![("uploadId".to_string(), upload_id.to_string())];
    let xml = send(
        target,
        "GET",
        &object_path(bucket, key),
        &params,
        None,
        &[],
    )
    .await?;
    Ok(parse_parts(&xml))
}

/// HEAD object; returns the response headers we map into metadata.
async fn head_headers(
    target: &Target,
    path: &str,
    params: &[(String, String)],
    budget_bucket: Option<&str>,
) -> Result<Vec<(String, String)>, String> {
    let host = host_of(&target.endpoint).ok_or_else(|| "Endpoint 无效。".to_string())?;
    let query = query_string(params);
    let payload_hash = sigv4::sha256_hex(b"");
    let scheme = sigv4::scheme_of(&target.endpoint);
    let url = if query.is_empty() {
        format!("{scheme}://{host}{path}")
    } else {
        format!("{scheme}://{host}{path}?{query}")
    };
    let account = rate_limit::account_key_for_connection(&target.connection_id);
    let lane = format!("{account}:r2-object-read");
    for attempt in 0..rate_limit::MAX_ATTEMPTS {
        if let Some(bucket) = budget_bucket {
            crate::usage::begin_checked_head(&target.connection_id, bucket).await?;
        }
        let permit =
            rate_limit::acquire_lane(&lane, rate_limit::R2_READ_CONCURRENCY).await;
        let headers = sigv4::signed_headers(
            "HEAD",
            &host,
            path,
            &query,
            &target.region,
            &target.access_key_id,
            &target.secret_access_key,
            &payload_hash,
            &[],
        );
        let mut request = http_clients::metadata().head(&url);
        for (name, value) in &headers {
            request = request.header(name, value);
        }
        match request.send().await {
            Ok(response) => {
                let status = response.status();
                let retry_after = response
                    .headers()
                    .get(reqwest::header::RETRY_AFTER)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_string);
                if status.is_success() {
                    return Ok(response
                        .headers()
                        .iter()
                        .map(|(name, value)| {
                            (
                                name.as_str().to_lowercase(),
                                value.to_str().unwrap_or("").to_string(),
                            )
                        })
                        .collect());
                }
                if rate_limit::retryable_status(status.as_u16())
                    && attempt + 1 < rate_limit::MAX_ATTEMPTS
                {
                    let wait = rate_limit::retry_delay(
                        attempt as u32,
                        retry_after.as_deref(),
                    );
                    drop(permit);
                    tokio::time::sleep(wait).await;
                    continue;
                }
                if status.as_u16() == 401 {
                    return Err(
                        "R2 认证失败（401 Unauthorized）：请检查 S3 Access Key / Secret Key 或 Token 权限。"
                            .to_string(),
                    );
                }
                let mut message = format!("S3 {}", status.as_u16());
                if let Some(value) = retry_after {
                    message.push_str(&format!("（Retry-After: {value}）"));
                }
                return Err(message);
            }
            Err(cause) => {
                if attempt + 1 < rate_limit::MAX_ATTEMPTS {
                    let wait = rate_limit::backoff_delay(
                        attempt as u32,
                        rate_limit::BASE_RETRY_DELAY_MS,
                        rand::random::<f64>(),
                    );
                    drop(permit);
                    tokio::time::sleep(wait).await;
                    continue;
                }
                return Err(cause.to_string());
            }
        }
    }
    Err("S3 HEAD 读取失败。".to_string())
}

pub async fn head_object(target: &Target, bucket: &str, key: &str) -> Result<Value, String> {
    object_headers(target, bucket, key, false).await
}

pub(crate) async fn checked_head(target: &Target, bucket: &str, key: &str) -> Result<Value, String> {
    object_headers(target, bucket, key, true).await
}

async fn object_headers(target: &Target, bucket: &str, key: &str, checked: bool) -> Result<Value, String> {
    let headers = head_headers(target, &object_path(bucket, key), &[], checked.then_some(bucket)).await?;
    let header = |name: &str| {
        headers
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.clone())
    };
    let mut map = serde_json::Map::new();
    map.insert("key".into(), json!(key));
    map.insert(
        "size".into(),
        json!(header("content-length").and_then(|value| value.parse::<u64>().ok()).unwrap_or(0)),
    );
    if let Some(etag) = header("etag").as_deref().and_then(strong_tag) {
        map.insert("etag".into(), json!(etag));
    }
    for (field, name) in [
        ("lastModified", "last-modified"),
        ("contentType", "content-type"),
        ("cacheControl", "cache-control"),
        ("contentDisposition", "content-disposition"),
        ("contentEncoding", "content-encoding"),
        ("storageClass", "x-amz-storage-class"),
    ] {
        if let Some(value) = header(name) {
            map.insert(field.into(), json!(value));
        }
    }
    let mut metadata = serde_json::Map::new();
    for (name, value) in &headers {
        if let Some(suffix) = name.strip_prefix("x-amz-meta-") {
            metadata.insert(suffix.to_string(), json!(value));
        }
    }
    map.insert("metadata".into(), Value::Object(metadata));
    Ok(Value::Object(map))
}

/// Whether an object already exists. Only a missing object (404) means "free";
/// auth or network errors must fail closed so a quick upload never silently
/// overwrites a file it could not check.
pub async fn object_exists(target: &Target, bucket: &str, key: &str) -> Result<bool, String> {
    match head_object(target, bucket, key).await {
        Ok(_) => Ok(true),
        Err(cause) if cause == "S3 404" => Ok(false),
        Err(cause) => Err(cause),
    }
}

mod copy;
pub use copy::copy_object_with_options;
pub(crate) use copy::{guarded_copy, CopyError};

/// CopyObject uses a signed `x-amz-copy-source` header and an empty body.
pub async fn copy_object(
    target: &Target,
    source_bucket: &str,
    source_key: &str,
    target_bucket: &str,
    target_key: &str,
) -> Result<(), String> {
    copy_object_with_options(
        target,
        source_bucket,
        source_key,
        target_bucket,
        target_key,
        false,
    )
    .await
}

/// Update HTTP headers and custom `x-amz-meta-*` metadata in-place via S3 self-CopyObject
/// with `x-amz-metadata-directive: REPLACE`.
pub async fn update_object_metadata(
    target: &Target,
    bucket: &str,
    key: &str,
    update: &ObjectMetadataUpdate,
) -> Result<Value, String> {
    let source = format!("/{}/{}", bucket, sigv4::uri_encode(key, false));
    let mut headers: Vec<(String, String)> = vec![
        ("x-amz-copy-source".to_string(), source),
        ("x-amz-metadata-directive".to_string(), "REPLACE".to_string()),
    ];

    let content_type = update
        .content_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("application/octet-stream");
    headers.push(("content-type".to_string(), content_type.to_string()));

    if let Some(cc) = update.cache_control.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        headers.push(("cache-control".to_string(), cc.to_string()));
    }
    if let Some(cd) = update
        .content_disposition
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        headers.push(("content-disposition".to_string(), cd.to_string()));
    }
    if let Some(ce) = update
        .content_encoding
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        headers.push(("content-encoding".to_string(), ce.to_string()));
    }

    for (raw_key, raw_val) in &update.metadata {
        let k = raw_key.trim().to_ascii_lowercase();
        let v = raw_val.trim();
        if k.is_empty() || v.is_empty() {
            continue;
        }
        if !k
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
        {
            return Err(format!(
                "自定义元数据键名 “{raw_key}” 无效：仅支持英文字母、数字、连字符和下划线。"
            ));
        }
        headers.push((format!("x-amz-meta-{k}"), v.to_string()));
    }

    let xml = send(
        target,
        "PUT",
        &object_path(bucket, key),
        &[],
        Some(Vec::new()),
        &headers,
    )
    .await
    .map_err(|cause| {
        format!(
            "无法确认元数据复制成功：{cause}。原对象可能与目标状态不一致，请核对后再操作。"
        )
    })?;
    parse_copy_confirmation(&xml).map_err(|cause| {
        format!(
            "无法确认元数据复制成功：{cause}。请核对目标 {bucket}/{key} 后再操作。"
        )
    })?;

    head_object(target, bucket, key).await
}

mod multipart;
pub use multipart::list_multipart_uploads;

/// Zero-byte marker object that makes a "folder" visible in listings.
pub async fn create_folder(target: &Target, bucket: &str, key: &str) -> Result<(), String> {
    send(target, "PUT", &object_path(bucket, key), &[], Some(Vec::new()), &[]).await?;
    Ok(())
}

/// Upload bytes directly to R2 via signed S3 PUT (used by desktop clipboard / tray quick upload).
pub async fn put_object(
    target: &Target,
    bucket: &str,
    key: &str,
    body: Vec<u8>,
    content_type: &str,
) -> Result<(), String> {
    let extra = [("content-type".to_string(), content_type.to_string())];
    send(target, "PUT", &object_path(bucket, key), &[], Some(body), &extra).await?;
    Ok(())
}

/// Preconditions accepted by [`put_object_conditional`]. R2 supports these
/// natively; write requests are never retried, so a 412 cannot be masked.
#[derive(Debug, Clone, Copy)]
pub enum PutCondition<'a> {
    None,
    IfNoneMatchStar,
    IfMatch(&'a str),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConditionalPutResult {
    Success { etag: Option<String> },
    PreconditionFailed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConditionalGetResult {
    Modified { body: String, etag: Option<String> },
    NotModified { etag: Option<String> },
    NotFound,
}

fn quoted_etag(etag: &str) -> String {
    let trimmed = etag.trim();
    let bare = trimmed.trim_matches('"');
    format!("\"{bare}\"")
}

/// PUT with optional If-Match / If-None-Match and the response ETag.
pub async fn put_object_conditional(
    target: &Target,
    bucket: &str,
    key: &str,
    body: Vec<u8>,
    content_type: &str,
    condition: PutCondition<'_>,
) -> Result<ConditionalPutResult, String> {
    let mut extra = vec![("content-type".to_string(), content_type.to_string())];
    match condition {
        PutCondition::None => {}
        PutCondition::IfNoneMatchStar => {
            extra.push(("if-none-match".to_string(), "*".to_string()));
        }
        PutCondition::IfMatch(etag) => {
            extra.push(("if-match".to_string(), quoted_etag(etag)));
        }
    }
    let response = send_response(
        target,
        "PUT",
        &object_path(bucket, key),
        &[],
        Some(body),
        &extra,
    )
    .await?;
    if response.status.is_success() {
        return Ok(ConditionalPutResult::Success { etag: response.etag });
    }
    if response.status.as_u16() == 412 {
        return Ok(ConditionalPutResult::PreconditionFailed);
    }
    Err(format_s3_error(response.status.as_u16(), &response.body))
}

/// GET with an optional If-None-Match, distinguishing 304, 200 and 404.
pub async fn get_object_conditional(
    target: &Target,
    bucket: &str,
    key: &str,
    etag: Option<&str>,
) -> Result<ConditionalGetResult, String> {
    let extra: Vec<(String, String)> = etag
        .map(|value| vec![("if-none-match".to_string(), quoted_etag(value))])
        .unwrap_or_default();
    let response = send_response(
        target,
        "GET",
        &object_path(bucket, key),
        &[],
        None,
        &extra,
    )
    .await?;
    match response.status.as_u16() {
        200 => Ok(ConditionalGetResult::Modified {
            body: response.body,
            etag: response.etag,
        }),
        304 => Ok(ConditionalGetResult::NotModified {
            etag: response.etag.or_else(|| etag.map(str::to_string)),
        }),
        404 => Ok(ConditionalGetResult::NotFound),
        status => Err(format_s3_error(status, &response.body)),
    }
}

pub async fn create_bucket(target: &Target, bucket: &str) -> Result<(), String> {
    send(target, "PUT", &format!("/{bucket}"), &[], Some(Vec::new()), &[]).await?;
    Ok(())
}

pub async fn delete_bucket(target: &Target, bucket: &str) -> Result<(), String> {
    send(target, "DELETE", &format!("/{bucket}"), &[], None, &[]).await?;
    Ok(())
}

// No production endpoint has been verified to enforce DELETE If-Match.
// A mock is opt-in, loopback-only, and compiled out of release builds.
pub fn supports_conditional_delete(target: &Target) -> bool {
    #[cfg(debug_assertions)]
    if target.endpoint.strip_prefix("http://127.0.0.1:").and_then(|port| port.parse::<u16>().ok()).is_some()
        && std::env::var("R2LAB_TEST_CONDITIONAL_ENDPOINT").as_deref() == Ok(target.endpoint.as_str())
    {
        return true;
    }
    let _ = target;
    false
}

pub fn compare_versions(baseline:Option<&str>, current:Option<&str>) -> &'static str {
    match (baseline.and_then(strong_tag),current.and_then(strong_tag)) {
        (Some(a),Some(b)) if a == b => "ok",
        (Some(_),Some(_)) => "changed",
        _ => "unverified",
    }
}

pub fn strong_tag(value: &str) -> Option<&str> {
    let tag = value.strip_prefix('"').and_then(|s| s.strip_suffix('"')).unwrap_or(value);
    (!tag.is_empty() && tag != "*" && !tag.starts_with("W/") &&
        tag.bytes().all(|b| b.is_ascii_graphic() && b != b'"')).then_some(tag)
}

pub async fn check_version(target: &Target, bucket: &str, key: &str, expected: &str) -> Result<(), &'static str> {
    let expected = strong_tag(expected).ok_or("unverified")?;
    let meta = head_object(target, bucket, key).await.map_err(|e| {
        if e.starts_with("S3 404") { "missing" } else { "unverified" }
    })?;
    crate::usage::record_operation(Some(&target.connection_id), 'B', 1);
    let current = meta["etag"].as_str().and_then(strong_tag).ok_or("unverified")?;
    if current == expected { Ok(()) } else { Err("remote_changed") }
}

pub async fn delete_version(target: &Target, bucket: &str, key: &str, expected: &str) -> Result<(), &'static str> {
    if !supports_conditional_delete(target) { return Err("unsupported"); }
    send_matched_delete(target, bucket, key, expected).await
}

async fn send_matched_delete(target: &Target, bucket: &str, key: &str, expected: &str) -> Result<(), &'static str> {
    let tag = strong_tag(expected).ok_or("unverified")?;
    let response = send_response(target, "DELETE", &object_path(bucket,key), &[], None,
        &[("if-match".into(), quoted_etag(tag))]).await.map_err(|_| "outcome_unknown")?;
    delete_outcome(response.status.as_u16(), &response.body)
}

#[test]
fn delete_response_must_confirm_success() {
    assert_eq!(delete_outcome(204, ""), Ok(()));
    for (status, code) in [(404, "missing"), (403, "failed"), (412, "remote_changed"),
        (501, "unsupported"), (503, "outcome_unknown"), (202, "outcome_unknown")] {
        assert_eq!(delete_outcome(status, ""), Err(code));
    }
    assert_eq!(delete_outcome(200, "<Error/>"), Err("outcome_unknown"));
}

fn delete_outcome(status: u16, body: &str) -> Result<(), &'static str> {
    match status {
        200 | 204 if body.trim().is_empty() => Ok(()),
        404 => Err("missing"),
        409 | 412 => Err("remote_changed"),
        400 | 405 | 501 => Err("unsupported"),
        401 | 403 => Err("failed"),
        _ => Err("outcome_unknown"),
    }
}

// A user-selected bucket object is independent of any local receipt. Send
// If-Match even on unverified providers, but never infer support from a 2xx.
pub async fn delete_selected(target: &Target, bucket: &str, key: &str, expected: Option<&str>) -> Result<(), &'static str> {
    let tag = expected.and_then(strong_tag).ok_or("version_missing")?;
    check_version(target, bucket, key, tag).await?;
    send_matched_delete(target, bucket, key, tag).await
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorsRule {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default)]
    pub allowed_origins: Vec<String>,
    #[serde(default)]
    pub allowed_methods: Vec<String>,
    #[serde(default)]
    pub allowed_headers: Vec<String>,
    #[serde(default)]
    pub expose_headers: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_age_seconds: Option<u32>,
}

fn xml_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub fn parse_cors_xml(xml: &str) -> Vec<CorsRule> {
    let mut reader = Reader::from_str(xml);
    let mut stack: Vec<String> = Vec::new();
    let mut rules = Vec::new();
    let mut current: Option<CorsRule> = None;

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                let tag = tag_name(event.name().as_ref());
                if tag == "CORSRule" {
                    current = Some(CorsRule::default());
                }
                stack.push(tag);
            }
            Ok(Event::Text(event)) => {
                if let Some(rule) = current.as_mut() {
                    let text = event.unescape().unwrap_or_default().trim().to_string();
                    if text.is_empty() {
                        continue;
                    }
                    match stack.last().map(String::as_str) {
                        Some("ID") => rule.id = Some(text),
                        Some("AllowedOrigin") => rule.allowed_origins.push(text),
                        Some("AllowedMethod") => rule.allowed_methods.push(text),
                        Some("AllowedHeader") => rule.allowed_headers.push(text),
                        Some("ExposeHeader") => rule.expose_headers.push(text),
                        Some("MaxAgeSeconds") => rule.max_age_seconds = text.parse::<u32>().ok(),
                        _ => {}
                    }
                }
            }
            Ok(Event::End(event)) => {
                if tag_name(event.name().as_ref()) == "CORSRule" {
                    if let Some(rule) = current.take() {
                        rules.push(rule);
                    }
                }
                stack.pop();
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    rules
}

pub fn build_cors_xml(rules: &[CorsRule]) -> String {
    let mut out = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?><CORSConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">"#,
    );
    for rule in rules {
        out.push_str("<CORSRule>");
        if let Some(id) = rule.id.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
            out.push_str(&format!("<ID>{}</ID>", xml_escape(id)));
        }
        for origin in &rule.allowed_origins {
            out.push_str(&format!("<AllowedOrigin>{}</AllowedOrigin>", xml_escape(origin)));
        }
        for method in &rule.allowed_methods {
            out.push_str(&format!("<AllowedMethod>{}</AllowedMethod>", xml_escape(method)));
        }
        for header in &rule.allowed_headers {
            out.push_str(&format!("<AllowedHeader>{}</AllowedHeader>", xml_escape(header)));
        }
        for header in &rule.expose_headers {
            out.push_str(&format!("<ExposeHeader>{}</ExposeHeader>", xml_escape(header)));
        }
        if let Some(max_age) = rule.max_age_seconds {
            out.push_str(&format!("<MaxAgeSeconds>{max_age}</MaxAgeSeconds>"));
        }
        out.push_str("</CORSRule>");
    }
    out.push_str("</CORSConfiguration>");
    out
}

pub async fn get_bucket_cors(target: &Target, bucket: &str) -> Result<Vec<CorsRule>, String> {
    let params = vec![("cors".to_string(), String::new())];
    match send(target, "GET", &format!("/{bucket}"), &params, None, &[]).await {
        Ok(xml) => Ok(parse_cors_xml(&xml)),
        Err(cause) if cause.contains("S3 404") || cause.contains("NoSuchCORSConfiguration") => {
            Ok(Vec::new())
        }
        Err(cause) => Err(cause),
    }
}

pub async fn put_bucket_cors(
    target: &Target,
    bucket: &str,
    rules: &[CorsRule],
) -> Result<(), String> {
    if rules.is_empty() {
        return delete_bucket_cors(target, bucket).await;
    }
    let xml = build_cors_xml(rules);
    let body = xml.into_bytes();
    let md5 = sigv4::md5_base64(&body);
    let params = vec![("cors".to_string(), String::new())];
    send(
        target,
        "PUT",
        &format!("/{bucket}"),
        &params,
        Some(body),
        &[
            ("content-md5".to_string(), md5),
            ("content-type".to_string(), "application/xml".to_string()),
        ],
    )
    .await?;
    Ok(())
}

pub async fn delete_bucket_cors(target: &Target, bucket: &str) -> Result<(), String> {
    let params = vec![("cors".to_string(), String::new())];
    match send(target, "DELETE", &format!("/{bucket}"), &params, None, &[]).await {
        Ok(_) => Ok(()),
        Err(cause) if cause.contains("S3 404") || cause.contains("NoSuchCORSConfiguration") => {
            Ok(())
        }
        Err(cause) => Err(cause),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::SocketAddr;
    use std::sync::mpsc::{self, Receiver};
    use std::time::Duration;

    fn serve_once(status: u16, reason: &str, body: &'static str) -> (SocketAddr, Receiver<String>, std::thread::JoinHandle<()>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = mpsc::channel::<String>();
        let response = format!(
            "HTTP/1.1 {status} {reason}\r\nContent-Type: application/xml\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
            let mut request = Vec::new();
            let mut buf = [0u8; 4096];
            let mut header_end: Option<usize> = None;
            let mut content_length = 0usize;
            loop {
                let read = stream.read(&mut buf).unwrap_or(0);
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&buf[..read]);
                if header_end.is_none() {
                    if let Some(pos) = request.windows(4).position(|window| window == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                        let head = String::from_utf8_lossy(&request[..pos]);
                        for line in head.lines() {
                            if let Some((name, value)) = line.split_once(':') {
                                if name.eq_ignore_ascii_case("content-length") {
                                    content_length = value.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                    }
                }
                if let Some(end) = header_end {
                    if request.len() >= end + content_length {
                        break;
                    }
                }
            }
            let _ = tx.send(String::from_utf8_lossy(&request).to_string());
            let _ = stream.write_all(response.as_bytes());
            let _ = stream.flush();
        });
        (addr, rx, handle)
    }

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

    fn serve_once_with_etag(
        status: u16,
        reason: &str,
        etag: &'static str,
        body: &'static str,
    ) -> (SocketAddr, Receiver<String>, std::thread::JoinHandle<()>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = mpsc::channel::<String>();
        let response = format!(
            "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nETag: \"{etag}\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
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
            let _ = tx.send(String::from_utf8_lossy(&request).to_string());
            let _ = stream.write_all(response.as_bytes());
            let _ = stream.flush();
        });
        (addr, rx, handle)
    }

    #[test]
    fn parses_list_buckets() {
        let xml = r#"<?xml version="1.0"?><ListAllMyBucketsResult><Buckets><Bucket><Name>alpha</Name><CreationDate>2026-01-02T03:04:05.000Z</CreationDate></Bucket><Bucket><Name>beta</Name></Bucket></Buckets></ListAllMyBucketsResult>"#;
        let buckets = parse_list_buckets(xml);
        assert_eq!(buckets.len(), 2);
        assert_eq!(buckets[1].name, "beta");
        assert!(buckets[1].creation_date.is_none());
    }

    #[test]
    fn parses_list_objects() {
        let xml = r#"<?xml version="1.0"?><ListBucketResult><Contents><Key>photos/a.webp</Key><LastModified>2026-01-02T03:04:05.000Z</LastModified><ETag>&quot;abc&quot;</ETag><Size>1234</Size></Contents><CommonPrefixes><Prefix>photos/2025/</Prefix></CommonPrefixes><IsTruncated>true</IsTruncated><NextContinuationToken>tok-2</NextContinuationToken></ListBucketResult>"#;
        let listing = parse_list_objects(xml);
        assert_eq!(listing.files[0].size, 1234);
        assert_eq!(listing.folders, vec!["photos/2025/".to_string()]);
        assert_eq!(listing.next_token.as_deref(), Some("tok-2"));
    }

    #[test]
    fn parses_multipart_xml() {
        let created = r#"<InitiateMultipartUploadResult><UploadId>upload-1</UploadId></InitiateMultipartUploadResult>"#;
        assert_eq!(parse_upload_id(created).as_deref(), Some("upload-1"));

        let parts = r#"<ListPartsResult><Part><PartNumber>1</PartNumber><Size>5242880</Size><ETag>&quot;e1&quot;</ETag></Part><Part><PartNumber>2</PartNumber><Size>100</Size></Part></ListPartsResult>"#;
        let parsed = parse_parts(parts);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].size, 5_242_880);
        assert_eq!(parsed[0].etag.as_deref(), Some("e1"));

        let done = r#"<CompleteMultipartUploadResult><ETag>&quot;final&quot;</ETag></CompleteMultipartUploadResult>"#;
        assert_eq!(parse_complete_etag(done).as_deref(), Some("final"));
    }

    #[test]
    fn roundtrips_cors_xml() {
        let rules = vec![CorsRule {
            id: Some("linkr2".to_string()),
            allowed_origins: vec!["http://127.0.0.1:8788".to_string()],
            allowed_methods: vec!["GET".to_string(), "PUT".to_string()],
            allowed_headers: vec!["*".to_string()],
            expose_headers: vec!["ETag".to_string()],
            max_age_seconds: Some(3600),
        }];
        let xml = build_cors_xml(&rules);
        assert_eq!(parse_cors_xml(&xml), rules);
    }

    #[test]
    fn copy_confirmation_accepts_a_complete_namespaced_result() {
        let xml = r#"
            <s3:CopyObjectResult xmlns:s3="http://s3.amazonaws.com/doc/2006-03-01/">
                <s3:ETag>&quot;copy-etag&quot;</s3:ETag>
                <s3:LastModified>2026-12-17T00:00:00.000Z</s3:LastModified>
            </s3:CopyObjectResult>"#;
        assert_eq!(parse_copy_confirmation(xml), Ok("copy-etag".to_string()));
    }

    #[test]
    fn copy_confirmation_rejects_an_error_body_returned_with_http_200() {
        let xml = r#"<?xml version="1.0"?><Error><Code>InternalError</Code><Message>copy failed</Message></Error>"#;
        let error = parse_copy_confirmation(xml).unwrap_err();
        assert!(error.contains("InternalError"), "{error}");
        assert!(error.contains("copy failed"), "{error}");
    }

    #[test]
    fn copy_confirmation_rejects_truncated_empty_and_unknown_roots() {
        for xml in [
            r#"<CopyObjectResult><ETag>&quot;x&quot;</ETag>"#,
            "",
            " \n\t ",
            "<Unexpected><ETag>x</ETag></Unexpected>",
            "<CopyObjectResult><ETag>x</ETag></CopyObjectResult>trailing",
            "<CopyObjectResult><ETag>x</ETag></Wrong>",
            "<CopyObjectResult></CopyObjectResult>",
        ] {
            assert!(parse_copy_confirmation(xml).is_err(), "accepted {xml}");
        }
        assert!(parse_copy_confirmation(
            r#"<CopyObjectResult><ETag>"ok"</ETag></CopyObjectResult><CopyObjectResult><ETag>"again"</ETag></CopyObjectResult>"#
        )
        .is_err());
    }

    #[test]
    fn complete_confirmation_requires_the_expected_root_and_an_etag() {
        let valid = r#"
            <CompleteMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
                <Location>https://example.invalid/a</Location>
                <ETag>&quot;final-etag&quot;</ETag>
            </CompleteMultipartUploadResult>"#;
        assert_eq!(parse_complete_confirmation(valid), Ok("final-etag".to_string()));

        for xml in [
            r#"<Error><Code>MalformedXML</Code><Message>bad parts</Message></Error>"#,
            r#"<CompleteMultipartUploadResult><ETag>&quot;final"#,
            "",
            "<CopyObjectResult><ETag>x</ETag></CopyObjectResult>",
            "<CompleteMultipartUploadResult><Location>https://example.invalid/a</Location></CompleteMultipartUploadResult>",
        ] {
            assert!(parse_complete_confirmation(xml).is_err(), "accepted {xml}");
        }
    }

    #[tokio::test]
    async fn copy_object_sends_destination_conditions_and_rejects_a_200_error_body() {
        let success = r#"<CopyObjectResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><ETag>&quot;copy-etag&quot;</ETag><LastModified>2026-12-17T00:00:00.000Z</LastModified></CopyObjectResult>"#;
        let (addr, request, server) = serve_once(200, "OK", success);
        copy_object_with_options(&local_target(addr), "src", "a.png", "dst", "b.png", true)
            .await
            .expect("complete copy result must confirm success");
        let headers = request.recv().unwrap().to_ascii_lowercase();
        assert!(headers.contains("if-none-match: *"), "{headers}");
        assert!(
            headers.contains("cf-copy-destination-if-none-match: *"),
            "{headers}"
        );
        server.join().unwrap();

        let error = r#"<Error><Code>InternalError</Code><Message>copy failed</Message></Error>"#;
        let (addr, _request, server) = serve_once(200, "OK", error);
        let cause = copy_object_with_options(&local_target(addr), "src", "a.png", "dst", "b.png", true)
            .await
            .unwrap_err();
        assert!(cause.contains("InternalError"), "{cause}");
        assert!(cause.contains("已保留源文件"), "{cause}");
        server.join().unwrap();

        let conflict = r#"<Error><Code>PreconditionFailed</Code><Message>At least one of the pre-conditions you specified did not hold.</Message></Error>"#;
        let (addr, _request, server) = serve_once(412, "Precondition Failed", conflict);
        let cause = copy_object_with_options(&local_target(addr), "src", "a.png", "dst", "b.png", true)
            .await
            .unwrap_err();
        assert!(cause.contains("412 PreconditionFailed"), "{cause}");
        assert!(cause.contains("未覆盖目标"), "{cause}");
        assert!(cause.contains("已保留源文件"), "{cause}");
        server.join().unwrap();
    }

    #[tokio::test]
    async fn conditional_put_sends_preconditions_and_collects_etag() {
        let (addr, request, server) = serve_once_with_etag(200, "OK", "abc123", "{}");
        let result = put_object_conditional(
            &local_target(addr),
            "bucket",
            "manifest.json",
            b"{}".to_vec(),
            "application/json",
            PutCondition::IfNoneMatchStar,
        )
        .await
        .expect("conditional create");
        assert_eq!(
            result,
            ConditionalPutResult::Success {
                etag: Some("abc123".to_string())
            }
        );
        let headers = request.recv().unwrap().to_ascii_lowercase();
        assert!(headers.contains("if-none-match: *"), "{headers}");
        server.join().unwrap();

        let (addr, request, server) = serve_once_with_etag(200, "OK", "def456", "{}");
        let result = put_object_conditional(
            &local_target(addr),
            "bucket",
            "manifest.json",
            b"{}".to_vec(),
            "application/json",
            PutCondition::IfMatch("abc123"),
        )
        .await
        .expect("conditional update");
        assert_eq!(
            result,
            ConditionalPutResult::Success {
                etag: Some("def456".to_string())
            }
        );
        let headers = request.recv().unwrap().to_ascii_lowercase();
        assert!(headers.contains("if-match: \"abc123\""), "{headers}");
        server.join().unwrap();
    }

    #[tokio::test]
    async fn conditional_put_reports_412_as_a_distinct_result() {
        let conflict = r#"<Error><Code>PreconditionFailed</Code><Message>stale</Message></Error>"#;
        let (addr, request, server) = serve_once(412, "Precondition Failed", conflict);
        let result = put_object_conditional(
            &local_target(addr),
            "bucket",
            "manifest.json",
            b"{}".to_vec(),
            "application/json",
            PutCondition::IfMatch("abc123"),
        )
        .await
        .expect("412 must be a result, not a generic error");
        assert_eq!(result, ConditionalPutResult::PreconditionFailed);
        assert!(request.recv().unwrap().to_ascii_lowercase().contains("if-match: \"abc123\""));
        server.join().unwrap();
    }

    #[tokio::test]
    async fn conditional_get_distinguishes_304_and_404() {
        let (addr, request, server) = serve_once(304, "Not Modified", "");
        let result = get_object_conditional(
            &local_target(addr),
            "bucket",
            "manifest.json",
            Some("abc123"),
        )
        .await
        .expect("304 response");
        assert_eq!(
            result,
            ConditionalGetResult::NotModified {
                etag: Some("abc123".to_string())
            }
        );
        let headers = request.recv().unwrap().to_ascii_lowercase();
        assert!(headers.contains("if-none-match: \"abc123\""), "{headers}");
        server.join().unwrap();

        let (addr, _request, server) = serve_once_with_etag(200, "OK", "def456", "{}");
        let result = get_object_conditional(&local_target(addr), "bucket", "manifest.json", None)
            .await
            .expect("200 response");
        assert_eq!(
            result,
            ConditionalGetResult::Modified {
                body: "{}".to_string(),
                etag: Some("def456".to_string())
            }
        );
        server.join().unwrap();

        let not_found = r#"<Error><Code>NoSuchKey</Code><Message>missing</Message></Error>"#;
        let (addr, _request, server) = serve_once(404, "Not Found", not_found);
        let result = get_object_conditional(&local_target(addr), "bucket", "manifest.json", None)
            .await
            .expect("404 response");
        assert_eq!(result, ConditionalGetResult::NotFound);
        server.join().unwrap();
    }

    #[tokio::test]
    async fn complete_multipart_rejects_a_200_error_body_and_missing_etag() {
        let error = r#"<Error><Code>MalformedXML</Code><Message>bad parts</Message></Error>"#;
        let (addr, _request, server) = serve_once(200, "OK", error);
        let cause = complete_multipart(
            &local_target(addr),
            "bucket",
            "big.bin",
            "upload-1",
            &[(1, "etag".to_string())],
        )
        .await
        .unwrap_err();
        assert!(cause.contains("无法确认分片上传是否完成"), "{cause}");
        assert!(cause.contains("MalformedXML"), "{cause}");
        server.join().unwrap();

        let no_etag = r#"<CompleteMultipartUploadResult><Location>https://example.invalid/x</Location></CompleteMultipartUploadResult>"#;
        let (addr, _request, server) = serve_once(200, "OK", no_etag);
        assert!(complete_multipart(
            &local_target(addr),
            "bucket",
            "big.bin",
            "upload-1",
            &[(1, "etag".to_string())],
        )
        .await
        .is_err());
        server.join().unwrap();
    }

    fn raw_response(
        status: u16,
        reason: &str,
        retry_after: Option<&str>,
        body: &str,
    ) -> Vec<u8> {
        let retry_header = retry_after
            .map(|value| format!("Retry-After: {value}\r\n"))
            .unwrap_or_default();
        format!(
            "HTTP/1.1 {status} {reason}\r\nContent-Type: application/xml\r\n{retry_header}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .into_bytes()
    }

    fn serve_sequence(
        responses: Vec<Vec<u8>>,
    ) -> (SocketAddr, Receiver<usize>, std::thread::JoinHandle<()>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = mpsc::channel::<usize>();
        let handle = std::thread::spawn(move || {
            for (index, response) in responses.into_iter().enumerate() {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                let mut request = Vec::new();
                let mut buf = [0u8; 4096];
                let mut header_end: Option<usize> = None;
                let mut content_length = 0usize;
                loop {
                    let read = stream.read(&mut buf).unwrap_or(0);
                    if read == 0 {
                        break;
                    }
                    request.extend_from_slice(&buf[..read]);
                    if header_end.is_none() {
                        if let Some(pos) =
                            request.windows(4).position(|window| window == b"\r\n\r\n")
                        {
                            header_end = Some(pos + 4);
                            let head = String::from_utf8_lossy(&request[..pos]);
                            for line in head.lines() {
                                if let Some((name, value)) = line.split_once(':') {
                                    if name.eq_ignore_ascii_case("content-length") {
                                        content_length = value.trim().parse().unwrap_or(0);
                                    }
                                }
                            }
                        }
                    }
                    if let Some(end) = header_end {
                        if request.len() >= end + content_length {
                            break;
                        }
                    }
                }
                let _ = tx.send(index + 1);
                let _ = stream.write_all(&response);
                let _ = stream.flush();
            }
        });
        (addr, rx, handle)
    }

    #[tokio::test]
    async fn read_requests_retry_429_and_503_but_client_errors_do_not_retry() {
        let ok = r#"<ListBucketResult></ListBucketResult>"#;
        let (addr, served, server) = serve_sequence(vec![
            raw_response(429, "Too Many Requests", Some("0"), ""),
            raw_response(503, "Service Unavailable", Some("0"), ""),
            raw_response(200, "OK", None, ok),
        ]);
        let listing = list_objects(&local_target(addr), "bucket", "", None)
            .await
            .expect("GET read should recover after 429 and 503");
        assert!(listing.files.is_empty());
        server.join().unwrap();
        assert_eq!(served.try_iter().collect::<Vec<_>>(), vec![1, 2, 3]);

        let (addr, served, server) = serve_sequence(
            (0..rate_limit::MAX_ATTEMPTS)
                .map(|_| raw_response(503, "Service Unavailable", Some("0"), ""))
                .collect(),
        );
        let cause = list_objects(&local_target(addr), "bucket", "", None)
            .await
            .err()
            .expect("persistent 503 must fail");
        assert!(cause.contains("503"), "{cause}");
        server.join().unwrap();
        assert_eq!(
            served.try_iter().collect::<Vec<_>>(),
            vec![1, 2, 3],
            "a persistent 503 must stop at three attempts"
        );

        let forbidden = r#"<Error><Code>AccessDenied</Code><Message>no</Message></Error>"#;
        let (addr, served, server) = serve_sequence(vec![raw_response(
            403,
            "Forbidden",
            None,
            forbidden,
        )]);
        let cause = list_objects(&local_target(addr), "bucket", "", None)
            .await
            .err()
            .expect("403 must fail");
        assert!(cause.contains("AccessDenied"), "{cause}");
        server.join().unwrap();
        assert_eq!(served.try_iter().collect::<Vec<_>>(), vec![1]);

        let (addr, served, server) = serve_sequence(vec![raw_response(
            503,
            "Service Unavailable",
            Some("0"),
            "",
        )]);
        let cause = send_matched_delete(&local_target(addr), "bucket", "key", "v1")
            .await
            .unwrap_err();
        assert_eq!(cause, "outcome_unknown");
        server.join().unwrap();
        assert_eq!(
            served.try_iter().collect::<Vec<_>>(),
            vec![1],
            "a write with an unclear outcome must not be replayed"
        );
    }
}
