//! Encrypted local vault using scrypt (N=32768 r=8 p=1, 32-byte key) and
//! AES-256-GCM sealing.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::io::Write;
use std::sync::{Arc, Mutex};
use zeroize::{Zeroize, Zeroizing};

mod store;
use store::Transaction;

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
const DEFAULT_STORAGE_GB: f64 = 8.0;
const DEFAULT_CLASS_A: f64 = 800_000.0;
const DEFAULT_CLASS_B: f64 = 8_000_000.0;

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
        self.0.zeroize();
    }
}

impl std::fmt::Debug for VaultKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("VaultKey([REDACTED])")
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
    pub manual_anchor_day: Option<u8>,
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

pub const DEFAULT_QUICK_UPLOAD_FILENAME_TEMPLATE: &str = "{name}.{ext}";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct QuickUploadConfig {
    pub enabled: bool,
    pub connection_id: String,
    pub bucket: String,
    pub prefix: String,
    /// Legacy naming rule. Older vaults used one template for both folders
    /// and filenames (for example `{yyyy}/{mm}/{hash8}.{ext}`). Keep it intact:
    /// when it is non-empty it still wins, so existing upload behaviour and
    /// existing object paths stay stable.
    pub path_template: String,
    /// New filename-only rule. Used only when `path_template` is empty.
    pub file_name_template: String,
    pub output_format: String,
    pub quality: u8,
    pub max_width: u32,
    pub strip_exif: bool,
    pub link_format: String,
    pub shortcut_enabled: bool,
    pub shortcut: String,
}

impl Default for QuickUploadConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            connection_id: String::new(),
            bucket: String::new(),
            prefix: String::new(),
            path_template: String::new(),
            file_name_template: DEFAULT_QUICK_UPLOAD_FILENAME_TEMPLATE.to_string(),
            output_format: "original".to_string(),
            quality: 82,
            max_width: 0,
            strip_exif: true,
            link_format: "markdown".to_string(),
            shortcut_enabled: true,
            shortcut: "Cmd+Shift+U".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FontPreferences {
    pub ui: String,
    pub mono: String,
}

const DEFAULT_UI_FONT: &str = "sf-pro";
const DEFAULT_MONO_FONT: &str = "system";

impl Default for FontPreferences {
    fn default() -> Self {
        Self {
            ui: DEFAULT_UI_FONT.to_string(),
            mono: DEFAULT_MONO_FONT.to_string(),
        }
    }
}

fn sanitize_font_id(raw: &str, role: &str) -> String {
    let fallback = if role == "mono" {
        DEFAULT_MONO_FONT
    } else {
        DEFAULT_UI_FONT
    };
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 120
        || trimmed.chars().any(|c| c.is_control())
    {
        return fallback.to_string();
    }
    if let Some(rest) = trimmed.strip_prefix("local:") {
        if rest.trim().is_empty() {
            return fallback.to_string();
        }
        return format!("local:{}", rest.trim());
    }
    match (role, trimmed) {
        ("mono", "plex" | "system") | ("ui", "sf-pro" | "plex" | "system" | "serif") => {
            trimmed.to_string()
        }
        _ => fallback.to_string(),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturePairing {
    // Legacy plaintext is accepted on read and removed on the next unlock.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    token_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
}

impl CapturePairing {
    // The extension already holds the random 256-bit token. Only a verifier
    // is needed here, including when returning 423 while the vault is locked.
    pub(crate) fn matches(&self, candidate: &str) -> bool {
        use subtle::ConstantTimeEq;
        if let Some(hash) = &self.token_hash {
            let candidate = crate::sigv4::sha256_hex(candidate.as_bytes());
            return bool::from(hash.as_bytes().ct_eq(candidate.as_bytes()));
        }
        self.token.as_ref().is_some_and(|legacy|
            !legacy.is_empty() && bool::from(legacy.as_bytes().ct_eq(candidate.as_bytes())))
    }
}

fn migrate_pairing(tx: &Transaction, file: &mut VaultFile) -> Result<(), VaultError> {
    if let Some(pairing) = file.capture_pairing.as_mut() {
        if let Some(token) = pairing.token.take() {
            let token = Zeroizing::new(token);
            pairing.token_hash = Some(crate::sigv4::sha256_hex(token.as_bytes()));
            tx.commit(file)?;
        }
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSpace {
    pub id: String,
    pub name: String,
    pub root_path: String,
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
    #[serde(default, rename = "quickUpload", skip_serializing_if = "Option::is_none")]
    pub quick_upload: Option<QuickUploadConfig>,
    #[serde(default, rename = "capturePairing", skip_serializing_if = "Option::is_none")]
    pub capture_pairing: Option<CapturePairing>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fonts: Option<FontPreferences>,
    #[serde(default, rename = "localSpaces", skip_serializing_if = "Vec::is_empty")]
    pub local_spaces: Vec<LocalSpace>,
    /// Legacy Collections manifest retained on disk for recovery; the feature
    /// is no longer exposed in the app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collections: Option<Value>,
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
            hard_percent: 90,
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

    // Development: reuse the repo's .data folder, whether the binary runs from
    // the repo root or from src-tauri.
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
    crate::private_fs::write_atomic(path, body.as_bytes()).map_err(|_| VaultError::Corrupt)
}

fn create_vault_at(path: &Path, body: &[u8]) -> Result<(), VaultError> {
    crate::private_fs::persist(path, false, true, |file| file.write_all(body))
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::AlreadyExists => VaultError::AlreadyExists,
            _ => VaultError::Corrupt,
        })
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

fn read_vault() -> Result<Arc<VaultFile>, VaultError> {
    store::snapshot(&vault_path())
}

fn write_vault_at(path: &Path, file: &VaultFile) -> Result<(), VaultError> {
    let body = serde_json::to_string_pretty(file).map_err(|_| VaultError::Corrupt)?;
    write_raw_0600(path, &body)
}

/// Verify that another desktop instance has not changed the password or
/// restored a different vault since this instance was unlocked.
fn edit_vault() -> Result<(Transaction, VaultFile, VaultKey), VaultError> {
    let tx = Transaction::begin(vault_path())?;
    let key = require_key()?;
    let file = tx.load()?;
    if open(&key, &file.verifier, b"verifier").as_deref() != Some(VERIFIER_PLAINTEXT.as_bytes()) {
        return Err(VaultError::Unauthorized);
    }
    Ok((tx, file, key))
}

fn derive_key(password: &str, salt: &[u8], n: u32, r: u32, p: u32) -> Result<[u8; KEY_BYTES], VaultError> {
    // Imported v1 backups must fit the same resource envelope as this app.
    if n < 2 || !n.is_power_of_two() || n > 32_768 || r > 8 || p > 1 {
        return Err(VaultError::Corrupt);
    }
    let params = Params::new(n.ilog2() as u8, r, p, KEY_BYTES).map_err(|_| VaultError::Corrupt)?;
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
        "quotaPolicy": QuotaPolicy::default(),
    });
    let body = serde_json::to_string_pretty(&file).map_err(|_| VaultError::Corrupt)?;
    create_vault_at(path, body.as_bytes())?;
    Ok(key)
}

/// Build the first connection from the `R2_*` environment variables. Absent
/// variables yield an empty list, which is the normal path when the connection
/// is added in the UI instead.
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
        quota: Some(Quota::default()),
        manual_anchor_day: None,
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
    let _tx = Transaction::begin(vault_path())?;
    let path = vault_path();
    let mut key = setup_at(&path, password)?;
    *UNLOCKED.lock().expect("vault lock") = Some(VaultKey::new(key));
    key.zeroize();
    Ok(())
}

fn verify_at(path: &Path, password: &str) -> Result<([u8; KEY_BYTES], VaultFile), VaultError> {
    let file = read_vault_at(path)?;
    let salt = B64.decode(&file.kdf.salt).map_err(|_| VaultError::Corrupt)?;
    let key = Zeroizing::new(derive_key(password, &salt, file.kdf.n, file.kdf.r, file.kdf.p)?);

    let verifier = open(&key, &file.verifier, b"verifier").ok_or(VaultError::Unauthorized)?;
    if verifier != VERIFIER_PLAINTEXT.as_bytes() {
        return Err(VaultError::Unauthorized);
    }

    Ok((*key, file))
}

pub fn vault_keychain_account() -> String {
    let path = vault_path();
    let canonical = fs::canonicalize(&path).unwrap_or(path);
    let digest = crate::sigv4::sha256_hex(canonical.to_string_lossy().as_bytes());
    format!("vault-{}", &digest[..16])
}

pub fn unlock(password: &str) -> Result<Vec<Value>, VaultError> {
    let tx = Transaction::begin(vault_path())?;
    let (key, mut file) = verify_at(&vault_path(), password)?;
    let key = Zeroizing::new(key);
    migrate_pairing(&tx, &mut file)?;
    *UNLOCKED.lock().expect("vault lock") = Some(VaultKey::new(*key));
    Ok(file.connections.iter().map(public_connection).collect())
}

pub fn unlock_with_raw_key(raw_key: [u8; KEY_BYTES]) -> Result<Vec<Value>, VaultError> {
    let raw_key = Zeroizing::new(raw_key);
    let tx = Transaction::begin(vault_path())?;
    let mut file = tx.load()?;
    let verifier = open(&raw_key, &file.verifier, b"verifier");
    if verifier.as_deref() != Some(VERIFIER_PLAINTEXT.as_bytes()) {
        return Err(VaultError::Unauthorized);
    }
    migrate_pairing(&tx, &mut file)?;
    *UNLOCKED.lock().expect("vault lock") = Some(VaultKey::new(*raw_key));
    Ok(file.connections.iter().map(public_connection).collect())
}

pub fn verify_current_password(password: &str) -> Result<VaultKey, VaultError> {
    let (mut key, _) = verify_at(&vault_path(), password)?;
    let vk = VaultKey::new(key);
    key.zeroize();
    Ok(vk)
}

pub fn lock() {
    let _guard = store::exclusive();
    // Dropping the stored VaultKey zeroizes the key bytes.
    // Persistent browser capture pairings stay stored in vault.json and are
    // gated by `is_unlocked()` until the user unlocks again or explicitly revokes.
    drop(UNLOCKED.lock().expect("vault lock").take());
    crate::session::revoke_all();
}

pub fn is_unlocked() -> bool {
    UNLOCKED.lock().expect("vault lock").is_some()
}

pub fn status() -> Value {
    // A damaged vault still exists. Never offer destructive re-initialization.
    let initialized = !matches!(read_vault(), Err(VaultError::Missing));
    let biometrics = crate::desktop_native::biometrics_status(&vault_keychain_account());
    json!({
        "initialized": initialized,
        "unlocked": initialized && is_unlocked(),
        "biometrics": biometrics,
    })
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
/// Falls back to any other connection sharing the same Cloudflare account key.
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
    pub manual_anchor_day: Option<u8>,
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
        quota: stored_quota(connection),
        manual_anchor_day: connection.manual_anchor_day,
    })
}

/// Every connection's quota-relevant metadata, used to combine usage per
/// Cloudflare account (several local connections can share one account).
pub fn connection_metas() -> Vec<ConnectionMeta> {
    let Ok(file) = read_vault() else {
        return Vec::new();
    };
    file.connections
        .iter()
        .map(|connection| ConnectionMeta {
            id: connection.id.clone(),
            account_key: account_key_of(&connection.endpoint, connection.account_id.as_deref()),
            bucket: connection.bucket.clone(),
            quota: stored_quota(connection),
            manual_anchor_day: connection.manual_anchor_day,
        })
        .collect()
}

pub fn quota_policy_typed() -> QuotaPolicy {
    let file = read_vault().ok();
    let base = file
        .as_ref()
        .and_then(|file| file.quota_policy.clone())
        .unwrap_or_else(legacy_policy);
    normalize_quota_policy(None, &base)
}

pub fn connection_quota(connection_id: &str) -> Option<Quota> {
    read_vault()
        .ok()?
        .connections
        .iter()
        .find(|item| item.id == connection_id)
        .map(stored_quota)
}

pub fn connection_bucket_aliases(connection_id: &str) -> BTreeMap<String, String> {
    read_vault()
        .ok()
        .and_then(|file| {
            file.connections
                .iter()
                .find(|item| item.id == connection_id)
                .map(|item| item.bucket_aliases.clone())
        })
        .unwrap_or_default()
}

pub fn capture_pairing() -> Option<CapturePairing> {
    read_vault().ok()?.capture_pairing.clone()
}

pub fn set_capture_pairing(token: String) -> Result<(), VaultError> {
    let (tx, mut file, _key) = edit_vault()?;
    file.capture_pairing = Some(CapturePairing {
        token_hash: Some(crate::sigv4::sha256_hex(token.as_bytes())),
        token: None,
        origin: None,
    });
    tx.commit(&file)
}

pub fn bind_capture_origin(token: &str, origin: &str) -> Result<bool, VaultError> {
    let (tx, mut file, _key) = edit_vault()?;
    let Some(pairing) = file.capture_pairing.as_mut() else {
        return Ok(false);
    };
    if !pairing.matches(token) {
        return Ok(false);
    }
    match pairing.origin.as_deref() {
        Some(existing) if existing == origin => Ok(true),
        Some(_) => Ok(false),
        None => {
            pairing.origin = Some(origin.to_owned());
            tx.commit(&file)?;
            Ok(true)
        }
    }
}

pub fn clear_capture_pairing() -> Result<(), VaultError> {
    let (tx, mut file, _key) = edit_vault()?;
    if file.capture_pairing.is_none() {
        return Ok(());
    }
    file.capture_pairing = None;
    tx.commit(&file)
}

pub fn data_dir() -> PathBuf {
    vault_path()
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from(".data"))
}

pub fn list_local_spaces() -> Vec<LocalSpace> {
    read_vault()
        .map(|file| file.local_spaces.clone())
        .unwrap_or_default()
}

pub fn find_local_space(id: &str) -> Option<LocalSpace> {
    read_vault()
        .ok()?
        .local_spaces
        .iter()
        .find(|space| space.id == id)
        .cloned()
}

pub fn add_local_space(name: String, root_path: String) -> Result<LocalSpace, VaultError> {
    let trimmed_name: String = name.trim().chars().take(64).collect();
    if trimmed_name.is_empty() {
        return Err(VaultError::BadRequest("文件夹名称不能为空。".to_string()));
    }
    if root_path.trim().is_empty() {
        return Err(VaultError::BadRequest("文件夹路径不能为空。".to_string()));
    }
    let (tx, mut file, _key) = edit_vault()?;
    if let Some(existing) = file
        .local_spaces
        .iter()
        .find(|s| s.root_path == root_path)
    {
        return Ok(existing.clone());
    }
    let space = LocalSpace {
        id: uuid::Uuid::new_v4().to_string(),
        name: trimmed_name,
        root_path,
        created_at: crate::sigv4::now_iso(),
    };
    file.local_spaces.push(space.clone());
    tx.commit(&file)?;
    Ok(space)
}

pub fn rename_local_space(id: &str, name: String) -> Result<LocalSpace, VaultError> {
    let trimmed: String = name.trim().chars().take(64).collect();
    if trimmed.is_empty() {
        return Err(VaultError::BadRequest("文件夹名称不能为空。".to_string()));
    }
    let (tx, mut file, _key) = edit_vault()?;
    let space = file
        .local_spaces
        .iter_mut()
        .find(|s| s.id == id)
        .ok_or(VaultError::NotFound)?;
    space.name = trimmed;
    let updated = space.clone();
    tx.commit(&file)?;
    Ok(updated)
}

pub fn remove_local_space(id: &str) -> Result<(), VaultError> {
    let (tx, mut file, _key) = edit_vault()?;
    let before = file.local_spaces.len();
    file.local_spaces.retain(|s| s.id != id);
    if file.local_spaces.len() == before {
        return Err(VaultError::NotFound);
    }
    tx.commit(&file)?;
    Ok(())
}

pub fn font_preferences() -> FontPreferences {
    read_vault()
        .ok()
        .and_then(|file| file.fonts.clone())
        .map(|prefs| FontPreferences {
            ui: sanitize_font_id(&prefs.ui, "ui"),
            mono: sanitize_font_id(&prefs.mono, "mono"),
        })
        .unwrap_or_default()
}

pub fn set_font_preferences(input: &Value) -> Result<FontPreferences, VaultError> {
    let next = FontPreferences {
        ui: sanitize_font_id(
            input.get("ui").and_then(Value::as_str).unwrap_or_default(),
            "ui",
        ),
        mono: sanitize_font_id(
            input
                .get("mono")
                .and_then(Value::as_str)
                .unwrap_or_default(),
            "mono",
        ),
    };
    let (tx, mut file, _key) = edit_vault()?;
    if file.fonts.as_ref() != Some(&next) {
        file.fonts = Some(next.clone());
        tx.commit(&file)?;
    }
    Ok(next)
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
    let quota = stored_quota(connection);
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
    if let Some(day) = connection.manual_anchor_day {
        map.insert("manualAnchorDay".into(), json!(day));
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
// Preferences and connection CRUD (writes go through edit_vault).
// ---------------------------------------------------------------------------

const MAX_QUOTA: Quota = Quota {
    storage_gb: 10.0,
    class_a: 1_000_000.0,
    class_b: 10_000_000.0,
};

// Older vaults omitted values that matched the original defaults. Preserve
// their effective limits when opening the file or changing unrelated settings.
fn stored_quota(item: &StoredConnection) -> Quota {
    item.quota.clone().unwrap_or(MAX_QUOTA)
}

fn legacy_policy() -> QuotaPolicy {
    QuotaPolicy { hard_percent: 100, ..QuotaPolicy::default() }
}

fn manual_anchor(input: &Value) -> Result<Option<u8>, VaultError> {
    if input.is_null() {
        return Ok(None);
    }
    input.as_u64().filter(|n| (1..=31).contains(n)).map(|n| Some(n as u8))
        .ok_or_else(|| VaultError::BadRequest("账单日应为 1 至 31 的整数。".to_string()))
}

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
            "应用上限为 10 GB 当前存储、100 万 Class A 和 1000 万 Class B。"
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
        .unwrap_or_else(legacy_policy);
    serde_json::to_value(normalize_quota_policy(None, &base)).unwrap_or(Value::Null)
}

pub fn update_quota_policy(input: &Value) -> Result<Value, VaultError> {
    let (tx, mut file, _key) = edit_vault()?;
    let base = file.quota_policy.clone().unwrap_or_else(legacy_policy);
    let next = normalize_quota_policy(Some(input), &base);
    file.quota_policy = Some(next.clone());
    tx.commit(&file)?;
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
    let (tx, mut file, key) = edit_vault()?;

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
        &shared.as_ref().map(stored_quota).unwrap_or_default(),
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
        manual_anchor_day: match &shared {
            Some(item) => item.manual_anchor_day,
            None => manual_anchor(&input["manualAnchorDay"])?,
        },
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
    tx.commit(&file)?;
    Ok(public_connection(&connection))
}

pub fn update_connection(id: &str, input: &Value) -> Result<Value, VaultError> {
    let (tx, mut file, key) = edit_vault()?;
    let index = file
        .connections
        .iter()
        .position(|item| item.id == id)
        .ok_or(VaultError::NotFound)?;

    let previous_account = account_key_of(&file.connections[index].endpoint, file.connections[index].account_id.as_deref());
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
    if account_key != previous_account {
        file.connections[index].manual_anchor_day = file.connections.iter()
            .find(|item| item.id != id && account_key_of(&item.endpoint, item.account_id.as_deref()) == account_key)
            .and_then(|item| item.manual_anchor_day);
    }
    if let Some(value) = input.get("accountLabel") {
        let label = value.as_str().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
        for item in file.connections.iter_mut() {
            if account_key_of(&item.endpoint, item.account_id.as_deref()) == account_key {
                item.account_label = label.clone();
            }
        }
    }
    if let Some(value) = input.get("manualAnchorDay") {
        let day = manual_anchor(value)?;
        for item in &mut file.connections {
            if account_key_of(&item.endpoint, item.account_id.as_deref()) == account_key {
                item.manual_anchor_day = day;
            }
        }
    }
    if let Some(quota_input) = input.get("quota") {
        let base = stored_quota(&file.connections[index]);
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
    tx.commit(&file)?;
    Ok(public_connection(&connection))
}

pub fn delete_connection(id: &str) -> Result<(), VaultError> {
    let (tx, mut file, _key) = edit_vault()?;
    let before = file.connections.len();
    file.connections.retain(|item| item.id != id);
    if file.connections.len() == before {
        return Err(VaultError::NotFound);
    }
    tx.commit(&file)?;
    Ok(())
}

/// Drop deleted bucket metadata (aliases and per-bucket URLs) from the vault.
pub fn cleanup_bucket_metadata(connection_id: &str, bucket: &str) {
    let Ok(_tx) = Transaction::begin(vault_path()) else { return; };
    if require_key().is_err() {
        return;
    }
    cleanup_bucket_metadata_at(&vault_path(), connection_id, bucket);
}

fn cleanup_bucket_metadata_at(path: &Path, connection_id: &str, bucket: &str) {
    let Ok(mut file) = read_vault_at(path) else {
        return;
    };
    let Some(target) = file.connections.iter().find(|item| item.id == connection_id) else {
        return;
    };
    // Buckets are account-scoped: another connection to the same account must
    // not keep a dead alias or public URL for the deleted bucket.
    let account_key = account_key_of(&target.endpoint, target.account_id.as_deref());
    let mut changed = false;
    for conn in &mut file.connections {
        if account_key_of(&conn.endpoint, conn.account_id.as_deref()) != account_key {
            continue;
        }
        changed |= conn.bucket_aliases.remove(bucket).is_some();
        changed |= conn.public_base_urls.remove(bucket).is_some();
    }
    let quick_upload_bucket = file.quick_upload.as_ref().and_then(|config| {
        (config.bucket == bucket).then(|| {
            file.connections
                .iter()
                .find(|conn| conn.id == config.connection_id)
                .map(|conn| account_key_of(&conn.endpoint, conn.account_id.as_deref()) == account_key)
                .unwrap_or(false)
        })
    });
    if quick_upload_bucket == Some(true) {
        if let Some(config) = file.quick_upload.as_mut() {
            config.bucket.clear();
            changed = true;
        }
    }
    if changed {
        let _ = write_vault_at(path, &file);
    }
}

pub fn connection_public_base_url(connection_id: &str, bucket: &str) -> Option<String> {
    let file = read_vault().ok()?;
    let conn = file.connections.iter().find(|item| item.id == connection_id)?;
    conn.public_base_urls
        .get(bucket)
        .or(conn.public_base_url.as_ref())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn normalize_quick_upload_prefix(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('/');
    if trimmed.is_empty() {
        String::new()
    } else {
        format!("{trimmed}/")
    }
}

fn normalize_quick_upload(input: Option<&Value>, base: &QuickUploadConfig) -> QuickUploadConfig {
    let boolean = |name: &str, fallback: bool| {
        input
            .and_then(|v| v.get(name))
            .and_then(Value::as_bool)
            .unwrap_or(fallback)
    };
    let text = |name: &str, fallback: &str| {
        input
            .and_then(|v| v.get(name))
            .and_then(Value::as_str)
            .map(str::trim)
            .map(str::to_string)
            .unwrap_or_else(|| fallback.to_string())
    };

    let output_format = match text("outputFormat", &base.output_format).as_str() {
        "webp" => "webp".to_string(),
        "jpeg" => "jpeg".to_string(),
        _ => "original".to_string(),
    };
    let link_format = match text("linkFormat", &base.link_format).as_str() {
        "url" => "url".to_string(),
        "html" => "html".to_string(),
        _ => "markdown".to_string(),
    };
    let quality = input
        .and_then(|v| v.get("quality"))
        .and_then(Value::as_u64)
        .map(|v| v.clamp(50, 95) as u8)
        .unwrap_or_else(|| base.quality.clamp(50, 95));
    let max_width = input
        .and_then(|v| v.get("maxWidth"))
        .and_then(Value::as_u64)
        .map(|v| v.min(8192) as u32)
        .unwrap_or_else(|| base.max_width.min(8192));
    // Keep legacy templates byte-for-byte unless the caller explicitly clears
    // them. New configs start with an empty legacy template, which activates
    // the separate directory + filename rule instead of an implicit YYYY/MM
    // folder.
    let path_template: String = text("pathTemplate", &base.path_template)
        .chars()
        .take(160)
        .collect();
    let raw_filename_tpl = text("fileNameTemplate", &base.file_name_template);
    let file_name_template = if raw_filename_tpl.is_empty() {
        DEFAULT_QUICK_UPLOAD_FILENAME_TEMPLATE.to_string()
    } else {
        raw_filename_tpl.chars().take(160).collect()
    };
    let raw_shortcut = text("shortcut", &base.shortcut);
    let shortcut = if raw_shortcut.is_empty() {
        "Cmd+Shift+U".to_string()
    } else {
        raw_shortcut
    };

    QuickUploadConfig {
        enabled: boolean("enabled", base.enabled),
        connection_id: text("connectionId", &base.connection_id),
        bucket: text("bucket", &base.bucket),
        prefix: normalize_quick_upload_prefix(&text("prefix", &base.prefix)),
        path_template,
        file_name_template,
        output_format,
        quality,
        max_width,
        strip_exif: boolean("stripExif", base.strip_exif),
        link_format,
        shortcut_enabled: boolean("shortcutEnabled", base.shortcut_enabled),
        shortcut,
    }
}

pub fn quick_upload_config_typed() -> QuickUploadConfig {
    let file = read_vault().ok();
    let base = file
        .as_ref()
        .and_then(|f| f.quick_upload.clone())
        .unwrap_or_default();
    normalize_quick_upload(None, &base)
}

pub fn quick_upload_config() -> Value {
    serde_json::to_value(quick_upload_config_typed()).unwrap_or(Value::Null)
}

pub fn update_quick_upload_config(input: &Value) -> Result<QuickUploadConfig, VaultError> {
    let (tx, mut file, _key) = edit_vault()?;
    let base = file.quick_upload.clone().unwrap_or_default();
    let next = normalize_quick_upload(Some(input), &base);
    file.quick_upload = Some(next.clone());
    tx.commit(&file)?;
    Ok(next)
}

fn validate_password_strength(password: &str, label: &str) -> Result<(), VaultError> {
    if password.len() < 8 {
        return Err(VaultError::BadRequest(format!("{label}至少 8 位。")));
    }
    if password.len() > 1024 {
        return Err(VaultError::BadRequest(format!("{label}过长。")));
    }
    Ok(())
}

fn reencrypt_vault_file(
    old_key: &[u8; KEY_BYTES],
    new_key: &[u8; KEY_BYTES],
    new_salt: &[u8; 16],
    mut file: VaultFile,
) -> Result<VaultFile, VaultError> {
    file.kdf = Kdf {
        name: "scrypt".to_string(),
        salt: B64.encode(new_salt),
        n: 32_768,
        r: 8,
        p: 1,
    };
    file.verifier = seal(new_key, VERIFIER_PLAINTEXT.as_bytes(), b"verifier");
    file.capture_pairing = None;

    for conn in &mut file.connections {
        let access = open(
            old_key,
            &conn.access_key_id,
            format!("conn:{}:access", conn.id).as_bytes(),
        )
        .ok_or(VaultError::Corrupt)?;
        let secret = open(
            old_key,
            &conn.secret_access_key,
            format!("conn:{}:secret", conn.id).as_bytes(),
        )
        .ok_or(VaultError::Corrupt)?;
        let analytics = match &conn.analytics_token {
            Some(sealed) => Some(
                open(
                    old_key,
                    sealed,
                    format!("conn:{}:analytics", conn.id).as_bytes(),
                )
                .ok_or(VaultError::Corrupt)?,
            ),
            None => None,
        };

        conn.access_key_id = seal(
            new_key,
            &access,
            format!("conn:{}:access", conn.id).as_bytes(),
        );
        conn.secret_access_key = seal(
            new_key,
            &secret,
            format!("conn:{}:secret", conn.id).as_bytes(),
        );
        conn.analytics_token = analytics.map(|bytes| {
            seal(
                new_key,
                &bytes,
                format!("conn:{}:analytics", conn.id).as_bytes(),
            )
        });
    }

    Ok(file)
}

fn change_password_at(
    path: &Path,
    current_password: &str,
    new_password: &str,
) -> Result<[u8; KEY_BYTES], VaultError> {
    validate_password_strength(new_password, "新主密码")?;
    let (mut old_key, file) = verify_at(path, current_password)?;
    let mut salt = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt);
    let new_key = derive_key(new_password, &salt, 32_768, 8, 1)?;
    let next_file = reencrypt_vault_file(&old_key, &new_key, &salt, file)?;
    old_key.zeroize();
    write_vault_at(path, &next_file)?;
    Ok(new_key)
}

pub fn change_password(
    current_password: &str,
    new_password: &str,
) -> Result<VaultKey, VaultError> {
    let _tx = Transaction::begin(vault_path())?;
    if !is_unlocked() {
        return Err(VaultError::Unauthorized);
    }
    let mut new_key = change_password_at(&vault_path(), current_password, new_password)?;
    let returned = VaultKey::new(new_key);
    *UNLOCKED.lock().expect("vault lock") = Some(VaultKey::new(new_key));
    new_key.zeroize();
    Ok(returned)
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupEnvelope {
    format: String,
    version: u32,
    #[serde(default)]
    exported_at: Option<String>,
    #[serde(default)]
    sha256: Option<String>,
    vault: VaultFile,
}

#[derive(Debug)]
pub struct VerifiedBackup {
    pub vault_file: VaultFile,
    pub key: VaultKey,
    pub connection_count: usize,
    pub format: String,
    pub exported_at: Option<String>,
}

fn export_backup_at(path: &Path) -> Result<String, VaultError> {
    let mut file = read_vault_at(path)?;
    // Never export a device-local browser capture pairing token in vault backups.
    file.capture_pairing = None;
    let canonical = serde_json::to_vec(&file).map_err(|_| VaultError::Corrupt)?;
    let digest = crate::sigv4::sha256_hex(&canonical);
    let envelope = BackupEnvelope {
        format: "linkr2-vault-backup".to_string(),
        version: 1,
        exported_at: Some(crate::sigv4::now_iso()),
        sha256: Some(digest),
        vault: file,
    };
    serde_json::to_string_pretty(&envelope).map_err(|_| VaultError::Corrupt)
}

pub fn export_backup() -> Result<String, VaultError> {
    require_key()?;
    export_backup_at(&vault_path())
}

pub fn verify_backup(backup_raw: &str, password: &str) -> Result<VerifiedBackup, VaultError> {
    if backup_raw.len() > 2 * 1024 * 1024 {
        return Err(VaultError::BadRequest("备份文件过大。".to_string()));
    }
    let trimmed = backup_raw.trim();
    if trimmed.is_empty() {
        return Err(VaultError::BadRequest("请选择备份文件。".to_string()));
    }

    let (vault_file, format, exported_at) =
        if let Ok(env) = serde_json::from_str::<BackupEnvelope>(trimmed) {
            if env.format != "linkr2-vault-backup" || env.version != 1 || env.vault.version != 1 {
                return Err(VaultError::BadRequest("备份格式不受支持。".to_string()));
            }
            if let Some(expected) = env.sha256.as_deref() {
                let canonical = serde_json::to_vec(&env.vault).map_err(|_| VaultError::Corrupt)?;
                let actual = crate::sigv4::sha256_hex(&canonical);
                if actual != expected {
                    return Err(VaultError::BadRequest(
                        "备份文件完整性校验失败，可能已被篡改或损坏。".to_string(),
                    ));
                }
            }
            (env.vault, "linkr2-vault-backup".to_string(), env.exported_at)
        } else if let Ok(raw_vault) = serde_json::from_str::<VaultFile>(trimmed) {
            if raw_vault.version != 1 {
                return Err(VaultError::BadRequest("备份版本不受支持。".to_string()));
            }
            (raw_vault, "raw-vault-v1".to_string(), None)
        } else {
            return Err(VaultError::BadRequest("无法解析备份文件（非有效 JSON）。".to_string()));
        };

    let salt = B64
        .decode(&vault_file.kdf.salt)
        .map_err(|_| VaultError::Corrupt)?;
    let mut key = derive_key(
        password,
        &salt,
        vault_file.kdf.n,
        vault_file.kdf.r,
        vault_file.kdf.p,
    )?;
    let verifier = open(&key, &vault_file.verifier, b"verifier").ok_or_else(|| {
        key.zeroize();
        VaultError::Unauthorized
    })?;
    if verifier != VERIFIER_PLAINTEXT.as_bytes() {
        key.zeroize();
        return Err(VaultError::Unauthorized);
    }

    for conn in &vault_file.connections {
        let ok_access = open(
            &key,
            &conn.access_key_id,
            format!("conn:{}:access", conn.id).as_bytes(),
        )
        .is_some();
        let ok_secret = open(
            &key,
            &conn.secret_access_key,
            format!("conn:{}:secret", conn.id).as_bytes(),
        )
        .is_some();
        let ok_analytics = match &conn.analytics_token {
            Some(sealed) => open(
                &key,
                sealed,
                format!("conn:{}:analytics", conn.id).as_bytes(),
            )
            .is_some(),
            None => true,
        };
        if !ok_access || !ok_secret || !ok_analytics {
            key.zeroize();
            return Err(VaultError::Corrupt);
        }
    }

    let connection_count = vault_file.connections.len();
    let vk = VaultKey::new(key);
    key.zeroize();

    Ok(VerifiedBackup {
        vault_file,
        key: vk,
        connection_count,
        format,
        exported_at,
    })
}

fn restore_backup_at(
    path: &Path,
    backup_raw: &str,
    backup_password: &str,
    current_password: Option<&str>,
) -> Result<(VaultKey, Vec<Value>), VaultError> {
    if let Some(existing_pw) = current_password {
        let (mut old_key, _) = verify_at(path, existing_pw)?;
        old_key.zeroize();
    } else if path.exists() {
        return Err(VaultError::AlreadyExists);
    }

    let mut verified = verify_backup(backup_raw, backup_password)?;
    verified.vault_file.capture_pairing = None;
    if current_password.is_some() {
        let raw = fs::read_to_string(path).map_err(|_| VaultError::Corrupt)?;
        write_raw_0600(&path.with_extension("json.pre-restore.bak"), &raw)?;
        write_vault_at(path, &verified.vault_file)?;
    } else {
        let raw = serde_json::to_vec_pretty(&verified.vault_file).map_err(|_| VaultError::Corrupt)?;
        create_vault_at(path, &raw)?;
    }
    let public = verified
        .vault_file
        .connections
        .iter()
        .map(public_connection)
        .collect();
    Ok((verified.key, public))
}

pub fn restore_backup_uninitialized(
    backup_raw: &str,
    password: &str,
) -> Result<Vec<Value>, VaultError> {
    let _tx = Transaction::begin(vault_path())?;
    let path = vault_path();
    let (key, public) = restore_backup_at(&path, backup_raw, password, None)?;
    *UNLOCKED.lock().expect("vault lock") = Some(key);
    Ok(public)
}

pub fn restore_backup_authenticated(
    current_password: &str,
    backup_raw: &str,
    backup_password: &str,
) -> Result<Vec<Value>, VaultError> {
    let _tx = Transaction::begin(vault_path())?;
    if !is_unlocked() {
        return Err(VaultError::Unauthorized);
    }
    let path = vault_path();
    let (key, public) =
        restore_backup_at(&path, backup_raw, backup_password, Some(current_password))?;
    *UNLOCKED.lock().expect("vault lock") = Some(key);
    Ok(public)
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
            manual_anchor_day: None,
            public_base_url: None,
            public_base_urls: urls,
            bucket_aliases: aliases,
            analytics_token: None,
            access_key_id: seal(&key, b"AKIA", b"conn:conn-1:access"),
            secret_access_key: seal(&key, b"SECRET", b"conn:conn-1:secret"),
            created_at: "2026-11-30T00:00:00Z".to_string(),
        });
        // A second connection to the same account must lose the same bucket
        // metadata; a connection to another account must keep it.
        let mut second = file.connections[0].clone();
        second.id = "conn-2".to_string();
        file.connections.push(second);
        let mut outsider = file.connections[0].clone();
        outsider.id = "conn-3".to_string();
        outsider.account_id = Some("other".to_string());
        outsider.endpoint = "https://other.r2.cloudflarestorage.com".to_string();
        file.connections.push(outsider);
        file.quick_upload = Some(QuickUploadConfig {
            connection_id: "conn-1".to_string(),
            bucket: "media-prod".to_string(),
            ..QuickUploadConfig::default()
        });
        write_vault_at(&path, &file).unwrap();

        cleanup_bucket_metadata_at(&path, "conn-1", "media-prod");
        let updated = read_vault_at(&path).unwrap();
        assert!(!updated.connections[0].bucket_aliases.contains_key("media-prod"));
        assert!(!updated.connections[0].public_base_urls.contains_key("media-prod"));
        assert!(!updated.connections[1].bucket_aliases.contains_key("media-prod"));
        assert!(!updated.connections[1].public_base_urls.contains_key("media-prod"));
        assert!(updated.connections[2].bucket_aliases.contains_key("media-prod"));
        assert_eq!(
            updated.connections[0].bucket_aliases.get("keep-me").map(String::as_str),
            Some("保留")
        );
        assert!(updated.quick_upload.as_ref().unwrap().bucket.is_empty());

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn change_password_reencrypts_secrets_and_rejects_wrong_password() {
        let path = temp_vault_path("chpw");
        let _ = fs::remove_file(&path);
        let old_key = setup_at(&path, "old-master-pass").unwrap();
        let mut file = read_vault_at(&path).unwrap();
        file.connections.push(StoredConnection {
            id: "c1".to_string(),
            name: "Primary".to_string(),
            account_id: Some("acct-1".to_string()),
            account_label: None,
            endpoint: "https://acct-1.r2.cloudflarestorage.com".to_string(),
            region: "auto".to_string(),
            bucket: Some("media".to_string()),
            quota: None,
            manual_anchor_day: None,
            public_base_url: None,
            public_base_urls: BTreeMap::new(),
            bucket_aliases: BTreeMap::new(),
            analytics_token: Some(seal(&old_key, b"CF-ANALYTICS", b"conn:c1:analytics")),
            access_key_id: seal(&old_key, b"AKIA-123", b"conn:c1:access"),
            secret_access_key: seal(&old_key, b"SECRET-456", b"conn:c1:secret"),
            created_at: "2026-11-30T00:00:00Z".to_string(),
        });
        write_vault_at(&path, &file).unwrap();

        assert!(matches!(
            change_password_at(&path, "wrong-pass", "new-master-pass").unwrap_err(),
            VaultError::Unauthorized
        ));

        let new_key = change_password_at(&path, "old-master-pass", "new-master-pass").unwrap();
        assert_ne!(new_key, old_key);
        assert!(matches!(
            verify_at(&path, "old-master-pass").unwrap_err(),
            VaultError::Unauthorized
        ));

        let (verified_key, updated) = verify_at(&path, "new-master-pass").unwrap();
        assert_eq!(verified_key, new_key);
        assert_eq!(
            open(&new_key, &updated.connections[0].access_key_id, b"conn:c1:access").as_deref(),
            Some(b"AKIA-123".as_slice())
        );
        assert_eq!(
            open(&new_key, &updated.connections[0].secret_access_key, b"conn:c1:secret").as_deref(),
            Some(b"SECRET-456".as_slice())
        );
        assert_eq!(
            open(
                &new_key,
                updated.connections[0].analytics_token.as_ref().unwrap(),
                b"conn:c1:analytics"
            )
            .as_deref(),
            Some(b"CF-ANALYTICS".as_slice())
        );

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn backup_export_verify_and_restore_detects_tampering() {
        let src_path = temp_vault_path("backup-src");
        let dst_path = temp_vault_path("backup-dst");
        let _ = fs::remove_file(&src_path);
        let _ = fs::remove_file(&dst_path);

        let key = setup_at(&src_path, "backup-pass-1").unwrap();
        let mut file = read_vault_at(&src_path).unwrap();
        file.connections.push(StoredConnection {
            id: "c2".to_string(),
            name: "Assets".to_string(),
            account_id: None,
            account_label: None,
            endpoint: "https://s3.example.com".to_string(),
            region: "auto".to_string(),
            bucket: None,
            quota: None,
            manual_anchor_day: None,
            public_base_url: None,
            public_base_urls: BTreeMap::new(),
            bucket_aliases: BTreeMap::new(),
            analytics_token: None,
            access_key_id: seal(&key, b"ACCESS2", b"conn:c2:access"),
            secret_access_key: seal(&key, b"SECRET2", b"conn:c2:secret"),
            created_at: "2026-11-30T00:00:00Z".to_string(),
        });
        write_vault_at(&src_path, &file).unwrap();

        let exported = export_backup_at(&src_path).unwrap();
        let verified = verify_backup(&exported, "backup-pass-1").unwrap();
        assert_eq!(verified.connection_count, 1);
        assert_eq!(verified.format, "linkr2-vault-backup");

        // Wrong password fails cleanly.
        assert!(matches!(
            verify_backup(&exported, "wrong-pw").unwrap_err(),
            VaultError::Unauthorized
        ));

        // Tampering with connection metadata trips SHA-256 check.
        let tampered = exported.replace("\"Assets\"", "\"Hijacked\"");
        assert!(matches!(
            verify_backup(&tampered, "backup-pass-1").unwrap_err(),
            VaultError::BadRequest(_)
        ));

        let (_restored_key, conns) =
            restore_backup_at(&dst_path, &exported, "backup-pass-1", None).unwrap();
        assert_eq!(conns.len(), 1);
        assert_eq!(conns[0]["name"], "Assets");

        let _ = fs::remove_file(&src_path);
        let _ = fs::remove_file(&dst_path);
    }

    #[test]
    fn quick_upload_new_defaults_do_not_add_a_date_folder() {
        let normalized = normalize_quick_upload(None, &QuickUploadConfig::default());
        assert!(normalized.path_template.is_empty());
        assert!(normalized.prefix.is_empty());
        assert_eq!(
            normalized.file_name_template,
            DEFAULT_QUICK_UPLOAD_FILENAME_TEMPLATE
        );
    }

    #[test]
    fn quick_upload_normalization_keeps_old_path_templates() {
        let legacy = QuickUploadConfig {
            path_template: "{yyyy}/{mm}/{hash8}.{ext}".to_string(),
            ..QuickUploadConfig::default()
        };
        let normalized = normalize_quick_upload(
            Some(&serde_json::json!({ "outputFormat": "webp" })),
            &legacy,
        );
        assert_eq!(normalized.path_template, "{yyyy}/{mm}/{hash8}.{ext}");
        assert_eq!(
            normalized.file_name_template,
            DEFAULT_QUICK_UPLOAD_FILENAME_TEMPLATE
        );
    }

    #[test]
    fn quick_upload_legacy_vault_json_deserializes_with_new_field_defaults() {
        let config: QuickUploadConfig =
            serde_json::from_value(serde_json::json!({ "pathTemplate": "{yyyy}/{mm}/{hash8}.{ext}" }))
                .expect("legacy quick upload config");
        assert_eq!(config.path_template, "{yyyy}/{mm}/{hash8}.{ext}");
        assert_eq!(
            config.file_name_template,
            DEFAULT_QUICK_UPLOAD_FILENAME_TEMPLATE
        );
        assert!(config.prefix.is_empty());
    }

    #[test]
    fn quick_upload_can_switch_to_the_separated_filename_rule() {
        let legacy = QuickUploadConfig {
            path_template: "{yyyy}/{mm}/{hash8}.{ext}".to_string(),
            ..QuickUploadConfig::default()
        };
        let switched = normalize_quick_upload(
            Some(&serde_json::json!({
                "pathTemplate": "",
                "fileNameTemplate": "{name}-{rand6}.{ext}"
            })),
            &legacy,
        );
        assert!(switched.path_template.is_empty());
        assert_eq!(switched.file_name_template, "{name}-{rand6}.{ext}");
        assert_eq!(switched.prefix, "");
    }

    #[test]
    fn font_preferences_sanitize_removed_presets_by_role() {
        assert_eq!(
            FontPreferences::default(),
            FontPreferences {
                ui: "sf-pro".to_string(),
                mono: "system".to_string(),
            }
        );
        assert_eq!(
            serde_json::from_str::<FontPreferences>("{}").unwrap(),
            FontPreferences::default()
        );
        assert_eq!(sanitize_font_id("sf-pro", "ui"), "sf-pro");
        assert_eq!(sanitize_font_id("plex", "ui"), "plex");
        assert_eq!(sanitize_font_id("serif", "ui"), "serif");
        assert_eq!(sanitize_font_id("system", "ui"), "system");
        assert_eq!(sanitize_font_id("local:LXGW WenKai", "ui"), "local:LXGW WenKai");
        assert_eq!(sanitize_font_id("geom", "ui"), "sf-pro");
        assert_eq!(sanitize_font_id("geist", "ui"), "sf-pro");
        assert_eq!(sanitize_font_id("", "ui"), "sf-pro");
        assert_eq!(sanitize_font_id("", "mono"), "system");
        assert_eq!(sanitize_font_id("sf-pro", "mono"), "system");
        assert_eq!(sanitize_font_id("plex", "mono"), "plex");
        assert_eq!(sanitize_font_id("system", "mono"), "system");
        assert_eq!(sanitize_font_id("jetbrains", "mono"), "system");
        assert_eq!(sanitize_font_id("local:Menlo", "mono"), "local:Menlo");
    }
}
