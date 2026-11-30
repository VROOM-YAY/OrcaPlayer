'use strict';
// Copies FFmpeg and ffprobe for the target system into src-tauri/binaries, where the Linux
// (.deb / .rpm) and macOS (.dmg) bundles pick them up.
//   node scripts/stage-ffmpeg.js [x64|arm64]   (default: this machine's architecture)
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const arch = process.argv[2] || process.env.npm_config_arch || process.arch;
const plat = process.platform;
const out = path.join(root, 'src-tauri', 'binaries');
const ext = plat === 'win32' ? '.exe' : '';

const ffmpeg = path.join(root, 'node_modules', 'ffmpeg-static', `ffmpeg${ext}`);
const ffprobe = path.join(root, 'node_modules', 'ffprobe-static', 'bin', plat, arch, `ffprobe${ext}`);
for (const f of [ffmpeg, ffprobe]) {
  if (!fs.existsSync(f)) { console.error(`Missing ${path.relative(root, f)} (run npm ci, with npm_config_arch=${arch} for another architecture).`); process.exit(1); }
}
fs.mkdirSync(out, { recursive: true });
for (const [src, name] of [[ffmpeg, 'ffmpeg'], [ffprobe, 'ffprobe']]) {
  const dest = path.join(out, name);
  fs.copyFileSync(src, dest);
  fs.chmodSync(dest, 0o755);
  console.log(`Staged ${name} (${plat}-${arch}, ${(fs.statSync(dest).size / 1e6).toFixed(1)} MB)`);
}
const license = path.join(root, 'node_modules', 'ffmpeg-static', `ffmpeg${ext}.LICENSE`);
if (fs.existsSync(license)) fs.copyFileSync(license, path.join(out, 'FFmpeg-LICENSE.txt'));
