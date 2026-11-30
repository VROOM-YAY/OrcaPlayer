//! Linux-only parts: WebKitGTK settings the player relies on (Media Source Extensions for
//! remuxed and transcoded streams, playback without a click first).
use tauri::WebviewWindow;
use webkit2gtk::{SettingsExt, WebViewExt};

pub fn setup_webview(window: &WebviewWindow) {
    let _ = window.with_webview(|wv| {
        let view = wv.inner();
        if let Some(s) = WebViewExt::settings(&view) {
            s.set_enable_mediasource(true);
            s.set_enable_webaudio(true);
            s.set_media_playback_requires_user_gesture(false);
        }
        // No browser context menu (Reload, Back...).
        view.connect_context_menu(|_, _, _, _| true);
    });
}
