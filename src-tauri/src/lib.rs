pub mod activity;
pub mod api;
pub mod archive;
pub mod cloudflare;
pub mod desktop_native;
pub mod env_file;
pub mod ledger;
pub mod metrics;
pub mod overview;
pub mod quick_upload;
pub mod s3;
pub mod session;
pub mod sigv4;
pub mod thumbnails;
pub mod usage;
pub mod vault;
pub mod window_state;

use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::Arc;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

static QUITTING: AtomicBool = AtomicBool::new(false);
static API_PORT_ACTIVE: AtomicU16 = AtomicU16::new(api::API_PORT);

fn reveal_main_window(app: &AppHandle) {
    desktop_native::activate_app();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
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

fn position_popover_under_tray(app: &AppHandle, pop: &tauri::WebviewWindow, rect: tauri::Rect) {
    let scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(2.0);
    let rpos = rect.position.to_physical::<f64>(scale);
    let rsize = rect.size.to_physical::<f64>(scale);
    let pop_w = 310.0 * scale;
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
    if let Some(pop) = app.get_webview_window("tray-popover") {
        if pop.is_visible().unwrap_or(false) {
            let _ = pop.hide();
            return;
        }
        position_popover_under_tray(app, &pop, rect);
        let _ = pop.show();
        let _ = pop.set_focus();
        return;
    }

    let Ok(url) = popover_url().parse() else {
        reveal_main_window(app);
        return;
    };

    if let Ok(pop) = WebviewWindowBuilder::new(app, "tray-popover", WebviewUrl::External(url))
        .title("LinkR2 Quick Upload")
        .inner_size(310.0, 390.0)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .disable_drag_drop_handler()
        .visible(false)
        .build()
    {
        position_popover_under_tray(app, &pop, rect);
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
                    if desktop_native::write_clipboard_text(&last.formatted_link).is_ok() {
                        desktop_native::notify("LinkR2", &format!("已复制链接：{}", last.key));
                    }
                } else {
                    desktop_native::notify("LinkR2", "暂无最近快捷上传记录。");
                }
            }
            "quick_upload_prefs" => open_quick_upload_prefs(app),
            "lock" => {
                vault::lock();
                usage::clear_cache();
                quick_upload::clear_history();
                for label in ["main", "tray-popover"] {
                    if let Some(window) = app.get_webview_window(label) {
                        let _ = window.eval("window.location.reload()");
                    }
                }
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
            let action_app = app.handle().clone();
            api::set_window_action_handler(Arc::new(move |action| match action {
                "show_main" => {
                    hide_popover_window(&action_app);
                    reveal_main_window(&action_app);
                }
                "hide_popover" => hide_popover_window(&action_app),
                "open_quick_upload_prefs" => open_quick_upload_prefs(&action_app),
                _ => {}
            }));
            let notify_app = app.handle().clone();
            api::set_upload_notify_handler(Arc::new(move |result| {
                emit_quick_upload_done(&notify_app, result);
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
