'use strict';
// electron-builder "afterSign" hook. electron-builder is only used for its installer
// target: once it has laid out win-unpacked, this swaps the Electron runtime (about 500 MB on disk)
// for the native shell (Tauri, with the interface built in) and FFmpeg, before the installers are compressed.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b);
    else fs.copyFileSync(a, b);
  }
}

module.exports = async function replaceElectron(context) {
  const out = context.appOutDir;
  const host = path.join(root, 'build', 'host');
  if (!fs.existsSync(path.join(host, 'OrcaPlayer.exe'))) throw new Error('build/host/OrcaPlayer.exe is missing. Run "npm run build:host" first.');

  for (const name of fs.readdirSync(out)) fs.rmSync(path.join(out, name), { recursive: true, force: true });

  // electron-builder later puts elevate.exe (used for all-users installs) in resources/.
  fs.mkdirSync(path.join(out, 'resources'), { recursive: true });
  copyDir(host, out);
  fs.copyFileSync(path.join(root, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe'), path.join(out, 'ffmpeg.exe'));
  fs.copyFileSync(path.join(root, 'node_modules', 'ffprobe-static', 'bin', 'win32', 'x64', 'ffprobe.exe'), path.join(out, 'ffprobe.exe'));

  const licenses = path.join(out, 'licenses');
  fs.mkdirSync(licenses, { recursive: true });
  fs.copyFileSync(path.join(root, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe.LICENSE'), path.join(licenses, 'FFmpeg.txt'));
};
