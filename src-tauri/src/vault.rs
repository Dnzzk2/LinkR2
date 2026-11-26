//! Vault compatibility with the Node sidecar.
//!
//! Same file shape, same KDF (scrypt N=32768 r=8 p=1, 32-byte key) and the
//! same AES-256-GCM sealing with the AAD labels the Node code uses, so an
//! existing vault file can be opened by either implementation.

use std::fs;
use std::path::PathBuf;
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

static UNLOCKED: Mutex<Option<[u8; KEY_BYTES]>> = Mutex::new(None);

#[derive(Debug)]
pub enum VaultError {
    Missing,
    Corrupt,
    Unauthorized,
}

impl VaultError {
    pub fn status(&self) -> u16 {
        match self {
            Self::Missing => 428,
            Self::Corrupt => 500,
            Self::Unauthorized => 401,
        }
    }

    pub fn message(&self) -> &'static str {
        match self {
            Self::Missing => "先创建主密码。",
            Self::Corrupt => "Vault 文件损坏，无法读取。",
            Self::Unauthorized => "主密码不正确。",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SealedSecret {
    pub iv: String,
    pub tag: String,
    pub data: String,
}

#[derive(Debug, Clone, Deserialize)]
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

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredConnection {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub account_label: Option<String>,
    pub endpoint: String,
    pub region: String,
    #[serde(default)]
    pub bucket: Option<String>,
    #[serde(default)]
    pub quota: Option<Quota>,
    #[serde(default)]
    pub public_base_url: Option<String>,
    #[serde(default)]
    pub analytics_token: Option<SealedSecret>,
    pub access_key_id: SealedSecret,
    pub secret_access_key: SealedSecret,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct VaultFile {
    pub version: u32,
    pub kdf: Kdf,
    pub verifier: SealedSecret,
    pub connections: Vec<StoredConnection>,
}

pub fn vault_path() -> PathBuf {
    std::env::var("VAULT_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(".data/vault.json"))
}

fn read_vault() -> Result<VaultFile, VaultError> {
    let path = vault_path();
    if !path.exists() {
        return Err(VaultError::Missing);
    }
    let raw = fs::read_to_string(&path).map_err(|_| VaultError::Corrupt)?;
    let file: VaultFile = serde_json::from_str(&raw).map_err(|_| VaultError::Corrupt)?;
    if file.version != 1 {
        return Err(VaultError::Corrupt);
    }
    Ok(file)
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

/// Create a fresh vault. Kept for the setup flow and for testing compatibility.
pub fn setup(password: &str) -> Result<(), VaultError> {
    let path = vault_path();
    let mut salt = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt);
    let key = derive_key(password, &salt, 32_768, 8, 1)?;
    let file = serde_json::json!({
        "version": 1,
        "kdf": { "name": "scrypt", "salt": B64.encode(salt), "N": 32768, "r": 8, "p": 1 },
        "verifier": seal(&key, VERIFIER_PLAINTEXT.as_bytes(), b"verifier"),
        "connections": Vec::<Value>::new(),
    });
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|_| VaultError::Corrupt)?;
    }
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, serde_json::to_string_pretty(&file).map_err(|_| VaultError::Corrupt)?)
        .map_err(|_| VaultError::Corrupt)?;
    fs::rename(&temp, &path).map_err(|_| VaultError::Corrupt)?;
    *UNLOCKED.lock().expect("vault lock") = Some(key);
    Ok(())
}

pub fn unlock(password: &str) -> Result<Vec<Value>, VaultError> {
    let file = read_vault()?;
    let salt = B64.decode(&file.kdf.salt).map_err(|_| VaultError::Corrupt)?;
    let key = derive_key(password, &salt, file.kdf.n, file.kdf.r, file.kdf.p)?;

    let verifier = open(&key, &file.verifier, b"verifier").ok_or(VaultError::Unauthorized)?;
    if verifier != VERIFIER_PLAINTEXT.as_bytes() {
        return Err(VaultError::Unauthorized);
    }

    *UNLOCKED.lock().expect("vault lock") = Some(key);
    Ok(file.connections.iter().map(public_connection).collect())
}

pub fn lock() {
    *UNLOCKED.lock().expect("vault lock") = None;
}

pub fn is_unlocked() -> bool {
    UNLOCKED.lock().expect("vault lock").is_some()
}

pub fn status() -> Value {
    let initialized = read_vault().is_ok();
    json!({ "initialized": initialized, "unlocked": initialized && is_unlocked() })
}

pub struct Target {
    pub endpoint: String,
    pub region: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    pub bucket: Option<String>,
}

/// The endpoint and S3 keys for a connection, decrypted with the unlocked key.
pub fn target(connection_id: Option<&str>) -> Option<Target> {
    let key = (*UNLOCKED.lock().ok()?)?;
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
        endpoint: connection.endpoint.clone(),
        region: connection.region.clone(),
        access_key_id: String::from_utf8(access).ok()?,
        secret_access_key: String::from_utf8(secret).ok()?,
        bucket: connection.bucket.clone(),
    })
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
    map.insert("createdAt".into(), json!(connection.created_at));
    Value::Object(map)
}
