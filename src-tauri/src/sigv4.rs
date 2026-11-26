//! Minimal SigV4 presigner for R2's S3 API. No AWS SDK: the URL shape only
//! needs the canonical request, the string to sign and the signing key.

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};

const ALGORITHM: &str = "AWS4-HMAC-SHA256";
const SERVICE: &str = "s3";
const UNSIGNED_PAYLOAD: &str = "UNSIGNED-PAYLOAD";

type HmacSha256 = Hmac<Sha256>;

fn hmac(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(key).expect("hmac key");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hex(&hasher.finalize())
}

/// RFC 3986 percent-encoding; `/` is preserved in paths but encoded in queries.
pub fn uri_encode(input: &str, encode_slash: bool) -> String {
    let mut out = String::new();
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(byte as char)
            }
            b'/' if !encode_slash => out.push('/'),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// 20261126T161836Z
pub fn timestamp() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format_timestamp(now)
}

pub fn format_timestamp(secs: u64) -> String {
    // Civil-from-days; enough for the presign timestamp.
    let days = (secs / 86_400) as i64;
    let rest = secs % 86_400;
    let (hour, minute, second) = (rest / 3600, (rest % 3600) / 60, rest % 60);
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}{month:02}{day:02}T{hour:02}{minute:02}{second:02}Z")
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m as u32, d as u32)
}

pub struct PresignRequest<'a> {
    pub method: &'a str,
    pub host: &'a str,
    pub path: &'a str,
    pub region: &'a str,
    pub access_key_id: &'a str,
    pub secret_access_key: &'a str,
    pub expires_in: u64,
    pub query: Vec<(String, String)>,
}

/// Returns a full presigned URL. Callers pass the unencoded path/query; this
/// function encodes, sorts and signs them.
pub fn presign(request: PresignRequest<'_>) -> String {
    let timestamp = timestamp();
    let date = &timestamp[..8];
    let scope = format!("{date}/{}/{SERVICE}/aws4_request", request.region);
    let credential = format!("{}/{}", request.access_key_id, scope);

    let mut params: Vec<(String, String)> = vec![
        ("X-Amz-Algorithm".into(), ALGORITHM.into()),
        ("X-Amz-Content-Sha256".into(), UNSIGNED_PAYLOAD.into()),
        ("X-Amz-Credential".into(), credential),
        ("X-Amz-Date".into(), timestamp.clone()),
        ("X-Amz-Expires".into(), request.expires_in.to_string()),
        ("X-Amz-SignedHeaders".into(), "host".into()),
    ];
    params.extend(request.query);

    // Canonical query: encoded pairs sorted by encoded key.
    let mut encoded: Vec<(String, String)> = params
        .iter()
        .map(|(key, value)| (uri_encode(key, true), uri_encode(value, true)))
        .collect();
    encoded.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let canonical_query = encoded
        .iter()
        .map(|(key, value)| format!("{key}={value}"))
        .collect::<Vec<_>>()
        .join("&");

    let canonical_path = uri_encode(request.path, false);
    let canonical_request = format!(
        "{}\n{}\n{}\nhost:{}\n\nhost\n{}",
        request.method, canonical_path, canonical_query, request.host, UNSIGNED_PAYLOAD
    );

    let string_to_sign = format!(
        "{ALGORITHM}\n{}\n{}\n{}",
        timestamp,
        scope,
        sha256_hex(canonical_request.as_bytes())
    );

    let mut key = hmac(
        format!("AWS4{}", request.secret_access_key).as_bytes(),
        date.as_bytes(),
    );
    key = hmac(&key, request.region.as_bytes());
    key = hmac(&key, SERVICE.as_bytes());
    key = hmac(&key, b"aws4_request");
    let signature = hex(&hmac(&key, string_to_sign.as_bytes()));

    let mut final_query = canonical_query;
    final_query.push_str("&X-Amz-Signature=");
    final_query.push_str(&signature);

    format!(
        "https://{}{}?{}",
        request.host, canonical_path, final_query
    )
}

/// Kept for the header-signed (non-presigned) calls we need later.
pub fn _unused_sha256() -> String {
    sha256_hex(b"")
}

pub fn _unused_b64() -> String {
    B64.encode(b"")
}
