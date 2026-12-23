#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::str::FromStr;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, RunEvent, State, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;

const DEFAULT_HOTKEY: &str = "Alt+Shift+Space";
const FALLBACK_HOTKEYS: [&str; 2] = ["Alt+Space", "Ctrl+Alt+Space"];

#[derive(Default)]
struct DaemonInfo(Mutex<Option<String>>);

#[derive(Default)]
struct DaemonChild(Mutex<Option<Child>>);

#[derive(Default)]
struct HotkeyState(Mutex<Option<String>>);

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

fn read_config_hotkey() -> Option<String> {
    let home = std::env::var("HOME").ok()?;
    let path = PathBuf::from(home).join(".litebuddy").join("config.json");
    let text = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let s = value.get("hotkey")?.as_str()?.trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn apply_hotkey(app: &AppHandle, shortcut_str: &str) -> Result<(), String> {
    let next = Shortcut::from_str(shortcut_str).map_err(|e| format!("无法解析快捷键 {shortcut_str}：{e}"))?;
    let gs = app.global_shortcut();
    let prev = app.state::<HotkeyState>().0.lock().ok().and_then(|g| g.clone());
    if prev.as_deref() == Some(shortcut_str) {
        return Ok(());
    }
    if let Some(prev_str) = prev.clone() {
        if let Ok(prev_sc) = Shortcut::from_str(&prev_str) {
            let _ = gs.unregister(prev_sc);
        }
    }
    match gs.register(next) {
        Ok(_) => {
            if let Ok(mut guard) = app.state::<HotkeyState>().0.lock() {
                *guard = Some(shortcut_str.to_string());
            }
            Ok(())
        }
        Err(err) => {
            // 注册失败：恢复旧快捷键，保持可用
            if let Some(prev_str) = prev {
                if let Ok(prev_sc) = Shortcut::from_str(&prev_str) {
                    let _ = gs.register(prev_sc);
                }
            }
            Err(format!("快捷键 {shortcut_str} 已被占用或不可用：{err:?}"))
        }
    }
}

fn init_hotkey(app: &AppHandle) -> Result<String, String> {
    let mut candidates: Vec<String> = Vec::new();
    if let Some(configured) = read_config_hotkey() {
        candidates.push(configured);
    }
    candidates.push(DEFAULT_HOTKEY.to_string());
    for fb in FALLBACK_HOTKEYS {
        candidates.push(fb.to_string());
    }
    let mut last_err = String::new();
    for candidate in candidates {
        match apply_hotkey(app, &candidate) {
            Ok(()) => return Ok(candidate),
            Err(err) => last_err = err,
        }
    }
    Err(format!("没有可用的全局快捷键：{last_err}"))
}

fn resolve_helper() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("LITEBUDDY_HELPER") {
        let pb = PathBuf::from(p);
        if pb.exists() {
            return Some(pb);
        }
    }
    if let Some(dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(|x| x.to_path_buf())) {
        let sidecar = dir.join("litebuddy-helper");
        if sidecar.exists() {
            return Some(sidecar);
        }
    }
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../helper/bin/litebuddy-helper");
    if repo.exists() {
        return Some(repo);
    }
    None
}

fn spawn_daemon(app: &AppHandle, token: &str) -> Result<Child, String> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|x| x.to_path_buf()));
    let sidecar = exe_dir
        .as_ref()
        .map(|d| d.join("litebuddy-daemon"))
        .filter(|p| p.exists());

    let mut cmd = if let Some(bin) = sidecar {
        Command::new(bin)
    } else {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut c = Command::new("bun");
        c.arg("run").arg("daemon/src/main.ts").current_dir(repo);
        c
    };

    // 打包后 mcp / helper 与主程序同目录（externalBin sidecar），通过环境变量告诉 daemon
    if let Some(dir) = exe_dir.as_ref() {
        let mcp = dir.join("litebuddy-mcp");
        if mcp.exists() {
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
fn get_hotkey(state: State<'_, HotkeyState>) -> String {
    state
        .0
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_else(|| DEFAULT_HOTKEY.to_string())
}

#[tauri::command]
async fn set_hotkey(app: AppHandle, shortcut: String) -> Result<String, String> {
    let s = shortcut.trim().to_string();
    if s.is_empty() {
        return Err("快捷键不能为空".to_string());
    }
    // 异步命令运行在工作线程：注册/注销全局快捷键时会派发到主线程执行，避免阻塞事件循环
    apply_hotkey(&app, &s)?;
    Ok(s)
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
fn capture_screen(app: AppHandle, mode: String) -> Result<String, String> {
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

#[tauri::command]
fn notify_system(app: AppHandle, title: String, body: String) -> Result<(), String> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_privacy_settings(kind: String) -> Result<(), String> {
    let anchor = match kind.as_str() {
        "accessibility" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        "screenRecording" => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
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
    let fallback = serde_json::json!({ "accessibility": false, "screenRecording": false });
    let Some(helper) = resolve_helper() else {
        return fallback;
    };
    match Command::new(helper).arg("--check").output() {
        Ok(out) if out.status.success() => serde_json::from_slice(&out.stdout).unwrap_or(fallback),
        _ => fallback,
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_launcher(app);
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
            notify_system,
            open_privacy_settings,
            check_permissions,
            get_hotkey,
            set_hotkey,
            set_window_mode,
            get_window_mode,
            hide_window
        ])
        .setup(|app| {
            // 全局快捷键：读取 config.json 的 hotkey，默认 ⌥⇧Space（冲突时自动回退）
            if let Err(err) = init_hotkey(app.handle()) {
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
