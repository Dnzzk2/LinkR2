//! macOS-native integrations (Touch ID, Login Keychain, NSPasteboard, Carbon global hotkey).
//! Non-macOS targets compile cleanly with explicit fallback stubs.

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BiometricsStatus {
    pub supported: bool,
    pub enabled: bool,
    pub biometry_type: String,
}

#[derive(Debug)]
pub enum BiometricAuthError {
    UserCanceled,
    SystemCanceled,
    Failed(String),
}

#[derive(Debug)]
pub enum ClipboardPayload {
    Empty,
    Image { bytes: Vec<u8>, filename: String },
    Files(Vec<PathBuf>),
}

static HOTKEY_HANDLER: OnceLock<Arc<dyn Fn() + Send + Sync>> = OnceLock::new();

pub fn init_hotkey_handler(handler: Arc<dyn Fn() + Send + Sync>) {
    let _ = HOTKEY_HANDLER.set(handler);
    #[cfg(target_os = "macos")]
    unsafe {
        extern "C" fn on_hotkey() {
            if let Some(cb) = HOTKEY_HANDLER.get() {
                cb();
            }
        }
        ffi::linkr2_set_hotkey_callback(on_hotkey);
    }
}

pub fn parse_shortcut(spec: &str) -> Option<(u32, u32)> {
    const CMD_KEY: u32 = 1 << 8;
    const SHIFT_KEY: u32 = 1 << 9;
    const OPTION_KEY: u32 = 1 << 11;
    const CONTROL_KEY: u32 = 1 << 12;

    let mut modifiers = 0u32;
    let mut key_part: Option<String> = None;

    for raw in spec.split('+').map(str::trim).filter(|s| !s.is_empty()) {
        let lower = raw.to_ascii_lowercase();
        match lower.as_str() {
            "cmd" | "command" | "meta" | "super" => modifiers |= CMD_KEY,
            "shift" => modifiers |= SHIFT_KEY,
            "alt" | "opt" | "option" => modifiers |= OPTION_KEY,
            "ctrl" | "control" => modifiers |= CONTROL_KEY,
            other => {
                if key_part.is_some() {
                    return None;
                }
                key_part = Some(other.to_string());
            }
        }
    }

    if modifiers == 0 {
        return None;
    }

    let key = match key_part.as_deref()? {
        "a" => 0x00,
        "s" => 0x01,
        "d" => 0x02,
        "f" => 0x03,
        "h" => 0x04,
        "g" => 0x05,
        "z" => 0x06,
        "x" => 0x07,
        "c" => 0x08,
        "v" => 0x09,
        "b" => 0x0B,
        "q" => 0x0C,
        "w" => 0x0D,
        "e" => 0x0E,
        "r" => 0x0F,
        "y" => 0x10,
        "t" => 0x11,
        "1" => 0x12,
        "2" => 0x13,
        "3" => 0x14,
        "4" => 0x15,
        "6" => 0x16,
        "5" => 0x17,
        "9" => 0x19,
        "7" => 0x1A,
        "8" => 0x1C,
        "0" => 0x1D,
        "o" => 0x1F,
        "u" => 0x20,
        "i" => 0x22,
        "p" => 0x23,
        "l" => 0x25,
        "j" => 0x26,
        "k" => 0x28,
        "n" => 0x2D,
        "m" => 0x2E,
        "space" => 0x31,
        _ => return None,
    };

    Some((key, modifiers))
}

#[cfg(target_os = "macos")]
mod ffi {
    use std::ffi::c_char;

    extern "C" {
        pub fn linkr2_biometrics_available(biometry_type_out: *mut i32) -> i32;
        pub fn linkr2_biometrics_evaluate(
            reason: *const c_char,
            err_buf: *mut c_char,
            err_buf_len: usize,
        ) -> i32;
        pub fn linkr2_activate_app();
        pub fn linkr2_style_popover_window(
            ns_window: *mut std::ffi::c_void,
            corner_radius: f64,
            theme_mode: i32,
        );
        pub fn linkr2_keychain_set(
            service: *const c_char,
            account: *const c_char,
            data: *const u8,
            len: usize,
        ) -> i32;
        pub fn linkr2_keychain_has(service: *const c_char, account: *const c_char) -> i32;
        pub fn linkr2_keychain_get(
            service: *const c_char,
            account: *const c_char,
            out_buf: *mut u8,
            out_cap: usize,
            out_len: *mut usize,
        ) -> i32;
        pub fn linkr2_keychain_delete(service: *const c_char, account: *const c_char) -> i32;
        pub fn linkr2_clipboard_set_text(utf8: *const c_char) -> i32;
        pub fn linkr2_clipboard_read(
            out_bytes: *mut *mut u8,
            out_len: *mut usize,
            kind_buf: *mut c_char,
            kind_cap: usize,
            name_buf: *mut c_char,
            name_cap: usize,
        ) -> i32;
        pub fn linkr2_free_buffer(ptr: *mut u8);
        pub fn linkr2_system_fonts(out_bytes: *mut *mut u8, out_len: *mut usize) -> i32;
        pub fn linkr2_set_hotkey_callback(callback: extern "C" fn());
        pub fn linkr2_register_hotkey(key_code: u32, modifiers: u32) -> i32;
        pub fn linkr2_pick_directory(
            title_utf8: *const c_char,
            default_dir_utf8: *const c_char,
            out_buf: *mut c_char,
            out_cap: usize,
        ) -> i32;
        pub fn linkr2_reveal_in_finder(path_utf8: *const c_char) -> i32;
        pub fn linkr2_trash_item(
            path_utf8: *const c_char,
            dev: u64, ino: u64, ctime: i64, nanos: i64,
            err_buf: *mut c_char,
            err_cap: usize,
        ) -> i32;
    }
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct SystemFont {
    family: String,
    label: String,
    mono: bool,
}

static SYSTEM_FONT_CACHE: OnceLock<Vec<SystemFont>> = OnceLock::new();

#[cfg(target_os = "macos")]
fn enumerate_system_fonts() -> Result<Vec<SystemFont>, String> {
    let mut ptr = std::ptr::null_mut();
    let mut len = 0;
    let status = unsafe { ffi::linkr2_system_fonts(&mut ptr, &mut len) };
    if status != 1 || ptr.is_null() {
        return Err("无法读取系统字体。".into());
    }
    // The native bridge returns an owned malloc buffer. Deserialize before freeing it.
    let result = serde_json::from_slice(unsafe { std::slice::from_raw_parts(ptr, len) });
    unsafe { ffi::linkr2_free_buffer(ptr) };
    result.map_err(|e| e.to_string())
}

#[cfg(not(target_os = "macos"))]
fn enumerate_system_fonts() -> Result<Vec<SystemFont>, String> {
    Ok(Vec::new())
}

/// CoreText enumeration walks every installed face. Cache the successful scan
/// for the lifetime of the desktop process so reopening a font picker (or the
/// two pickers overlapping) does not trigger another native scan.
pub fn system_fonts() -> Result<Vec<SystemFont>, String> {
    if let Some(cached) = SYSTEM_FONT_CACHE.get() {
        return Ok(cached.clone());
    }
    let fonts = enumerate_system_fonts()?;
    let _ = SYSTEM_FONT_CACHE.set(fonts.clone());
    Ok(fonts)
}

const KEYCHAIN_SERVICE: &str = "com.linkr2.desktop.vault";

#[cfg(target_os = "macos")]
fn c_str(value: &str) -> Result<std::ffi::CString, String> {
    std::ffi::CString::new(value).map_err(|_| "包含非法 NUL 字符。".to_string())
}

#[cfg(target_os = "macos")]
pub fn biometrics_status(account: &str) -> BiometricsStatus {
    let mut biometry_raw = 0i32;
    let raw_ok = unsafe { ffi::linkr2_biometrics_available(&mut biometry_raw) } == 1;
    let supported = raw_ok && matches!(biometry_raw, 1 | 2 | 4);
    let biometry_type = match biometry_raw {
        1 => "touchId",
        2 => "faceId",
        4 => "opticId",
        _ => "none",
    }
    .to_string();
    let enabled = supported
        && c_str(KEYCHAIN_SERVICE)
            .and_then(|s| Ok((s, c_str(account)?)))
            .map(|(s, a)| unsafe { ffi::linkr2_keychain_has(s.as_ptr(), a.as_ptr()) == 1 })
            .unwrap_or(false);

    BiometricsStatus {
        supported,
        enabled,
        biometry_type,
    }
}

#[cfg(not(target_os = "macos"))]
pub fn biometrics_status(_account: &str) -> BiometricsStatus {
    BiometricsStatus {
        supported: false,
        enabled: false,
        biometry_type: "none".to_string(),
    }
}

#[cfg(target_os = "macos")]
pub fn authenticate_biometrics(reason: &str) -> Result<(), BiometricAuthError> {
    let reason_c = c_str(reason).map_err(BiometricAuthError::Failed)?;
    let mut err_buf = [0u8; 512];
    let rc = unsafe {
        ffi::linkr2_biometrics_evaluate(
            reason_c.as_ptr(),
            err_buf.as_mut_ptr().cast(),
            err_buf.len(),
        )
    };
    match rc {
        0 => Ok(()),
        1 => Err(BiometricAuthError::UserCanceled),
        2 => Err(BiometricAuthError::SystemCanceled),
        _ => {
            let msg = unsafe { std::ffi::CStr::from_ptr(err_buf.as_ptr().cast()) }
                .to_string_lossy()
                .trim()
                .to_string();
            Err(BiometricAuthError::Failed(if msg.is_empty() {
                "生物识别验证失败。".to_string()
            } else {
                msg
            }))
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn authenticate_biometrics(_reason: &str) -> Result<(), BiometricAuthError> {
    Err(BiometricAuthError::Failed("当前平台不支持 Touch ID。".to_string()))
}

pub fn activate_app() {
    #[cfg(target_os = "macos")]
    unsafe {
        ffi::linkr2_activate_app();
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn style_popover_window(
    window: &tauri::WebviewWindow,
    corner_radius: f64,
    theme_mode: i32,
) {
    if let Ok(ns_window) = window.ns_window() {
        // SAFETY: Tauri supplies the native NSWindow for the borrowed
        // popover. The Objective-C helper captures it in the UI update block.
        unsafe {
            ffi::linkr2_style_popover_window(ns_window, corner_radius, theme_mode);
        }
    }
}

#[cfg(target_os = "macos")]
pub fn keychain_store_vault_key(account: &str, key: &[u8; 32]) -> Result<(), String> {
    let service_c = c_str(KEYCHAIN_SERVICE)?;
    let account_c = c_str(account)?;
    let status =
        unsafe { ffi::linkr2_keychain_set(service_c.as_ptr(), account_c.as_ptr(), key.as_ptr(), key.len()) };
    if status == 0 {
        Ok(())
    } else {
        Err(format!("写入钥匙串失败（OSStatus {status}）。"))
    }
}

#[cfg(not(target_os = "macos"))]
pub fn keychain_store_vault_key(_account: &str, _key: &[u8; 32]) -> Result<(), String> {
    Err("当前平台不支持钥匙串。".to_string())
}

#[cfg(target_os = "macos")]
pub fn keychain_load_vault_key(account: &str) -> Result<[u8; 32], String> {
    let service_c = c_str(KEYCHAIN_SERVICE)?;
    let account_c = c_str(account)?;
    let mut out = [0u8; 32];
    let mut out_len = 0usize;
    let status = unsafe {
        ffi::linkr2_keychain_get(
            service_c.as_ptr(),
            account_c.as_ptr(),
            out.as_mut_ptr(),
            out.len(),
            &mut out_len,
        )
    };
    if status != 0 || out_len != 32 {
        return Err(format!("从钥匙串读取解锁密钥失败（OSStatus {status}）。"));
    }
    Ok(out)
}

#[cfg(not(target_os = "macos"))]
pub fn keychain_load_vault_key(_account: &str) -> Result<[u8; 32], String> {
    Err("当前平台不支持钥匙串。".to_string())
}

#[cfg(target_os = "macos")]
pub fn keychain_clear_vault_key(account: &str) {
    if let (Ok(service_c), Ok(account_c)) = (c_str(KEYCHAIN_SERVICE), c_str(account)) {
        unsafe {
            ffi::linkr2_keychain_delete(service_c.as_ptr(), account_c.as_ptr());
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn keychain_clear_vault_key(_account: &str) {}

#[cfg(target_os = "macos")]
pub fn write_clipboard_text(text: &str) -> Result<(), String> {
    let text_c = c_str(text)?;
    let rc = unsafe { ffi::linkr2_clipboard_set_text(text_c.as_ptr()) };
    if rc == 0 {
        Ok(())
    } else {
        Err("写入系统剪贴板失败。".to_string())
    }
}

#[cfg(not(target_os = "macos"))]
pub fn write_clipboard_text(_text: &str) -> Result<(), String> {
    Err("当前平台不支持系统剪贴板写入。".to_string())
}

#[cfg(target_os = "macos")]
pub fn read_clipboard() -> Result<ClipboardPayload, String> {
    let mut ptr: *mut u8 = std::ptr::null_mut();
    let mut len = 0usize;
    let mut kind_buf = [0u8; 32];
    let mut name_buf = [0u8; 256];

    let rc = unsafe {
        ffi::linkr2_clipboard_read(
            &mut ptr,
            &mut len,
            kind_buf.as_mut_ptr().cast(),
            kind_buf.len(),
            name_buf.as_mut_ptr().cast(),
            name_buf.len(),
        )
    };

    if rc < 0 {
        if !ptr.is_null() {
            unsafe { ffi::linkr2_free_buffer(ptr) };
        }
        return Err("读取系统剪贴板失败。".to_string());
    }
    if rc == 0 || ptr.is_null() || len == 0 {
        if !ptr.is_null() {
            unsafe { ffi::linkr2_free_buffer(ptr) };
        }
        return Ok(ClipboardPayload::Empty);
    }

    let bytes = unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec();
    unsafe { ffi::linkr2_free_buffer(ptr) };

    let kind = unsafe { std::ffi::CStr::from_ptr(kind_buf.as_ptr().cast()) }
        .to_string_lossy()
        .to_string();
    let name = unsafe { std::ffi::CStr::from_ptr(name_buf.as_ptr().cast()) }
        .to_string_lossy()
        .to_string();

    if kind == "file_paths" {
        let paths: Vec<String> = serde_json::from_slice(&bytes)
            .map_err(|_| "解析剪贴板文件路径失败。".to_string())?;
        return Ok(ClipboardPayload::Files(
            paths.into_iter().map(PathBuf::from).collect(),
        ));
    }

    Ok(ClipboardPayload::Image {
        bytes,
        filename: if name.is_empty() {
            "clipboard.png".to_string()
        } else {
            name
        },
    })
}

#[cfg(not(target_os = "macos"))]
pub fn read_clipboard() -> Result<ClipboardPayload, String> {
    Err("当前平台不支持系统剪贴板读取。".to_string())
}

pub fn sync_hotkey(enabled: bool, shortcut: &str) {
    if HOTKEY_HANDLER.get().is_none() {
        return;
    }
    #[cfg(target_os = "macos")]
    unsafe {
        if !enabled {
            ffi::linkr2_register_hotkey(u32::MAX, 0);
            return;
        }
        if let Some((key_code, modifiers)) = parse_shortcut(shortcut) {
            ffi::linkr2_register_hotkey(key_code, modifiers);
        } else {
            ffi::linkr2_register_hotkey(u32::MAX, 0);
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (enabled, shortcut);
}

#[cfg(target_os = "macos")]
fn sanitize_applescript(input: &str) -> String {
    input
        .chars()
        .filter(|c| !c.is_control() || *c == ' ')
        .take(240)
        .collect::<String>()
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
}

pub fn notify(title: &str, message: &str) {
    #[cfg(target_os = "macos")]
    {
        let script = format!(
            "display notification \"{}\" with title \"{}\"",
            sanitize_applescript(message),
            sanitize_applescript(title),
        );
        std::thread::spawn(move || {
            let _ = std::process::Command::new("osascript")
                .arg("-e")
                .arg(script)
                .status();
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (title, message);
}

pub fn pick_directory(title: &str, default_dir: Option<&str>) -> Result<Option<PathBuf>, String> {
    #[cfg(target_os = "macos")]
    {
        let title_c = c_str(title)?;
        let default_c = c_str(default_dir.unwrap_or(""))?;
        let mut buf = vec![0u8; 4096];
        let status = unsafe {
            ffi::linkr2_pick_directory(
                title_c.as_ptr(),
                default_c.as_ptr(),
                buf.as_mut_ptr().cast(),
                buf.len(),
            )
        };
        match status {
            1 => {
                let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
                let path = String::from_utf8_lossy(&buf[..end]).to_string();
                if path.is_empty() {
                    Ok(None)
                } else {
                    Ok(Some(PathBuf::from(path)))
                }
            }
            0 => Ok(None),
            _ => Err("无法打开文件夹选择器。".to_string()),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (title, default_dir);
        Err("当前系统暂不支持原生文件夹选择器，请直接输入路径。".to_string())
    }
}

pub fn reveal_in_finder(path: &std::path::Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let path_str = path
            .to_str()
            .ok_or_else(|| "路径包含无效字符。".to_string())?;
        let path_c = c_str(path_str)?;
        let ok = unsafe { ffi::linkr2_reveal_in_finder(path_c.as_ptr()) };
        if ok == 1 {
            Ok(())
        } else {
            Err("无法在 Finder 中打开该路径。".to_string())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err("当前系统暂不支持在文件管理器中定位。".to_string())
    }
}

pub fn trash_item(path: &std::path::Path, expected: &std::fs::Metadata) -> Result<(), String> {
    let current = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if crate::local_spaces::entry_version(&current) != crate::local_spaces::entry_version(expected) {
        return Err("文件已变更，已保留。".into());
    }
    // In headless tests (or if explicitly requested), avoid polluting the user's real Trash.
    if cfg!(test) || (cfg!(debug_assertions) && std::env::var("R2LAB_TEST_DIRECT_DELETE").as_deref() == Ok("1")) {
        return if path.is_dir() {
            std::fs::remove_dir_all(path).map_err(|e| format!("删除目录失败：{e}"))
        } else {
            std::fs::remove_file(path).map_err(|e| format!("删除文件失败：{e}"))
        };
    }
    #[cfg(target_os = "macos")]
    {
        let path_str = path
            .to_str()
            .ok_or_else(|| "路径包含无效字符。".to_string())?;
        let path_c = c_str(path_str)?;
        let mut err_buf = vec![0u8; 512];
        let ok = unsafe {
            {
                use std::os::unix::fs::MetadataExt;
                ffi::linkr2_trash_item(path_c.as_ptr(), expected.dev(), expected.ino(),
                    expected.ctime(), expected.ctime_nsec(), err_buf.as_mut_ptr().cast(), err_buf.len())
            }
        };
        if ok == 1 {
            Ok(())
        } else {
            let end = err_buf.iter().position(|&b| b == 0).unwrap_or(err_buf.len());
            let msg = String::from_utf8_lossy(&err_buf[..end]).trim().to_string();
            Err(if msg.is_empty() {
                "移入废纸篓失败。".to_string()
            } else {
                format!("移入废纸篓失败：{msg}")
            })
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("当前系统暂不支持移入废纸篓，已保留本地文件。".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn system_fonts_returns_distinct_visible_families() {
        let fonts = system_fonts().unwrap();
        let mut names = std::collections::HashSet::new();
        assert!(fonts.iter().any(|f| f.mono));
        assert!(fonts.iter().any(|f| !f.mono));
        for font in &fonts {
            assert!(!font.family.is_empty() && !font.label.is_empty());
            assert!(!font.family.starts_with('.'));
            assert!(names.insert(&font.family));
        }
        // Some installed mono families (for example Comic Code or Paper Mono)
        // do not expose CoreText's MonoSpace symbolic bit. If present, they
        // must still be selectable from the mono picker.
        for family in [
            "Comic Code",
            "Comic Code Ligatures",
            "DankMono Nerd Font",
            "LXGW WenKai Mono TC",
            "Paper Mono",
        ] {
            if let Some(font) = fonts.iter().find(|font| font.family == family) {
                assert!(font.mono, "{family} should be classified as monospace");
            }
        }
    }

    #[test]
    fn parse_shortcut_maps_common_macos_combos() {
        assert_eq!(parse_shortcut("Cmd+Shift+U"), Some((0x20, (1 << 8) | (1 << 9))));
        assert_eq!(
            parse_shortcut("Cmd+Option+U"),
            Some((0x20, (1 << 8) | (1 << 11)))
        );
        assert_eq!(
            parse_shortcut("Ctrl+Shift+V"),
            Some((0x09, (1 << 12) | (1 << 9)))
        );
        assert_eq!(parse_shortcut("U"), None);
        assert_eq!(parse_shortcut("Cmd+Unknown"), None);
    }
}
