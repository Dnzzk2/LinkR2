//! Remember the window's size and position between launches.

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

static LAST_SAVE: Mutex<Option<Instant>> = Mutex::new(None);

use serde::{Deserialize, Serialize};
use tauri::{Monitor, PhysicalPosition, PhysicalSize, WebviewWindow, Window};

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
struct WindowState {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

/// Both window handles (the builder event gives `Window`, setup gives
/// `WebviewWindow`) expose the same geometry calls.
trait WindowLike {
    fn geometry(&self) -> (Option<PhysicalPosition<i32>>, Option<PhysicalSize<u32>>);
    fn monitor(&self) -> Option<Monitor>;
    fn move_to(&self, x: i32, y: i32);
    fn resize_to(&self, width: u32, height: u32);
}

impl WindowLike for Window {
    fn geometry(&self) -> (Option<PhysicalPosition<i32>>, Option<PhysicalSize<u32>>) {
        (self.outer_position().ok(), self.inner_size().ok())
    }
    fn monitor(&self) -> Option<Monitor> {
        self.current_monitor().ok().flatten()
    }
    fn move_to(&self, x: i32, y: i32) {
        let _ = self.set_position(PhysicalPosition::new(x, y));
    }
    fn resize_to(&self, width: u32, height: u32) {
        let _ = self.set_size(PhysicalSize::new(width, height));
    }
}

impl WindowLike for WebviewWindow {
    fn geometry(&self) -> (Option<PhysicalPosition<i32>>, Option<PhysicalSize<u32>>) {
        (self.outer_position().ok(), self.inner_size().ok())
    }
    fn monitor(&self) -> Option<Monitor> {
        self.current_monitor().ok().flatten()
    }
    fn move_to(&self, x: i32, y: i32) {
        let _ = self.set_position(PhysicalPosition::new(x, y));
    }
    fn resize_to(&self, width: u32, height: u32) {
        let _ = self.set_size(PhysicalSize::new(width, height));
    }
}

fn path() -> PathBuf {
    crate::vault::vault_path()
        .parent()
        .map(|parent| parent.join("window-state.json"))
        .unwrap_or_else(|| PathBuf::from("window-state.json"))
}

fn load() -> Option<WindowState> {
    let raw = fs::read_to_string(path()).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn save(window: &Window) {
    let (Some(position), Some(size)) = window.geometry() else {
        return;
    };
    let state = WindowState {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    };
    if let Some(parent) = path().parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(&state) {
        let _ = fs::write(path(), json);
    }
}

/// Live resize/move fires on every frame; keep the disk writes to ~3/s.
pub fn save_throttled(window: &Window) {
    if let Ok(mut last) = LAST_SAVE.lock() {
        if last.is_some_and(|stamp| stamp.elapsed() < Duration::from_millis(300)) {
            return;
        }
        *last = Some(Instant::now());
    }
    save(window);
}

pub fn restore(window: &WebviewWindow) {
    let Some(state) = load() else {
        return;
    };

    // Clamp to the current monitor so a display change cannot strand the window.
    if let Some(monitor) = window.monitor() {
        let origin = monitor.position();
        let size = monitor.size();
        let max_x = origin.x + size.width as i32 - 240;
        let max_y = origin.y + size.height as i32 - 160;
        let x = state.x.clamp(origin.x, max_x.max(origin.x));
        let y = state.y.clamp(origin.y, max_y.max(origin.y));
        window.move_to(x, y);
    } else {
        window.move_to(state.x, state.y);
    }

    window.resize_to(state.width.max(960), state.height.max(640));
}
