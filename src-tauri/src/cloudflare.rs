//! Cloudflare management API: the public access state of an R2 bucket.
//! Uses the same per-account token as analytics (needs R2:Read, and Zone:Read
//! for custom domains).

use std::time::Duration;

use serde_json::{json, Value};

use crate::vault;

const API: &str = "https://api.cloudflare.com/client/v4";

async fn get(token: &str, path: &str) -> Result<Value, String> {
    let client = reqwest::Client::new();
    let response = client
        .get(format!("{API}{path}"))
        .bearer_auth(token)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|cause| cause.to_string())?;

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
