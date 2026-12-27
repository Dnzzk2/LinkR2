//! Cloudflare management API: the public access state of an R2 bucket.
//! Uses the same per-account token as analytics (needs R2:Read, and Zone:Read
//! for custom domains).

use std::time::Duration;

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{rate_limit, s3, vault};

const API: &str = "https://api.cloudflare.com/client/v4";

pub struct DerivedS3Credentials {
    pub access_key_id: String,
    pub secret_access_key: String,
}

fn sha256_hex(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

/// Derive Cloudflare R2 S3 credentials from a Cloudflare API Token:
/// - `access_key_id`: token ID returned by Cloudflare's verify endpoint
/// - `secret_access_key`: lowercase hex SHA-256 of the raw token value
///
/// Supports both Account API Tokens (`/accounts/{account_id}/tokens/verify`)
/// and User API Tokens (`/user/tokens/verify`).
pub async fn derive_s3_from_token(
    token: &str,
    account_id: Option<&str>,
) -> Result<DerivedS3Credentials, String> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Err("Cloudflare API Token 不能为空。".to_string());
    }

    let mut paths: Vec<String> = Vec::with_capacity(2);
    if let Some(acct) = account_id.map(str::trim).filter(|s| !s.is_empty()) {
        paths.push(format!("/accounts/{acct}/tokens/verify"));
    }
    paths.push("/user/tokens/verify".to_string());

    let mut last_err: Option<String> = None;
    for path in paths {
        match get(account_id.unwrap_or("user-token"), trimmed, &path).await {
            Ok(payload) => {
                let result = payload.get("result");
                if let Some(status) = result.and_then(|v| v.get("status")).and_then(Value::as_str) {
                    if status.eq_ignore_ascii_case("disabled")
                        || status.eq_ignore_ascii_case("expired")
                    {
                        return Err("该 Cloudflare API Token 已停用或过期，请重新生成。".to_string());
                    }
                }
                if let Some(id) = result
                    .and_then(|v| v.get("id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    return Ok(DerivedS3Credentials {
                        access_key_id: id.to_string(),
                        secret_access_key: sha256_hex(trimmed),
                    });
                }
                last_err = Some("Cloudflare 未返回有效的 Token ID。".to_string());
            }
            Err(cause) => {
                last_err = Some(cause);
            }
        }
    }

    Err(format!(
        "无法验证该 Cloudflare API Token 并派生 S3 凭据，请检查 Account ID 与 Token 是否正确（{}）",
        last_err.unwrap_or_else(|| "验证失败".to_string())
    ))
}

struct RestFailure {
    status: Option<reqwest::StatusCode>,
    message: String,
}

async fn request(
    account_key: &str,
    method: reqwest::Method,
    token: &str,
    path: &str,
    body: Option<&Value>,
) -> Result<Value, String> {
    request_with_status(account_key, method, token, path, body)
        .await
        .map_err(|error| error.message)
}

async fn request_with_status(
    account_key: &str,
    method: reqwest::Method,
    token: &str,
    path: &str,
    body: Option<&Value>,
) -> Result<Value, RestFailure> {
    let is_read = method == reqwest::Method::GET;
    let attempts = if is_read {
        rate_limit::MAX_ATTEMPTS
    } else {
        1
    };
    let lane = format!("cloudflare-rest:{account_key}");
    let mut last_error = String::new();

    for attempt in 0..attempts {
        let permit = rate_limit::acquire_lane(&lane, rate_limit::CLOUDFLARE_CONCURRENCY).await;
        let client = crate::http_clients::metadata();
        let mut req = client
            .request(method.clone(), format!("{API}{path}"))
            .bearer_auth(token)
            .timeout(Duration::from_secs(15));
        if let Some(payload) = body {
            req = req.json(payload);
        }
        match req.send().await {
            Ok(response) => {
                let status = response.status();
                let retry_after = response
                    .headers()
                    .get(reqwest::header::RETRY_AFTER)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_string);
                let raw = response.text().await.unwrap_or_default();
                let payload: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
                let success = status.is_success()
                    && payload.get("success").and_then(Value::as_bool) != Some(false);
                if success {
                    return Ok(payload);
                }
                if is_read
                    && rate_limit::retryable_status(status.as_u16())
                    && attempt + 1 < attempts
                {
                    let wait = rate_limit::retry_delay(attempt as u32, retry_after.as_deref());
                    drop(permit);
                    tokio::time::sleep(wait).await;
                    continue;
                }
                let mut message = payload
                    .get("errors")
                    .and_then(Value::as_array)
                    .and_then(|errors| errors.first())
                    .and_then(|error| error.get("message"))
                    .and_then(Value::as_str)
                    .unwrap_or("Cloudflare API 请求失败。")
                    .to_string();
                message.push_str(&format!("（HTTP {status}）"));
                if let Some(value) = retry_after {
                    message.push_str(&format!("（Retry-After: {value}）"));
                }
                return Err(RestFailure {
                    status: Some(status),
                    message,
                });
            }
            Err(cause) => {
                last_error = cause.to_string();
                if is_read && attempt + 1 < attempts {
                    let wait = rate_limit::backoff_delay(
                        attempt as u32,
                        rate_limit::BASE_RETRY_DELAY_MS,
                        rand::random::<f64>(),
                    );
                    drop(permit);
                    tokio::time::sleep(wait).await;
                    continue;
                }
                break;
            }
        }
    }
    Err(RestFailure {
        status: None,
        message: last_error,
    })
}

async fn get(account_key: &str, token: &str, path: &str) -> Result<Value, String> {
    request(account_key, reqwest::Method::GET, token, path, None).await
}

/// The optional lookup shares the account's REST lane and retry policy. Only
/// pass a safe category to the UI, never the upstream billing error message.
pub(crate) async fn billing_get(
    account: &str,
    token: &str,
    resource: &str,
) -> Result<Value, crate::billing::LookupIssue> {
    use crate::billing::LookupIssue;
    if account.len() != 32 || !account.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(LookupIssue::Unavailable);
    }
    let path = format!("/accounts/{account}/{resource}");
    let lookup = request_with_status(account, reqwest::Method::GET, token, &path, None);
    tokio::time::timeout(Duration::from_secs(4), lookup)
        .await
        .map_err(|_| LookupIssue::Timeout)?
        .map_err(|error| LookupIssue::from_status(error.status))
}

/// r2.dev state plus the custom domains attached to the bucket.
pub async fn public_access(connection_id: &str, bucket: &str) -> Result<Value, String> {
    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or_else(|| "这个连接没有配置 Cloudflare API Token。".to_string())?;
    let base = format!("/accounts/{account_id}/r2/buckets/{bucket}/domains");

    // r2.dev may be unavailable on some plans; a failure there must not hide the
    // custom domains, so only the custom list is treated as required.
    let managed = get(&account_id, &token, &format!("{base}/managed")).await;
    let custom = get(&account_id, &token, &format!("{base}/custom"))
        .await
        .map_err(|cause| cause)?;

    let managed_value = managed.as_ref().ok().and_then(|payload| payload.get("result"));
    let managed_enabled = managed_value
        .and_then(|result| result.get("enabled"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let managed_domain = managed_value
        .and_then(|result| result.get("domain"))
        .and_then(Value::as_str)
        .map(str::to_string);

    let domains: Vec<Value> = custom
        .get("result")
        .and_then(|result| result.get("domains"))
        .and_then(Value::as_array)
        .map(|domains| {
            domains
                .iter()
                .filter_map(|domain| {
                    let name = domain.get("domain").and_then(Value::as_str)?;
                    Some(json!({
                        "domain": name,
                        "enabled": domain.get("enabled").and_then(Value::as_bool).unwrap_or(false),
                        "zoneName": domain.get("zoneName").and_then(Value::as_str),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(json!({
        "bucket": bucket,
        "managed": {
            "enabled": managed_enabled,
            "domain": managed_domain,
            "error": managed.err(),
        },
        "customDomains": domains,
    }))
}

/// Enable or disable the Cloudflare-managed `r2.dev` public domain for a bucket.
pub async fn set_managed_domain(
    connection_id: &str,
    bucket: &str,
    enabled: bool,
) -> Result<Value, String> {
    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or_else(|| "这个连接没有配置 Cloudflare API Token。".to_string())?;
    let path = format!("/accounts/{account_id}/r2/buckets/{bucket}/domains/managed");
    let body = json!({ "enabled": enabled });
    let payload = request(&account_id, reqwest::Method::PUT, &token, &path, Some(&body)).await?;
    let result = payload.get("result");
    Ok(json!({
        "enabled": result
            .and_then(|v| v.get("enabled"))
            .and_then(Value::as_bool)
            .unwrap_or(enabled),
        "domain": result
            .and_then(|v| v.get("domain"))
            .and_then(Value::as_str),
    }))
}

/// List active Cloudflare zones in the same account for binding custom R2 domains.
pub async fn list_zones(connection_id: &str) -> Result<Value, String> {
    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or_else(|| "这个连接没有配置 Cloudflare API Token。".to_string())?;
    let path = format!("/zones?account.id={account_id}&status=active&per_page=50");
    let payload = get(&account_id, &token, &path).await?;
    let zones: Vec<Value> = payload
        .get("result")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|zone| {
                    let id = zone.get("id").and_then(Value::as_str)?;
                    let name = zone.get("name").and_then(Value::as_str)?;
                    Some(json!({ "id": id, "name": name }))
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(json!({ "zones": zones }))
}

fn encode_query_component(raw: &str) -> String {
    let mut encoded = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

/// Existing DNS records at the same hostname are what Cloudflare's R2 custom
/// domain endpoint may overwrite (or reject). Check before the write so the
/// UI can show the user exactly what is in the way.
pub async fn custom_domain_dns_conflicts(
    connection_id: &str,
    zone_id: &str,
    domain: &str,
) -> Result<Value, String> {
    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or_else(|| "这个连接没有配置 Cloudflare API Token。".to_string())?;
    let path = format!(
        "/zones/{zone_id}/dns_records?name={}&per_page=100",
        encode_query_component(domain)
    );
    let payload = get(&account_id, &token, &path).await?;
    let records = dns_conflict_records(&payload, domain);
    Ok(json!({ "records": records }))
}

fn dns_conflict_records(payload: &Value, domain: &str) -> Vec<Value> {
    payload
        .get("result")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let name = item.get("name").and_then(Value::as_str)?;
                    if !name.eq_ignore_ascii_case(domain) {
                        return None;
                    }
                    let record_type = item.get("type").and_then(Value::as_str)?;
                    Some(json!({
                        "id": item.get("id").and_then(Value::as_str),
                        "type": record_type,
                        "name": name,
                        "content": item.get("content").and_then(Value::as_str).unwrap_or(""),
                        "proxied": item.get("proxied").and_then(Value::as_bool),
                    }))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn wildcard_matches(pattern: &str, value: &str) -> bool {
    let pattern = pattern.to_ascii_lowercase();
    let value = value.to_ascii_lowercase();
    let pattern = pattern.as_bytes();
    let value = value.as_bytes();
    let (mut p, mut v) = (0usize, 0usize);
    let (mut star, mut matched) = (None, 0usize);
    while v < value.len() {
        if p < pattern.len() && (pattern[p] == value[v] || pattern[p] == b'?') {
            p += 1;
            v += 1;
        } else if p < pattern.len() && pattern[p] == b'*' {
            star = Some(p);
            matched = v;
            p += 1;
        } else if let Some(star_index) = star {
            p = star_index + 1;
            matched += 1;
            v = matched;
        } else {
            return false;
        }
    }
    while p < pattern.len() && pattern[p] == b'*' {
        p += 1;
    }
    p == pattern.len()
}

fn worker_route_matches_host(pattern: &str, host: &str) -> bool {
    let route = pattern
        .trim()
        .strip_prefix("https://")
        .or_else(|| pattern.trim().strip_prefix("http://"))
        .unwrap_or(pattern.trim());
    let host_pattern = route.split('/').next().unwrap_or("").trim();
    wildcard_matches(host_pattern, host.trim())
}

fn worker_route_conflicts(payload: &Value, host: &str) -> Vec<Value> {
    payload
        .get("result")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let pattern = item.get("pattern").and_then(Value::as_str)?;
                    let script = item
                        .get("script")
                        .and_then(Value::as_str)
                        .filter(|value| !value.trim().is_empty())?;
                    if !worker_route_matches_host(pattern, host) {
                        return None;
                    }
                    Some(json!({
                        "id": item.get("id").and_then(Value::as_str),
                        "pattern": pattern,
                        "script": script,
                    }))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Worker Routes run before an R2 custom domain on the same hostname. List
/// routes that could intercept a custom-domain hostname so the UI can warn.
pub async fn custom_domain_worker_routes(
    connection_id: &str,
    zone_id: &str,
    domain: &str,
) -> Result<Value, String> {
    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or_else(|| "这个连接没有配置 Cloudflare API Token。".to_string())?;
    let payload = get(
        &account_id,
        &token,
        &format!("/zones/{zone_id}/workers/routes"),
    )
    .await?;
    Ok(json!({ "routes": worker_route_conflicts(&payload, domain) }))
}

/// Bind a custom domain (from a Cloudflare zone in the same account) to an R2 bucket.
fn explain_custom_domain_bind_error(message: &str) -> String {
    let lower = message.to_ascii_lowercase();
    if lower.contains("externally managed dns records")
        || (lower.contains("already") && lower.contains("dns record"))
        || lower.contains("record already exists")
    {
        return "该主机名已有其他 DNS 记录，R2 无法绑定。请先在 Cloudflare DNS 中删除同名的 A / AAAA / CNAME 记录，或者换一个子域名。".to_string();
    }
    message.to_string()
}

pub async fn add_custom_domain(
    connection_id: &str,
    bucket: &str,
    domain: &str,
    zone_id: &str,
) -> Result<Value, String> {
    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or_else(|| "这个连接没有配置 Cloudflare API Token。".to_string())?;
    let path = format!("/accounts/{account_id}/r2/buckets/{bucket}/domains/custom");
    let body = json!({
        "domain": domain,
        "zoneId": zone_id,
        "enabled": true,
    });
    let payload = request(&account_id, reqwest::Method::POST, &token, &path, Some(&body))
        .await
        .map_err(|cause| explain_custom_domain_bind_error(&cause))?;
    let result = payload.get("result");
    Ok(json!({
        "domain": result
            .and_then(|v| v.get("domain"))
            .and_then(Value::as_str)
            .unwrap_or(domain),
        "enabled": result
            .and_then(|v| v.get("enabled"))
            .and_then(Value::as_bool)
            .unwrap_or(true),
    }))
}

/// Detach a custom domain from an R2 bucket in Cloudflare.
pub async fn remove_custom_domain(
    connection_id: &str,
    bucket: &str,
    domain: &str,
) -> Result<(), String> {
    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or_else(|| "这个连接没有配置 Cloudflare API Token。".to_string())?;
    let path = format!("/accounts/{account_id}/r2/buckets/{bucket}/domains/custom/{domain}");
    request(&account_id, reqwest::Method::DELETE, &token, &path, None).await?;
    Ok(())
}

fn str_list(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

/// Fallback for `GetBucketCors` when the S3 key lacks Admin permission.
/// Uses the connection's Cloudflare API Token (needs `Workers R2 Storage: Read/Edit`).
pub async fn get_bucket_cors(connection_id: &str, bucket: &str) -> Result<Vec<s3::CorsRule>, String> {
    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or_else(|| "未配置 Cloudflare API Token。".to_string())?;
    let path = format!("/accounts/{account_id}/r2/buckets/{bucket}/cors");
    let payload = match get(&account_id, &token, &path).await {
        Ok(value) => value,
        Err(cause) if cause.contains("404") => return Ok(Vec::new()),
        Err(cause) => return Err(cause),
    };
    let rules = payload
        .get("result")
        .and_then(|r| r.get("rules"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| {
                    let allowed = item.get("allowed");
                    s3::CorsRule {
                        id: item.get("id").and_then(Value::as_str).map(str::to_string),
                        allowed_origins: str_list(allowed.and_then(|a| a.get("origins"))),
                        allowed_methods: str_list(allowed.and_then(|a| a.get("methods")))
                            .into_iter()
                            .map(|m| m.to_uppercase())
                            .collect(),
                        allowed_headers: str_list(allowed.and_then(|a| a.get("headers"))),
                        expose_headers: str_list(item.get("exposeHeaders")),
                        max_age_seconds: item
                            .get("maxAgeSeconds")
                            .and_then(Value::as_u64)
                            .map(|v| v as u32),
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(rules)
}

/// Fallback for `PutBucketCors` via Cloudflare REST API (`Workers R2 Storage: Edit`).
pub async fn put_bucket_cors(
    connection_id: &str,
    bucket: &str,
    rules: &[s3::CorsRule],
) -> Result<(), String> {
    if rules.is_empty() {
        return delete_bucket_cors(connection_id, bucket).await;
    }
    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or_else(|| "未配置 Cloudflare API Token。".to_string())?;
    let path = format!("/accounts/{account_id}/r2/buckets/{bucket}/cors");
    let cf_rules: Vec<Value> = rules
        .iter()
        .map(|rule| {
            let mut allowed = serde_json::Map::new();
            allowed.insert("origins".into(), json!(rule.allowed_origins));
            allowed.insert("methods".into(), json!(rule.allowed_methods));
            if !rule.allowed_headers.is_empty() {
                allowed.insert("headers".into(), json!(rule.allowed_headers));
            }
            let mut obj = serde_json::Map::new();
            if let Some(id) = &rule.id {
                if !id.trim().is_empty() {
                    obj.insert("id".into(), json!(id));
                }
            }
            obj.insert("allowed".into(), Value::Object(allowed));
            if !rule.expose_headers.is_empty() {
                obj.insert("exposeHeaders".into(), json!(rule.expose_headers));
            }
            if let Some(age) = rule.max_age_seconds {
                obj.insert("maxAgeSeconds".into(), json!(age));
            }
            Value::Object(obj)
        })
        .collect();
    request(
        &account_id,
        reqwest::Method::PUT,
        &token,
        &path,
        Some(&json!({ "rules": cf_rules })),
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dns_conflict_records_are_scoped_to_the_requested_hostname() {
        let payload = json!({
            "result": [
                {"id": "1", "type": "A", "name": "cdn.example.com", "content": "192.0.2.10", "proxied": true},
                {"id": "2", "type": "CNAME", "name": "other.example.com", "content": "example.com"},
                {"id": "3", "type": "CNAME", "name": "CDN.EXAMPLE.COM", "content": "example.com"}
            ]
        });
        let records = dns_conflict_records(&payload, "cdn.example.com");
        assert_eq!(records.len(), 2);
        assert_eq!(records[0]["type"], "A");
        assert_eq!(records[0]["proxied"], true);
        assert_eq!(records[1]["id"], "3");
    }

    #[test]
    fn dns_conflict_query_encodes_hostname_characters() {
        assert_eq!(encode_query_component("cdn.example.com"), "cdn.example.com");
        assert_eq!(encode_query_component("a b&c"), "a%20b%26c");
    }

    #[test]
    fn dns_conflict_bind_errors_get_an_actionable_message() {
        let translated = explain_custom_domain_bind_error(
            "Hostname 'cdn.example.com' already has externally managed DNS records (A, CNAME, etc). Delete them first or try a different hostname.（HTTP 409）",
        );
        assert!(translated.contains("已有其他 DNS 记录"), "{translated}");
        assert!(translated.contains("A / AAAA / CNAME"), "{translated}");
        assert_eq!(
            explain_custom_domain_bind_error("Authentication error（HTTP 403）"),
            "Authentication error（HTTP 403）"
        );
    }

    #[test]
    fn worker_route_conflicts_match_the_hostname_not_unrelated_routes() {
        let payload = json!({
            "result": [
                {"id": "1", "pattern": "*.dnzzk2.me/*", "script": "portfolio"},
                {"id": "2", "pattern": "ph.dnzzk2.me/*", "script": "portfolio"},
                {"id": "3", "pattern": "dnzzk2.me/*", "script": "portfolio"},
                {"id": "4", "pattern": "example.com/*", "script": "other"},
                {"id": "5", "pattern": "ph.dnzzk2.me/*", "script": ""}
            ]
        });
        let routes = worker_route_conflicts(&payload, "ph.dnzzk2.me");
        assert_eq!(routes.len(), 2);
        assert_eq!(routes[0]["pattern"], "*.dnzzk2.me/*");
        assert_eq!(routes[1]["script"], "portfolio");
        assert!(!worker_route_matches_host("dnzzk2.me/*", "ph.dnzzk2.me"));
        assert!(worker_route_matches_host(
            "https://ph.dnzzk2.me/assets/*",
            "ph.dnzzk2.me"
        ));
    }
}

/// Fallback for `DeleteBucketCors` via Cloudflare REST API.
pub async fn delete_bucket_cors(connection_id: &str, bucket: &str) -> Result<(), String> {
    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or_else(|| "未配置 Cloudflare API Token。".to_string())?;
    let path = format!("/accounts/{account_id}/r2/buckets/{bucket}/cors");
    match request(&account_id, reqwest::Method::DELETE, &token, &path, None).await {
        Ok(_) => Ok(()),
        Err(cause) if cause.contains("404") => Ok(()),
        Err(cause) => Err(cause),
    }
}

fn age_days_from_condition(condition: Option<&Value>) -> Option<u64> {
    let cond = condition?;
    let kind = cond.get("type").and_then(Value::as_str).unwrap_or("");
    if !kind.eq_ignore_ascii_case("Age") {
        return None;
    }
    let seconds = cond.get("maxAge").and_then(Value::as_u64)?;
    if seconds == 0 {
        return None;
    }
    Some((seconds + 86_399) / 86_400)
}

/// Read R2 bucket lifecycle rules via Cloudflare REST API (`GET /accounts/{account_id}/r2/buckets/{bucket}/lifecycle`).
pub async fn get_bucket_lifecycle(connection_id: &str, bucket: &str) -> Result<Vec<Value>, String> {
    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or_else(|| "需要配置包含 Workers R2 Storage 权限的 Cloudflare API Token 才能管理生命周期规则。".to_string())?;
    let path = format!("/accounts/{account_id}/r2/buckets/{bucket}/lifecycle");
    let payload = match get(&account_id, &token, &path).await {
        Ok(value) => value,
        Err(cause) if cause.contains("404") => return Ok(Vec::new()),
        Err(cause) => return Err(cause),
    };
    let rules = payload
        .get("result")
        .and_then(|r| r.get("rules"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .enumerate()
                .map(|(idx, item)| {
                    let id = item
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("rule-{}", idx + 1));
                    let enabled = item.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                    let prefix = item
                        .get("conditions")
                        .and_then(|c| c.get("prefix"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let delete_after_days = age_days_from_condition(
                        item.get("deleteObjectsTransition")
                            .and_then(|t| t.get("condition")),
                    );
                    let abort_multipart_days = age_days_from_condition(
                        item.get("abortMultipartUploadsTransition")
                            .and_then(|t| t.get("condition")),
                    );
                    let transition_ia_days = item
                        .get("storageClassTransitions")
                        .and_then(Value::as_array)
                        .and_then(|arr| arr.first())
                        .and_then(|t| age_days_from_condition(t.get("condition")));
                    json!({
                        "id": id,
                        "enabled": enabled,
                        "prefix": prefix,
                        "deleteAfterDays": delete_after_days,
                        "abortMultipartDays": abort_multipart_days,
                        "transitionIaDays": transition_ia_days,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(rules)
}

/// Replace R2 bucket lifecycle rules via Cloudflare REST API (`PUT /accounts/{account_id}/r2/buckets/{bucket}/lifecycle`).
pub async fn put_bucket_lifecycle(
    connection_id: &str,
    bucket: &str,
    rules: &[Value],
) -> Result<(), String> {
    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or_else(|| "需要配置包含 Workers R2 Storage: Edit 权限的 Cloudflare API Token 才能保存生命周期规则。".to_string())?;
    let path = format!("/accounts/{account_id}/r2/buckets/{bucket}/lifecycle");

    let mut cf_rules = Vec::with_capacity(rules.len());
    for (idx, rule) in rules.iter().enumerate() {
        let id = rule
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("rule-{}", idx + 1));
        let enabled = rule.get("enabled").and_then(Value::as_bool).unwrap_or(true);
        let prefix = rule
            .get("prefix")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        let delete_days = rule
            .get("deleteAfterDays")
            .and_then(Value::as_u64)
            .filter(|&d| d > 0);
        let abort_days = rule
            .get("abortMultipartDays")
            .and_then(Value::as_u64)
            .filter(|&d| d > 0);
        let ia_days = rule
            .get("transitionIaDays")
            .and_then(Value::as_u64)
            .filter(|&d| d > 0);

        if delete_days.is_none() && abort_days.is_none() && ia_days.is_none() {
            return Err(format!("规则 “{id}” 至少需要配置一项动作（自动删除、清理未完成分片或转低频存储）。"));
        }

        let mut obj = serde_json::Map::new();
        obj.insert("id".into(), json!(id));
        obj.insert("enabled".into(), json!(enabled));
        obj.insert("conditions".into(), json!({ "prefix": prefix }));

        if let Some(days) = delete_days {
            obj.insert(
                "deleteObjectsTransition".into(),
                json!({
                    "condition": {
                        "type": "Age",
                        "maxAge": days.saturating_mul(86_400),
                    }
                }),
            );
        }
        if let Some(days) = abort_days {
            obj.insert(
                "abortMultipartUploadsTransition".into(),
                json!({
                    "condition": {
                        "type": "Age",
                        "maxAge": days.saturating_mul(86_400),
                    }
                }),
            );
        }
        if let Some(days) = ia_days {
            obj.insert(
                "storageClassTransitions".into(),
                json!([{
                    "condition": {
                        "type": "Age",
                        "maxAge": days.saturating_mul(86_400),
                    },
                    "storageClass": "InfrequentAccess",
                }]),
            );
        }
        cf_rules.push(Value::Object(obj));
    }

    request(
        &account_id,
        reqwest::Method::PUT,
        &token,
        &path,
        Some(&json!({ "rules": cf_rules })),
    )
    .await?;
    Ok(())
}
