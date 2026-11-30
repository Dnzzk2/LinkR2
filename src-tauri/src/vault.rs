//! Vault compatibility with the Node sidecar.
//!
//! Same file shape, same KDF (scrypt N=32768 r=8 p=1, 32-byte key) and the
//! same AES-256-GCM sealing with the AAD labels the Node code uses, so an
//! existing vault file can be opened by either implementation.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::RngCore;
use scrypt::{scrypt, Params};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

const KEY_BYTES: usize = 32;
const VERIFIER_PLAINTEXT: &str = "r2lab-vault-v1";
const DEFAULT_STORAGE_GB: f64 = 10.0;
const DEFAULT_CLASS_A: f64 = 1_000_000.0;
const DEFAULT_CLASS_B: f64 = 10_000_000.0;

/// The unlocked vault key. Zeroizes its bytes on drop, so locking the vault
/// actually erases the key instead of only forgetting a copy of it.
pub struct VaultKey([u8; KEY_BYTES]);

impl VaultKey {
    fn new(bytes: [u8; KEY_BYTES]) -> Self {
        Self(bytes)
    }
}

impl Clone for VaultKey {
    fn clone(&self) -> Self {
        Self(self.0)
    }
}

impl std::ops::Deref for VaultKey {
    type Target = [u8; KEY_BYTES];

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl Drop for VaultKey {
    fn drop(&mut self) {
        self.0.fill(0);
    }
}

static UNLOCKED: Mutex<Option<VaultKey>> = Mutex::new(None);

#[derive(Debug)]
pub enum VaultError {
    Missing,
    AlreadyExists,
    Corrupt,
    Unauthorized,
    NotFound,
    BadRequest(String),
}

impl VaultError {
    pub fn status(&self) -> u16 {
        match self {
            Self::Missing => 428,
            Self::AlreadyExists => 409,
            Self::Corrupt => 500,
            Self::Unauthorized => 401,
            Self::NotFound => 404,
            Self::BadRequest(_) => 400,
        }
    }

    pub fn message(&self) -> String {
        match self {
            Self::Missing => "先创建主密码。".to_string(),
            Self::AlreadyExists => "主密码已设置，不能重复初始化。".to_string(),
            Self::Corrupt => "Vault 文件损坏，无法读取。".to_string(),
            Self::Unauthorized => "主密码不正确。".to_string(),
            Self::NotFound => "连接不存在。".to_string(),
            Self::BadRequest(message) => message.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SealedSecret {
    pub iv: String,
    pub tag: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Kdf {
    #[allow(dead_code)]
    pub name: String,
    pub salt: String,
    #[serde(rename = "N")]
    pub n: u32,
    pub r: u32,
    pub p: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Quota {
    #[serde(rename = "storageGB")]
    pub storage_gb: f64,
    #[serde(rename = "classA")]
    pub class_a: f64,
    #[serde(rename = "classB")]
    pub class_b: f64,
}

impl Default for Quota {
    fn default() -> Self {
        Self {
            storage_gb: DEFAULT_STORAGE_GB,
            class_a: DEFAULT_CLASS_A,
            class_b: DEFAULT_CLASS_B,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredConnection {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_label: Option<String>,
    pub endpoint: String,
    pub region: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bucket: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quota: Option<Quota>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub public_base_url: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub public_base_urls: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub bucket_aliases: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub analytics_token: Option<SealedSecret>,
    pub access_key_id: SealedSecret,
    pub secret_access_key: SealedSecret,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct VaultFile {
    pub version: u32,
    pub kdf: Kdf,
    pub verifier: SealedSecret,
    pub connections: Vec<StoredConnection>,
    #[serde(default, rename = "quotaPolicy", skip_serializing_if = "Option::is_none")]
    pub quota_policy: Option<QuotaPolicy>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct QuotaPolicy {
    pub block_uploads: bool,
    pub block_copies: bool,
    pub block_downloads: bool,
    pub block_lists: bool,
    pub block_on_storage: bool,
    pub block_on_class_a: bool,
    pub block_on_class_b: bool,
    pub warning_percent: u32,
    pub hard_percent: u32,
    pub unknown_usage: String,
}

impl Default for QuotaPolicy {
    fn default() -> Self {
        Self {
            block_uploads: true,
            block_copies: true,
            block_downloads: false,
            block_lists: false,
            block_on_storage: true,
            block_on_class_a: true,
            block_on_class_b: true,
            warning_percent: 80,
            hard_percent: 100,
            unknown_usage: "allow".to_string(),
        }
    }
}

pub fn vault_path() -> PathBuf {
    if let Ok(value) = std::env::var("VAULT_PATH") {
        if !value.trim().is_empty() {
            return PathBuf::from(value);
        }
    }

    // Development: reuse the repo's .data folder (the web sidecar uses the same
    // file), whether the binary runs from the repo root or from src-tauri.
    for candidate in [PathBuf::from(".data/vault.json"), PathBuf::from("../.data/vault.json")] {
        if candidate.exists() {
            return candidate;
        }
    }

    // Packaged app: keep the vault in the OS app-data folder under LinkR2
    // (with seamless fallback if a legacy r2-lab-desktop vault already exists).
    if let Some(home) = std::env::var_os("HOME") {
        let base = PathBuf::from(home).join("Library/Application Support");
        let primary = base.join("LinkR2").join("vault.json");
        if primary.exists() {
            return primary;
        }
        let legacy = base.join("r2-lab-desktop").join("vault.json");
        if legacy.exists() {
            return legacy;
        }
        return primary;
    }

    PathBuf::from(".data/vault.json")
}

fn write_raw_0600(path: &Path, body: &str) -> Result<(), VaultError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|_| VaultError::Corrupt)?;
    }
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, body).map_err(|_| VaultError::Corrupt)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&temp, fs::Permissions::from_mode(0o600))
            .map_err(|_| VaultError::Corrupt)?;
    }
    fs::rename(&temp, path).map_err(|_| VaultError::Corrupt)?;
    Ok(())
}

fn read_vault_at(path: &Path) -> Result<VaultFile, VaultError> {
    if !path.exists() {
        return Err(VaultError::Missing);
    }
    let raw = fs::read_to_string(path).map_err(|_| VaultError::Corrupt)?;
    let file: VaultFile = serde_json::from_str(&raw).map_err(|_| VaultError::Corrupt)?;
    if file.version != 1 {
        return Err(VaultError::Corrupt);
    }
    Ok(file)
}

fn read_vault() -> Result<VaultFile, VaultError> {
    read_vault_at(&vault_path())
}

fn write_vault_at(path: &Path, file: &VaultFile) -> Result<(), VaultError> {
    let body = serde_json::to_string_pretty(file).map_err(|_| VaultError::Corrupt)?;
    write_raw_0600(path, &body)
}

fn write_vault(file: &VaultFile) -> Result<(), VaultError> {
    write_vault_at(&vault_path(), file)
}

fn derive_key(password: &str, salt: &[u8], n: u32, r: u32, p: u32) -> Result<[u8; KEY_BYTES], VaultError> {
    let log_n = (n as f64).log2().round() as u8;
    if 1u32 << log_n != n {
        return Err(VaultError::Corrupt);
    }
    let params = Params::new(log_n, r, p, KEY_BYTES).map_err(|_| VaultError::Corrupt)?;
    let mut key = [0u8; KEY_BYTES];
    scrypt(password.as_bytes(), salt, &params, &mut key).map_err(|_| VaultError::Corrupt)?;
    Ok(key)
}

fn seal(key: &[u8; KEY_BYTES], plaintext: &[u8], aad: &[u8]) -> SealedSecret {
    let cipher = Aes256Gcm::new_from_slice(key).expect("key length");
    let mut iv = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut iv);
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&iv), Payload { msg: plaintext, aad })
        .expect("seal");
    let (data, tag) = ciphertext.split_at(ciphertext.len() - 16);
    SealedSecret {
        iv: B64.encode(iv),
        tag: B64.encode(tag),
        data: B64.encode(data),
    }
}

fn open(key: &[u8; KEY_BYTES], secret: &SealedSecret, aad: &[u8]) -> Option<Vec<u8>> {
    let iv = B64.decode(&secret.iv).ok()?;
    if iv.len() != 12 {
        return None;
    }
    let mut ciphertext = B64.decode(&secret.data).ok()?;
    ciphertext.extend(B64.decode(&secret.tag).ok()?);
    let cipher = Aes256Gcm::new_from_slice(key).ok()?;
    cipher
        .decrypt(Nonce::from_slice(&iv), Payload { msg: &ciphertext, aad })
        .ok()
}

fn setup_at(path: &Path, password: &str) -> Result<[u8; KEY_BYTES], VaultError> {
    if path.exists() {
        return Err(VaultError::AlreadyExists);
    }
    let mut salt = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt);
    let key = derive_key(password, &salt, 32_768, 8, 1)?;
    let file = serde_json::json!({
        "version": 1,
        "kdf": { "name": "scrypt", "salt": B64.encode(salt), "N": 32768, "r": 8, "p": 1 },
        "verifier": seal(&key, VERIFIER_PLAINTEXT.as_bytes(), b"verifier"),
        "connections": seed_connections(&key),
    });
    let body = serde_json::to_string_pretty(&file).map_err(|_| VaultError::Corrupt)?;
    write_raw_0600(path, &body)?;
    Ok(key)
}

/// Build the first connection from the `R2_*` environment variables, matching
/// what the retired Node sidecar did. Absent variables yield an empty list,
/// which is the normal path when the connection is added in the UI instead.
fn seed_connections(key: &[u8; KEY_BYTES]) -> Vec<StoredConnection> {
    let read = |name: &str| {
        std::env::var(name)
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    };
    let (Some(access), Some(secret)) = (read("R2_ACCESS_KEY_ID"), read("R2_SECRET_ACCESS_KEY"))
    else {
        return Vec::new();
    };
    let account = read("R2_ACCOUNT_ID").unwrap_or_default();
    let Some(endpoint) = read("R2_ENDPOINT").or_else(|| {
        (!account.is_empty()).then(|| format!("https://{account}.r2.cloudflarestorage.com"))
    }) else {
        return Vec::new();
    };

    let endpoint = endpoint.trim_end_matches('/').to_string();
    let bucket = read("R2_BUCKET");
    let id = uuid::Uuid::new_v4().to_string();
    vec![StoredConnection {
        id: id.clone(),
        name: bucket.clone().unwrap_or_else(|| "Default connection".to_string()),
        account_id: (!account.is_empty())
            .then_some(account)
            .or_else(|| infer_account_id(&endpoint)),
        account_label: None,
        endpoint,
        region: read("R2_REGION").unwrap_or_else(|| "auto".to_string()),
        bucket,
        quota: None,
        public_base_url: None,
        public_base_urls: BTreeMap::new(),
        bucket_aliases: BTreeMap::new(),
        analytics_token: None,
        access_key_id: seal(key, access.as_bytes(), format!("conn:{id}:access").as_bytes()),
        secret_access_key: seal(key, secret.as_bytes(), format!("conn:{id}:secret").as_bytes()),
        created_at: crate::sigv4::now_iso(),
    }]
}

/// Create a fresh vault once; refuses to overwrite an existing vault file (409).
pub fn setup(password: &str) -> Result<(), VaultError> {
    let mut unlocked = UNLOCKED.lock().expect("vault lock");
    let path = vault_path();
    let mut key = setup_at(&path, password)?;
    *unlocked = Some(VaultKey::new(key));
    key.fill(0);
    Ok(())
}

fn verify_at(path: &Path, password: &str) -> Result<([u8; KEY_BYTES], VaultFile), VaultError> {
    let file = read_vault_at(path)?;
    let salt = B64.decode(&file.kdf.salt).map_err(|_| VaultError::Corrupt)?;
    let key = derive_key(password, &salt, file.kdf.n, file.kdf.r, file.kdf.p)?;

    let verifier = open(&key, &file.verifier, b"verifier").ok_or(VaultError::Unauthorized)?;
    if verifier != VERIFIER_PLAINTEXT.as_bytes() {
        return Err(VaultError::Unauthorized);
    }

    Ok((key, file))
}

pub fn unlock(password: &str) -> Result<Vec<Value>, VaultError> {
    let (mut key, file) = verify_at(&vault_path(), password)?;
    *UNLOCKED.lock().expect("vault lock") = Some(VaultKey::new(key));
    key.fill(0);
    Ok(file.connections.iter().map(public_connection).collect())
}

pub fn lock() {
    // Dropping the stored VaultKey zeroizes the key bytes.
    drop(UNLOCKED.lock().expect("vault lock").take());
}

pub fn is_unlocked() -> bool {
    UNLOCKED.lock().expect("vault lock").is_some()
}

pub fn status() -> Value {
    let initialized = read_vault().is_ok();
    json!({ "initialized": initialized, "unlocked": initialized && is_unlocked() })
}

pub struct Target {
    pub connection_id: String,
    pub endpoint: String,
    pub region: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    pub bucket: Option<String>,
}

/// Active vault encryption key while unlocked, used to seal sensitive local caches.
pub fn active_key() -> Option<VaultKey> {
    UNLOCKED.lock().ok()?.clone()
}

/// The endpoint and S3 keys for a connection, decrypted with the unlocked key.
pub fn target(connection_id: Option<&str>) -> Option<Target> {
    let key = UNLOCKED.lock().ok()?.clone()?;
    let file = read_vault().ok()?;
    let connection = match connection_id {
        Some(id) => file.connections.iter().find(|item| item.id == id)?,
        None => file.connections.first()?,
    };
    let access = open(
        &key,
        &connection.access_key_id,
        format!("conn:{}:access", connection.id).as_bytes(),
    )?;
    let secret = open(
        &key,
        &connection.secret_access_key,
        format!("conn:{}:secret", connection.id).as_bytes(),
    )?;
    Some(Target {
        connection_id: connection.id.clone(),
        endpoint: connection.endpoint.clone(),
        region: connection.region.clone(),
        access_key_id: String::from_utf8(access).ok()?,
        secret_access_key: String::from_utf8(secret).ok()?,
        bucket: connection.bucket.clone(),
    })
}

/// Account id and Analytics token for a connection (both needed for usage).
/// Falls back to any other connection sharing the same Cloudflare account key,
/// matching the Node sidecar's `getAccountAnalytics`.
pub fn analytics_target(connection_id: &str) -> Option<(String, String)> {
    let key = UNLOCKED.lock().ok()?.clone()?;
    let file = read_vault().ok()?;
    let connection = file.connections.iter().find(|item| item.id == connection_id)?;
    let target_key = account_key_of(&connection.endpoint, connection.account_id.as_deref());

    let carrier = if connection.analytics_token.is_some() {
        connection
    } else {
        file.connections.iter().find(|item| {
            item.analytics_token.is_some()
                && account_key_of(&item.endpoint, item.account_id.as_deref()) == target_key
        })?
    };

    let token = open(
        &key,
        carrier.analytics_token.as_ref()?,
        format!("conn:{}:analytics", carrier.id).as_bytes(),
    )?;
    let account_id = carrier
        .account_id
        .clone()
        .or_else(|| infer_account_id(&carrier.endpoint))
        .or_else(|| connection.account_id.clone())
        .or_else(|| infer_account_id(&connection.endpoint))?;
    Some((
        account_id,
        String::from_utf8(token).ok()?,
    ))
}

#[derive(Debug, Clone)]
pub struct ConnectionMeta {
    pub id: String,
    pub account_key: String,
    pub bucket: Option<String>,
    pub quota: Quota,
}

pub fn connection_meta(connection_id: Option<&str>) -> Option<ConnectionMeta> {
    let file = read_vault().ok()?;
    let connection = match connection_id {
        Some(id) if !id.is_empty() => file.connections.iter().find(|item| item.id == id)?,
        _ => file.connections.first()?,
    };
    Some(ConnectionMeta {
        id: connection.id.clone(),
        account_key: account_key_of(&connection.endpoint, connection.account_id.as_deref()),
        bucket: connection.bucket.clone(),
        quota: connection.quota.clone().unwrap_or_default(),
    })
}

pub fn quota_policy_typed() -> QuotaPolicy {
    let file = read_vault().ok();
    let base = file
        .as_ref()
        .and_then(|file| file.quota_policy.clone())
        .unwrap_or_default();
    normalize_quota_policy(None, &base)
}

pub fn connection_quota(connection_id: &str) -> Option<Quota> {
    read_vault()
        .ok()?
        .connections
        .iter()
        .find(|item| item.id == connection_id)
        .map(|item| item.quota.clone().unwrap_or_default())
}

pub fn list_connections() -> Vec<Value> {
    read_vault()
        .map(|file| file.connections.iter().map(public_connection).collect())
        .unwrap_or_default()
}

fn account_key_of(endpoint: &str, account_id: Option<&str>) -> String {
    let host = endpoint
        .trim()
        .split("://")
        .last()
        .unwrap_or(endpoint)
        .split('/')
        .next()
        .unwrap_or("")
        .to_lowercase();

    if let Some(id) = host
        .strip_suffix(".r2.cloudflarestorage.com")
        .filter(|id| id.len() == 32 && id.chars().all(|c| c.is_ascii_hexdigit()))
    {
        return id.to_string();
    }

    if host.is_empty() {
        return account_id
            .map(|id| id.trim().to_lowercase())
            .unwrap_or_else(|| endpoint.trim().to_lowercase());
    }
    host
}

fn public_connection(connection: &StoredConnection) -> Value {
    let quota = connection.quota.clone().unwrap_or_default();
    let mut map = Map::new();
    map.insert("id".into(), json!(connection.id));
    map.insert("name".into(), json!(connection.name));
    if let Some(value) = &connection.account_id {
        map.insert("accountId".into(), json!(value));
    }
    map.insert(
        "accountKey".into(),
        json!(account_key_of(&connection.endpoint, connection.account_id.as_deref())),
    );
    if let Some(value) = &connection.account_label {
        map.insert("accountLabel".into(), json!(value));
    }
    map.insert("endpoint".into(), json!(connection.endpoint));
    map.insert("region".into(), json!(connection.region));
    if let Some(value) = &connection.bucket {
        map.insert("bucket".into(), json!(value));
    }
    map.insert(
        "quota".into(),
        json!({
            "storageGB": quota.storage_gb,
            "classA": quota.class_a,
            "classB": quota.class_b,
        }),
    );
    map.insert(
        "hasAnalyticsToken".into(),
        json!(connection.analytics_token.is_some()),
    );
    if let Some(value) = &connection.public_base_url {
        map.insert("publicBaseUrl".into(), json!(value));
    }
    if !connection.public_base_urls.is_empty() {
        map.insert("publicBaseUrls".into(), json!(connection.public_base_urls));
    }
    if !connection.bucket_aliases.is_empty() {
        map.insert("bucketAliases".into(), json!(connection.bucket_aliases));
    }
    map.insert("createdAt".into(), json!(connection.created_at));
    Value::Object(map)
}

// ---------------------------------------------------------------------------
// Preferences and connection CRUD (writes go through write_vault).
// ---------------------------------------------------------------------------

const MAX_QUOTA: Quota = Quota {
    storage_gb: DEFAULT_STORAGE_GB,
    class_a: DEFAULT_CLASS_A,
    class_b: DEFAULT_CLASS_B,
};

fn require_key() -> Result<VaultKey, VaultError> {
    UNLOCKED
        .lock()
        .ok()
        .and_then(|guard| guard.clone())
        .ok_or(VaultError::Unauthorized)
}

fn normalize_endpoint(input: &str) -> String {
    input.trim().trim_end_matches('/').to_string()
}

fn hostname_of(endpoint: &str) -> Option<String> {
    let rest = endpoint.trim().split("://").last()?;
    let host = rest.split('/').next()?.split(':').next()?;
    (!host.is_empty()).then(|| host.to_lowercase())
}

fn infer_account_id(endpoint: &str) -> Option<String> {
    let host = hostname_of(endpoint)?;
    let prefix = host.strip_suffix(".r2.cloudflarestorage.com")?;
    (prefix.len() == 32 && prefix.chars().all(|c| c.is_ascii_hexdigit()))
        .then(|| prefix.to_string())
}

fn normalize_quota(input: Option<&Value>, fallback: &Quota) -> Quota {
    let number = |name: &str, base: f64| {
        input
            .and_then(|value| value.get(name))
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite() && *value >= 0.0)
            .unwrap_or(base)
    };
    Quota {
        storage_gb: number("storageGB", fallback.storage_gb),
        class_a: number("classA", fallback.class_a).round(),
        class_b: number("classB", fallback.class_b).round(),
    }
}

fn validate_quota(quota: &Quota) -> Result<(), VaultError> {
    if quota.storage_gb > MAX_QUOTA.storage_gb
        || quota.class_a > MAX_QUOTA.class_a
        || quota.class_b > MAX_QUOTA.class_b
    {
        return Err(VaultError::BadRequest(
            "额度不能超过 Cloudflare 免费额度：10 GB / 100 万 Class A / 1000 万 Class B。"
                .to_string(),
        ));
    }
    Ok(())
}

fn normalize_quota_policy(input: Option<&Value>, base: &QuotaPolicy) -> QuotaPolicy {
    let boolean = |name: &str, fallback: bool| {
        input
            .and_then(|value| value.get(name))
            .and_then(Value::as_bool)
            .unwrap_or(fallback)
    };
    let percent = |name: &str, fallback: u32| {
        input
            .and_then(|value| value.get(name))
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite())
            .map(|value| (value.round() as i64).clamp(1, 100) as u32)
            .unwrap_or(fallback)
    };
    let warning_percent = percent("warningPercent", base.warning_percent);
    let hard_percent = percent("hardPercent", base.hard_percent).max(warning_percent);
    let unknown_usage = match input.and_then(|value| value.get("unknownUsage")).and_then(Value::as_str) {
        Some("block") => "block".to_string(),
        Some("allow") => "allow".to_string(),
        _ => base.unknown_usage.clone(),
    };
    QuotaPolicy {
        block_uploads: boolean("blockUploads", base.block_uploads),
        block_copies: boolean("blockCopies", base.block_copies),
        block_downloads: boolean("blockDownloads", base.block_downloads),
        block_lists: boolean("blockLists", base.block_lists),
        block_on_storage: boolean("blockOnStorage", base.block_on_storage),
        block_on_class_a: boolean("blockOnClassA", base.block_on_class_a),
        block_on_class_b: boolean("blockOnClassB", base.block_on_class_b),
        warning_percent,
        hard_percent,
        unknown_usage,
    }
}

pub fn quota_policy() -> Value {
    let file = read_vault().ok();
    let base = file
        .as_ref()
        .and_then(|file| file.quota_policy.clone())
        .unwrap_or_default();
    serde_json::to_value(normalize_quota_policy(None, &base)).unwrap_or(Value::Null)
}

pub fn update_quota_policy(input: &Value) -> Result<Value, VaultError> {
    require_key()?;
    let mut file = read_vault()?;
    let base = file.quota_policy.clone().unwrap_or_default();
    let next = normalize_quota_policy(Some(input), &base);
    file.quota_policy = Some(next.clone());
    write_vault(&file)?;
    Ok(serde_json::to_value(next).unwrap_or(Value::Null))
}

fn text_field(input: &Value, name: &str) -> Option<String> {
    input
        .get(name)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

pub fn add_connection(input: &Value) -> Result<Value, VaultError> {
    let key = require_key()?;
    let mut file = read_vault()?;

    let endpoint = normalize_endpoint(input.get("endpoint").and_then(Value::as_str).unwrap_or(""));
    if endpoint.is_empty() {
        return Err(VaultError::BadRequest("Endpoint 不能为空。".to_string()));
    }
    let access_key_id = text_field(input, "accessKeyId")
        .ok_or_else(|| VaultError::BadRequest("Access Key ID 不能为空。".to_string()))?;
    let secret_access_key = text_field(input, "secretAccessKey")
        .ok_or_else(|| VaultError::BadRequest("Secret Access Key 不能为空。".to_string()))?;

    let id = uuid::Uuid::new_v4().to_string();
    let account_id = text_field(input, "accountId").or_else(|| infer_account_id(&endpoint));
    let account_key = account_key_of(&endpoint, account_id.as_deref());
    let shared = file
        .connections
        .iter()
        .find(|item| account_key_of(&item.endpoint, item.account_id.as_deref()) == account_key)
        .cloned();
    let account_label = text_field(input, "accountLabel")
        .or_else(|| shared.as_ref().and_then(|item| item.account_label.clone()));
    let quota = normalize_quota(
        input.get("quota"),
        &shared.as_ref().and_then(|item| item.quota.clone()).unwrap_or_default(),
    );
    validate_quota(&quota)?;

    let analytics = text_field(input, "analyticsToken");
    let connection = StoredConnection {
        id: id.clone(),
        name: text_field(input, "name")
            .unwrap_or_else(|| hostname_of(&endpoint).unwrap_or_else(|| endpoint.clone())),
        account_id,
        account_label,
        endpoint,
        region: text_field(input, "region").unwrap_or_else(|| "auto".to_string()),
        bucket: input.get("bucket").and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty()).map(str::to_string),
        quota: Some(quota),
        public_base_url: text_field(input, "publicBaseUrl"),
        public_base_urls: BTreeMap::new(),
        bucket_aliases: BTreeMap::new(),
        analytics_token: analytics
            .map(|token| seal(&key, token.as_bytes(), format!("conn:{id}:analytics").as_bytes())),
        access_key_id: seal(&key, access_key_id.as_bytes(), format!("conn:{id}:access").as_bytes()),
        secret_access_key: seal(&key, secret_access_key.as_bytes(), format!("conn:{id}:secret").as_bytes()),
        created_at: crate::sigv4::now_iso(),
    };

    file.connections.push(connection.clone());
    write_vault(&file)?;
    Ok(public_connection(&connection))
}

pub fn update_connection(id: &str, input: &Value) -> Result<Value, VaultError> {
    let key = require_key()?;
    let mut file = read_vault()?;
    let index = file
        .connections
        .iter()
        .position(|item| item.id == id)
        .ok_or(VaultError::NotFound)?;

    if let Some(value) = input.get("name").and_then(Value::as_str) {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            file.connections[index].name = trimmed.to_string();
        }
    }
    if let Some(value) = input.get("endpoint").and_then(Value::as_str) {
        file.connections[index].endpoint = normalize_endpoint(value);
    }
    if let Some(value) = input.get("region").and_then(Value::as_str) {
        file.connections[index].region = if value.trim().is_empty() { "auto".to_string() } else { value.trim().to_string() };
    }
    if let Some(value) = input.get("accountId") {
        file.connections[index].account_id = value.as_str().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
    }
    if let Some(value) = input.get("bucket") {
        file.connections[index].bucket = value.as_str().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
    }
    if let Some(value) = input.get("publicBaseUrl") {
        file.connections[index].public_base_url = value.as_str().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
    }
    if let Some(obj) = input.get("publicBaseUrls").and_then(Value::as_object) {
        for (bucket_name, raw_url) in obj {
            let bucket_key = bucket_name.trim();
            if bucket_key.is_empty() {
                continue;
            }
            let url = raw_url.as_str().map(str::trim).unwrap_or("");
            if url.is_empty() {
                file.connections[index].public_base_urls.remove(bucket_key);
            } else {
                file.connections[index]
                    .public_base_urls
                    .insert(bucket_key.to_string(), url.trim_end_matches('/').to_string());
            }
        }
    }
    if let Some(obj) = input.get("bucketAliases").and_then(Value::as_object) {
        for (bucket_name, raw_alias) in obj {
            let bucket_key = bucket_name.trim();
            if bucket_key.is_empty() {
                continue;
            }
            let alias: String = raw_alias
                .as_str()
                .map(str::trim)
                .unwrap_or("")
                .chars()
                .take(64)
                .collect();
            if alias.is_empty() {
                file.connections[index].bucket_aliases.remove(bucket_key);
            } else {
                file.connections[index]
                    .bucket_aliases
                    .insert(bucket_key.to_string(), alias);
            }
        }
    }

    let account_key = account_key_of(&file.connections[index].endpoint, file.connections[index].account_id.as_deref());
    if let Some(value) = input.get("accountLabel") {
        let label = value.as_str().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
        for item in file.connections.iter_mut() {
            if account_key_of(&item.endpoint, item.account_id.as_deref()) == account_key {
                item.account_label = label.clone();
            }
        }
    }
    if let Some(quota_input) = input.get("quota") {
        let base = file.connections[index].quota.clone().unwrap_or_default();
        let next = normalize_quota(Some(quota_input), &base);
        validate_quota(&next)?;
        for item in file.connections.iter_mut() {
            if account_key_of(&item.endpoint, item.account_id.as_deref()) == account_key {
                item.quota = Some(next.clone());
            }
        }
    }
    if let Some(value) = input.get("analyticsToken") {
        let token = value.as_str().map(str::trim).unwrap_or("");
        if token.is_empty() {
            file.connections[index].analytics_token = None;
        } else {
            file.connections[index].analytics_token =
                Some(seal(&key, token.as_bytes(), format!("conn:{id}:analytics").as_bytes()));
        }
    }
    if let Some(value) = text_field(input, "accessKeyId") {
        file.connections[index].access_key_id =
            seal(&key, value.as_bytes(), format!("conn:{id}:access").as_bytes());
    }
    if let Some(value) = text_field(input, "secretAccessKey") {
        file.connections[index].secret_access_key =
            seal(&key, value.as_bytes(), format!("conn:{id}:secret").as_bytes());
    }

    let connection = file.connections[index].clone();
    write_vault(&file)?;
    Ok(public_connection(&connection))
}

pub fn delete_connection(id: &str) -> Result<(), VaultError> {
    require_key()?;
    let mut file = read_vault()?;
    let before = file.connections.len();
    file.connections.retain(|item| item.id != id);
    if file.connections.len() == before {
        return Err(VaultError::NotFound);
    }
    write_vault(&file)?;
    Ok(())
}

/// Drop deleted bucket metadata (aliases and per-bucket URLs) from the vault.
pub fn cleanup_bucket_metadata(connection_id: &str, bucket: &str) {
    if require_key().is_err() {
        return;
    }
    cleanup_bucket_metadata_at(&vault_path(), connection_id, bucket);
}

fn cleanup_bucket_metadata_at(path: &Path, connection_id: &str, bucket: &str) {
    let Ok(mut file) = read_vault_at(path) else {
        return;
    };
    let Some(conn) = file.connections.iter_mut().find(|item| item.id == connection_id) else {
        return;
    };
    let removed_alias = conn.bucket_aliases.remove(bucket).is_some();
    let removed_url = conn.public_base_urls.remove(bucket).is_some();
    if removed_alias || removed_url {
        let _ = write_vault_at(path, &file);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault_path(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "linkr2-vault-{label}-{}-{}.json",
            std::process::id(),
            uuid::Uuid::new_v4()
        ))
    }

    #[test]
    fn setup_rejects_existing_vault_and_enforces_0600_permissions() {
        let path = temp_vault_path("setup");
        let _ = fs::remove_file(&path);

        let key = setup_at(&path, "correct-horse-battery").expect("initial setup");
        assert!(path.exists());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        // Second setup attempt must fail with AlreadyExists (409) without overwriting.
        let err = setup_at(&path, "attacker-password").unwrap_err();
        assert!(matches!(err, VaultError::AlreadyExists));
        assert_eq!(err.status(), 409);

        // Original password still unlocks and attacker password fails.
        let (verified_key, _) = verify_at(&path, "correct-horse-battery").unwrap();
        assert_eq!(verified_key, key);
        assert!(matches!(
            verify_at(&path, "attacker-password").unwrap_err(),
            VaultError::Unauthorized
        ));

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn bucket_aliases_persist_and_cleanup_removes_deleted_bucket() {
        let path = temp_vault_path("alias");
        let _ = fs::remove_file(&path);
        let key = setup_at(&path, "master-password-123").unwrap();
        let mut file = read_vault_at(&path).unwrap();

        let mut aliases = BTreeMap::new();
        aliases.insert("media-prod".to_string(), "媒体资源库".to_string());
        aliases.insert("keep-me".to_string(), "保留".to_string());
        let mut urls = BTreeMap::new();
        urls.insert("media-prod".to_string(), "https://cdn.example.com".to_string());

        file.connections.push(StoredConnection {
            id: "conn-1".to_string(),
            name: "Main".to_string(),
            account_id: Some("acct".to_string()),
            account_label: None,
            endpoint: "https://acct.r2.cloudflarestorage.com".to_string(),
            region: "auto".to_string(),
            bucket: None,
            quota: None,
            public_base_url: None,
            public_base_urls: urls,
            bucket_aliases: aliases,
            analytics_token: None,
            access_key_id: seal(&key, b"AKIA", b"conn:conn-1:access"),
            secret_access_key: seal(&key, b"SECRET", b"conn:conn-1:secret"),
            created_at: "2026-11-30T00:00:00Z".to_string(),
        });
        write_vault_at(&path, &file).unwrap();

        cleanup_bucket_metadata_at(&path, "conn-1", "media-prod");
        let updated = read_vault_at(&path).unwrap();
        assert!(!updated.connections[0].bucket_aliases.contains_key("media-prod"));
        assert!(!updated.connections[0].public_base_urls.contains_key("media-prod"));
        assert_eq!(
            updated.connections[0].bucket_aliases.get("keep-me").map(String::as_str),
            Some("保留")
        );

        let _ = fs::remove_file(&path);
    }
}
