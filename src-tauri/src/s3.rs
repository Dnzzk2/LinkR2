//! Minimal S3 client: signed GET/POST/DELETE plus presigned part URLs.
//! Only the calls the file browser needs; responses are reshaped to the same
//! JSON the Node sidecar returns.

use quick_xml::events::Event;
use serde_json::{json, Value};
use quick_xml::Reader;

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

    let url = if query.is_empty() {
        format!("https://{host}{path}")
    } else {
        format!("https://{host}{path}?{query}")
    };

    let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| "方法无效。".to_string())?;
    let client = reqwest::Client::new();
    let mut request = client.request(method, &url);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    if let Some(body) = body {
        request = request.body(body);
    }

    let response = request.send().await.map_err(|cause| cause.to_string())?;
    let status = response.status();
    let text = response.text().await.map_err(|cause| cause.to_string())?;
    if !status.is_success() {
        return Err(format!("S3 {}: {}", status.as_u16(), text.trim()));
    }
    Ok(text)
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
    // sidecar HEADs it instead, so health checks and the "test" action still
    // mean something.
    if let Some(bucket) = target.bucket.clone() {
        let headers = head_headers(target, &format!("/{bucket}"), &[]).await?;
        let _ = headers;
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

pub fn presign_part(
    target: &Target,
    bucket: &str,
    key: &str,
    upload_id: &str,
    part_number: u32,
) -> Result<String, String> {
    let host = host_of(&target.endpoint).ok_or_else(|| "Endpoint 无效。".to_string())?;
    Ok(sigv4::presign(sigv4::PresignRequest {
        method: "PUT",
        host: &host,
        path: &format!("/{bucket}/{key}"),
        region: &target.region,
        access_key_id: &target.access_key_id,
        secret_access_key: &target.secret_access_key,
        expires_in: 3600,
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
    let url = if query.is_empty() {
        format!("https://{host}{path}")
    } else {
        format!("https://{host}{path}?{query}")
    };
    let client = reqwest::Client::new();
    let mut request = client.head(&url);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    let response = request.send().await.map_err(|cause| cause.to_string())?;
    let status = response.status();
    if !status.is_success() {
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
        None,
        &[("x-amz-copy-source".to_string(), source)],
    )
    .await?;
    Ok(())
}

/// Zero-byte marker object that makes a "folder" visible in listings.
pub async fn create_folder(target: &Target, bucket: &str, key: &str) -> Result<(), String> {
    send(target, "PUT", &object_path(bucket, key), &[], None, &[]).await?;
    Ok(())
}

pub async fn create_bucket(target: &Target, bucket: &str) -> Result<(), String> {
    send(target, "PUT", &format!("/{bucket}"), &[], None, &[]).await?;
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
}
