//! Entry point: single instance, paths, media engine discovery, the window and start-up.
//! OrcaPlayer draws with the system web view (WebView2 on Windows, WKWebView on macOS,
//! WebKitGTK on Linux) instead of shipping a copy of Chromium, which keeps the setup small.
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::{Mutex, OnceLock};

use serde_json::json;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{DragDropEvent, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use crate::{ipc, library, media, proc, server};

pub const WINDOW: &str = "main";

static USER_DATA: OnceLock<PathBuf> = OnceLock::new();
static STARTUP_PATHS: Mutex<Vec<String>> = Mutex::new(Vec::new());
static AWAKE_CHILD: Mutex<Option<Child>> = Mutex::new(None);

pub fn user_data() -> PathBuf {
    USER_DATA.get().cloned().unwrap_or_else(std::env::temp_dir)
}

pub fn testing() -> bool {
    std::env::var("ORCA_TEST").map(|v| !v.is_empty()).unwrap_or(false)
}

pub fn take_startup_paths() -> Vec<String> {
    std::mem::take(&mut *STARTUP_PATHS.lock().unwrap())
}

fn arg_value(args: &[String], name: &str) -> Option<String> {
    args.iter().find_map(|a| a.strip_prefix(name)).map(|v| v.trim_matches('"').to_string())
}

/// Looks next to the executable first (and in /usr/lib/orcaplayer on Linux), then up the tree
/// for a source checkout's node_modules, then on the PATH.
fn find_engine(exe_dir: &Path, name: &str, dev: &str) -> PathBuf {
    let file = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    let mut candidates = vec![exe_dir.join(&file), exe_dir.join("../lib/orcaplayer").join(&file), exe_dir.join("../Resources").join(&file)];
    let mut dir = Some(exe_dir);
    for _ in 0..6 {
        let Some(d) = dir else { break };
        candidates.push(d.join(dev));
        dir = d.parent();
    }
    candidates.into_iter().find(|p| p.is_file()).unwrap_or_else(|| PathBuf::from(name))
}

fn dev_paths() -> (String, String) {
    let (plat, ext) = if cfg!(windows) {
        ("win32", ".exe")
    } else if cfg!(target_os = "macos") {
        ("darwin", "")
    } else {
        ("linux", "")
    };
    let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
    (format!("node_modules/ffmpeg-static/ffmpeg{ext}"), format!("node_modules/ffprobe-static/bin/{plat}/{arch}/ffprobe{ext}"))
}

pub fn run() -> i32 {
    let args: Vec<String> = std::env::args().collect();
    let user_data_arg = arg_value(&args, "--user-data-dir=");
    let debug_port = arg_value(&args, "--remote-debugging-port=");
    let from_setup = args.iter().any(|a| a == "--from-setup");
    let paths = library::cli_paths(args.iter().skip(1), None);

    #[cfg(windows)]
    {
        crate::win::set_app_id();
        if !crate::win::webview2_ready() {
            // Opened by the installer's "launch when done": stay quiet; the prompt shows when the user opens OrcaPlayer.
            if !from_setup {
                crate::win::ask_for_webview2();
            }
            return 1;
        }
    }
    #[cfg(not(windows))]
    let _ = from_setup;

    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)).unwrap_or_default();
    let (dev_ffmpeg, dev_ffprobe) = dev_paths();
    let _ = media::FFMPEG.set(find_engine(&exe_dir, "ffmpeg", &dev_ffmpeg));
    let _ = media::FFPROBE.set(find_engine(&exe_dir, "ffprobe", &dev_ffprobe));
    STARTUP_PATHS.lock().unwrap().extend(paths);
    proc::init();

    let mut builder = tauri::Builder::default();
    if !testing() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let paths = library::cli_paths(argv.iter().skip(1), Some(Path::new(&cwd)));
            second_instance(app, paths);
        }));
    }
    let builder = builder.plugin(tauri_plugin_dialog::init()).setup(move |app| {
        let handle = app.handle().clone();
        let _ = ipc::APP.set(handle.clone());
        let (user_data, web_data) = match &user_data_arg {
            Some(dir) => {
                let d = library::full(Path::new(dir), None);
                (d.clone(), d.join("WebView"))
            }
            // Windows: %APPDATA%\OrcaPlayer, the folder earlier versions used, so the queue and settings carry over.
            None => (
                handle.path().data_dir().map(|d| d.join("OrcaPlayer")).unwrap_or_else(|_| PathBuf::from("OrcaPlayer")),
                handle.path().local_data_dir().unwrap_or_else(|_| std::env::temp_dir()).join("OrcaPlayer").join(if cfg!(windows) { "WebView2" } else { "WebView" }),
            ),
        };
        std::fs::create_dir_all(&user_data)?;
        let _ = USER_DATA.set(user_data);
        server::start(handle.clone())?;
        media::warm_up_encoder();
        build_window(&handle, web_data, debug_port.clone())?;
        Ok(())
    });

    let app = match builder.build(tauri::generate_context!()) {
        Ok(app) => app,
        Err(e) => {
            #[cfg(windows)]
            crate::win::message_box(&format!("OrcaPlayer could not start:\n\n{e}"), false);
            eprintln!("OrcaPlayer could not start: {e}");
            return 1;
        }
    };
    app.run_return(|app, event| match event {
        // macOS hands opened files to the running app instead of the command line.
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            let paths = urls.iter().filter_map(|u| u.to_file_path().ok()).map(|p| p.to_string_lossy().to_string()).collect();
            second_instance(app, paths);
        }
        RunEvent::Exit => {
            ipc::release_awake();
            proc::kill_all();
        }
        _ => {
            let _ = app;
        }
    })
}

fn second_instance(app: &tauri::AppHandle, paths: Vec<String>) {
    let Some(w) = app.get_webview_window(WINDOW) else {
        // Not open yet (macOS can hand files over before the window exists).
        STARTUP_PATHS.lock().unwrap().extend(paths);
        return;
    };
    if w.is_minimized().unwrap_or(false) {
        let _ = w.unminimize();
    }
    let _ = w.show();
    let _ = w.set_focus();
    std::thread::spawn(move || {
        let items = library::expand(&paths);
        if !items.is_empty() {
            ipc::emit("open-paths", json!(items));
        }
    });
}

fn build_window(app: &tauri::AppHandle, web_data: PathBuf, debug_port: Option<String>) -> tauri::Result<()> {
    let base = server::base();
    let url: tauri::Url = format!("{base}/ui/index.html").parse().unwrap();
    let os = if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    };
    let bridge = include_str!("bridge.js")
        .replace("/*BASE*/''", &json!(base).to_string())
        .replace("/*TOKEN*/''", &json!(server::token()).to_string())
        .replace("/*OS*/'windows'", &format!("'{os}'"));
    let allowed = format!("{base}/ui/");
    let mut b = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::External(url))
        .title("OrcaPlayer")
        .inner_size(1180.0, 720.0)
        .min_inner_size(400.0, 240.0)
        .center()
        .maximized(true)
        .background_color(tauri::window::Color(0, 0, 0, 0xff))
        .initialization_script(bridge)
        .zoom_hotkeys_enabled(false)
        .devtools(cfg!(debug_assertions) || debug_port.is_some() || std::env::var("ORCA_DEVTOOLS").is_ok())
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .data_directory(web_data)
        .on_navigation(move |u| u.as_str().starts_with(&allowed))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_page_load(|_, payload| {
            // The window is maximized before the page exists; tell the page once it has loaded,
            // so the caption shows Restore from the start.
            if payload.event() == PageLoadEvent::Finished {
                ipc::send_window_state(true);
            }
        });
    #[cfg(windows)]
    {
        // OrcaPlayer draws its own title bar and window buttons on Windows.
        let mut flags = String::from("--autoplay-policy=no-user-gesture-required --disable-features=msSmartScreenProtection,msWebOOUI,msPdfOOUI");
        if let Some(port) = &debug_port {
            flags.push_str(&format!(" --remote-debugging-port={port}"));
        }
        b = b.decorations(false).additional_browser_args(&flags);
    }
    #[cfg(not(windows))]
    let _ = &debug_port;

    let window = b.build()?;
    #[cfg(windows)]
    crate::win::setup_webview(&window, debug_port.is_some());
    #[cfg(target_os = "linux")]
    crate::linux::setup_webview(&window);

    window.on_window_event(|event| match event {
        WindowEvent::Resized(_) => ipc::send_window_state(false),
        // Files dropped on the window: the page sees a normal drop (bridge.js), with real paths.
        WindowEvent::DragDrop(DragDropEvent::Enter { paths, .. }) => {
            let list: Vec<String> = paths.iter().map(|p| p.to_string_lossy().to_string()).collect();
            ipc::emit("native-drag", json!({ "type": "enter", "paths": list }));
        }
        WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
            let list: Vec<String> = paths.iter().map(|p| p.to_string_lossy().to_string()).collect();
            ipc::emit("native-drag", json!({ "type": "drop", "paths": list }));
        }
        WindowEvent::DragDrop(DragDropEvent::Leave) => ipc::emit("native-drag", json!({ "type": "leave" })),
        WindowEvent::Destroyed => ipc::release_awake(),
        _ => {}
    });
    Ok(())
}

/// Keep the screen on while something plays.
pub fn keep_awake(on: bool) {
    #[cfg(windows)]
    {
        // Per thread: always from the window's thread.
        if let Some(app) = ipc::APP.get() {
            let _ = app.run_on_main_thread(move || crate::win::keep_awake(on));
        }
    }
    #[cfg(not(windows))]
    {
        let mut slot = AWAKE_CHILD.lock().unwrap();
        if let Some(mut c) = slot.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
        if on {
            let pid = std::process::id().to_string();
            let cmd = if cfg!(target_os = "macos") {
                std::process::Command::new("caffeinate").args(["-d", "-i", "-w", &pid]).spawn()
            } else {
                std::process::Command::new("systemd-inhibit")
                    .args(["--what=idle:sleep", "--who=OrcaPlayer", "--why=Playing media", "--mode=block", "sleep", "infinity"])
                    .spawn()
            };
            *slot = cmd.ok();
        }
    }
    #[cfg(windows)]
    let _ = &AWAKE_CHILD;
}

pub fn reveal(file: &Path) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", file.display())).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg("-R").arg(file).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let uri = format!("file://{}", file.display());
        let shown = std::process::Command::new("dbus-send")
            .args([
                "--session",
                "--print-reply",
                "--dest=org.freedesktop.FileManager1",
                "/org/freedesktop/FileManager1",
                "org.freedesktop.FileManager1.ShowItems",
                &format!("array:string:{uri}"),
                "string:",
            ])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !shown {
            let _ = std::process::Command::new("xdg-open").arg(file.parent().unwrap_or(file)).spawn();
        }
    }
}

/// "2026-11-15T09-30-00-123Z", like JavaScript's toISOString with file-safe separators.
pub fn utc_stamp() -> String {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    let ms = now.as_millis() as i64;
    let (secs, millis) = (ms.div_euclid(1000), ms.rem_euclid(1000));
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}-{:02}-{:02}-{millis:03}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}
