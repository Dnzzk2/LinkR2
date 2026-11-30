pub mod activity;
pub mod api;
pub mod archive;
pub mod cloudflare;
pub mod env_file;
pub mod ledger;
pub mod metrics;
pub mod overview;
pub mod s3;
pub mod session;
pub mod sigv4;
pub mod thumbnails;
pub mod usage;
pub mod vault;
pub mod window_state;

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent};

static QUITTING: AtomicBool = AtomicBool::new(false);

fn reveal_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "显示 LinkR2", true, None::<&str>)?;
    let lock = MenuItem::with_id(app, "lock", "锁定保险库", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "退出 LinkR2", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &lock, &sep, &quit])?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("LinkR2")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => reveal_main_window(app),
            "lock" => {
                vault::lock();
                usage::clear_cache();
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.eval("window.location.reload()");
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
                ..
            } = event
            {
                reveal_main_window(tray.app_handle());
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

    let app = tauri::Builder::default()
        .setup(move |app| {
            let _ = setup_tray(app.handle());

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
                    let _ = window.navigate(url);
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                window_state::save_throttled(window)
            }
            tauri::WindowEvent::CloseRequested { api, .. } => {
                window_state::save(window);
                // Keep running in the macOS tray/Dock so background uploads
                // survive closing the window; Cmd+Q or Tray -> Quit exits cleanly.
                if !QUITTING.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            tauri::WindowEvent::Destroyed => window_state::save(window),
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("failed to build the desktop shell");

    app.run(|app_handle, event| match event {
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
