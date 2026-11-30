//! Media core: probing, playback planning, subtitles and conversion. Plays the role of VLC's
//! access + demux + decode layers, using FFmpeg as the codec engine.
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::{json, Map, Value};

use crate::proc::{self, strings, RunError};

pub static FFMPEG: OnceLock<PathBuf> = OnceLock::new();
pub static FFPROBE: OnceLock<PathBuf> = OnceLock::new();

pub fn ffmpeg() -> &'static Path {
    FFMPEG.get().map(|p| p.as_path()).unwrap_or(Path::new("ffmpeg"))
}
pub fn ffprobe() -> &'static Path {
    FFPROBE.get().map(|p| p.as_path()).unwrap_or(Path::new("ffprobe"))
}

pub struct Track {
    pub index: i64,
    pub codec: String,
    pub channels: i64,
}

pub struct MediaInfo {
    pub input: String,
    pub is_url: bool,
    pub duration: f64,
    pub start_time: f64,
    pub has_video: bool,
    pub video_index: i64,
    pub audio: Vec<Track>,
    pub has_art: bool,
    pub art_index: i64,
}

static PROBED: OnceLock<Mutex<HashMap<String, Arc<MediaInfo>>>> = OnceLock::new();
fn probed() -> &'static Mutex<HashMap<String, Arc<MediaInfo>>> {
    PROBED.get_or_init(|| Mutex::new(HashMap::new()))
}

const TEXT_SUBS: &[&str] = &["subrip", "srt", "ass", "ssa", "webvtt", "mov_text", "text", "microdvd", "subviewer"];
pub const SUB_EXT: &[&str] = &["srt", "vtt", "ass", "ssa", "sub"];

pub fn is_url(s: &str) -> bool {
    let lower = s.to_lowercase();
    ["http://", "https://", "rtsp://", "rtsps://", "rtmp://", "rtmps://", "mms://", "udp://", "rtp://", "srt://"]
        .iter()
        .any(|p| lower.starts_with(p))
}

pub fn get(input: &str) -> Option<Arc<MediaInfo>> {
    probed().lock().unwrap().get(input).cloned()
}

fn assert_input(input: &str) -> Result<(), String> {
    if input.is_empty() || !(is_url(input) || Path::new(input).is_absolute()) {
        return Err("That does not look like a file or a supported stream address.".into());
    }
    Ok(())
}

// ─── Loose JSON access with JavaScript-like conversions ───
fn str_of(v: &Value, key: &str) -> String {
    match v.get(key) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    }
}
fn has(v: &Value, key: &str) -> bool {
    !matches!(v.get(key), None | Some(Value::Null))
}
/// Number(x) || 0
fn num(v: &Value, key: &str) -> f64 {
    let n = match v.get(key) {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.trim().parse::<f64>().unwrap_or(0.0),
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        _ => 0.0,
    };
    if n.is_finite() {
        n
    } else {
        0.0
    }
}
fn arr<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key).and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])
}
fn pick(tags: Option<&Value>, k: &str) -> String {
    let Some(Value::Object(m)) = tags else { return String::new() };
    m.iter().find(|(key, _)| key.to_lowercase() == k).map(|(_, v)| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).unwrap_or_default()
}
fn fps(rate: &str) -> f64 {
    let rate = if rate.is_empty() { "0/1" } else { rate };
    let mut parts = rate.split('/');
    match (parts.next().and_then(|n| n.parse::<f64>().ok()), parts.next().and_then(|d| d.parse::<f64>().ok())) {
        (Some(n), Some(d)) if d != 0.0 => {
            let r = n / d;
            if r.is_nan() {
                0.0
            } else {
                r
            }
        }
        _ => 0.0,
    }
}
fn disp(stream: &Value, key: &str) -> bool {
    stream.get("disposition").map(|d| num(d, key) != 0.0).unwrap_or(false)
}
fn yuv420(pix: &str) -> bool {
    pix == "yuv420p" || pix == "yuvj420p"
}

fn plan(info: &Value, ext: &str) -> &'static str {
    let v = info.get("video").filter(|v| !v.is_null());
    let a = info["audio"].as_array().and_then(|a| a.first());
    let vcodec = v.map(|v| str_of(v, "codec")).unwrap_or_default();
    let h264ok = v.is_some() && vcodec == "h264" && yuv420(&v.map(|v| str_of(v, "pixFmt")).unwrap_or_default());
    let video_ok = v.is_none() || h264ok || ["vp8", "vp9", "av1"].contains(&vcodec.as_str());
    let ac = a.map(|a| str_of(a, "codec")).unwrap_or_default();
    let audio_ok = a.is_none() || ["aac", "mp3", "opus", "vorbis", "flac"].contains(&ac.as_str()) || (ac.starts_with("pcm_") && ext == ".wav");
    let f = str_of(info, "formatName");
    let container_ok = f.contains("mp4") || f.contains("mov") || (f.contains("webm") && ext == ".webm") || ["ogg", "mp3", "wav", "flac", "aac"].contains(&f.as_str());
    if !info["isUrl"].as_bool().unwrap_or(false) && container_ok && video_ok && audio_ok {
        return "direct";
    }
    if v.is_none() || h264ok {
        "remux"
    } else {
        "transcode"
    }
}

pub fn probe(input: &str) -> Result<Value, String> {
    assert_input(input)?;
    let url = is_url(input);
    let args = strings(&["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-show_chapters", input]);
    let raw = proc::run(ffprobe(), &args, 45_000).map_err(|e: RunError| {
        if e.start_failed {
            "OrcaPlayer could not start its media engine. Try reinstalling it, or moving it to a folder with a shorter path.".to_string()
        } else if url {
            "Could not reach that stream.".to_string()
        } else {
            "This file is damaged or isn't a media file.".to_string()
        }
    })?;
    let j: Value = serde_json::from_str(&raw).unwrap_or(Value::Object(Map::new()));
    let empty = Value::Object(Map::new());
    let fmt = j.get("format").unwrap_or(&empty);
    let tags = fmt.get("tags");
    let streams = arr(&j, "streams");
    let art = streams.iter().find(|s| str_of(s, "codec_type") == "video" && disp(s, "attached_pic"));
    let vs = streams.iter().find(|s| str_of(s, "codec_type") == "video" && !disp(s, "attached_pic"));
    let ext = if url { String::new() } else { Path::new(input).extension().map(|e| format!(".{}", e.to_string_lossy().to_lowercase())).unwrap_or_default() };

    let rotation = vs.and_then(|vs| arr(vs, "side_data_list").iter().find(|sd| has(sd, "rotation")).map(|sd| num(sd, "rotation"))).unwrap_or(0.0);

    let map_track = |s: &Value, ord: usize| {
        json!({
            "index": num(s, "index") as i64, "ord": ord,
            "codec": if has(s, "codec_name") { str_of(s, "codec_name") } else { "unknown".into() },
            "language": pick(s.get("tags"), "language"), "title": pick(s.get("tags"), "title"),
            "channels": num(s, "channels") as i64, "sampleRate": num(s, "sample_rate"),
            "isDefault": disp(s, "default"),
        })
    };

    let mut audio = Vec::new();
    let mut tracks = Vec::new();
    let mut subs = Vec::new();
    for s in streams {
        match str_of(s, "codec_type").as_str() {
            "audio" => {
                audio.push(map_track(s, audio.len()));
                tracks.push(Track {
                    index: num(s, "index") as i64,
                    codec: if has(s, "codec_name") { str_of(s, "codec_name") } else { "unknown".into() },
                    channels: num(s, "channels") as i64,
                });
            }
            "subtitle" => {
                let mut t = map_track(s, subs.len());
                t["text"] = json!(TEXT_SUBS.contains(&str_of(s, "codec_name").as_str()));
                subs.push(t);
            }
            _ => {}
        }
    }

    let chapters: Vec<Value> = arr(&j, "chapters")
        .iter()
        .map(|c| json!({ "start": num(c, "start_time"), "end": num(c, "end_time"), "title": pick(c.get("tags"), "title") }))
        .collect();

    let video = vs.map(|vs| {
        let field_order = str_of(vs, "field_order");
        let mut f = fps(&str_of(vs, "avg_frame_rate"));
        if f == 0.0 {
            f = fps(&str_of(vs, "r_frame_rate"));
        }
        json!({
            "index": num(vs, "index") as i64,
            "codec": if has(vs, "codec_name") { json!(str_of(vs, "codec_name")) } else { Value::Null },
            "width": num(vs, "width") as i64, "height": num(vs, "height") as i64,
            "pixFmt": if has(vs, "pix_fmt") { json!(str_of(vs, "pix_fmt")) } else { Value::Null },
            "fps": f, "rotation": rotation,
            "interlaced": !field_order.is_empty() && field_order != "progressive" && field_order != "unknown",
        })
    });

    let title = pick(tags, "title");
    let name = if !title.is_empty() {
        title
    } else if url {
        input.to_string()
    } else {
        Path::new(input).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
    };
    let mut info = json!({
        "input": input, "isUrl": url, "name": name,
        "artist": pick(tags, "artist"), "album": pick(tags, "album"),
        "duration": num(fmt, "duration"), "startTime": num(fmt, "start_time"),
        "formatName": str_of(fmt, "format_name"), "formatLong": str_of(fmt, "format_long_name"),
        "bitRate": num(fmt, "bit_rate"), "size": num(fmt, "size"),
        "video": video.clone().unwrap_or(Value::Null), "audio": audio, "subs": subs, "chapters": chapters,
        "hasArt": art.is_some(), "artIndex": art.map(|a| json!(num(a, "index") as i64)).unwrap_or(Value::Null),
        "sidecars": if url { Vec::new() } else { find_sidecars(input) },
    });
    if video.is_none() && tracks.is_empty() {
        return Err("This file has no sound or picture that can be played.".into());
    }
    info["mode"] = json!(plan(&info, &ext));
    info["canCopyVideo"] = json!(video.as_ref().map(|v| str_of(v, "codec") == "h264" && yuv420(&str_of(v, "pixFmt"))).unwrap_or(false));

    let result = MediaInfo {
        input: input.to_string(),
        is_url: url,
        duration: num(&info, "duration"),
        start_time: num(&info, "startTime"),
        has_video: video.is_some(),
        video_index: video.as_ref().map(|v| num(v, "index") as i64).unwrap_or(-1),
        audio: tracks,
        has_art: art.is_some(),
        art_index: art.map(|a| num(a, "index") as i64).unwrap_or(-1),
    };
    probed().lock().unwrap().insert(input.to_string(), Arc::new(result));
    Ok(info)
}

fn find_sidecars(file: &str) -> Vec<String> {
    let p = Path::new(file);
    let (Some(dir), Some(stem)) = (p.parent(), p.file_stem()) else { return Vec::new() };
    let stem = stem.to_string_lossy().to_lowercase();
    let mut list: Vec<String> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .map(|e| e.path())
                .filter(|f| {
                    let n = f.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
                    let e = f.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                    f.is_file() && SUB_EXT.contains(&e.as_str()) && n.starts_with(&stem)
                })
                .map(|f| f.to_string_lossy().to_string())
                .collect()
        })
        .unwrap_or_default();
    list.sort();
    list
}

// ─── Encoder selection ───
#[derive(Clone)]
pub struct Encoder {
    pub name: String,
    pub args: Vec<String>,
}

static ENCODER: OnceLock<Encoder> = OnceLock::new();
static ENCODER_LOCK: Mutex<()> = Mutex::new(());

/// The fastest H.264 encoder this machine has (GPU when available), found once.
pub fn encoder() -> Encoder {
    if let Some(e) = ENCODER.get() {
        return e.clone();
    }
    let _guard = ENCODER_LOCK.lock().unwrap();
    ENCODER.get_or_init(detect_encoder).clone()
}

pub fn warm_up_encoder() {
    std::thread::spawn(|| {
        encoder();
    });
}

fn detect_encoder() -> Encoder {
    let mut options: Vec<(&str, &[&str])> = Vec::new();
    if cfg!(target_os = "macos") {
        options.push(("h264_videotoolbox", &["-realtime", "1", "-b:v", "8M"]));
    } else {
        options.push(("h264_nvenc", &["-preset", "p2", "-rc", "vbr", "-cq", "23", "-b:v", "0"]));
        options.push(("h264_qsv", &["-preset", "veryfast", "-global_quality", "23"]));
        if cfg!(windows) {
            options.push(("h264_amf", &["-quality", "speed", "-rc", "cqp", "-qp_i", "23", "-qp_p", "23"]));
        }
    }
    for (name, args) in options {
        let test = strings(&["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=black:s=256x256:d=0.2", "-pix_fmt", "yuv420p", "-c:v", name, "-f", "null", "-"]);
        if proc::run(ffmpeg(), &test, 8000).is_ok() {
            return Encoder { name: name.into(), args: strings(args) };
        }
    }
    Encoder { name: "libx264".into(), args: strings(&["-preset", "veryfast", "-crf", "21"]) }
}

// ─── Stream arguments ───
pub fn stream_args(info: &MediaInfo, q: &HashMap<String, String>) -> Vec<String> {
    let start = q.get("start").and_then(|s| s.parse::<f64>().ok()).filter(|s| !s.is_nan()).unwrap_or(0.0).max(0.0);
    let deint = q.get("deint").map(|d| !d.is_empty()).unwrap_or(false);
    let mode = if q.get("mode").map(String::as_str) == Some("remux") && !deint { "remux" } else { "transcode" };
    let ord: i64 = q.get("audio").and_then(|a| a.parse().ok()).unwrap_or(0);
    let audio = if ord >= 0 { info.audio.get(ord as usize) } else { None };
    let mut args = strings(&["-hide_banner", "-loglevel", "error", "-nostdin"]);
    let lower = info.input.to_lowercase();
    if lower.starts_with("http:") || lower.starts_with("https:") {
        args.extend(strings(&["-reconnect", "1", "-reconnect_streamed", "1"]));
    }
    if start > 0.0 {
        args.extend(["-ss".to_string(), format!("{start:.3}")]);
    }
    args.extend(["-i".to_string(), info.input.clone()]);
    if info.has_video {
        args.extend(["-map".to_string(), format!("0:{}", info.video_index)]);
        if mode == "remux" {
            args.extend(strings(&["-c:v", "copy"]));
        } else {
            let enc = encoder();
            let mut filters = Vec::new();
            if deint {
                filters.push("yadif");
            }
            filters.push("scale=trunc(iw/2)*2:trunc(ih/2)*2");
            filters.push("format=yuv420p");
            args.extend(["-vf".to_string(), filters.join(","), "-c:v".to_string(), enc.name.clone()]);
            args.extend(enc.args);
            args.extend(strings(&["-g", "48"]));
        }
    }
    if let Some(a) = audio {
        args.extend(["-map".to_string(), format!("0:{}", a.index)]);
        if a.codec == "aac" && a.channels <= 2 {
            args.extend(strings(&["-c:a", "copy"]));
        } else {
            args.extend(strings(&["-c:a", "aac", "-b:a", "192k", "-ac", "2", "-ar", "48000"]));
        }
    }
    args.extend(strings(&["-sn", "-dn", "-max_muxing_queue_size", "4096", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-frag_duration", "1000000", "-f", "mp4", "pipe:1"]));
    args
}

pub fn art_args(info: &MediaInfo) -> Vec<String> {
    let mut a = strings(&["-hide_banner", "-loglevel", "error", "-nostdin", "-i"]);
    a.push(info.input.clone());
    a.extend(["-map".to_string(), format!("0:{}", info.art_index)]);
    a.extend(strings(&["-frames:v", "1", "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1"]));
    a
}

/// parseFloat: the longest numeric prefix.
fn leading_number(s: &str) -> Option<f64> {
    let s = s.trim();
    let mut end = 0;
    let bytes = s.as_bytes();
    let mut seen_dot = false;
    let mut seen_digit = false;
    while end < bytes.len() {
        let c = bytes[end] as char;
        if c.is_ascii_digit() {
            seen_digit = true;
        } else if c == '.' && !seen_dot {
            seen_dot = true;
        } else if (c == '+' || c == '-') && end == 0 {
        } else {
            break;
        }
        end += 1;
    }
    if !seen_digit {
        return None;
    }
    s[..end].parse().ok()
}

/// Remuxed video can only start on a keyframe, so seeking has to land on one to keep the clock exact.
pub fn seek_point(input: &str, t: f64) -> f64 {
    let Some(info) = get(input) else { return t.max(0.0) };
    if !info.has_video || t <= 0.0 {
        return t.max(0.0);
    }
    let abs = t + info.start_time;
    for window in [20.0, 120.0] {
        let from = (abs - window).max(0.0);
        let args = vec![
            "-v".into(),
            "error".into(),
            "-select_streams".into(),
            info.video_index.to_string(),
            "-skip_frame".into(),
            "nokey".into(),
            "-show_entries".into(),
            "frame=best_effort_timestamp_time".into(),
            "-of".into(),
            "csv=p=0".into(),
            "-read_intervals".into(),
            format!("{from}%{}", abs + 0.05),
            input.to_string(),
        ];
        let output = proc::run(ffprobe(), &args, 15_000).unwrap_or_default();
        let last = output.lines().filter_map(leading_number).filter(|n| *n <= abs + 0.01).last();
        if let Some(last) = last {
            return (last - info.start_time).max(0.0);
        }
    }
    0.0
}

// ─── Subtitles: every source is normalised to SRT text, so the player only needs one parser ───
pub fn subtitle_file(file: &str) -> Result<String, String> {
    let bytes = std::fs::read(file).map_err(|e| e.to_string())?;
    let mut args = strings(&["-hide_banner", "-loglevel", "error", "-nostdin"]);
    if std::str::from_utf8(&bytes).is_err() {
        args.extend(strings(&["-sub_charenc", "CP1252"]));
    }
    args.extend(["-i".to_string(), file.to_string()]);
    args.extend(strings(&["-map", "0:s:0", "-f", "srt", "pipe:1"]));
    proc::run(ffmpeg(), &args, 30_000).map_err(|e| e.message)
}

pub fn subtitle_embedded(input: &str, index: i64) -> Result<String, String> {
    assert_input(input)?;
    let mut args = strings(&["-hide_banner", "-loglevel", "error", "-nostdin", "-i"]);
    args.push(input.to_string());
    args.extend(["-map".to_string(), format!("0:{index}"), "-f".into(), "srt".into(), "pipe:1".into()]);
    proc::run(ffmpeg(), &args, 180_000).map_err(|e| e.message)
}

// ─── Conversion ───
fn preset(name: &str) -> Option<Vec<String>> {
    Some(strings(match name {
        "mp4" => &["-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"],
        "mp3" => &["-vn", "-c:a", "libmp3lame", "-q:a", "2"],
        "flac" => &["-vn", "-c:a", "flac"],
        _ => return None,
    }))
}

struct Converting {
    pid: u32,
    cancelled: bool,
}
static CONVERTING: Mutex<Option<Converting>> = Mutex::new(None);

/// Convert a file; blocks until done. `on_progress` gets 0..1.
pub fn convert_file(input: &str, output: &str, preset_name: &str, on_progress: impl Fn(f64)) -> Result<String, String> {
    assert_input(input)?;
    let preset_args = preset(preset_name).ok_or("Unknown conversion preset.")?;
    let total = get(input).map(|i| i.duration).unwrap_or(0.0);
    let mut args = strings(&["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"]);
    args.push(input.to_string());
    args.extend(preset_args);
    args.extend(strings(&["-progress", "pipe:1", "-nostats"]));
    args.push(output.to_string());

    let mut child = {
        let mut slot = CONVERTING.lock().unwrap();
        if slot.is_some() {
            return Err("A conversion is already running.".into());
        }
        let child = proc::spawn(ffmpeg(), &args, true, true).map_err(|e| e.message)?;
        *slot = Some(Converting { pid: child.id(), cancelled: false });
        child
    };
    let err = child.stderr.take();
    let errors = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut e) = err {
            let _ = e.read_to_string(&mut text);
        }
        let text = text.trim().to_string();
        let start = text.len().saturating_sub(1000);
        text[text.char_indices().map(|(i, _)| i).find(|&i| i >= start).unwrap_or(text.len())..].to_string()
    });
    if let Some(out) = child.stdout.take() {
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            if let Some(us) = line.strip_prefix("out_time_us=").and_then(|v| v.trim().parse::<f64>().ok()) {
                if total > 0.0 {
                    on_progress((us / 1e6 / total).min(1.0));
                }
            }
        }
    }
    let status = child.wait();
    proc::done(&child);
    let cancelled = CONVERTING.lock().unwrap().take().map(|c| c.cancelled).unwrap_or(false);
    let text = errors.join().unwrap_or_default();
    match status {
        Ok(s) if s.success() && !cancelled => Ok(output.to_string()),
        _ => {
            if cancelled {
                let _ = std::fs::remove_file(output);
                Err("Conversion cancelled.".into())
            } else if !text.is_empty() {
                Err(text)
            } else {
                Err("Conversion failed.".into())
            }
        }
    }
}

pub fn cancel_convert() {
    let mut slot = CONVERTING.lock().unwrap();
    if let Some(c) = slot.as_mut() {
        c.cancelled = true;
        kill_pid(c.pid);
    }
}

fn kill_pid(pid: u32) {
    #[cfg(windows)]
    crate::win::kill_pid(pid);
    #[cfg(unix)]
    {
        let _ = std::process::Command::new("kill").arg(pid.to_string()).status();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plans() {
        let info = json!({ "isUrl": false, "formatName": "mov,mp4,m4a,3gp,3g2,mj2",
            "video": { "codec": "h264", "pixFmt": "yuv420p" }, "audio": [{ "codec": "aac" }] });
        assert_eq!(plan(&info, ".mp4"), "direct");
        let mkv = json!({ "isUrl": false, "formatName": "matroska,webm",
            "video": { "codec": "h264", "pixFmt": "yuv420p" }, "audio": [{ "codec": "ac3" }] });
        assert_eq!(plan(&mkv, ".mkv"), "remux");
        let hevc = json!({ "isUrl": false, "formatName": "matroska,webm",
            "video": { "codec": "hevc", "pixFmt": "yuv420p10le" }, "audio": [] });
        assert_eq!(plan(&hevc, ".mkv"), "transcode");
    }

    #[test]
    fn numbers() {
        assert_eq!(leading_number("12.5,extra"), Some(12.5));
        assert_eq!(leading_number("N/A"), None);
        assert_eq!(fps("30000/1001").round(), 30.0);
        assert!(is_url("HTTPS://x"));
    }
}
