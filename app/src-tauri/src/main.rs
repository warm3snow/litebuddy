#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
#[cfg(target_os = "macos")]
use std::ffi::{c_void, CString};
use std::io::{BufRead, BufReader, Read};
#[cfg(target_os = "macos")]
use std::os::raw::c_char;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> u8;
    fn AXIsProcessTrustedWithOptions(options: *const c_void) -> u8;
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

#[cfg(target_os = "macos")]
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFStringCreateWithCString(alloc: *const c_void, c_str: *const c_char, encoding: u32) -> *const c_void;
    fn CFDictionaryCreate(
        allocator: *const c_void,
        keys: *const *const c_void,
        values: *const *const c_void,
        num_values: isize,
        key_callbacks: *const c_void,
        value_callbacks: *const c_void,
    ) -> *const c_void;
    fn CFRelease(cf: *const c_void);
    static kCFBooleanTrue: *const c_void;
    // Real callback structs live in CoreFoundation; only their addresses are needed.
    static kCFTypeDictionaryKeyCallBacks: u8;
    static kCFTypeDictionaryValueCallBacks: u8;
}

#[cfg(target_os = "macos")]
const CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

/// Check TCC permissions directly in the main app process (matches the authorized LiteBuddy.app, not a sidecar helper)
#[cfg(target_os = "macos")]
fn check_system_permissions_json() -> serde_json::Value {
    let accessibility = unsafe { AXIsProcessTrusted() != 0 };
    let screen_recording = unsafe { CGPreflightScreenCaptureAccess() };
    serde_json::json!({ "accessibility": accessibility, "screenRecording": screen_recording })
}

#[cfg(not(target_os = "macos"))]
fn check_system_permissions_json() -> serde_json::Value {
    serde_json::json!({ "accessibility": true, "screenRecording": true })
}

/// Trigger the Accessibility permission prompt so LiteBuddy appears in System Settings
#[cfg(target_os = "macos")]
fn prompt_accessibility() -> bool {
    unsafe {
        let key_str = match CString::new("AXTrustedCheckOptionPrompt") {
            Ok(s) => s,
            Err(_) => return AXIsProcessTrusted() != 0,
        };
        let key = CFStringCreateWithCString(std::ptr::null(), key_str.as_ptr(), CF_STRING_ENCODING_UTF8);
        if key.is_null() {
            return AXIsProcessTrusted() != 0;
        }
        let keys = [key];
        let values = [kCFBooleanTrue];
        // CoreFoundation's AX API crashes if the dictionary has NULL key/value callbacks
        let dict = CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            1,
            std::ptr::addr_of!(kCFTypeDictionaryKeyCallBacks) as *const c_void,
            std::ptr::addr_of!(kCFTypeDictionaryValueCallBacks) as *const c_void,
        );
        let trusted = if dict.is_null() {
            AXIsProcessTrusted() != 0
        } else {
            let result = AXIsProcessTrustedWithOptions(dict) != 0;
            CFRelease(dict);
            result
        };
        CFRelease(key);
        trusted
    }
}

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, RunEvent, State, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;

const DEFAULT_HOTKEY: &str = "Alt+Shift+Space";
const FALLBACK_HOTKEYS: [&str; 2] = ["Alt+Space", "Ctrl+Alt+Space"];
const DEFAULT_SCREENSHOT_HOTKEY: &str = "Alt+Shift+S";
const FALLBACK_SCREENSHOT_HOTKEYS: [&str; 2] = ["Ctrl+Alt+S", "Ctrl+Alt+Shift+S"];
const DEFAULT_FILE_HOTKEY: &str = "Alt+Shift+F";
const FALLBACK_FILE_HOTKEYS: [&str; 2] = ["Ctrl+Alt+F", "Ctrl+Alt+Shift+F"];
const DEFAULT_NEW_CHAT_HOTKEY: &str = "Alt+Shift+N";
const FALLBACK_NEW_CHAT_HOTKEYS: [&str; 2] = ["Ctrl+Alt+N", "Ctrl+Alt+Shift+N"];
const DEFAULT_SESSIONS_HOTKEY: &str = "Alt+Shift+L";
const FALLBACK_SESSIONS_HOTKEYS: [&str; 2] = ["Ctrl+Alt+L", "Ctrl+Alt+Shift+L"];
const DEFAULT_ARTIFACTS_HOTKEY: &str = "Alt+Shift+A";
const FALLBACK_ARTIFACTS_HOTKEYS: [&str; 2] = ["Ctrl+Alt+A", "Ctrl+Alt+Shift+A"];

#[derive(Default)]
struct DaemonInfo(Mutex<Option<String>>);

#[derive(Default)]
struct DaemonChild(Mutex<Option<Child>>);

static DAEMON_STOPPING: AtomicBool = AtomicBool::new(false);

#[derive(Default)]
struct HotkeyState(Mutex<HashMap<String, (String, Shortcut)>>);

fn hotkey_action_label(action: &str) -> &str {
    match action {
        "screenshot" => "Capture screen",
        "file" => "Add file",
        "newChat" => "New chat",
        "sessions" => "Session list",
        "artifacts" => "Session artifacts",
        _ => "Toggle panel",
    }
}

struct WindowMode(Mutex<String>);

impl Default for WindowMode {
    fn default() -> Self {
        Self(Mutex::new("panel".to_string()))
    }
}

#[derive(Default)]
struct MaximizedState(Mutex<bool>);

fn is_maximized_state(app: &AppHandle) -> bool {
    app.state::<MaximizedState>().0.lock().map(|g| *g).unwrap_or(false)
}

fn set_maximized_state(app: &AppHandle, maximized: bool) {
    if let Ok(mut guard) = app.state::<MaximizedState>().0.lock() {
        *guard = maximized;
    }
}

/// macOS: simple fullscreen covers the whole screen (menu bar/dock auto-hidden) without a new space
fn set_window_fullscreen(win: &tauri::WebviewWindow, fullscreen: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        win.set_simple_fullscreen(fullscreen).map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        if fullscreen {
            win.maximize().map_err(|e| e.to_string())
        } else {
            win.unmaximize().map_err(|e| e.to_string())
        }
    }
}

fn random_token() -> String {
    let mut buf = [0u8; 24];
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        let _ = f.read_exact(&mut buf);
    } else {
        let ts = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let bytes = ts.to_be_bytes();
        buf[..bytes.len()].copy_from_slice(&bytes);
    }
    buf.iter().map(|b| format!("{:02x}", b)).collect()
}

fn apply_window_mode(app: &AppHandle, mode: &str) -> Result<(), String> {
    let win = app.get_webview_window("main").ok_or_else(|| "Window not found".to_string())?;
    let normalized = match mode {
        "launcher" | "expanded" => mode,
        _ => "panel",
    };
    let (w, h, resizable) = match normalized {
        "launcher" => (720.0, 76.0, false),
        "expanded" => (1040.0, 720.0, true),
        _ => (680.0, 760.0, true),
    };
    if let Ok(mut guard) = app.state::<WindowMode>().0.lock() {
        *guard = normalized.to_string();
    }
    if is_maximized_state(app) {
        if normalized != "launcher" {
            // Keep the fullscreen window; only the CSS layout changes between panel/expanded.
            return Ok(());
        }
        set_window_fullscreen(&win, false)?;
        set_maximized_state(app, false);
        let _ = app.emit("window-maximized", false);
    }
    let _ = win.set_resizable(resizable);
    win.set_size(LogicalSize::new(w, h)).map_err(|e| e.to_string())?;
    if normalized == "launcher" {
        // Center near the top of the screen (Spotlight-style single input)
        let monitor = win
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| win.primary_monitor().ok().flatten());
        if let Some(mon) = monitor {
            let scale = mon.scale_factor();
            let phys_w = (w * scale).round() as i32;
            let x = mon.position().x + ((mon.size().width as i32 - phys_w) / 2).max(0);
            let y = mon.position().y + (140.0 * scale).round() as i32;
            let _ = win.set_position(PhysicalPosition::new(x, y));
        }
    } else {
        let _ = win.center();
    }
    Ok(())
}

fn toggle_launcher(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            let _ = apply_window_mode(app, "launcher");
            let _ = win.show();
            let _ = win.set_focus();
            let _ = app.emit("window-mode", "launcher");
        }
    }
}

fn toggle_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            show_window(app);
        }
    }
}

fn show_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = apply_window_mode(app, "panel");
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit("window-mode", "panel");
    }
}

/// Show/hide the session list (expanded window sidebar); opens expanded directly if the window is hidden
fn toggle_sessions_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        let current = app
            .state::<WindowMode>()
            .0
            .lock()
            .ok()
            .map(|g| g.clone())
            .unwrap_or_else(|| "panel".to_string());
        if visible && current == "expanded" {
            let _ = apply_window_mode(app, "panel");
            let _ = app.emit("window-mode", "panel");
        } else {
            let _ = apply_window_mode(app, "expanded");
            let _ = win.show();
            let _ = win.set_focus();
            let _ = app.emit("window-mode", "expanded");
        }
    }
}

fn read_config_hotkey(key: &str) -> Option<String> {
    let home = std::env::var("HOME").ok()?;
    let path = PathBuf::from(home).join(".litebuddy").join("config.json");
    let text = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let s = value.get(key)?.as_str()?.trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn hotkeys_json(app: &AppHandle) -> serde_json::Value {
    let mut obj = serde_json::Map::new();
    if let Ok(map) = app.state::<HotkeyState>().0.lock() {
        for (action, (accel, _)) in map.iter() {
            obj.insert(action.clone(), serde_json::Value::String(accel.clone()));
        }
    }
    serde_json::Value::Object(obj)
}

fn apply_hotkey(app: &AppHandle, action: &str, shortcut_str: &str) -> Result<(), String> {
    let next = Shortcut::from_str(shortcut_str).map_err(|e| format!("Cannot parse shortcut {shortcut_str}: {e}"))?;
    let gs = app.global_shortcut();
    let prev = app
        .state::<HotkeyState>()
        .0
        .lock()
        .ok()
        .and_then(|g| g.get(action).cloned());
    if prev.as_ref().map(|(s, _)| s.as_str()) == Some(shortcut_str) {
        return Ok(());
    }
    if let Ok(map) = app.state::<HotkeyState>().0.lock() {
        if let Some((other, _)) = map.iter().find(|(a, (_, sc))| a.as_str() != action && *sc == next) {
            return Err(format!("Shortcut {shortcut_str} is already used by {}", hotkey_action_label(other)));
        }
    }
    if let Some((_, prev_sc)) = prev.clone() {
        let _ = gs.unregister(prev_sc);
    }
    match gs.register(next) {
        Ok(_) => {
            if let Ok(mut guard) = app.state::<HotkeyState>().0.lock() {
                guard.insert(action.to_string(), (shortcut_str.to_string(), next));
            }
            Ok(())
        }
        Err(err) => {
            // Registration failed: restore the old shortcut so it stays usable
            if let Some((_, prev_sc)) = prev {
                let _ = gs.register(prev_sc);
            }
            Err(format!("Shortcut {shortcut_str} is in use or unavailable: {err:?}"))
        }
    }
}

fn init_hotkeys(app: &AppHandle) -> Result<(), String> {
    let specs: [(&str, Option<String>, &str, &[&str]); 6] = [
        ("toggle", read_config_hotkey("hotkey"), DEFAULT_HOTKEY, &FALLBACK_HOTKEYS),
        (
            "screenshot",
            read_config_hotkey("screenshotHotkey"),
            DEFAULT_SCREENSHOT_HOTKEY,
            &FALLBACK_SCREENSHOT_HOTKEYS,
        ),
        ("file", read_config_hotkey("fileHotkey"), DEFAULT_FILE_HOTKEY, &FALLBACK_FILE_HOTKEYS),
        (
            "newChat",
            read_config_hotkey("newChatHotkey"),
            DEFAULT_NEW_CHAT_HOTKEY,
            &FALLBACK_NEW_CHAT_HOTKEYS,
        ),
        (
            "sessions",
            read_config_hotkey("sessionsHotkey"),
            DEFAULT_SESSIONS_HOTKEY,
            &FALLBACK_SESSIONS_HOTKEYS,
        ),
        (
            "artifacts",
            read_config_hotkey("artifactsHotkey"),
            DEFAULT_ARTIFACTS_HOTKEY,
            &FALLBACK_ARTIFACTS_HOTKEYS,
        ),
    ];
    let mut failed: Vec<String> = Vec::new();
    for (action, configured, default, fallbacks) in specs {
        let mut candidates: Vec<String> = Vec::new();
        if let Some(c) = configured {
            candidates.push(c);
        }
        candidates.push(default.to_string());
        for fb in fallbacks {
            candidates.push(fb.to_string());
        }
        let mut ok = false;
        for candidate in candidates {
            if apply_hotkey(app, action, &candidate).is_ok() {
                ok = true;
                break;
            }
        }
        if !ok {
            failed.push(hotkey_action_label(action).to_string());
        }
    }
    if failed.is_empty() {
        Ok(())
    } else {
        Err(format!("Some global shortcuts are unavailable: {}", failed.join(", ")))
    }
}

fn reset_hotkeys_internal(app: &AppHandle) -> Result<serde_json::Value, String> {
    {
        let gs = app.global_shortcut();
        if let Ok(mut map) = app.state::<HotkeyState>().0.lock() {
            for (_, (_, sc)) in map.drain() {
                let _ = gs.unregister(sc);
            }
        }
    }
    let specs: [(&str, &str, &[&str]); 6] = [
        ("toggle", DEFAULT_HOTKEY, &FALLBACK_HOTKEYS),
        ("screenshot", DEFAULT_SCREENSHOT_HOTKEY, &FALLBACK_SCREENSHOT_HOTKEYS),
        ("file", DEFAULT_FILE_HOTKEY, &FALLBACK_FILE_HOTKEYS),
        ("newChat", DEFAULT_NEW_CHAT_HOTKEY, &FALLBACK_NEW_CHAT_HOTKEYS),
        ("sessions", DEFAULT_SESSIONS_HOTKEY, &FALLBACK_SESSIONS_HOTKEYS),
        ("artifacts", DEFAULT_ARTIFACTS_HOTKEY, &FALLBACK_ARTIFACTS_HOTKEYS),
    ];
    for (action, default, fallbacks) in specs {
        let mut candidates: Vec<String> = Vec::new();
        candidates.push(default.to_string());
        for fb in fallbacks {
            candidates.push(fb.to_string());
        }
        let mut ok = false;
        for candidate in candidates {
            if apply_hotkey(app, action, &candidate).is_ok() {
                ok = true;
                break;
            }
        }
        if !ok {
            return Err(format!("Unable to register default shortcut for {}", hotkey_action_label(action)));
        }
    }
    Ok(hotkeys_json(app))
}

fn spawn_daemon(app: &AppHandle, token: &str) -> Result<Child, String> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|x| x.to_path_buf()));
    let resource_dir = app.path().resource_dir().ok();
    let daemon_name = if cfg!(windows) { "litebuddy-daemon.exe" } else { "litebuddy-daemon" };
    // In packaged builds the single daemon binary lives in Contents/Resources/bin (so stale Bun
    // signatures do not break app signing) and also serves MCP via `--mcp`.
    let daemon_bin = resource_dir
        .as_ref()
        .map(|d| d.join("bin").join(daemon_name))
        .filter(|p| p.exists());

    let mut cmd = if let Some(bin) = daemon_bin.clone() {
        Command::new(bin)
    } else {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut c = Command::new("bun");
        c.arg("run").arg("daemon/src/main.ts").current_dir(repo);
        c
    };

    if let Some(bin) = daemon_bin {
        cmd.env("LITEBUDDY_MCP_BIN", bin);
    }
    if let Some(dir) = exe_dir.as_ref() {
        let helper = dir.join("litebuddy-helper");
        if helper.exists() {
            cmd.env("LITEBUDDY_HELPER", helper);
        }
    }

    cmd.env("LITEBUDDY_TOKEN", token)
        .env("LITEBUDDY_PORT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start daemon: {e}"))?;

    if let Some(stdout) = child.stdout.take() {
        let app_handle = app.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if let Some(rest) = line.strip_prefix("LITEBUDDY_WS=") {
                    let url = rest.trim().to_string();
                    if let Ok(mut guard) = app_handle.state::<DaemonInfo>().0.lock() {
                        *guard = Some(url.clone());
                    }
                    let _ = app_handle.emit("daemon-ready", url);
                }
            }
        });
    }

    Ok(child)
}

/// Start the daemon and keep it alive: if it crashes, restart with backoff using the same token.
fn start_daemon_supervisor(app: AppHandle, token: String) {
    DAEMON_STOPPING.store(false, Ordering::SeqCst);
    match spawn_daemon(&app, &token) {
        Ok(child) => {
            if let Ok(mut guard) = app.state::<DaemonChild>().0.lock() {
                *guard = Some(child);
            }
        }
        Err(err) => eprintln!("{err}"),
    }
    std::thread::spawn(move || {
        let mut backoff = Duration::from_millis(500);
        let mut started_at = Instant::now();
        loop {
            std::thread::sleep(Duration::from_millis(500));
            if DAEMON_STOPPING.load(Ordering::SeqCst) {
                return;
            }
            let exited = {
                let state = app.state::<DaemonChild>();
                let mut guard = match state.0.lock() {
                    Ok(g) => g,
                    Err(_) => return,
                };
                match guard.as_mut() {
                    None => true,
                    Some(child) => match child.try_wait() {
                        Ok(Some(status)) => {
                            eprintln!("[litebuddy] daemon exited: {status}");
                            *guard = None;
                            true
                        }
                        Ok(None) => false,
                        Err(err) => {
                            eprintln!("[litebuddy] daemon wait failed: {err}");
                            *guard = None;
                            true
                        }
                    },
                }
            };
            if !exited {
                continue;
            }
            if DAEMON_STOPPING.load(Ordering::SeqCst) {
                return;
            }
            // Reset backoff after a healthy run; otherwise back off to avoid crash loops.
            if started_at.elapsed() > Duration::from_secs(10) {
                backoff = Duration::from_millis(500);
            } else {
                backoff = (backoff * 2).min(Duration::from_secs(10));
            }
            std::thread::sleep(backoff);
            if DAEMON_STOPPING.load(Ordering::SeqCst) {
                return;
            }
            match spawn_daemon(&app, &token) {
                Ok(child) => {
                    if let Ok(mut guard) = app.state::<DaemonChild>().0.lock() {
                        *guard = Some(child);
                    }
                    started_at = Instant::now();
                }
                Err(err) => eprintln!("[litebuddy] daemon restart failed: {err}"),
            }
        }
    });
}

#[tauri::command]
fn daemon_info(state: State<'_, DaemonInfo>) -> Option<String> {
    state.0.lock().ok().and_then(|g| g.clone())
}

#[tauri::command]
fn get_hotkeys(app: AppHandle) -> serde_json::Value {
    hotkeys_json(&app)
}

#[tauri::command]
async fn set_hotkey(app: AppHandle, action: String, shortcut: String) -> Result<String, String> {
    let s = shortcut.trim().to_string();
    if s.is_empty() {
        return Err("Shortcut cannot be empty".to_string());
    }
    let action = match action.as_str() {
        "screenshot" => "screenshot",
        "file" => "file",
        "newChat" => "newChat",
        "sessions" => "sessions",
        _ => "toggle",
    };
    // Async command runs on a worker thread: shortcut register/unregister dispatches to main thread to avoid blocking
    apply_hotkey(&app, action, &s)?;
    Ok(s)
}

#[tauri::command]
async fn reset_hotkeys(app: AppHandle) -> Result<serde_json::Value, String> {
    reset_hotkeys_internal(&app)
}

#[tauri::command]
fn set_window_mode(app: AppHandle, mode: String) -> Result<String, String> {
    apply_window_mode(&app, &mode)?;
    Ok(mode)
}

#[tauri::command]
fn hide_window(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn minimize_window(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        win.minimize().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn toggle_maximize_window(app: AppHandle) -> Result<bool, String> {
    let win = app.get_webview_window("main").ok_or_else(|| "Window not found".to_string())?;
    let next = !is_maximized_state(&app);
    set_window_fullscreen(&win, next)?;
    set_maximized_state(&app, next);
    Ok(next)
}

#[tauri::command]
fn capture_screen(app: AppHandle, mode: String) -> Result<String, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, mode);
        return Err("Screen capture is currently available on macOS only".to_string());
    }
    #[cfg(target_os = "macos")]
    {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.hide();
    }
    std::thread::sleep(Duration::from_millis(220));

    let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
    let dir = PathBuf::from(home).join(".litebuddy").join("tmp");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ts = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let path = dir.join(format!("shot-{ts}.png"));

    let mut cmd = Command::new("/usr/sbin/screencapture");
    cmd.arg("-x");
    if mode != "full" {
        cmd.arg("-i");
    }
    cmd.arg(&path);
    let status = cmd.status().map_err(|e| e.to_string());

    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.set_focus();
    }

    let status = status?;
    if !status.success() || !path.exists() {
        return Err("Screenshot cancelled".to_string());
    }
    Ok(path.to_string_lossy().to_string())
    }
}

#[tauri::command]
async fn pick_files(app: AppHandle) -> Result<Vec<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel::<Vec<String>>();
    app.dialog().file().pick_files(move |paths| {
        let list = paths
            .unwrap_or_default()
            .into_iter()
            .filter_map(|p| p.into_path().ok())
            .map(|p| p.to_string_lossy().to_string())
            .collect();
        let _ = tx.send(list);
    });
    rx.await.map_err(|e| e.to_string())
}

fn resolve_artifact_path(path: &str) -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .ok_or_else(|| "Unable to determine home directory".to_string())?;
    let data = PathBuf::from(&home).join(".litebuddy");
    let data_real = std::fs::canonicalize(&data).map_err(|e| format!("Data directory unavailable: {e}"))?;
    let raw = PathBuf::from(path);
    let candidate = if raw.is_absolute() { raw } else { data.join(raw) };
    let real = std::fs::canonicalize(&candidate).map_err(|e| format!("Artifact file not found: {e}"))?;
    if !real.starts_with(&data_real) {
        return Err("Only artifacts inside the litebuddy data directory can be opened".to_string());
    }
    if !real.is_file() {
        return Err("Artifact is not a file".to_string());
    }
    Ok(real)
}

fn open_in_shell(target: &std::ffi::OsStr) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let status = Command::new("/usr/bin/open")
        .arg(target)
        .status()
        .map_err(|e| format!("Failed to open: {e}"))?;
    #[cfg(target_os = "windows")]
    let status = Command::new("cmd")
        .args(["/C", "start", ""])
        .arg(target)
        .status()
        .map_err(|e| format!("Failed to open: {e}"))?;
    #[cfg(target_os = "linux")]
    let status = Command::new("xdg-open")
        .arg(target)
        .status()
        .map_err(|e| format!("Failed to open: {e}"))?;
    if !status.success() {
        return Err("The system could not open it".to_string());
    }
    Ok(())
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("Unsupported external URL".to_string());
    }
    open_in_shell(std::ffi::OsStr::new(&url))
}

#[tauri::command]
fn open_artifact(path: String) -> Result<(), String> {
    let file = resolve_artifact_path(&path)?;
    open_in_shell(file.as_os_str())
}

#[tauri::command]
fn run_in_terminal(command: String) -> Result<(), String> {
    let command = command.trim();
    if command.is_empty() || command.contains('\n') || command.contains('\r') || command.contains('\0') {
        return Err("Invalid sign-in command".to_string());
    }
    if cfg!(target_os = "macos") {
        let escaped = command.replace('\\', "\\\\").replace('"', "\\\"");
        let script = format!("tell application \"Terminal\" to do script \"{}\"", escaped);
        return Command::new("osascript")
            .args(["-e", &script, "-e", "tell application \"Terminal\" to activate"])
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Unable to open Terminal: {e}"));
    }
    if cfg!(target_os = "windows") {
        return Command::new("cmd")
            .args(["/C", "start", "", "cmd", "/K", command])
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Unable to open terminal: {e}"));
    }
    let shell_line = format!("{}; echo; echo 'Press Enter to close...'; read _", command);
    for terminal in ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"] {
        let args: Vec<&str> = if terminal == "gnome-terminal" {
            vec!["--", "sh", "-c", &shell_line]
        } else {
            vec!["-e", "sh", "-c", &shell_line]
        };
        if Command::new(terminal).args(args).spawn().is_ok() {
            return Ok(());
        }
    }
    Err("Unable to find a terminal emulator".to_string())
}

#[tauri::command]
async fn download_artifact(app: AppHandle, path: String, name: Option<String>) -> Result<String, String> {
    let src = resolve_artifact_path(&path)?;
    let default_name = name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            src.file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("artifact")
                .to_string()
        });
    let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
    app.dialog()
        .file()
        .set_file_name(&default_name)
        .save_file(move |dest| {
            let out = dest
                .and_then(|p| p.into_path().ok())
                .map(|p| p.to_string_lossy().to_string());
            let _ = tx.send(out);
        });
    let dest = rx
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Cancelled".to_string())?;
    let dest_path = PathBuf::from(&dest);
    if let Some(parent) = dest_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::copy(&src, &dest_path).map_err(|e| format!("Failed to save: {e}"))?;
    Ok(dest)
}

fn stop_daemon(app: &AppHandle) {
    DAEMON_STOPPING.store(true, Ordering::SeqCst);
    if let Ok(mut guard) = app.state::<DaemonChild>().0.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn litebuddy_data_dir() -> Result<PathBuf, String> {
    if let Ok(custom) = std::env::var("LITEBUDDY_HOME") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .ok_or_else(|| "Unable to determine home directory".to_string())?;
    Ok(home.join(".litebuddy"))
}

fn verify_update_asset(path: &str) -> Result<PathBuf, String> {
    let raw = PathBuf::from(path);
    if !raw.is_absolute() {
        return Err("Update package path must be absolute".to_string());
    }
    let updates_dir = litebuddy_data_dir()?.join("updates");
    let updates_real = std::fs::canonicalize(&updates_dir).map_err(|e| format!("Update directory unavailable: {e}"))?;
    let real = std::fs::canonicalize(&raw).map_err(|e| format!("Update package not found: {e}"))?;
    if !real.starts_with(&updates_real) {
        return Err("Update package must be inside the litebuddy updates directory".to_string());
    }
    if !real.is_file() {
        return Err("Update package is not a file".to_string());
    }
    let name = real.file_name().and_then(|s| s.to_str()).unwrap_or("");
    if !name.starts_with("litebuddy-") {
        return Err("Not a litebuddy update package".to_string());
    }
    Ok(real)
}

fn validate_update_version(version: &str) -> Result<(), String> {
    let trimmed = version.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+'))
    {
        return Err("Invalid update version".to_string());
    }
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn sh_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[cfg(target_os = "macos")]
fn macos_plist_value(plist: &Path, key: &str) -> Result<String, String> {
    let out = Command::new("/usr/bin/plutil")
        .args(["-extract", key, "raw", "-o", "-"])
        .arg(plist)
        .output()
        .map_err(|e| format!("Unable to read update metadata: {e}"))?;
    if !out.status.success() {
        return Err("Unable to read update metadata".to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[cfg(target_os = "macos")]
fn macos_install_update(asset: &Path, version: &str) -> Result<(), String> {
    let is_dmg = asset
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.eq_ignore_ascii_case("dmg"))
        .unwrap_or(false);
    if !is_dmg {
        return Err("Update package for macOS must be a .dmg".to_string());
    }
    let exe = std::env::current_exe().map_err(|e| format!("Unable to locate the running app: {e}"))?;
    let bundle = exe
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
        .ok_or_else(|| "Unable to locate the running app bundle".to_string())?;
    if bundle.extension().and_then(|s| s.to_str()) != Some("app") {
        return Err("Automatic updates require the packaged litebuddy.app.".to_string());
    }
    let bundle_str = bundle.to_string_lossy().to_string();
    if bundle_str.starts_with("/Volumes/") {
        return Err("LiteBuddy is running from a disk image. Move litebuddy.app to Applications, then try again.".to_string());
    }
    let parent = bundle
        .parent()
        .ok_or_else(|| "Unable to locate the Applications folder".to_string())?;
    let pid = std::process::id();
    let probe = parent.join(format!(".litebuddy-update-write-{pid}"));
    std::fs::write(&probe, b"").map_err(|e| {
        format!(
            "LiteBuddy cannot write to {}. Move it to Applications or a writable folder, then try again ({e}).",
            parent.display()
        )
    })?;
    let _ = std::fs::remove_file(&probe);
    let stage = parent.join(format!(".litebuddy-update-{pid}.app"));
    let backup = parent.join(format!(".litebuddy-old-{pid}.app"));
    let mount = std::env::temp_dir().join(format!("litebuddy-update-mount-{pid}"));
    let _ = std::fs::remove_dir_all(&stage);
    let _ = std::fs::remove_dir_all(&backup);
    let _ = std::fs::remove_dir_all(&mount);
    std::fs::create_dir_all(&mount).map_err(|e| format!("Unable to prepare update mount: {e}"))?;

    let attach = Command::new("/usr/bin/hdiutil")
        .args(["attach", "-nobrowse", "-noautoopen", "-readonly", "-mountpoint"])
        .arg(&mount)
        .arg(asset)
        .output();
    let prepared: Result<(), String> = match attach {
        Ok(out) if out.status.success() => (|| {
            let source = std::fs::read_dir(&mount)
                .map_err(|e| format!("Unable to read update image: {e}"))?
                .filter_map(|entry| entry.ok().map(|e| e.path()))
                .find(|p| {
                    p.extension()
                        .and_then(|s| s.to_str())
                        .map(|s| s.eq_ignore_ascii_case("app"))
                        .unwrap_or(false)
                })
                .ok_or_else(|| "Update image does not contain litebuddy.app".to_string())?;
            let ditto = Command::new("/usr/bin/ditto")
                .arg(&source)
                .arg(&stage)
                .output()
                .map_err(|e| format!("Unable to copy update: {e}"))?;
            if !ditto.status.success() {
                let detail = String::from_utf8_lossy(&ditto.stderr).trim().to_string();
                return Err(format!("Unable to copy update{}", if detail.is_empty() { String::new() } else { format!(": {detail}") }));
            }
            let verify = Command::new("/usr/bin/codesign")
                .args(["--verify", "--deep", "--strict"])
                .arg(&stage)
                .output()
                .map_err(|e| format!("Unable to verify update signature: {e}"))?;
            if !verify.status.success() {
                let detail = String::from_utf8_lossy(&verify.stderr).trim().to_string();
                return Err(format!("Downloaded app failed signature verification{}", if detail.is_empty() { String::new() } else { format!(": {detail}") }));
            }
            let plist = stage.join("Contents").join("Info.plist");
            if macos_plist_value(&plist, "CFBundleIdentifier")? != "com.litebuddy.app" {
                return Err("Update package is not LiteBuddy".to_string());
            }
            let app_version = macos_plist_value(&plist, "CFBundleShortVersionString")?;
            if app_version != version {
                return Err(format!("Update package version mismatch (expected {version}, got {app_version})"));
            }
            Ok(())
        })(),
        Ok(out) => Err(format!(
            "Unable to open update image: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )),
        Err(e) => Err(format!("Unable to open update image: {e}")),
    };

    let _ = Command::new("/usr/bin/hdiutil")
        .arg("detach")
        .arg(&mount)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = std::fs::remove_dir_all(&mount);
    if let Err(err) = prepared {
        let _ = std::fs::remove_dir_all(&stage);
        return Err(err);
    }

    let script = format!(
        "PID={pid}\nwhile kill -0 \"$PID\" 2>/dev/null; do sleep 0.2; done\nif [ -e {bundle} ]; then mv {bundle} {backup} || {{ /usr/bin/open {bundle}; exit 1; }}; fi\nif mv {stage} {bundle}; then\n  rm -rf {backup} {asset} {mount}\n  /usr/bin/open {bundle}\nelse\n  if [ -e {backup} ]; then mv {backup} {bundle}; fi\n  /usr/bin/open {bundle}\n  exit 1\nfi\n",
        bundle = sh_quote(&bundle_str),
        backup = sh_quote(&backup.to_string_lossy()),
        stage = sh_quote(&stage.to_string_lossy()),
        asset = sh_quote(&asset.to_string_lossy()),
        mount = sh_quote(&mount.to_string_lossy()),
    );
    Command::new("/bin/sh")
        .arg("-c")
        .arg(&script)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Unable to start update helper: {e}"))?;
    Ok(())
}

#[cfg(target_os = "linux")]
fn linux_install_update(asset: &Path, _version: &str) -> Result<(), String> {
    let ext = asset.extension().and_then(|s| s.to_str()).unwrap_or("");
    let pid = std::process::id();
    let appimage = std::env::var("APPIMAGE")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    if let Some(target) = appimage {
        if !ext.eq_ignore_ascii_case("AppImage") {
            return Err("Update package for the AppImage build must be an .AppImage".to_string());
        }
        let target_path = std::fs::canonicalize(&target)
            .map_err(|e| format!("Unable to locate the current AppImage: {e}"))?;
        let parent = target_path
            .parent()
            .ok_or_else(|| "Unable to locate the current AppImage folder".to_string())?;
        let staged = parent.join(format!(".litebuddy-update-{pid}.AppImage"));
        let _ = std::fs::remove_file(&staged);
        std::fs::copy(asset, &staged)
            .map_err(|e| format!("Unable to write the update next to the current AppImage: {e}"))?;
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| format!("Unable to make the update executable: {e}"))?;
        let target = target_path.to_string_lossy().to_string();
        let script = format!(
            "PID={pid}\nwhile kill -0 \"$PID\" 2>/dev/null; do sleep 0.2; done\nif mv -f {staged} {target}; then\n  chmod +x {target}\n  rm -f {asset}\n  {target} >/dev/null 2>&1 &\nelse\n  rm -f {staged}\n  exit 1\nfi\n",
            staged = sh_quote(&staged.to_string_lossy()),
            target = sh_quote(&target),
            asset = sh_quote(&asset.to_string_lossy()),
        );
        Command::new("/bin/sh")
            .arg("-c")
            .arg(&script)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Unable to start update helper: {e}"))?;
        return Ok(());
    }
    if !ext.eq_ignore_ascii_case("deb") {
        return Err("Unsupported Linux update package. Use the AppImage build for automatic updates.".to_string());
    }
    let exe = std::env::current_exe().map_err(|e| format!("Unable to locate the running app: {e}"))?;
    match Command::new("pkexec").arg("dpkg").arg("-i").arg(asset).output() {
        Ok(out) if out.status.success() => {}
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let detail = if stderr.is_empty() {
                String::from_utf8_lossy(&out.stdout).trim().to_string()
            } else {
                stderr
            };
            return Err(format!("System package install failed{}", if detail.is_empty() { String::new() } else { format!(": {detail}") }));
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err("Automatic .deb install needs pkexec (polkit). Use the AppImage build for one-click updates.".to_string())
        }
        Err(err) => return Err(format!("Unable to start system package install: {err}")),
    }
    let script = format!(
        "PID={pid}\nwhile kill -0 \"$PID\" 2>/dev/null; do sleep 0.2; done\nrm -f {asset}\n{exe} >/dev/null 2>&1 &\n",
        asset = sh_quote(&asset.to_string_lossy()),
        exe = sh_quote(&exe.to_string_lossy()),
    );
    Command::new("/bin/sh")
        .arg("-c")
        .arg(&script)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Unable to start update helper: {e}"))?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn ps_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

#[cfg(target_os = "windows")]
fn windows_install_update(asset: &Path, _version: &str) -> Result<(), String> {
    let ext = asset.extension().and_then(|s| s.to_str()).unwrap_or("");
    if !ext.eq_ignore_ascii_case("exe") {
        return Err("Update package for Windows must be an .exe installer".to_string());
    }
    let exe = std::env::current_exe().map_err(|e| format!("Unable to locate the running app: {e}"))?;
    let ps = format!(
        "Wait-Process -Id {pid} -ErrorAction SilentlyContinue; $p = Start-Process -FilePath {installer} -ArgumentList '/S' -Wait -PassThru; if ($p.ExitCode -eq 0) {{ Start-Process -FilePath {exe} }}",
        pid = std::process::id(),
        installer = ps_quote(&asset.to_string_lossy()),
        exe = ps_quote(&exe.to_string_lossy()),
    );
    use std::os::windows::process::CommandExt;
    Command::new("powershell")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-Command",
            &ps,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x0800_0000)
        .spawn()
        .map_err(|e| format!("Unable to start update helper: {e}"))?;
    Ok(())
}

#[tauri::command]
async fn install_update(app: AppHandle, path: String, version: String) -> Result<serde_json::Value, String> {
    let version = version.trim().to_string();
    validate_update_version(&version)?;
    let asset = verify_update_asset(&path)?;
    #[cfg(target_os = "macos")]
    macos_install_update(&asset, &version)?;
    #[cfg(target_os = "windows")]
    windows_install_update(&asset, &version)?;
    #[cfg(target_os = "linux")]
    linux_install_update(&asset, &version)?;
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = asset;
        return Err("Automatic updates are not supported on this platform".to_string());
    }

    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(600));
        stop_daemon(&handle);
        handle.exit(0);
    });
    Ok(serde_json::json!({ "restarting": true }))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct NotifyPayload {
    title: String,
    body: String,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    approval_id: Option<String>,
}

#[tauri::command]
fn notify_system(app: AppHandle, payload: NotifyPayload) -> Result<(), String> {
    let mut builder = app.notification().builder().title(payload.title);
    if !payload.body.is_empty() {
        builder = builder.body(payload.body);
    }
    if let Some(kind) = payload.kind.filter(|v| !v.is_empty()) {
        builder = builder.extra("kind", kind);
    }
    if let Some(session_id) = payload.session_id.filter(|v| !v.is_empty()) {
        builder = builder.extra("sessionId", session_id);
    }
    if let Some(approval_id) = payload.approval_id.filter(|v| !v.is_empty()) {
        builder = builder.extra("approvalId", approval_id);
    }
    builder.show().map_err(|e| e.to_string())
}

/// Bring the related session/approval card to front after a system notification click
fn focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let current = app
            .state::<WindowMode>()
            .0
            .lock()
            .ok()
            .map(|g| g.clone())
            .unwrap_or_else(|| "panel".to_string());
        let target = if current == "expanded" { "expanded" } else { "panel" };
        let _ = apply_window_mode(app, target);
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit("window-mode", target);
    }
}

#[tauri::command]
fn open_privacy_settings(kind: String) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = kind;
        return Err("System privacy settings are macOS-specific".to_string());
    }
    #[cfg(target_os = "macos")]
    {
    let anchor = match kind.as_str() {
        "accessibility" => {
            let _ = prompt_accessibility();
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        }
        "screenRecording" => {
            unsafe {
                let _ = CGRequestScreenCaptureAccess();
            }
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
        }
        "notifications" => "x-apple.systempreferences:com.apple.preference.notifications",
        _ => "x-apple.systempreferences:com.apple.preference.security",
    };
    open_in_shell(std::ffi::OsStr::new(anchor))
    }
}

#[tauri::command]
fn check_permissions() -> serde_json::Value {
    check_system_permissions_json()
}

fn main() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        let action = app
                            .state::<HotkeyState>()
                            .0
                            .lock()
                            .ok()
                            .and_then(|map| map.iter().find(|(_, (_, sc))| sc == shortcut).map(|(a, _)| a.clone()));
                        match action.as_deref() {
                            Some("screenshot") => {
                                let _ = app.emit("shortcut:screenshot", ());
                            }
                            Some("file") => {
                                show_window(app);
                                let _ = app.emit("shortcut:file", ());
                            }
                            Some("newChat") => {
                                show_window(app);
                                let _ = app.emit("shortcut:new-chat", ());
                            }
                            Some("sessions") => toggle_sessions_window(app),
                            Some("artifacts") => {
                                if let Some(win) = app.get_webview_window("main") {
                                    if !win.is_visible().unwrap_or(false) {
                                        show_window(app);
                                    } else {
                                        let _ = win.set_focus();
                                    }
                                }
                                let _ = app.emit("shortcut:artifacts", ());
                            }
                            Some("toggle") | None => toggle_launcher(app),
                            _ => {}
                        }
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![])))
        .manage(DaemonInfo::default())
        .manage(DaemonChild::default())
        .manage(HotkeyState::default())
        .manage(WindowMode::default())
        .manage(MaximizedState::default())
        .invoke_handler(tauri::generate_handler![
            daemon_info,
            capture_screen,
            pick_files,
            open_artifact,
            open_external,
            run_in_terminal,
            download_artifact,
            install_update,
            notify_system,
            open_privacy_settings,
            check_permissions,
            get_hotkeys,
            set_hotkey,
            reset_hotkeys,
            set_window_mode,
            hide_window,
            minimize_window,
            toggle_maximize_window
        ])
        .setup(|app| {
            // Notification click: show LiteBuddy and tell the frontend to navigate to the related session/approval card
            let notify_handle = app.handle().clone();
            let _ = app.notification().on_action(move |performed| {
                let (kind, session_id, approval_id) = match performed.notification() {
                    Some(n) => {
                        let extra = n.extra();
                        let get = |key: &str| {
                            extra
                                .get(key)
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string()
                        };
                        (get("kind"), get("sessionId"), get("approvalId"))
                    }
                    None => (String::new(), String::new(), String::new()),
                };
                let action_id = performed.action_id().to_string();
                let handle = notify_handle.clone();
                let main_handle = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    focus_main_window(&main_handle);
                    let _ = main_handle.emit(
                        "notification-clicked",
                        serde_json::json!({
                            "kind": kind,
                            "sessionId": session_id,
                            "approvalId": approval_id,
                            "actionId": action_id,
                        }),
                    );
                });
            });

            // Global shortcuts from config.json: panel ⌥⇧Space / screenshot ⌥⇧S / file ⌥⇧F / new chat ⌥⇧N / sessions ⌥⇧L (with fallbacks)
            if let Err(err) = init_hotkeys(app.handle()) {
                eprintln!("{err}");
            }

            // Tray
            let show_i = MenuItem::with_id(app, "show", "Show litebuddy", true, None::<&str>)?;
            let autostart_i = MenuItem::with_id(app, "autostart", "Launch at login (toggle)", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &show_i,
                    &autostart_i,
                    &PredefinedMenuItem::separator(app)?,
                    &quit_i,
                ],
            )?;
            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_window(app),
                    "autostart" => {
                        let al = app.autolaunch();
                        if al.is_enabled().unwrap_or(false) {
                            let _ = al.disable();
                        } else {
                            let _ = al.enable();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_window(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _tray = tray_builder.build(app)?;

            // Start daemon (supervised: restarts on crash with backoff)
            let token = random_token();
            start_daemon_supervisor(app.handle().clone(), token);

            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                let _ = window.emit("files-dropped", paths);
            }
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("Failed to build litebuddy")
        .run(|app_handle, event| match event {
            // Clicking the Dock icon while the window is hidden must bring the panel back
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { has_visible_windows, .. } if !has_visible_windows => {
                show_window(app_handle);
            }
            RunEvent::Exit => {
                stop_daemon(app_handle);
            }
            _ => {}
        });
}
