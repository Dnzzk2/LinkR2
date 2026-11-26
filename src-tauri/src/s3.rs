//! Minimal S3 client for ListBuckets and ListObjectsV2 over signed GETs.
//! Only what the file browser needs; the browser never sees these responses
//! raw, they are reshaped to the same JSON the Node sidecar returns.

use quick_xml::events::Event;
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

fn host_of(endpoint: &str) -> Option<String> {
    let rest = endpoint.trim().split("://").last()?;
    let host = rest.split('/').next()?;
    (!host.is_empty()).then(|| host.to_string())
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

async fn get(target: &Target, path: &str, params: &[(String, String)]) -> Result<String, String> {
    let host = host_of(&target.endpoint).ok_or_else(|| "Endpoint 无效。".to_string())?;
    let query = query_string(params);
    let url = format!("https://{host}{path}?{query}");
    let headers = sigv4::signed_headers(
        "GET",
        &host,
        path,
        &query,
        &target.region,
        &target.access_key_id,
        &target.secret_access_key,
    );

    let client = reqwest::Client::new();
    let mut request = client.get(&url);
    for (name, value) in headers {
        request = request.header(name, value);
    }
    let response = request.send().await.map_err(|cause| cause.to_string())?;
    let status = response.status();
    let body = response.text().await.map_err(|cause| cause.to_string())?;
    if !status.is_success() {
        return Err(format!("S3 {}: {}", status.as_u16(), body.trim()));
    }
    Ok(body)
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
                let inside_bucket = stack.iter().any(|tag| tag == "Bucket");
                if inside_bucket {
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
    let (mut key, mut size, mut modified, mut etag) = (None::<String>, 0u64, None::<String>, None::<String>);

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

pub async fn list_buckets(target: &Target) -> Result<Vec<BucketInfo>, String> {
    let xml = get(target, "/", &[]).await?;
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
    let xml = get(target, &format!("/{bucket}"), &params).await?;
    Ok(parse_list_objects(&xml))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_list_buckets() {
        let xml = r#"<?xml version="1.0"?><ListAllMyBucketsResult><Buckets><Bucket><Name>alpha</Name><CreationDate>2026-01-02T03:04:05.000Z</CreationDate></Bucket><Bucket><Name>beta</Name></Bucket></Buckets></ListAllMyBucketsResult>"#;
        let buckets = parse_list_buckets(xml);
        assert_eq!(buckets.len(), 2);
        assert_eq!(buckets[0].name, "alpha");
        assert_eq!(buckets[0].creation_date.as_deref(), Some("2026-01-02T03:04:05.000Z"));
        assert_eq!(buckets[1].name, "beta");
        assert!(buckets[1].creation_date.is_none());
    }

    #[test]
    fn parses_list_objects() {
        let xml = r#"<?xml version="1.0"?><ListBucketResult><Contents><Key>photos/a.webp</Key><LastModified>2026-01-02T03:04:05.000Z</LastModified><ETag>&quot;abc&quot;</ETag><Size>1234</Size></Contents><CommonPrefixes><Prefix>photos/2025/</Prefix></CommonPrefixes><IsTruncated>true</IsTruncated><NextContinuationToken>tok-2</NextContinuationToken></ListBucketResult>"#;
        let listing = parse_list_objects(xml);
        assert_eq!(listing.files.len(), 1);
        assert_eq!(listing.files[0].key, "photos/a.webp");
        assert_eq!(listing.files[0].size, 1234);
        assert_eq!(listing.files[0].etag.as_deref(), Some("abc"));
        assert_eq!(listing.folders, vec!["photos/2025/".to_string()]);
        assert_eq!(listing.next_token.as_deref(), Some("tok-2"));
    }
}
