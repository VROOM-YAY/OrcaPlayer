'use strict';
// Media core: probing, playback planning, the local stream server, subtitles and conversion.
// Plays the role of VLC's access + demux + decode layers, using FFmpeg as the codec engine.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const unpacked = (p) => p.replace('app.asar', 'app.asar.unpacked');
const FFMPEG = unpacked(require('ffmpeg-static'));
const FFPROBE = unpacked(require('ffprobe-static').path);

const URL_RE = /^(https?|rtsps?|rtmps?|mms|udp|rtp|srt):\/\//i;
const isUrl = (s) => URL_RE.test(s);
const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text', 'microdvd', 'subviewer']);
const SUB_EXT = ['.srt', '.vtt', '.ass', '.ssa', '.sub'];
const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.m4a': 'audio/mp4', '.webm': 'video/webm',
  '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.ogv': 'video/ogg', '.opus': 'audio/ogg', '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav', '.flac': 'audio/flac', '.aac': 'audio/aac',
};

const token = crypto.randomBytes(24).toString('hex');
const probed = new Map();
let port = 0;

function assertInput(input) {
  if (typeof input !== 'string' || !(isUrl(input) || path.isAbsolute(input))) {
    throw new Error('That does not look like a file or a supported stream address.');
  }
}

function run(bin, args, { timeout = 30000, maxBuffer = 64 * 1024 * 1024, encoding = 'utf8' } = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer, encoding, windowsHide: true }, (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || ''); reject(err); } else resolve(stdout);
    });
  });
}

function fps(rate) {
  const [n, d] = String(rate || '0/1').split('/').map(Number);
  return d ? n / d : 0;
}

function plan(info, ext) {
  const v = info.video;
  const a = info.audio[0];
  const h264ok = v && v.codec === 'h264' && /^yuvj?420p$/.test(v.pixFmt || '');
  const videoOk = !v || h264ok || ['vp8', 'vp9', 'av1'].includes(v.codec);
  const audioOk = !a || ['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(a.codec) || (a.codec.startsWith('pcm_') && ext === '.wav');
  const f = info.formatName;
  const containerOk = /mp4|mov/.test(f) || (f.includes('webm') && ext === '.webm') || /^(ogg|mp3|wav|flac|aac)$/.test(f);
  if (!info.isUrl && containerOk && videoOk && audioOk) return 'direct';
  return !v || h264ok ? 'remux' : 'transcode';
}

async function probe(input) {
  assertInput(input);
  const raw = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-show_chapters', input], { timeout: 45000 })
    .catch((e) => {
      // A string code such as ENOENT means ffprobe itself never started, which says nothing about the file.
      if (typeof e.code === 'string') throw new Error('OrcaPlayer could not start its media engine. Try reinstalling it, or moving it to a folder with a shorter path.');
      throw new Error(isUrl(input) ? 'Could not reach that stream.' : "This file is damaged or isn't a media file.");
    });
  const j = JSON.parse(raw);
  const fmt = j.format || {};
  const tags = fmt.tags || {};
  const pick = (o, k) => { for (const key of Object.keys(o || {})) if (key.toLowerCase() === k) return o[key]; return ''; };
  const streams = j.streams || [];
  const art = streams.find((s) => s.codec_type === 'video' && s.disposition && s.disposition.attached_pic);
  const vs = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const ext = isUrl(input) ? '' : path.extname(input).toLowerCase();
  const rotation = vs ? ((vs.side_data_list || []).find((d) => d.rotation !== undefined) || {}).rotation || 0 : 0;
  const mapTrack = (s, ord) => ({
    index: s.index, ord, codec: s.codec_name || 'unknown', language: pick(s.tags, 'language'), title: pick(s.tags, 'title'),
    channels: s.channels || 0, sampleRate: Number(s.sample_rate) || 0, isDefault: !!(s.disposition && s.disposition.default),
  });
  const info = {
    input,
    isUrl: isUrl(input),
    name: pick(tags, 'title') || (isUrl(input) ? input : path.basename(input)),
    artist: pick(tags, 'artist'),
    album: pick(tags, 'album'),
    duration: Number(fmt.duration) || 0,
    startTime: Number(fmt.start_time) || 0,
    formatName: fmt.format_name || '',
    formatLong: fmt.format_long_name || '',
    bitRate: Number(fmt.bit_rate) || 0,
    size: Number(fmt.size) || 0,
    video: vs ? {
      index: vs.index, codec: vs.codec_name, width: vs.width, height: vs.height, pixFmt: vs.pix_fmt,
      fps: fps(vs.avg_frame_rate) || fps(vs.r_frame_rate), rotation,
      interlaced: !!vs.field_order && !['progressive', 'unknown'].includes(vs.field_order),
    } : null,
    audio: streams.filter((s) => s.codec_type === 'audio').map(mapTrack),
    subs: streams.filter((s) => s.codec_type === 'subtitle').map((s, i) => ({ ...mapTrack(s, i), text: TEXT_SUBS.has(s.codec_name) })),
    chapters: (j.chapters || []).map((c) => ({ start: Number(c.start_time), end: Number(c.end_time), title: pick(c.tags, 'title') })),
    hasArt: !!art,
    artIndex: art ? art.index : null,
    sidecars: isUrl(input) ? [] : findSidecars(input),
  };
  if (!info.video && !info.audio.length) throw new Error('This file has no sound or picture that can be played.');
  info.mode = plan(info, ext);
  info.canCopyVideo = !!info.video && info.video.codec === 'h264' && /^yuvj?420p$/.test(info.video.pixFmt || '');
  probed.set(input, info);
  return info;
}

function findSidecars(file) {
  const dir = path.dirname(file);
  const base = path.basename(file, path.extname(file)).toLowerCase();
  try {
    return fs.readdirSync(dir)
      .filter((n) => SUB_EXT.includes(path.extname(n).toLowerCase()) && n.toLowerCase().startsWith(base))
      .map((n) => path.join(dir, n));
  } catch { return []; }
}

let encoderPromise;
function encoder() {
  if (encoderPromise) return encoderPromise;
  const options = [
    ['h264_nvenc', ['-preset', 'p2', '-rc', 'vbr', '-cq', '23', '-b:v', '0']],
    ['h264_qsv', ['-preset', 'veryfast', '-global_quality', '23']],
    ['h264_amf', ['-quality', 'speed', '-rc', 'cqp', '-qp_i', '23', '-qp_p', '23']],
  ];
  encoderPromise = (async () => {
    for (const [name, args] of options) {
      try {
        await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:s=256x256:d=0.2', '-pix_fmt', 'yuv420p', '-c:v', name, '-f', 'null', '-'], { timeout: 8000 });
        return { name, args };
      } catch { /* not available on this machine */ }
    }
    return { name: 'libx264', args: ['-preset', 'veryfast', '-crf', '21'] };
  })();
  return encoderPromise;
}

async function streamArgs(info, q) {
  const start = Math.max(0, Number(q.get('start')) || 0);
  const mode = q.get('mode') === 'remux' && !q.get('deint') ? 'remux' : 'transcode';
  const audio = info.audio[Number(q.get('audio')) || 0];
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  if (/^https?:/i.test(info.input)) args.push('-reconnect', '1', '-reconnect_streamed', '1');
  if (start > 0) args.push('-ss', start.toFixed(3));
  args.push('-i', info.input);
  if (info.video) {
    args.push('-map', `0:${info.video.index}`);
    if (mode === 'remux') {
      args.push('-c:v', 'copy');
    } else {
      const enc = await encoder();
      const filters = [q.get('deint') ? 'yadif' : '', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', 'format=yuv420p'].filter(Boolean);
      args.push('-vf', filters.join(','), '-c:v', enc.name, ...enc.args, '-g', '48');
    }
  }
  if (audio) {
    args.push('-map', `0:${audio.index}`);
    if (audio.codec === 'aac' && audio.channels <= 2) args.push('-c:a', 'copy');
    else args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-ar', '48000');
  }
  args.push('-sn', '-dn', '-max_muxing_queue_size', '4096', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '1000000', '-f', 'mp4', 'pipe:1');
  return args;
}

// Remuxed video can only start on a keyframe, so seeking has to land on one to keep the clock exact.
async function seekPoint(input, t) {
  const info = probed.get(input);
  if (!info || !info.video || t <= 0) return Math.max(0, t);
  const abs = t + info.startTime;
  for (const windowSize of [20, 120]) {
    const from = Math.max(0, abs - windowSize);
    const out = await run(FFPROBE, ['-v', 'error', '-select_streams', String(info.video.index), '-skip_frame', 'nokey', '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'csv=p=0', '-read_intervals', `${from}%${abs + 0.05}`, input], { timeout: 15000 }).catch(() => '');
    const frames = out.split(/\r?\n/).map((l) => parseFloat(l)).filter((n) => Number.isFinite(n) && n <= abs + 0.01);
    if (frames.length) return Math.max(0, frames[frames.length - 1] - info.startTime);
  }
  return 0;
}

function serveFile(req, res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); res.end(); return; }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    let start = 0;
    let end = st.size - 1;
    if (m) {
      if (m[1]) start = Number(m[1]);
      if (m[2]) end = Math.min(Number(m[2]), end);
      if (!m[1] && m[2]) { start = Math.max(0, st.size - Number(m[2])); end = st.size - 1; }
      if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); res.end(); return; }
    }
    res.writeHead(m ? 206 : 200, {
      'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
      ...(m ? { 'Content-Range': `bytes ${start}-${end}/${st.size}` } : {}),
    });
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = fs.createReadStream(file, { start, end });
    stream.pipe(res);
    res.on('close', () => stream.destroy());
  });
}

function pipeFfmpeg(res, args, type) {
  const ff = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let errors = '';
  ff.stderr.on('data', (d) => { errors = (errors + d).slice(-2000); });
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  ff.stdout.pipe(res);
  ff.on('error', () => res.destroy());
  ff.on('close', (code) => { if (code && !res.destroyed && errors) console.error('[ffmpeg]', errors.trim()); });
  res.on('close', () => { if (ff.exitCode === null) ff.kill('SIGKILL'); });
}

function startServer() {
  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const url = new URL(req.url, 'http://127.0.0.1');
    const q = url.searchParams;
    const info = probed.get(q.get('input'));
    if (q.get('t') !== token || !info) { res.writeHead(403); res.end(); return; }
    try {
      if (url.pathname === '/file' && !info.isUrl) return serveFile(req, res, info.input);
      if (url.pathname === '/stream') return pipeFfmpeg(res, await streamArgs(info, q), 'video/mp4');
      if (url.pathname === '/art' && info.hasArt) {
        return pipeFfmpeg(res, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', info.input, '-map', `0:${info.artIndex}`, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'], 'image/jpeg');
      }
      res.writeHead(404); res.end();
    } catch (e) { res.writeHead(500); res.end(e.message); }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => { port = server.address().port; resolve(); });
  });
}

const serverInfo = () => ({ base: `http://127.0.0.1:${port}`, token });

function collect(args, timeout = 180000) {
  return run(FFMPEG, args, { timeout, maxBuffer: 32 * 1024 * 1024 });
}

// Every subtitle source is normalised to SRT text, so the player only needs one parser.
async function subtitleFile(file) {
  const bytes = fs.readFileSync(file);
  let utf8 = true;
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { utf8 = false; }
  const charset = utf8 ? [] : ['-sub_charenc', 'CP1252'];
  return collect(['-hide_banner', '-loglevel', 'error', '-nostdin', ...charset, '-i', file, '-map', '0:s:0', '-f', 'srt', 'pipe:1'], 30000);
}

const subtitleEmbedded = (input, index) => {
  assertInput(input);
  return collect(['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', input, '-map', `0:${Number(index)}`, '-f', 'srt', 'pipe:1']);
};

const PRESETS = {
  mp4: ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'],
  mp3: ['-vn', '-c:a', 'libmp3lame', '-q:a', '2'],
  flac: ['-vn', '-c:a', 'flac'],
};

let converting = null;
function convert({ input, output, preset }, onProgress) {
  assertInput(input);
  if (converting) throw new Error('A conversion is already running.');
  const info = probed.get(input);
  const total = info ? info.duration : 0;
  return new Promise((resolve, reject) => {
    const ff = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', input, ...PRESETS[preset], '-progress', 'pipe:1', '-nostats', output], { windowsHide: true });
    converting = ff;
    let errors = '';
    ff.stderr.on('data', (d) => { errors = (errors + d).slice(-1000); });
    ff.stdout.on('data', (d) => {
      const m = /out_time_us=(\d+)/.exec(String(d));
      if (m && total) onProgress(Math.min(1, Number(m[1]) / 1e6 / total));
    });
    ff.on('error', reject);
    ff.on('close', (code, signal) => {
      converting = null;
      if (code === 0) resolve(output);
      else {
        if (signal) fs.rm(output, { force: true }, () => {});
        reject(new Error(signal ? 'Conversion cancelled.' : errors.trim() || 'Conversion failed.'));
      }
    });
  });
}
const cancelConvert = () => { if (converting) converting.kill('SIGKILL'); };

module.exports = {
  startServer, serverInfo, probe, seekPoint, subtitleFile, subtitleEmbedded, convert, cancelConvert, encoder, isUrl, SUB_EXT,
};
