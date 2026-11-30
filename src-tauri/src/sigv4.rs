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

pub fn sha256_hex(data: &[u8]) -> String {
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

pub fn now_iso() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let rest = secs % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.000Z",
        rest / 3600,
        (rest % 3600) / 60,
        rest % 60
    )
}

pub fn civil_from_days(days: i64) -> (i64, u32, u32) {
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

fn signing_key(secret: &str, date: &str, region: &str) -> Vec<u8> {
    let mut key = hmac(format!("AWS4{secret}").as_bytes(), date.as_bytes());
    key = hmac(&key, region.as_bytes());
    key = hmac(&key, SERVICE.as_bytes());
    hmac(&key, b"aws4_request")
}

/// Header-based SigV4 for real S3 calls. `extra` headers (e.g. content-type)
/// are signed as well, sorted together with the host/x-amz headers.
pub fn signed_headers(
    method: &str,
    host: &str,
    path: &str,
    query: &str,
    region: &str,
    access_key_id: &str,
    secret_access_key: &str,
    payload_hash: &str,
    extra: &[(String, String)],
) -> Vec<(String, String)> {
    let amz_date = timestamp();
    let date = amz_date[..8].to_string();

    let mut headers: Vec<(String, String)> = vec![
        ("host".into(), host.to_string()),
        ("x-amz-content-sha256".into(), payload_hash.to_string()),
        ("x-amz-date".into(), amz_date.clone()),
    ];
    headers.extend(extra.iter().cloned());
    headers.sort_by(|a, b| a.0.cmp(&b.0));

    let canonical_headers = headers
        .iter()
        .map(|(name, value)| format!("{name}:{}\n", value.trim()))
        .collect::<String>();
    let signed = headers
        .iter()
        .map(|(name, _)| name.as_str())
        .collect::<Vec<_>>()
        .join(";");

    let canonical_request = format!(
        "{method}\n{path}\n{query}\n{canonical_headers}\n{signed}\n{payload_hash}"
    );
    let scope = format!("{date}/{region}/{SERVICE}/aws4_request");
    let string_to_sign = format!(
        "{ALGORITHM}\n{amz_date}\n{scope}\n{}",
        sha256_hex(canonical_request.as_bytes())
    );
    let key = signing_key(secret_access_key, &date, region);
    let signature = hex(&hmac(&key, string_to_sign.as_bytes()));

    let mut out: Vec<(String, String)> = vec![
        ("x-amz-date".into(), amz_date),
        ("x-amz-content-sha256".into(), payload_hash.to_string()),
        (
            "authorization".into(),
            format!(
                "{ALGORITHM} Credential={access_key_id}/{scope}, SignedHeaders={signed}, Signature={signature}"
            ),
        ),
    ];
    out.extend(extra.iter().cloned());
    out
}

pub fn scheme_of(endpoint: &str) -> &'static str {
    if endpoint.trim().to_ascii_lowercase().starts_with("http://") {
        "http"
    } else {
        "https"
    }
}

pub struct PresignRequest<'a> {
    pub method: &'a str,
    pub scheme: &'a str,
    pub host: &'a str,
    pub path: &'a str,
    pub region: &'a str,
    pub access_key_id: &'a str,
    pub secret_access_key: &'a str,
    pub expires_in: u64,
    pub content_length: Option<u64>,
    pub query: Vec<(String, String)>,
}

/// Returns a full presigned URL. Callers pass the unencoded path/query; this
/// function encodes, sorts and signs them.
pub fn presign(request: PresignRequest<'_>) -> String {
    let timestamp = timestamp();
    let date = &timestamp[..8];
    let scope = format!("{date}/{}/{SERVICE}/aws4_request", request.region);
    let credential = format!("{}/{}", request.access_key_id, scope);
    let signed_headers = if request.content_length.is_some() {
        "content-length;host"
    } else {
        "host"
    };
    let canonical_headers = match request.content_length {
        Some(len) => format!("content-length:{len}\nhost:{}\n", request.host),
        None => format!("host:{}\n", request.host),
    };

    let mut params: Vec<(String, String)> = vec![
        ("X-Amz-Algorithm".into(), ALGORITHM.into()),
        ("X-Amz-Content-Sha256".into(), UNSIGNED_PAYLOAD.into()),
        ("X-Amz-Credential".into(), credential),
        ("X-Amz-Date".into(), timestamp.clone()),
        ("X-Amz-Expires".into(), request.expires_in.to_string()),
        ("X-Amz-SignedHeaders".into(), signed_headers.into()),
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
        "{}\n{}\n{}\n{}\n{}\n{}",
        request.method,
        canonical_path,
        canonical_query,
        canonical_headers,
        signed_headers,
        UNSIGNED_PAYLOAD
    );

    let string_to_sign = format!(
        "{ALGORITHM}\n{}\n{}\n{}",
        timestamp,
        scope,
        sha256_hex(canonical_request.as_bytes())
    );

    let key = signing_key(request.secret_access_key, date, request.region);
    let signature = hex(&hmac(&key, string_to_sign.as_bytes()));

    let mut final_query = canonical_query;
    final_query.push_str("&X-Amz-Signature=");
    final_query.push_str(&signature);

    let scheme = if request.scheme.is_empty() { "https" } else { request.scheme };
    format!(
        "{scheme}://{}{}?{}",
        request.host, canonical_path, final_query
    )
}

/// Standard RFC 1321 MD5 digest, Base64-encoded for S3 `Content-MD5` headers
/// (required by `PutBucketCors`).
pub fn md5_base64(data: &[u8]) -> String {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
        5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20,
        4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
        0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
        0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
        0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
        0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
        0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
        0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
    ];

    let mut msg = data.to_vec();
    let bit_len = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let (mut a0, mut b0, mut c0, mut d0) = (0x6745_2301u32, 0xefcd_ab89u32, 0x98ba_dcfeu32, 0x1032_5476u32);
    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for (i, word) in m.iter_mut().enumerate() {
            *word = u32::from_le_bytes([chunk[4 * i], chunk[4 * i + 1], chunk[4 * i + 2], chunk[4 * i + 3]]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let temp = d;
            d = c;
            c = b;
            b = b.wrapping_add(a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]).rotate_left(S[i]));
            a = temp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut digest = [0u8; 16];
    digest[0..4].copy_from_slice(&a0.to_le_bytes());
    digest[4..8].copy_from_slice(&b0.to_le_bytes());
    digest[8..12].copy_from_slice(&c0.to_le_bytes());
    digest[12..16].copy_from_slice(&d0.to_le_bytes());
    B64.encode(digest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn md5_base64_matches_rfc1321() {
        assert_eq!(md5_base64(b""), "1B2M2Y8AsgTpgAmY7PhCfg==");
        assert_eq!(md5_base64(b"abc"), "kAFQmDzST7DWlj99KOF/cg==");
    }

    #[test]
    fn presign_binds_content_length_and_encodes_paths() {
        let without_len = presign(PresignRequest {
            method: "GET",
            scheme: "https",
            host: "acct.r2.cloudflarestorage.com",
            path: "/bucket/hello world[1].txt",
            region: "auto",
            access_key_id: "AKIA",
            secret_access_key: "SECRET",
            expires_in: 300,
            content_length: None,
            query: Vec::new(),
        });
        assert!(without_len.contains("/bucket/hello%20world%5B1%5D.txt?"));
        assert!(without_len.contains("X-Amz-SignedHeaders=host"));

        let len_1024 = presign(PresignRequest {
            method: "PUT",
            scheme: "https",
            host: "acct.r2.cloudflarestorage.com",
            path: "/bucket/photo.png",
            region: "auto",
            access_key_id: "AKIA",
            secret_access_key: "SECRET",
            expires_in: 900,
            content_length: Some(1024),
            query: Vec::new(),
        });
        let len_2048 = presign(PresignRequest {
            method: "PUT",
            scheme: "https",
            host: "acct.r2.cloudflarestorage.com",
            path: "/bucket/photo.png",
            region: "auto",
            access_key_id: "AKIA",
            secret_access_key: "SECRET",
            expires_in: 900,
            content_length: Some(2048),
            query: Vec::new(),
        });
        assert!(len_1024.contains("X-Amz-SignedHeaders=content-length%3Bhost"));
        assert_ne!(
            len_1024.split("X-Amz-Signature=").nth(1),
            len_2048.split("X-Amz-Signature=").nth(1)
        );
    }
}
