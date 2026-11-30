'use strict';
// Builds the native shell (src-tauri, Tauri v2) into build/host/OrcaPlayer.exe. The interface
// (src/renderer) is embedded in the exe. Needs Rust and, on Windows, the Visual Studio C++ Build Tools.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');
const out = path.join(root, 'build', 'host');
const exe = process.platform === 'win32' ? 'OrcaPlayer.exe' : 'orcaplayer';

try {
  execSync('npx tauri build --no-bundle', { cwd: root, stdio: 'inherit' });
} catch { console.error('Building the native shell failed.'); process.exit(1); }

const built = [exe, exe.toLowerCase()].map((f) => path.join(root, 'src-tauri', 'target', 'release', f)).find((f) => fs.existsSync(f));
if (!built) { console.error('src-tauri/target/release has no OrcaPlayer executable.'); process.exit(1); }

// Start clean: the WebView2 shell's DLLs are not used any more.
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(built, path.join(out, exe));
console.log(`Built ${path.relative(root, path.join(out, exe))} (${(fs.statSync(built).size / 1e6).toFixed(1)} MB)`);
