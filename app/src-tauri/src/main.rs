#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::ffi::{c_void, CString};
use std::io::{BufRead, BufReader, Read};
use std::os::raw::c_char;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::str::FromStr;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> u8;
    fn AXIsProcessTrustedWithOptions(options: *const c_void) -> u8;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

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
}

const CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

/// 由主应用进程直接检查 TCC 权限（与实际被授权的 LiteBuddy.app 身份一致，不经过 sidecar helper）
fn check_system_permissions_json() -> serde_json::Value {
    let accessibility = unsafe { AXIsProcessTrusted() != 0 };
    let screen_recording = unsafe { CGPreflightScreenCaptureAccess() };
    serde_json::json!({ "accessibility": accessibility, "screenRecording": screen_recording })
}

/// 触发系统辅助功能授权提示，让 LiteBuddy 出现在「辅助功能」列表中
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
        // 回调传 NULL：字典不持有 key/value，调用期间二者均存活，无需 CFRelease 回调
        let dict = CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            1,
            std::ptr::null(),
            std::ptr::null(),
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

#[derive(Default)]
struct DaemonInfo(Mutex<Option<String>>);

#[derive(Default)]
struct DaemonChild(Mutex<Option<Child>>);

#[derive(Default)]
struct HotkeyState(Mutex<HashMap<String, (String, Shortcut)>>);

fn hotkey_action_label(action: &str) -> &str {
    match action {
        "screenshot" => "截取屏幕",
        "file" => "添加文件",
        "newChat" => "新建会话",
        "sessions" => "会话列表",
        _ => "唤起面板",
    }
}

struct WindowMode(Mutex<String>);

impl Default for WindowMode {
    fn default() -> Self {
        Self(Mutex::new("panel".to_string()))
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
    let win = app.get_webview_window("main").ok_or_else(|| "窗口不存在".to_string())?;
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
    let _ = win.set_resizable(resizable);
    win.set_size(LogicalSize::new(w, h)).map_err(|e| e.to_string())?;
    if normalized == "launcher" {
        // 居中贴近屏幕上方（类似 Spotlight / 聚焦搜索的单输入框）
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

/// 展示/收起会话列表（完整窗口侧栏）；窗口隐藏时直接以完整窗口打开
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
    let next = Shortcut::from_str(shortcut_str).map_err(|e| format!("无法解析快捷键 {shortcut_str}：{e}"))?;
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
            return Err(format!("快捷键 {shortcut_str} 已被「{}」占用", hotkey_action_label(other)));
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
            // 注册失败：恢复旧快捷键，保持可用
            if let Some((_, prev_sc)) = prev {
                let _ = gs.register(prev_sc);
            }
            Err(format!("快捷键 {shortcut_str} 已被占用或不可用：{err:?}"))
        }
    }
}

fn init_hotkeys(app: &AppHandle) -> Result<(), String> {
    let specs: [(&str, Option<String>, &str, &[&str]); 5] = [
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
        Err(format!("部分全局快捷键不可用：{}", failed.join("、")))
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
    let specs: [(&str, &str, &[&str]); 5] = [
        ("toggle", DEFAULT_HOTKEY, &FALLBACK_HOTKEYS),
        ("screenshot", DEFAULT_SCREENSHOT_HOTKEY, &FALLBACK_SCREENSHOT_HOTKEYS),
        ("file", DEFAULT_FILE_HOTKEY, &FALLBACK_FILE_HOTKEYS),
        ("newChat", DEFAULT_NEW_CHAT_HOTKEY, &FALLBACK_NEW_CHAT_HOTKEYS),
        ("sessions", DEFAULT_SESSIONS_HOTKEY, &FALLBACK_SESSIONS_HOTKEYS),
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
            return Err(format!("无法注册默认快捷键：{}", hotkey_action_label(action)));
        }
    }
    Ok(hotkeys_json(app))
}

fn spawn_daemon(app: &AppHandle, token: &str) -> Result<Child, String> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|x| x.to_path_buf()));
    let resource_dir = app.path().resource_dir().ok();
    let daemon_bin = resource_dir
        .as_ref()
        .map(|d| d.join("bin").join("litebuddy-daemon"))
        .filter(|p| p.exists())
        .or_else(|| exe_dir.as_ref().map(|d| d.join("litebuddy-daemon")).filter(|p| p.exists()));

    let mut cmd = if let Some(bin) = daemon_bin {
        Command::new(bin)
    } else {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut c = Command::new("bun");
        c.arg("run").arg("daemon/src/main.ts").current_dir(repo);
        c
    };

    // 打包后 daemon / mcp 在 Contents/Resources/bin（避免 Bun 编译产物残留签名影响 app 签名校验），
    // helper 作为 externalBin 在 Contents/MacOS；通过环境变量告诉 daemon
    if let Some(dir) = resource_dir.as_ref() {
        let mcp = dir.join("bin").join("litebuddy-mcp");
        if mcp.exists() {
            cmd.env("LITEBUDDY_MCP_BIN", mcp);
        }
    }
    if let Some(dir) = exe_dir.as_ref() {
        let mcp = dir.join("litebuddy-mcp");
        if mcp.exists() && std::env::var_os("LITEBUDDY_MCP_BIN").is_none() {
            cmd.env("LITEBUDDY_MCP_BIN", mcp);
        }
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

    let mut child = cmd.spawn().map_err(|e| format!("启动 daemon 失败：{e}"))?;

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
            let _ = app_handle.emit("daemon-exited", ());
        });
    }

    Ok(child)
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
        return Err("快捷键不能为空".to_string());
    }
    let action = match action.as_str() {
        "screenshot" => "screenshot",
        "file" => "file",
        "newChat" => "newChat",
        "sessions" => "sessions",
        _ => "toggle",
    };
    // 异步命令运行在工作线程：注册/注销全局快捷键时会派发到主线程执行，避免阻塞事件循环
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
fn get_window_mode(state: State<'_, WindowMode>) -> String {
    state
        .0
        .lock()
        .ok()
        .and_then(|g| Some(g.clone()))
        .unwrap_or_else(|| "panel".to_string())
}

#[tauri::command]
fn hide_window(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn capture_screen(app: AppHandle, mode: String) -> Result<String, String> {    if let Some(win) = app.get_webview_window("main") {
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
        return Err("截图已取消".to_string());
    }
    Ok(path.to_string_lossy().to_string())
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
    let home = std::env::var("HOME").map_err(|_| "无法确定用户目录".to_string())?;
    let data = PathBuf::from(&home).join(".litebuddy");
    let data_real = std::fs::canonicalize(&data).map_err(|e| format!("数据目录不可用：{e}"))?;
    let raw = PathBuf::from(path);
    let candidate = if raw.is_absolute() { raw } else { data.join(raw) };
    let real = std::fs::canonicalize(&candidate).map_err(|e| format!("产物文件不存在：{e}"))?;
    if !real.starts_with(&data_real) {
        return Err("只能打开 litebuddy 数据目录内的产物".to_string());
    }
    if !real.is_file() {
        return Err("产物不是文件".to_string());
    }
    Ok(real)
}

#[tauri::command]
fn open_artifact(path: String) -> Result<(), String> {
    let file = resolve_artifact_path(&path)?;
    let status = Command::new("/usr/bin/open")
        .arg(&file)
        .status()
        .map_err(|e| format!("打开失败：{e}"))?;
    if !status.success() {
        return Err("系统无法打开该文件".to_string());
    }
    Ok(())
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
        .ok_or_else(|| "已取消".to_string())?;
    let dest_path = PathBuf::from(&dest);
    if let Some(parent) = dest_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::copy(&src, &dest_path).map_err(|e| format!("保存失败：{e}"))?;
    Ok(dest)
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

/// 点击系统通知后把相关会话/审批卡片带回前台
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
    Command::new("/usr/bin/open")
        .arg(anchor)
        .status()
        .map_err(|e| e.to_string())?;
    Ok(())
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
        .invoke_handler(tauri::generate_handler![
            daemon_info,
            capture_screen,
            pick_files,
            open_artifact,
            download_artifact,
            notify_system,
            open_privacy_settings,
            check_permissions,
            get_hotkeys,
            set_hotkey,
            reset_hotkeys,
            set_window_mode,
            get_window_mode,
            hide_window
        ])
        .setup(|app| {
            // 系统通知点击：回到 LiteBuddy 并通知前端定位到相关会话/审批卡片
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

            // 全局快捷键：读取 config.json：唤起面板 ⌥⇧Space / 截屏 ⌥⇧S / 添加文件 ⌥⇧F（冲突时自动回退）
            if let Err(err) = init_hotkeys(app.handle()) {
                eprintln!("{err}");
            }

            // 托盘
            let show_i = MenuItem::with_id(app, "show", "显示 litebuddy", true, None::<&str>)?;
            let autostart_i = MenuItem::with_id(app, "autostart", "开机自启（切换）", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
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

            // 拉起 daemon
            let token = random_token();
            match spawn_daemon(app.handle(), &token) {
                Ok(child) => {
                    if let Ok(mut guard) = app.state::<DaemonChild>().0.lock() {
                        *guard = Some(child);
                    }
                }
                Err(err) => eprintln!("{err}"),
            }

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
        .expect("构建 litebuddy 失败")
        .run(|app_handle, event| {
            if let RunEvent::Exit = event {
                if let Ok(mut guard) = app_handle.state::<DaemonChild>().0.lock() {
                    if let Some(mut child) = guard.take() {
                        let _ = child.kill();
                    }
                }
            }
        });
}
