//! Cloudflare management API: the public access state of an R2 bucket.
//! Uses the same per-account token as analytics (needs R2:Read, and Zone:Read
//! for custom domains).

use std::time::Duration;

use serde_json::{json, Value};

use crate::{s3, vault};

const API: &str = "https://api.cloudflare.com/client/v4";

async fn request(
    method: reqwest::Method,
    token: &str,
    path: &str,
    body: Option<&Value>,
) -> Result<Value, String> {
    let client = reqwest::Client::new();
    let mut req = client
        .request(method, format!("{API}{path}"))
        .bearer_auth(token)
        .timeout(Duration::from_secs(15));
    if let Some(payload) = body {
        req = req.json(payload);
    }
    let response = req.send().await.map_err(|cause| cause.to_string())?;

    let status = response.status();
    let payload: Value = response.json().await.map_err(|cause| cause.to_string())?;
    if !status.is_success() || payload.get("success").and_then(Value::as_bool) == Some(false) {
        let message = payload
            .get("errors")
            .and_then(Value::as_array)
            .and_then(|errors| errors.first())
            .and_then(|error| error.get("message"))
            .and_then(Value::as_str)
            .unwrap_or("Cloudflare API 请求失败。");
        return Err(format!("{message}（HTTP {status}）"));
    }
    Ok(payload)
}

async fn get(token: &str, path: &str) -> Result<Value, String> {
    request(reqwest::Method::GET, token, path, None).await
}

/// r2.dev state plus the custom domains attached to the bucket.
pub async fn public_access(connection_id: &str, bucket: &str) -> Result<Value, String> {
    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or_else(|| "这个连接没有配置 Cloudflare API Token。".to_string())?;
    let base = format!("/accounts/{account_id}/r2/buckets/{bucket}/domains");

    // r2.dev may be unavailable on some plans; a failure there must not hide the
    // custom domains, so only the custom list is treated as required.
    let managed = get(&token, &format!("{base}/managed")).await;
    let custom = get(&token, &format!("{base}/custom"))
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
    let payload = request(reqwest::Method::PUT, &token, &path, Some(&body)).await?;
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
    let payload = get(&token, &path).await?;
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

/// Bind a custom domain (from a Cloudflare zone in the same account) to an R2 bucket.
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
    let payload = request(reqwest::Method::POST, &token, &path, Some(&body)).await?;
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
    request(reqwest::Method::DELETE, &token, &path, None).await?;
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
    let payload = match get(&token, &path).await {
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
        reqwest::Method::PUT,
        &token,
        &path,
        Some(&json!({ "rules": cf_rules })),
    )
    .await?;
    Ok(())
}

/// Fallback for `DeleteBucketCors` via Cloudflare REST API.
pub async fn delete_bucket_cors(connection_id: &str, bucket: &str) -> Result<(), String> {
    let (account_id, token) = vault::analytics_target(connection_id)
        .ok_or_else(|| "未配置 Cloudflare API Token。".to_string())?;
    let path = format!("/accounts/{account_id}/r2/buckets/{bucket}/cors");
    match request(reqwest::Method::DELETE, &token, &path, None).await {
        Ok(_) => Ok(()),
        Err(cause) if cause.contains("404") => Ok(()),
        Err(cause) => Err(cause),
    }
}
