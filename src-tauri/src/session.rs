//! Session cookie compatibility with the Node sidecar: a base64url payload
//! (`{ exp, nonce }`) signed with HMAC-SHA256, stored in an HttpOnly cookie.

use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64URL;
use base64::Engine;
use hmac::{Hmac, Mac};
use rand::RngCore;
use sha2::Sha256;

pub const COOKIE_NAME: &str = "r2lab_session";
pub const TTL_MS: u64 = 7 * 24 * 60 * 60 * 1000;

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn sign(secret: &str, payload: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("hmac key");
    mac.update(payload.as_bytes());
    B64URL.encode(mac.finalize().into_bytes())
}

pub fn create_token(secret: &str) -> String {
    let mut nonce = [0u8; 8];
    rand::thread_rng().fill_bytes(&mut nonce);
    let payload = B64URL.encode(
        serde_json::json!({ "exp": now_ms() + TTL_MS, "nonce": hex(&nonce) }).to_string(),
    );
    let signature = sign(secret, &payload);
    format!("{payload}.{signature}")
}

pub fn verify_token(secret: &str, token: &str) -> bool {
    verify_token_at(secret, token, now_ms())
}

fn verify_token_at(secret: &str, token: &str, now: u64) -> bool {
    let mut parts = token.split('.');
    let (Some(payload), Some(signature), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    let Ok(sig_bytes) = B64URL.decode(signature) else {
        return false;
    };
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("hmac key");
    mac.update(payload.as_bytes());
    if mac.verify_slice(&sig_bytes).is_err() {
        return false;
    }
    let Ok(raw) = B64URL.decode(payload) else {
        return false;
    };
    let Ok(data) = serde_json::from_slice::<serde_json::Value>(&raw) else {
        return false;
    };
    data.get("exp")
        .and_then(|value| value.as_u64())
        .is_some_and(|exp| exp > now)
}

pub fn read_cookie(header: Option<&str>) -> Option<&str> {
    header?.split(';').find_map(|part| {
        let (name, value) = part.trim().split_once('=')?;
        (name == COOKIE_NAME).then_some(value)
    })
}

pub fn set_cookie_header(secret: &str, secure: bool) -> String {
    let token = create_token(secret);
    let mut cookie = format!(
        "{COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={}",
        TTL_MS / 1000
    );
    if secure {
        cookie.push_str("; Secure");
    }
    cookie
}

pub fn clear_cookie_header() -> String {
    format!("{COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0")
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verifies_valid_token_and_rejects_tampering_or_expiry() {
        let secret = "super-secret-session-key";
        let token = create_token(secret);
        assert!(verify_token(secret, &token));
        assert!(!verify_token("wrong-secret", &token));

        let (payload, sig) = token.split_once('.').unwrap();
        let mut altered_sig = sig.as_bytes().to_vec();
        altered_sig[0] = if altered_sig[0] == b'A' { b'B' } else { b'A' };
        let tampered_sig = format!("{payload}.{}", String::from_utf8(altered_sig).unwrap());
        assert!(!verify_token(secret, &tampered_sig));

        let mut altered_payload = payload.as_bytes().to_vec();
        altered_payload[0] = if altered_payload[0] == b'e' { b'f' } else { b'e' };
        let tampered_payload = format!("{}.{}", String::from_utf8(altered_payload).unwrap(), sig);
        assert!(!verify_token(secret, &tampered_payload));

        assert!(!verify_token(secret, "malformed"));
        assert!(!verify_token(secret, "a.b.c"));
        assert!(!verify_token_at(secret, &token, now_ms() + TTL_MS + 1000));
    }
}
