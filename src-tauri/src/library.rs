//! Library scanning: turns anything dropped or opened (files, folders, playlists, addresses)
//! into a flat play list.
use std::cmp::Ordering;
use std::fs;
use std::path::{Path, PathBuf};

use crate::media;

pub const MEDIA_EXT: &str = "3g2 3gp aac ac3 aiff alac amr ape asf avi dts dv f4v flac flv m2ts m2v m4a m4v mka mkv mov mp2 mp3 mp4 mpeg mpg mts mxf ogg oga ogv ogm opus rm rmvb ts tta vob wav webm wma wmv wv";
pub const LIST_EXT: &[&str] = &["m3u", "m3u8", "pls"];

fn ext(p: &Path) -> String {
    p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

pub fn is_media(p: &Path) -> bool {
    let e = ext(p);
    !e.is_empty() && MEDIA_EXT.split(' ').any(|m| m == e)
}

fn is_list(p: &Path) -> bool {
    LIST_EXT.contains(&ext(p).as_str())
}

pub fn full(p: &Path, base: Option<&Path>) -> PathBuf {
    let joined = match base {
        Some(b) if p.is_relative() => b.join(p),
        _ => p.to_path_buf(),
    };
    let abs = std::path::absolute(&joined).unwrap_or(joined);
    let mut out = PathBuf::new();
    for c in abs.components() {
        match c {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Files, folders and addresses given on the command line (relative to `cwd`).
pub fn cli_paths<'a>(args: impl IntoIterator<Item = &'a String>, cwd: Option<&Path>) -> Vec<String> {
    let mut list = Vec::new();
    for a in args {
        if a.starts_with('-') || a == "." {
            continue;
        }
        if media::is_url(a) {
            list.push(a.clone());
            continue;
        }
        let p = full(Path::new(a), cwd);
        if p.exists() {
            list.push(p.to_string_lossy().to_string());
        }
    }
    list
}

/// Explorer's "logical" order: numbers inside names compare by value (2 before 10), case ignored.
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let (mut x, mut y) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (x.peek().copied(), y.peek().copied()) {
            (None, None) => return a.cmp(b),
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(c), Some(d)) if c.is_ascii_digit() && d.is_ascii_digit() => {
                let mut n = String::new();
                while let Some(c) = x.peek().copied().filter(char::is_ascii_digit) {
                    n.push(c);
                    x.next();
                }
                let mut m = String::new();
                while let Some(d) = y.peek().copied().filter(char::is_ascii_digit) {
                    m.push(d);
                    y.next();
                }
                let (nt, mt) = (n.trim_start_matches('0'), m.trim_start_matches('0'));
                let ord = nt.len().cmp(&mt.len()).then_with(|| nt.cmp(mt));
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (Some(c), Some(d)) => {
                let ord = c.to_lowercase().cmp(d.to_lowercase());
                if ord != Ordering::Equal {
                    return ord;
                }
                x.next();
                y.next();
            }
        }
    }
}

fn scan_folder(dir: &Path, output: &mut Vec<String>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut entries: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
    entries.sort_by(|a, b| {
        natural_cmp(
            &a.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            &b.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        )
    });
    for full in entries {
        if full.is_dir() {
            scan_folder(&full, output);
        } else if is_media(&full) {
            output.push(full.to_string_lossy().to_string());
        }
    }
}

fn read_playlist(file: &Path) -> Vec<String> {
    let dir = file.parent().unwrap_or(Path::new("."));
    let Ok(bytes) = fs::read(file) else { return Vec::new() };
    let text = String::from_utf8_lossy(&bytes);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    let is_pls = ext(file) == "pls";
    let mut list = Vec::new();
    for raw in text.lines() {
        let mut l = raw.trim().to_string();
        if is_pls {
            let lower = l.to_lowercase();
            l = match lower.strip_prefix("file").and_then(|rest| rest.find('=').filter(|&i| rest[..i].chars().all(|c| c.is_ascii_digit()) && i > 0)) {
                Some(i) => l[4 + i + 1..].to_string(),
                None => String::new(),
            };
        }
        if l.is_empty() || l.starts_with('#') {
            continue;
        }
        if media::is_url(&l) {
            list.push(l);
            continue;
        }
        let lower = l.to_lowercase();
        let local = if lower.starts_with("file:///") {
            let rest = &l[8..];
            // file:///C:/x on Windows, file:///home/x elsewhere
            if cfg!(windows) { rest.to_string() } else { format!("/{rest}") }
        } else if lower.starts_with("file://") {
            l[7..].to_string()
        } else {
            l.clone()
        };
        let local = percent_encoding::percent_decode_str(&local).decode_utf8_lossy().to_string();
        list.push(full(Path::new(&local), Some(dir)).to_string_lossy().to_string());
    }
    list
}

pub fn expand(items: &[String]) -> Vec<String> {
    let mut output = Vec::new();
    for item in items {
        if media::is_url(item) {
            output.push(item.clone());
            continue;
        }
        let p = Path::new(item);
        if p.is_dir() {
            scan_folder(p, &mut output);
        } else if !p.is_file() {
            continue; // skip paths that have vanished
        } else if is_list(p) {
            output.extend(read_playlist(p));
        } else {
            output.push(item.clone());
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::natural_cmp;
    use std::cmp::Ordering::*;

    #[test]
    fn natural_order() {
        assert_eq!(natural_cmp("Episode 2.mkv", "Episode 10.mkv"), Less);
        assert_eq!(natural_cmp("a.mp4", "B.mp4"), Less);
        assert_eq!(natural_cmp("track 010", "track 9"), Greater);
    }
}
