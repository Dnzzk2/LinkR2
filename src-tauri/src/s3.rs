//! Minimal S3 client: signed GET/POST/DELETE plus presigned part URLs.
//! Only the calls the file browser needs; responses are reshaped to the same
//! JSON the Node sidecar returns.

use std::sync::OnceLock;

use quick_xml::events::Event;
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::sigv4;
use crate::vault::Target;

fn http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(reqwest::Client::new)
}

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

async fn send(
    target: &Target,
    method: &str,
    path: &str,
    params: &[(String, String)],
    body: Option<Vec<u8>>,
    extra_headers: &[(String, String)],
) -> Result<String, String> {
    let host = host_of(&target.endpoint).ok_or_else(|| "Endpoint 无效。".to_string())?;
    let query = query_string(params);
    let payload_hash = sigv4::sha256_hex(body.as_deref().unwrap_or(b""));
    let extra = extra_headers.to_vec();
    let headers = sigv4::signed_headers(
        method,
        &host,
        path,
        &query,
        &target.region,
        &target.access_key_id,
        &target.secret_access_key,
        &payload_hash,
        &extra,
    );

    let scheme = sigv4::scheme_of(&target.endpoint);
    let url = if query.is_empty() {
        format!("{scheme}://{host}{path}")
    } else {
        format!("{scheme}://{host}{path}?{query}")
    };

    let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| "方法无效。".to_string())?;
    let is_write = matches!(method, reqwest::Method::PUT | reqwest::Method::POST);
    let mut request = http_client().request(method, &url);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    if let Some(body) = body {
        request = request
            .header(reqwest::header::CONTENT_LENGTH, body.len())
            .body(body);
    } else if is_write {
        request = request.header(reqwest::header::CONTENT_LENGTH, 0);
    }

    let response = request.send().await.map_err(|cause| cause.to_string())?;
    let status = response.status();
    let text = response.text().await.map_err(|cause| cause.to_string())?;
    if !status.is_success() {
        return Err(format_s3_error(status.as_u16(), &text));
    }
    Ok(text)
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
    // A bucket-scoped token cannot call ListBuckets. With a pinned bucket the
    // sidecar HEADs it first; if Cloudflare rejects HeadBucket (e.g. 401/403 on
    // object-only tokens), fall back to a 1-key ListObjectsV2 which also yields
    // a descriptive XML error body if the credentials themselves are invalid.
    if let Some(bucket) = target.bucket.clone() {
        if let Err(head_err) = head_headers(target, &format!("/{bucket}"), &[]).await {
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
/// then filter keys that contain the query. Mirrors the Node sidecar.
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

/// Download raw object bytes via signed GET (used by ZIP archive downloads).
pub async fn get_object_bytes(target: &Target, bucket: &str, key: &str) -> Result<Vec<u8>, String> {
    get_object_bytes_inner(target, bucket, key, None).await
}

/// Download raw object bytes up to `max_bytes`, failing before buffering oversized objects.
pub async fn get_object_bytes_limited(
    target: &Target,
    bucket: &str,
    key: &str,
    max_bytes: u64,
) -> Result<Vec<u8>, String> {
    get_object_bytes_inner(target, bucket, key, Some(max_bytes)).await
}

async fn get_object_bytes_inner(
    target: &Target,
    bucket: &str,
    key: &str,
    max_bytes: Option<u64>,
) -> Result<Vec<u8>, String> {
    let host = host_of(&target.endpoint).ok_or_else(|| "Endpoint 无效。".to_string())?;
    let path = object_path(bucket, key);
    let payload_hash = sigv4::sha256_hex(b"");
    let headers = sigv4::signed_headers(
        "GET",
        &host,
        &path,
        "",
        &target.region,
        &target.access_key_id,
        &target.secret_access_key,
        &payload_hash,
        &[],
    );
    let scheme = sigv4::scheme_of(&target.endpoint);
    let url = format!("{scheme}://{host}{path}");
    let mut request = http_client().get(&url);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    let response = request.send().await.map_err(|cause| cause.to_string())?;
    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(format_s3_error(status.as_u16(), &text));
    }
    if let Some(limit) = max_bytes {
        if response.content_length().is_some_and(|len| len > limit) {
            return Err("FILE_TOO_LARGE".to_string());
        }
    }
    let bytes = response.bytes().await.map_err(|cause| cause.to_string())?;
    if let Some(limit) = max_bytes {
        if (bytes.len() as u64) > limit {
            return Err("FILE_TOO_LARGE".to_string());
        }
    }
    Ok(bytes.to_vec())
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
) -> Result<Option<String>, String> {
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
    .await?;
    Ok(parse_complete_etag(&xml))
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
) -> Result<Vec<(String, String)>, String> {
    let host = host_of(&target.endpoint).ok_or_else(|| "Endpoint 无效。".to_string())?;
    let query = query_string(params);
    let payload_hash = sigv4::sha256_hex(b"");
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
    let scheme = sigv4::scheme_of(&target.endpoint);
    let url = if query.is_empty() {
        format!("{scheme}://{host}{path}")
    } else {
        format!("{scheme}://{host}{path}?{query}")
    };
    let mut request = http_client().head(&url);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    let response = request.send().await.map_err(|cause| cause.to_string())?;
    let status = response.status();
    if !status.is_success() {
        if status.as_u16() == 401 {
            return Err(
                "R2 认证失败（401 Unauthorized）：请检查 S3 Access Key / Secret Key 或 Token 权限。"
                    .to_string(),
            );
        }
        return Err(format!("S3 {}", status.as_u16()));
    }
    Ok(response
        .headers()
        .iter()
        .map(|(name, value)| {
            (
                name.as_str().to_lowercase(),
                value.to_str().unwrap_or("").to_string(),
            )
        })
        .collect())
}

pub async fn head_object(target: &Target, bucket: &str, key: &str) -> Result<Value, String> {
    let headers = head_headers(target, &object_path(bucket, key), &[]).await?;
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
    if let Some(etag) = header("etag") {
        map.insert("etag".into(), json!(etag.trim_matches('"').to_string()));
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

/// CopyObject uses a signed `x-amz-copy-source` header and an empty body.
pub async fn copy_object(
    target: &Target,
    source_bucket: &str,
    source_key: &str,
    target_bucket: &str,
    target_key: &str,
) -> Result<(), String> {
    let source = format!(
        "/{}/{}",
        source_bucket,
        sigv4::uri_encode(source_key, false)
    );
    send(
        target,
        "PUT",
        &object_path(target_bucket, target_key),
        &[],
        Some(Vec::new()),
        &[("x-amz-copy-source".to_string(), source)],
    )
    .await?;
    Ok(())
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

    send(
        target,
        "PUT",
        &object_path(bucket, key),
        &[],
        Some(Vec::new()),
        &headers,
    )
    .await?;

    head_object(target, bucket, key).await
}

fn parse_multipart_uploads(xml: &str) -> Vec<IncompleteUpload> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    let mut uploads = Vec::new();
    let mut in_upload = false;
    let mut tag = String::new();
    let mut key = String::new();
    let mut upload_id = String::new();
    let mut initiated = String::new();
    let mut buf = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(event)) => {
                let name = String::from_utf8_lossy(event.local_name().as_ref()).into_owned();
                if name == "Upload" {
                    in_upload = true;
                    key.clear();
                    upload_id.clear();
                    initiated.clear();
                } else if in_upload {
                    tag = name;
                }
            }
            Ok(Event::End(event)) => {
                let name = String::from_utf8_lossy(event.local_name().as_ref()).into_owned();
                if name == "Upload" && in_upload {
                    in_upload = false;
                    if !key.is_empty() && !upload_id.is_empty() {
                        uploads.push(IncompleteUpload {
                            key: key.clone(),
                            upload_id: upload_id.clone(),
                            initiated: initiated.clone(),
                        });
                    }
                } else if in_upload && tag == name {
                    tag.clear();
                }
            }
            Ok(Event::Text(event)) if in_upload => {
                let text = event.unescape().map(|s| s.into_owned()).unwrap_or_default();
                match tag.as_str() {
                    "Key" => key.push_str(&text),
                    "UploadId" => upload_id.push_str(&text),
                    "Initiated" => initiated.push_str(&text),
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    uploads
}

/// List in-progress / incomplete multipart uploads in a bucket (`GET /{bucket}?uploads`).
pub async fn list_multipart_uploads(
    target: &Target,
    bucket: &str,
) -> Result<Vec<IncompleteUpload>, String> {
    let xml = send(
        target,
        "GET",
        &format!("/{bucket}"),
        &[("uploads".to_string(), String::new())],
        None,
        &[],
    )
    .await?;
    Ok(parse_multipart_uploads(&xml))
}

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

pub async fn create_bucket(target: &Target, bucket: &str) -> Result<(), String> {
    send(target, "PUT", &format!("/{bucket}"), &[], Some(Vec::new()), &[]).await?;
    Ok(())
}

pub async fn delete_bucket(target: &Target, bucket: &str) -> Result<(), String> {
    send(target, "DELETE", &format!("/{bucket}"), &[], None, &[]).await?;
    Ok(())
}

pub async fn delete_object(target: &Target, bucket: &str, key: &str) -> Result<(), String> {
    send(target, "DELETE", &object_path(bucket, key), &[], None, &[]).await?;
    Ok(())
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
}
