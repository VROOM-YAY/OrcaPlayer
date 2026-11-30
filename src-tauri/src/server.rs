//! The local stream server: serves the interface, plays files directly with range requests,
//! pipes FFmpeg remux/transcode output to the player, and answers the bridge (window.orca).
//! Bound to 127.0.0.1 only; everything but the interface needs the per-run token.
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::OnceLock;

use tauri::AppHandle;

use crate::{ipc, media, proc};

pub struct Server {
    pub port: u16,
    pub token: String,
}

static SERVER: OnceLock<Server> = OnceLock::new();
static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn base() -> String {
    format!("http://127.0.0.1:{}", SERVER.get().map(|s| s.port).unwrap_or(0))
}
pub fn token() -> &'static str {
    SERVER.get().map(|s| s.token.as_str()).unwrap_or("")
}

pub fn start(app: AppHandle) -> std::io::Result<()> {
    let _ = APP.set(app);
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|e| std::io::Error::other(e.to_string()))?;
    let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    let _ = SERVER.set(Server { port, token });
    std::thread::Builder::new().name("orca-http".into()).spawn(move || {
        for stream in listener.incoming().flatten() {
            std::thread::spawn(move || {
                let _ = stream.set_nodelay(true);
                let _ = handle(stream);
            });
        }
    })?;
    Ok(())
}

struct Request {
    method: String,
    path: String,
    query: HashMap<String, String>,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

fn decode(s: &str) -> String {
    percent_encoding::percent_decode_str(&s.replace('+', " ")).decode_utf8_lossy().to_string()
}

fn read_request(s: &mut TcpStream) -> Option<Request> {
    let mut head = Vec::with_capacity(1024);
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if s.read(&mut byte).ok()? == 0 || head.len() > 65536 {
            return None;
        }
        head.push(byte[0]);
    }
    let text = String::from_utf8_lossy(&head);
    let mut lines = text.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let method = first.next()?.to_uppercase();
    let target = first.next()?;
    let (raw_path, raw_query) = target.split_once('?').unwrap_or((target, ""));
    let path = percent_encoding::percent_decode_str(raw_path).decode_utf8_lossy().to_string();
    let query = raw_query
        .split('&')
        .filter(|p| !p.is_empty())
        .map(|p| {
            let (k, v) = p.split_once('=').unwrap_or((p, ""));
            (decode(k), decode(v))
        })
        .collect();
    let headers: HashMap<String, String> = lines
        .filter_map(|l| l.split_once(':').map(|(k, v)| (k.trim().to_lowercase(), v.trim().to_string())))
        .collect();
    let len: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    let mut body = vec![0u8; len.min(256 << 20)];
    if !body.is_empty() {
        s.read_exact(&mut body).ok()?;
    }
    Some(Request { method, path, query, headers, body })
}

fn head(s: &mut dyn Write, status: u16, reason: &str, headers: &[(&str, String)]) -> std::io::Result<()> {
    let mut out = format!("HTTP/1.1 {status} {reason}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n");
    for (k, v) in headers {
        out.push_str(&format!("{k}: {v}\r\n"));
    }
    out.push_str("\r\n");
    s.write_all(out.as_bytes())
}

fn simple(s: &mut dyn Write, status: u16, reason: &str, body: &str) -> std::io::Result<()> {
    head(s, status, reason, &[("Content-Type", "text/plain; charset=utf-8".into()), ("Content-Length", body.len().to_string())])?;
    s.write_all(body.as_bytes())
}

fn handle(mut stream: TcpStream) -> std::io::Result<()> {
    let Some(req) = read_request(&mut stream) else { return Ok(()) };
    let mut s = BufWriter::with_capacity(1 << 16, stream);
    let result = route(&mut s, &req);
    let _ = s.flush();
    result
}

fn route(s: &mut BufWriter<TcpStream>, req: &Request) -> std::io::Result<()> {
    if let Some(rel) = req.path.strip_prefix("/ui/") {
        return serve_ui(s, if rel.is_empty() { "index.html" } else { rel });
    }
    if req.path == "/favicon.ico" {
        return serve_ui(s, "assets/orca.png");
    }
    if let Some(name) = req.path.strip_prefix("/ipc/") {
        if req.method != "POST" || req.headers.get("x-orca-token").map(String::as_str) != Some(token()) {
            return simple(s, 403, "Forbidden", "");
        }
        let reply = ipc::call(name, &req.body);
        let bytes = reply.into_bytes();
        head(s, 200, "OK", &[("Content-Type", "application/json; charset=utf-8".into()), ("Content-Length", bytes.len().to_string()), ("Cache-Control", "no-store".into())])?;
        return s.write_all(&bytes);
    }
    let info = req.query.get("input").and_then(|i| media::get(i));
    let (Some(info), true) = (info, req.query.get("t").map(String::as_str) == Some(token())) else {
        return simple(s, 403, "Forbidden", "");
    };
    match req.path.as_str() {
        "/file" if !info.is_url => serve_file(s, req, Path::new(&info.input)),
        "/stream" => pipe(s, &media::stream_args(&info, &req.query), "video/mp4"),
        "/art" if info.has_art => pipe(s, &media::art_args(&info), "image/jpeg"),
        _ => simple(s, 404, "Not Found", ""),
    }
}

fn serve_ui(s: &mut dyn Write, rel: &str) -> std::io::Result<()> {
    let Some(app) = APP.get() else { return simple(s, 503, "Unavailable", "") };
    if rel.split('/').any(|p| p == "..") {
        return simple(s, 404, "Not Found", "");
    }
    match app.asset_resolver().get(format!("/{rel}")) {
        Some(asset) => {
            let mut mime = asset.mime_type.clone();
            if mime.starts_with("text/") && !mime.contains("charset") {
                mime.push_str("; charset=utf-8");
            }
            head(s, 200, "OK", &[("Content-Type", mime), ("Content-Length", asset.bytes.len().to_string()), ("Cache-Control", "no-store".into())])?;
            s.write_all(&asset.bytes)
        }
        None => simple(s, 404, "Not Found", ""),
    }
}

fn mime_of(file: &Path) -> &'static str {
    match file.extension().map(|e| e.to_string_lossy().to_lowercase()).as_deref() {
        Some("mp4" | "m4v" | "mov") => "video/mp4",
        Some("m4a") => "audio/mp4",
        Some("webm") => "video/webm",
        Some("ogg" | "oga" | "opus") => "audio/ogg",
        Some("ogv") => "video/ogg",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("flac") => "audio/flac",
        Some("aac") => "audio/aac",
        _ => "application/octet-stream",
    }
}

fn serve_file(s: &mut dyn Write, req: &Request, file: &Path) -> std::io::Result<()> {
    let Some(meta) = std::fs::metadata(file).ok().filter(|m| m.is_file()) else { return simple(s, 404, "Not Found", "") };
    let size = meta.len();
    let (mut start, mut end) = (0u64, size.saturating_sub(1));
    let range = req.headers.get("range").and_then(|r| r.trim().strip_prefix("bytes=")).and_then(|r| r.split_once('-'));
    if let Some((a, b)) = range {
        let (a, b) = (a.trim(), b.trim());
        if let Ok(v) = a.parse::<u64>() {
            start = v;
        }
        if let Ok(v) = b.parse::<u64>() {
            end = v.min(end);
        }
        if a.is_empty() {
            if let Ok(v) = b.parse::<u64>() {
                start = size.saturating_sub(v);
                end = size.saturating_sub(1);
            }
        }
        if start > end || size == 0 {
            return head(s, 416, "Range Not Satisfiable", &[("Content-Range", format!("bytes */{size}")), ("Content-Length", "0".into())]);
        }
    }
    let len = if size == 0 { 0 } else { end - start + 1 };
    let mut headers = vec![
        ("Content-Type", mime_of(file).to_string()),
        ("Accept-Ranges", "bytes".into()),
        ("Content-Length", len.to_string()),
        ("Cache-Control", "no-store".into()),
    ];
    if range.is_some() {
        headers.push(("Content-Range", format!("bytes {start}-{end}/{size}")));
    }
    if range.is_some() {
        head(s, 206, "Partial Content", &headers)?;
    } else {
        head(s, 200, "OK", &headers)?;
    }
    if req.method == "HEAD" || len == 0 {
        return Ok(());
    }
    let mut f = File::open(file)?;
    f.seek(SeekFrom::Start(start))?;
    std::io::copy(&mut f.take(len), s)?;
    Ok(())
}

fn pipe(s: &mut dyn Write, args: &[String], content_type: &str) -> std::io::Result<()> {
    let mut ff = match proc::spawn(media::ffmpeg(), args, true, true) {
        Ok(ff) => ff,
        Err(e) => return simple(s, 500, "Internal Server Error", &e.message),
    };
    let errors = proc::drain(ff.stderr.take());
    let result = (|| {
        head(s, 200, "OK", &[("Content-Type", content_type.to_string()), ("Cache-Control", "no-store".into())])?;
        if let Some(mut out) = ff.stdout.take() {
            std::io::copy(&mut out, s)?;
        }
        Ok(())
    })();
    // The player hung up (seek, next file) or FFmpeg finished: either way it is done.
    proc::kill(&mut ff);
    if let Ok(text) = errors.join() {
        let text = String::from_utf8_lossy(&text);
        if result.is_ok() && !text.trim().is_empty() {
            eprintln!("[ffmpeg] {}", text.trim());
        }
    }
    result
}
