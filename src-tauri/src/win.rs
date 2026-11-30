//! Windows-only parts: the WebView2 runtime check and prompt, WebView2 settings, the job object
//! that takes every FFmpeg down with the app, and keeping the screen awake.
use std::os::windows::io::AsRawHandle;
use std::process::Child;
use std::sync::atomic::{AtomicIsize, Ordering};

use tauri::WebviewWindow;
use webview2_com::take_pwstr;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use windows::core::{Interface, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::JobObjects::*;
use windows::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED};
use windows::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
use windows::Win32::UI::Shell::{SetCurrentProcessExplicitAppUserModelID, ShellExecuteW};
use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, IDYES, MB_ICONERROR, MB_ICONWARNING, MB_OK, MB_SETFOREGROUND, MB_YESNO, SW_SHOWNORMAL};

const WEBVIEW2_DOWNLOAD_URL: &str = "https://developer.microsoft.com/microsoft-edge/webview2/";
static JOB: AtomicIsize = AtomicIsize::new(0);

pub fn set_app_id() {
    unsafe {
        let _ = SetCurrentProcessExplicitAppUserModelID(&HSTRING::from("app.orcaplayer.player"));
    }
}

pub fn webview2_ready() -> bool {
    if std::env::var("ORCA_SIMULATE_NO_WEBVIEW2").as_deref() == Ok("1") {
        return false;
    }
    let mut version = PWSTR::null();
    let ok = unsafe { GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), &mut version) }.is_ok();
    ok && !version.is_null() && !take_pwstr(version).is_empty()
}

pub fn message_box(text: &str, question: bool) -> bool {
    let flags = if question { MB_YESNO | MB_ICONWARNING } else { MB_OK | MB_ICONERROR };
    unsafe { MessageBoxW(None, &HSTRING::from(text), &HSTRING::from("OrcaPlayer"), flags | MB_SETFOREGROUND) == IDYES }
}

pub fn ask_for_webview2() {
    let text = "OrcaPlayer needs the Microsoft Edge WebView2 Runtime, which is part of Windows 11 and most Windows 10 PCs, but is missing here.\n\nOpen the download page now?";
    if message_box(text, true) {
        unsafe {
            ShellExecuteW(None, &HSTRING::from("open"), &HSTRING::from(WEBVIEW2_DOWNLOAD_URL), None, None, SW_SHOWNORMAL);
        }
    }
}

pub fn setup_webview(window: &WebviewWindow, debugging: bool) {
    let _ = window.with_webview(move |wv| unsafe {
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let Ok(s) = core.Settings() else { return };
        let _ = s.SetAreDefaultContextMenusEnabled(false);
        let _ = s.SetIsStatusBarEnabled(false);
        let _ = s.SetIsZoomControlEnabled(false);
        if let Ok(s3) = s.cast::<ICoreWebView2Settings3>() {
            let _ = s3.SetAreBrowserAcceleratorKeysEnabled(debugging);
        }
        if let Ok(s4) = s.cast::<ICoreWebView2Settings4>() {
            let _ = s4.SetIsGeneralAutofillEnabled(false);
            let _ = s4.SetIsPasswordAutosaveEnabled(false);
        }
        if let Ok(s5) = s.cast::<ICoreWebView2Settings5>() {
            let _ = s5.SetIsPinchZoomEnabled(false);
        }
        if let Ok(s6) = s.cast::<ICoreWebView2Settings6>() {
            let _ = s6.SetIsSwipeNavigationEnabled(false);
        }
        // CSS app-region: drag
        if let Ok(s9) = s.cast::<ICoreWebView2Settings9>() {
            let _ = s9.SetIsNonClientRegionSupportEnabled(true);
        }
    });
}

pub fn init_job() {
    unsafe {
        let Ok(job) = CreateJobObjectW(None, PCWSTR::null()) else { return };
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let _ = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        JOB.store(job.0 as isize, Ordering::SeqCst);
    }
}

pub fn assign_to_job(child: &Child) {
    let job = JOB.load(Ordering::SeqCst);
    if job != 0 {
        unsafe {
            let _ = AssignProcessToJobObject(HANDLE(job as *mut _), HANDLE(child.as_raw_handle()));
        }
    }
}

pub fn kill_pid(pid: u32) {
    unsafe {
        if let Ok(h) = OpenProcess(PROCESS_TERMINATE, false, pid) {
            let _ = TerminateProcess(h, 1);
            let _ = CloseHandle(h);
        }
    }
}

pub fn keep_awake(on: bool) {
    unsafe {
        if on {
            SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
        } else {
            SetThreadExecutionState(ES_CONTINUOUS);
        }
    }
}
