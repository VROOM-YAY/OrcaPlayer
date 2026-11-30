//! window.orca: the calls the interface makes (see bridge.js), and the window itself.
//! Each call arrives as POST /ipc/<name> on the local server with a JSON array of arguments,
//! and is answered with {"ok":true,"result":...} or {"ok":false,"error":"..."}.
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};
use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::{host, library, media};

pub static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn window() -> Option<WebviewWindow> {
    APP.get().and_then(|a| a.get_webview_window(host::WINDOW))
}

/// Send an event to the page.
pub fn emit(name: &str, payload: Value) {
    if let Some(w) = window() {
        let _ = w.eval(format!("window.__orcaEmit&&window.__orcaEmit({},{})", json!(name), payload));
    }
}

#[derive(Default)]
struct WinState {
    fullscreen: bool,
    mini_restore: Option<(PhysicalPosition<i32>, PhysicalSize<u32>)>,
    mini_was_maximized: bool,
    last_state: String,
    awake: bool,
}
static STATE: Mutex<Option<WinState>> = Mutex::new(None);

fn with_state<T>(f: impl FnOnce(&mut WinState) -> T) -> T {
    let mut s = STATE.lock().unwrap();
    f(s.get_or_insert_with(WinState::default))
}

pub fn send_window_state(force: bool) {
    let Some(w) = window() else { return };
    let fullscreen = with_state(|s| s.fullscreen);
    let state = json!({
        "maximized": w.is_maximized().unwrap_or(false) && !fullscreen,
        "fullscreen": fullscreen,
        "onTop": w.is_always_on_top().unwrap_or(false),
    });
    let text = state.to_string();
    let changed = with_state(|s| {
        let changed = force || s.last_state != text;
        s.last_state = text;
        changed
    });
    if changed {
        emit("window-state", state);
    }
}

fn s(a: &[Value], i: usize) -> Option<String> {
    a.get(i).and_then(Value::as_str).map(str::to_string)
}
fn n(a: &[Value], i: usize) -> f64 {
    a.get(i).and_then(Value::as_f64).unwrap_or(0.0)
}
fn b(a: &[Value], i: usize) -> bool {
    matches!(a.get(i), Some(Value::Bool(true)))
}
fn strings(a: &[Value], i: usize) -> Vec<String> {
    a.get(i).and_then(Value::as_array).map(|l| l.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

pub fn call(name: &str, body: &[u8]) -> String {
    let args: Vec<Value> = serde_json::from_slice::<Value>(body).ok().and_then(|v| v.as_array().cloned()).unwrap_or_default();
    match dispatch(name, &args) {
        Ok(result) => json!({ "ok": true, "result": result }).to_string(),
        Err(error) => json!({ "ok": false, "error": error }).to_string(),
    }
}

fn state_file() -> PathBuf {
    host::user_data().join("orca-state.json")
}

fn media_filter() -> Vec<String> {
    library::MEDIA_EXT.split(' ').chain(library::LIST_EXT.iter().copied()).map(str::to_string).collect()
}

fn dispatch(name: &str, a: &[Value]) -> Result<Value, String> {
    let app = APP.get().ok_or("Starting")?;
    let win = window().ok_or("No window")?;
    match name {
        "server" => Ok(json!({ "base": crate::server::base(), "token": crate::server::token() })),
        "encoder" => Ok(json!(media::encoder().name)),
        "state:get" => Ok(std::fs::read_to_string(state_file()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null)),
        "state:set" => {
            let text = a.first().cloned().unwrap_or(Value::Null).to_string();
            std::fs::write(state_file(), text).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "startup-paths" => Ok(json!(library::expand(&host::take_startup_paths()))),
        "expand" => Ok(json!(library::expand(&strings(a, 0)))),
        "paths" => Ok(json!([])), // dropped files arrive through the native drop handler instead
        "probe" => media::probe(&s(a, 0).unwrap_or_default()),
        "seek-point" => Ok(json!(media::seek_point(&s(a, 0).unwrap_or_default(), n(a, 1)))),
        "subs:file" => media::subtitle_file(&s(a, 0).unwrap_or_default()).map(Value::String),
        "subs:embedded" => media::subtitle_embedded(&s(a, 0).unwrap_or_default(), n(a, 1) as i64).map(Value::String),

        "open:files" => {
            let exts = media_filter();
            let refs: Vec<&str> = exts.iter().map(String::as_str).collect();
            let mut dialog = app.dialog().file().set_parent(&win).set_title("Choose what to play").add_filter("Media", &refs);
            // macOS shows one list of allowed types, so "All files" only makes sense elsewhere.
            if !cfg!(target_os = "macos") {
                dialog = dialog.add_filter("All files", &["*"]);
            }
            let picked = dialog.blocking_pick_files();
            let paths: Vec<String> = picked.unwrap_or_default().into_iter().filter_map(|p| p.into_path().ok()).map(|p| p.to_string_lossy().to_string()).collect();
            Ok(json!(library::expand(&paths)))
        }
        "open:folder" => {
            let picked = app.dialog().file().set_parent(&win).set_title("Choose a folder").blocking_pick_folder();
            let Some(dir) = picked.and_then(|p| p.into_path().ok()) else { return Ok(json!([])) };
            Ok(json!(library::expand(&[dir.to_string_lossy().to_string()])))
        }
        "open:subtitle" => {
            let picked = app.dialog().file().set_parent(&win).set_title("Choose a subtitle file").add_filter("Subtitles", media::SUB_EXT).blocking_pick_file();
            Ok(picked.and_then(|p| p.into_path().ok()).map(|p| json!(p.to_string_lossy())).unwrap_or(Value::Null))
        }
        "playlist:save" => {
            let items = strings(a, 0);
            let picked = app.dialog().file().set_parent(&win).set_title("Save queue").set_file_name("My queue.m3u8").add_filter("Playlist", &["m3u8"]).blocking_save_file();
            let Some(mut path) = picked.and_then(|p| p.into_path().ok()) else { return Ok(Value::Null) };
            if path.extension().is_none() {
                path.set_extension("m3u8");
            }
            std::fs::write(&path, format!("#EXTM3U\n{}\n", items.join("\n"))).map_err(|e| e.to_string())?;
            Ok(json!(path.to_string_lossy()))
        }
        "snapshot" => {
            use base64::Engine;
            let data_url = s(a, 0).unwrap_or_default();
            let title = s(a, 1).unwrap_or_else(|| "snapshot".into());
            let dir = app.path().picture_dir().unwrap_or_else(|_| host::user_data()).join("OrcaPlayer");
            let safe: String = title.chars().map(|c| if "<>:\"/\\|?*".contains(c) || (c as u32) < 0x20 { '_' } else { c }).take(80).collect();
            let stamp = host::utc_stamp();
            let file = dir.join(format!("{safe} {stamp}.png"));
            let b64 = data_url.split_once(',').map(|(_, d)| d).unwrap_or(&data_url);
            let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|e| e.to_string())?;
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            std::fs::write(&file, bytes).map_err(|e| e.to_string())?;
            Ok(json!(file.to_string_lossy()))
        }
        "reveal" => {
            if let Some(f) = s(a, 0).filter(|f| !f.is_empty()) {
                host::reveal(Path::new(&f));
            }
            Ok(Value::Null)
        }
        "convert:start" => {
            let input = s(a, 0).unwrap_or_default();
            let preset = s(a, 1).unwrap_or_else(|| "mp4".into());
            let stem = if media::is_url(&input) { "stream".to_string() } else { Path::new(&input).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default() };
            let picked = app
                .dialog()
                .file()
                .set_parent(&win)
                .set_title("Save converted file")
                .set_file_name(format!("{stem} (converted).{preset}"))
                .add_filter(preset.to_uppercase(), &[preset.as_str()])
                .blocking_save_file();
            let Some(mut output) = picked.and_then(|p| p.into_path().ok()) else { return Ok(Value::Null) };
            if output.extension().is_none() {
                output.set_extension(&preset);
            }
            let out = media::convert_file(&input, &output.to_string_lossy(), &preset, |p| emit("convert:progress", json!(p)))?;
            Ok(json!(out))
        }
        "convert:cancel" => {
            media::cancel_convert();
            Ok(Value::Null)
        }
        // Conversion without the save dialog, for the test suite only.
        "test:convert" if host::testing() => {
            let out = media::convert_file(&s(a, 0).unwrap_or_default(), &s(a, 1).unwrap_or_default(), &s(a, 2).unwrap_or_default(), |p| emit("convert:progress", json!(p)))?;
            Ok(json!(out))
        }

        "win:minimize" => {
            let _ = win.minimize();
            Ok(Value::Null)
        }
        "win:maximize" => {
            if with_state(|s| s.fullscreen) {
                return Ok(Value::Null);
            }
            if win.is_maximized().unwrap_or(false) {
                let _ = win.unmaximize();
            } else {
                let _ = win.maximize();
            }
            Ok(Value::Null)
        }
        "win:close" => {
            let _ = win.close();
            Ok(Value::Null)
        }
        "win:fullscreen" => {
            let current = with_state(|s| s.fullscreen);
            let on = if a.first().is_some_and(|v| !v.is_null()) { b(a, 0) } else { !current };
            set_fullscreen(&win, on);
            Ok(Value::Null)
        }
        "win:ontop" => {
            let _ = win.set_always_on_top(b(a, 0));
            send_window_state(false);
            Ok(json!(b(a, 0)))
        }
        "win:title" => {
            let _ = win.set_title(&s(a, 0).unwrap_or_else(|| "OrcaPlayer".into()));
            Ok(Value::Null)
        }
        "win:mini" => {
            if b(a, 0) {
                if with_state(|s| s.fullscreen) {
                    set_fullscreen(&win, false);
                }
                let first = with_state(|s| s.mini_restore.is_none());
                if first {
                    let maximized = win.is_maximized().unwrap_or(false);
                    with_state(|s| s.mini_was_maximized = maximized);
                }
                if win.is_maximized().unwrap_or(false) {
                    let _ = win.unmaximize();
                }
                if first {
                    let pos = win.outer_position().unwrap_or_default();
                    let size = win.inner_size().unwrap_or_default();
                    with_state(|s| s.mini_restore = Some((pos, size)));
                }
                let _ = win.set_always_on_top(true);
                let _ = win.set_size(LogicalSize::new(480.0, 270.0));
            } else if let Some((pos, size)) = with_state(|s| s.mini_restore.take()) {
                let _ = win.set_always_on_top(false);
                let _ = win.set_size(size);
                let _ = win.set_position(pos);
                if with_state(|s| std::mem::take(&mut s.mini_was_maximized)) {
                    let _ = win.maximize(); // back to how it was
                }
            }
            send_window_state(false);
            Ok(Value::Null)
        }
        "win:bounds" => {
            // Used by the tests.
            let scale = win.scale_factor().unwrap_or(1.0);
            let size = win.inner_size().unwrap_or_default();
            let pos = win.inner_position().unwrap_or_default();
            Ok(json!({
                "width": (size.width as f64 / scale).round() as i64, "height": (size.height as f64 / scale).round() as i64,
                "x": pos.x, "y": win.outer_position().map(|p| p.y).unwrap_or(pos.y), "top": win.is_always_on_top().unwrap_or(false),
            }))
        }
        "awake" => {
            let on = b(a, 0);
            let changed = with_state(|s| std::mem::replace(&mut s.awake, on) != on);
            if changed {
                host::keep_awake(on);
            }
            Ok(Value::Null)
        }
        _ => Err(format!("Unknown request: {name}")),
    }
}

fn set_fullscreen(win: &WebviewWindow, on: bool) {
    if with_state(|s| std::mem::replace(&mut s.fullscreen, on)) == on {
        return;
    }
    let _ = win.set_fullscreen(on);
    send_window_state(false);
}

pub fn release_awake() {
    if with_state(|s| std::mem::take(&mut s.awake)) {
        host::keep_awake(false);
    }
}
