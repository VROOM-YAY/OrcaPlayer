// OrcaPlayer desktop app (Windows, macOS, Linux). See host.rs.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod host;
mod ipc;
mod library;
mod media;
mod proc;
mod server;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
mod win;

fn main() {
    std::process::exit(host::run());
}
