pub mod activity;
pub mod api;
pub mod archive;
pub mod batch_transfer;
pub mod cloudflare;
pub mod desktop_native;
pub mod env_file;
pub mod invalidation;
pub mod ledger;
pub mod local_spaces;
pub mod metrics;
pub mod overview;
pub mod quota;
pub mod quick_upload;
pub mod rate_limit;
pub mod s3;
pub mod session;
pub mod sigv4;
pub mod thumbnails;
pub mod usage;
pub mod usage_overlay;
pub mod vault;
pub mod window_state;

use std::sync::atomic::{AtomicBool, AtomicI8, AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

static QUITTING: AtomicBool = AtomicBool::new(false);
static API_PORT_ACTIVE: AtomicU16 = AtomicU16::new(api::API_PORT);
static POPOVER_PINNED: AtomicBool = AtomicBool::new(false);
static POPOVER_BLUR_SUSPENDED: AtomicBool = AtomicBool::new(false);
static POPOVER_THEME_MODE: AtomicI8 = AtomicI8::new(-1);
/// The main window owns the preference. -1 = system, 0 = light, 1 = dark.
static THEME_MODE: AtomicI8 = AtomicI8::new(-1);
static POPOVER_BLUR_HIDDEN_AT: Mutex<Option<Instant>> = Mutex::new(None);

const POPOVER_WIDTH: f64 = 336.0;
const POPOVER_HEIGHT: f64 = 448.0;
const POPOVER_RADIUS: f64 = 16.0;

fn reveal_main_window(app: &AppHandle) {
    desktop_native::activate_app();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        emit_vault_state_to_window(&window, vault::is_unlocked());
    }
}

fn emit_vault_state_to_window(window: &tauri::WebviewWindow, unlocked: bool) {
    let token = api::desktop_sync_token();
    let Ok(token_js) = serde_json::to_string(&token) else {
        return;
    };
    let js = format!(
        "window.__LINKR2_SYNC_TOKEN__ = {token_js}; window.dispatchEvent(new CustomEvent('linkr2:vault-state', {{ detail: {{ unlocked: {unlocked}, token: {token_js} }} }}));"
    );
    let _ = window.eval(&js);
}

fn emit_vault_state(app: &AppHandle, unlocked: bool) {
    for label in ["main", "tray-popover"] {
        if let Some(window) = app.get_webview_window(label) {
            emit_vault_state_to_window(&window, unlocked);
        }
    }
}

fn hide_popover_window(app: &AppHandle) {
    if let Some(pop) = app.get_webview_window("tray-popover") {
        let _ = pop.hide();
    }
}

fn open_quick_upload_prefs(app: &AppHandle) {
    hide_popover_window(app);
    reveal_main_window(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval(
            "window.dispatchEvent(new CustomEvent('linkr2:navigate', { detail: { view: 'preferences', tab: 'quick-upload' } }));",
        );
    }
}

fn emit_quick_upload_done(app: &AppHandle, result: &quick_upload::QuickUploadResult) {
    let Ok(payload) = serde_json::to_string(result) else {
        return;
    };
    let js = format!(
        "window.dispatchEvent(new CustomEvent('linkr2:quick-upload-done', {{ detail: {payload} }}));"
    );
    for label in ["main", "tray-popover"] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.eval(&js);
        }
    }
}

fn emit_local_capture_done(app: &AppHandle, asset: &local_spaces::SavedLocalAsset) {
    let Ok(payload) = serde_json::to_string(asset) else {
        return;
    };
    let js = format!(
        "window.dispatchEvent(new CustomEvent('linkr2:local-capture-done', {{ detail: {payload} }}));"
    );
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval(&js);
    }
}

fn finish_desktop_upload(
    app: &AppHandle,
    outcome: Result<quick_upload::QuickUploadResult, String>,
) {
    match outcome {
        Ok(result) => {
            let msg = if result.items.len() == 1 {
                let first = &result.items[0];
                format!("已上传并复制链接：{}", first.key)
            } else {
                format!("已上传 {} 个文件并复制链接。", result.items.len())
            };
            desktop_native::notify("LinkR2 快捷上传成功", &msg);
            emit_quick_upload_done(app, &result);
        }
        Err(err) => {
            desktop_native::notify("LinkR2 快捷上传失败", &err);
        }
    }
}

fn trigger_desktop_quick_upload(app: AppHandle) {
    if !vault::is_unlocked() {
        desktop_native::notify("LinkR2", "LinkR2 已锁定，请先解锁后再使用快捷上传。");
        reveal_main_window(&app);
        return;
    }

    api::spawn_background(async move {
        let outcome = quick_upload::upload_from_clipboard().await;
        finish_desktop_upload(&app, outcome);
    });
}

fn trigger_desktop_paths_upload(app: AppHandle, paths: Vec<std::path::PathBuf>) {
    if paths.is_empty() {
        return;
    }
    if !vault::is_unlocked() {
        desktop_native::notify("LinkR2", "LinkR2 已锁定，请先解锁后再拖拽上传文件。");
        reveal_main_window(&app);
        return;
    }

    api::spawn_background(async move {
        let outcome = quick_upload::upload_file_paths(paths).await;
        finish_desktop_upload(&app, outcome);
    });
}

fn popover_url() -> String {
    if let Ok(base) = std::env::var("R2LAB_URL") {
        let trimmed = base.trim();
        if !trimmed.is_empty() {
            return if trimmed.contains('?') {
                format!("{trimmed}&popover=1")
            } else {
                format!("{trimmed}?popover=1")
            };
        }
    }
    let port = API_PORT_ACTIVE.load(Ordering::Relaxed);
    format!("http://127.0.0.1:{port}/?popover=1")
}

fn style_popover(pop: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    if let Ok(ns_win) = pop.ns_window() {
        let theme_mode = POPOVER_THEME_MODE.load(Ordering::Relaxed) as i32;
        desktop_native::style_popover_window(ns_win, POPOVER_RADIUS, theme_mode);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = pop;
}

fn theme_mode_code(mode: &str) -> Option<i8> {
    match mode {
        "light" => Some(0),
        "dark" => Some(1),
        "system" => Some(-1),
        _ => None,
    }
}

fn theme_mode_name(code: i8) -> &'static str {
    match code {
        0 => "light",
        1 => "dark",
        _ => "system",
    }
}

fn theme_sync_script(mode: &str, theme: &str) -> String {
    let mode_json = serde_json::to_string(mode).unwrap_or_else(|_| "\"light\"".to_string());
    let theme_json =
        serde_json::to_string(theme).unwrap_or_else(|_| "\"light\"".to_string());
    format!(
        "window.dispatchEvent(new CustomEvent('linkr2:theme', {{ detail: {{ mode: {mode_json}, theme: {theme_json} }} }}));"
    )
}

fn emit_theme_sync(app: &AppHandle, mode: &str, theme: &str) {
    if let Some(pop) = app.get_webview_window("tray-popover") {
        let _ = pop.eval(&theme_sync_script(mode, theme));
    }
}

fn position_popover_under_tray(app: &AppHandle, pop: &tauri::WebviewWindow, rect: tauri::Rect) {
    let scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(2.0);
    let rpos = rect.position.to_physical::<f64>(scale);
    let rsize = rect.size.to_physical::<f64>(scale);
    let pop_w = POPOVER_WIDTH * scale;
    let mut x = rpos.x + (rsize.width / 2.0) - (pop_w / 2.0);
    let y = rpos.y + rsize.height + (6.0 * scale);
    if let Ok(Some(mon)) = app.primary_monitor() {
        let mpos = mon.position();
        let msize = mon.size();
        let min_x = mpos.x as f64 + (8.0 * scale);
        let max_x = (mpos.x as f64 + msize.width as f64) - pop_w - (8.0 * scale);
        if max_x > min_x {
            x = x.clamp(min_x, max_x);
        }
    }
    let _ = pop.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(
        x.round() as i32,
        y.round() as i32,
    )));
}

fn toggle_popover(app: &AppHandle, rect: tauri::Rect) {
    // Clicking the tray icon while the popover is open triggers Focused(false)
    // right before TrayIconEvent::Click(Up). Ignore that immediate reopen.
    if let Ok(mut guard) = POPOVER_BLUR_HIDDEN_AT.lock() {
        if let Some(ts) = guard.take() {
            if ts.elapsed() < Duration::from_millis(260) {
                return;
            }
        }
    }

    if let Some(pop) = app.get_webview_window("tray-popover") {
        if pop.is_visible().unwrap_or(false) {
            let _ = pop.hide();
            return;
        }
        position_popover_under_tray(app, &pop, rect);
        style_popover(&pop);
        let _ = pop.show();
        let _ = pop.set_focus();
        emit_vault_state_to_window(&pop, vault::is_unlocked());
        return;
    }

    let Ok(url) = popover_url().parse() else {
        reveal_main_window(app);
        return;
    };

    let init_token = serde_json::to_string(&api::desktop_sync_token()).unwrap_or_else(|_| "\"\"".to_string());
    let init_theme = serde_json::to_string(theme_mode_name(THEME_MODE.load(Ordering::Relaxed)))
        .unwrap_or_else(|_| "\"system\"".to_string());
    let init_script = format!(
        "window.__LINKR2_SYNC_TOKEN__ = {init_token}; window.__LINKR2_THEME_MODE__ = {init_theme};"
    );

    if let Ok(pop) = WebviewWindowBuilder::new(app, "tray-popover", WebviewUrl::External(url))
        .title("LinkR2 Quick Upload")
        .inner_size(POPOVER_WIDTH, POPOVER_HEIGHT)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .disable_drag_drop_handler()
        .initialization_script(&init_script)
        .visible(false)
        .build()
    {
        position_popover_under_tray(app, &pop, rect);
        style_popover(&pop);
        let _ = pop.show();
        let _ = pop.set_focus();
    }
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "显示 LinkR2", true, None::<&str>)?;
    let upload_clipboard = MenuItem::with_id(app, "upload_clipboard", "上传剪贴板", true, None::<&str>)?;
    let copy_last = MenuItem::with_id(app, "copy_last_upload", "复制上次上传链接", true, None::<&str>)?;
    let quick_prefs = MenuItem::with_id(app, "quick_upload_prefs", "快捷图床设置…", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let lock = MenuItem::with_id(app, "lock", "锁定 LinkR2", true, None::<&str>)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "退出 LinkR2", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &show,
            &upload_clipboard,
            &copy_last,
            &quick_prefs,
            &sep1,
            &lock,
            &sep2,
            &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("LinkR2")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => reveal_main_window(app),
            "upload_clipboard" => trigger_desktop_quick_upload(app.clone()),
            "copy_last_upload" => {
                let items = quick_upload::history();
                if let Some(last) = items.first() {
                    match quick_upload::refreshed_history_link(&last.id) {
                        Ok(Some(link)) if desktop_native::write_clipboard_text(&link).is_ok() => {
                            desktop_native::notify("LinkR2", &format!("已复制链接：{}", last.key));
                        }
                        Ok(Some(_)) => {
                            desktop_native::notify("LinkR2", "无法写入剪贴板，请重试。");
                        }
                        Ok(None) => {
                            desktop_native::notify("LinkR2", "快捷上传记录已不存在。");
                        }
                        Err(cause) => desktop_native::notify("LinkR2", &cause),
                    }
                } else {
                    desktop_native::notify("LinkR2", "暂无最近快捷上传记录。");
                }
            }
            "quick_upload_prefs" => open_quick_upload_prefs(app),
            "lock" => {
                vault::lock();
                crate::invalidation::session_reset();
                quick_upload::clear_history();
                emit_vault_state(app, false);
            }
            "quit" => {
                QUITTING.store(true, Ordering::SeqCst);
                if let Some(window) = app.get_webview_window("main") {
                    window_state::save(&window.as_ref().window());
                }
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } = event
            {
                toggle_popover(tray.app_handle(), rect);
            }
        });

    if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png")) {
        builder = builder.icon(icon).icon_as_template(true);
    } else if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    let _ = builder.build(app)?;
    Ok(())
}

/// Start the local API first, then open the desktop window on it. The window
/// loads the loopback URL rather than a `tauri://` asset URL so the session
/// cookie stays same-origin and the existing auth model keeps working.
pub fn run() {
    env_file::load();
    let port = api::spawn();
    API_PORT_ACTIVE.store(port, Ordering::Relaxed);

    let app = tauri::Builder::default()
        .setup(move |app| {
            let _ = setup_tray(app.handle());
            let app_handle = app.handle().clone();
            desktop_native::init_hotkey_handler(Arc::new(move || {
                trigger_desktop_quick_upload(app_handle.clone());
            }));
            let _ = api::desktop_sync_token();
            let action_app = app.handle().clone();
            api::set_window_action_handler(Arc::new(move |action, payload: &Value| match action {
                "show_main" => {
                    hide_popover_window(&action_app);
                    reveal_main_window(&action_app);
                }
                "hide_popover" => hide_popover_window(&action_app),
                "open_quick_upload_prefs" => open_quick_upload_prefs(&action_app),
                "pin_popover" => POPOVER_PINNED.store(true, Ordering::Relaxed),
                "unpin_popover" => POPOVER_PINNED.store(false, Ordering::Relaxed),
                "suspend_popover_blur" => POPOVER_BLUR_SUSPENDED.store(true, Ordering::Relaxed),
                "resume_popover_blur" => POPOVER_BLUR_SUSPENDED.store(false, Ordering::Relaxed),
                "popover_theme_light" => {
                    POPOVER_THEME_MODE.store(0, Ordering::Relaxed);
                    if let Some(pop) = action_app.get_webview_window("tray-popover") {
                        style_popover(&pop);
                    }
                }
                "popover_theme_dark" => {
                    POPOVER_THEME_MODE.store(1, Ordering::Relaxed);
                    if let Some(pop) = action_app.get_webview_window("tray-popover") {
                        style_popover(&pop);
                    }
                }
                "theme_sync" => {
                    let mode = payload.get("mode").and_then(Value::as_str).unwrap_or("");
                    let theme = payload.get("theme").and_then(Value::as_str).unwrap_or("");
                    let Some(mode_code) = theme_mode_code(mode) else {
                        return;
                    };
                    if theme != "light" && theme != "dark" {
                        return;
                    }
                    THEME_MODE.store(mode_code, Ordering::Relaxed);
                    POPOVER_THEME_MODE.store(if theme == "dark" { 1 } else { 0 }, Ordering::Relaxed);
                    if let Some(pop) = action_app.get_webview_window("tray-popover") {
                        style_popover(&pop);
                        emit_theme_sync(&action_app, mode, theme);
                    }
                }
                _ => {}
            }));
            let vault_app = app.handle().clone();
            api::set_vault_state_handler(Arc::new(move |unlocked| {
                emit_vault_state(&vault_app, unlocked);
            }));
            let notify_app = app.handle().clone();
            api::set_upload_notify_handler(Arc::new(move |result| {
                emit_quick_upload_done(&notify_app, result);
            }));
            let local_notify_app = app.handle().clone();
            api::set_local_capture_notify_handler(Arc::new(move |asset| {
                emit_local_capture_done(&local_notify_app, asset);
            }));
            let cfg = vault::quick_upload_config_typed();
            desktop_native::sync_hotkey(cfg.enabled && cfg.shortcut_enabled, &cfg.shortcut);

            if let Some(window) = app.get_webview_window("main") {
                // Restore the last session's size/position before the UI shows.
                window_state::restore(&window);

                // R2LAB_URL points the window at the Vite dev server; otherwise
                // it follows the API port, which may not be the default if
                // another instance already holds it.
                let target = std::env::var("R2LAB_URL")
                    .ok()
                    .filter(|value| !value.trim().is_empty())
                    .unwrap_or_else(|| format!("http://127.0.0.1:{port}/"));
                if let Ok(url) = target.parse() {
                    if window.url().ok().as_ref() != Some(&url) {
                        let _ = window.navigate(url);
                    }
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Focused(false) => {
                if window.label() == "tray-popover"
                    && !POPOVER_PINNED.load(Ordering::Relaxed)
                    && !POPOVER_BLUR_SUSPENDED.load(Ordering::Relaxed)
                    && window.is_visible().unwrap_or(false)
                {
                    if let Ok(mut guard) = POPOVER_BLUR_HIDDEN_AT.lock() {
                        *guard = Some(Instant::now());
                    }
                    let _ = window.hide();
                }
            }
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                if window.label() == "main" {
                    window_state::save_throttled(window);
                }
            }
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if window.label() == "main" {
                    window_state::save(window);
                }
                // Keep running in the macOS tray/Dock so background uploads
                // survive closing the window; Cmd+Q or Tray -> Quit exits cleanly.
                if !QUITTING.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            tauri::WindowEvent::Destroyed => {
                if window.label() == "main" {
                    window_state::save(window);
                }
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("failed to build the desktop shell");

    app.run(|app_handle, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            let paths: Vec<std::path::PathBuf> = urls
                .iter()
                .filter_map(|u| u.to_file_path().ok())
                .filter(|p| p.is_file())
                .collect();
            if !paths.is_empty() {
                trigger_desktop_paths_upload(app_handle.clone(), paths);
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows {
                reveal_main_window(app_handle);
            }
        }
        RunEvent::ExitRequested { .. } => {
            QUITTING.store(true, Ordering::SeqCst);
        }
        _ => {}
    });
}

#[cfg(test)]
mod theme_tests {
    use super::*;

    #[test]
    fn theme_mode_codes_round_trip_and_reject_unknown_modes() {
        for mode in ["light", "dark", "system"] {
            assert_eq!(theme_mode_name(theme_mode_code(mode).unwrap()), mode);
        }
        assert_eq!(theme_mode_code("blue"), None);
        assert_eq!(theme_mode_name(-1), "system");
    }

    #[test]
    fn theme_sync_script_carries_full_mode_and_resolved_theme() {
        let script = theme_sync_script("system", "dark");
        assert!(script.contains("mode: \"system\""), "{script}");
        assert!(script.contains("theme: \"dark\""), "{script}");
        assert!(script.contains("linkr2:theme"), "{script}");
        let explicit = theme_sync_script("light", "light");
        assert!(explicit.contains("mode: \"light\""), "{explicit}");
    }
}
