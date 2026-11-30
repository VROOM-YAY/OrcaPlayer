'use strict';
// Builds the app icon, in-app logo, and custom black & white NSIS setup bitmaps
// from assets/orca-logo.png. Run with `npm run icon`.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'assets', 'orca-logo.png')).toString('base64');

function toBmp24(nativeImg, width, height) {
  const img = nativeImg.resize({ width, height, quality: 'best' });
  const bgra = img.toBitmap();
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowStride * height;
  const buf = Buffer.alloc(54 + pixelBytes);

  // BITMAPFILEHEADER (14 bytes)
  buf.write('BM', 0, 2, 'ascii');
  buf.writeUInt32LE(54 + pixelBytes, 2);
  buf.writeUInt32LE(54, 10);

  // BITMAPINFOHEADER (40 bytes)
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22); // positive = bottom-up
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(0, 30); // BI_RGB
  buf.writeUInt32LE(pixelBytes, 34);
  buf.writeInt32LE(2835, 38);
  buf.writeInt32LE(2835, 42);

  for (let y = 0; y < height; y++) {
    const srcRow = height - 1 - y;
    const dstRowStart = 54 + y * rowStride;
    for (let x = 0; x < width; x++) {
      const srcIdx = (srcRow * width + x) * 4;
      const dstIdx = dstRowStart + x * 3;
      buf[dstIdx] = bgra[srcIdx];     // B
      buf[dstIdx + 1] = bgra[srcIdx + 1]; // G
      buf[dstIdx + 2] = bgra[srcIdx + 2]; // R
    }
  }
  return buf;
}

const iconPage = `<!doctype html><style>
html, body { margin: 0; background: transparent; overflow: hidden; }
.disc { position: absolute; inset: 0; border-radius: 50%; background: #fff; overflow: hidden; }
.disc img { position: absolute; left: 50%; top: 50%; width: 104%; height: 104%; transform: translate(-50%, -50%); }
.ring { position: absolute; inset: 0; border-radius: 50%; box-shadow: inset 0 0 0 10px #000; }
</style><div class="disc"><img src="data:image/png;base64,${source}"></div><div class="ring"></div>`;

const headerPage = `<!doctype html><style>
* { box-sizing: border-box; margin: 0; }
html, body { width: 150px; height: 57px; background: #0c0c0c; overflow: hidden; font-family: "Segoe UI", system-ui, sans-serif; }
.wrap { position: relative; width: 150px; height: 57px; display: flex; align-items: center; justify-content: flex-end; padding-right: 14px; }
.waves { position: absolute; left: 0; right: 0; bottom: 0; width: 150px; height: 28px; opacity: 0.9; }
.badge { position: relative; z-index: 2; width: 38px; height: 38px; border-radius: 50%; background: #fff; overflow: hidden; box-shadow: 0 0 0 1.5px #2e2e2e, inset 0 0 0 2px #000; }
.badge img { position: absolute; left: 50%; top: 50%; width: 104%; height: 104%; transform: translate(-50%, -50%); }
</style>
<div class="wrap">
  <svg class="waves" viewBox="0 0 300 56" preserveAspectRatio="none">
    <path d="M0 38c35-14 70-14 105 0s70 14 105 0 60-14 90-4v22H0z" fill="#151515"/>
    <path d="M0 44c40-10 80-10 120 0s80 10 120 0 40-8 60-2" fill="none" stroke="#262626" stroke-width="1.2"/>
  </svg>
  <div class="badge"><img src="data:image/png;base64,${source}"></div>
</div>`;

const sidebarPage = (tag) => `<!doctype html><style>
* { box-sizing: border-box; margin: 0; }
html, body { width: 164px; height: 314px; background: #0a0a0a; color: #fff; overflow: hidden; font-family: "Segoe UI", system-ui, sans-serif; }
.panel { position: relative; width: 164px; height: 314px; border-right: 1px solid #2e2e2e; display: flex; flex-direction: column; align-items: center; padding-top: 52px; }
.halo { width: 96px; height: 96px; border-radius: 50%; border: 1px solid #262626; display: grid; place-items: center; background: #111; }
.disc { position: relative; width: 80px; height: 80px; border-radius: 50%; background: #fff; overflow: hidden; box-shadow: inset 0 0 0 3px #000; }
.disc img { position: absolute; left: 50%; top: 50%; width: 104%; height: 104%; transform: translate(-50%, -50%); }
.brand { margin-top: 16px; font-size: 19px; font-weight: 700; letter-spacing: -0.4px; color: #fff; }
.sub { margin-top: 3px; font-size: 11px; color: #8c8c8c; }
.pill { margin-top: 14px; padding: 3px 10px; border-radius: 999px; background: #161616; border: 1px solid #2e2e2e; font-size: 9px; font-weight: 700; letter-spacing: 1.4px; color: #cfcfcf; }
.waves { position: absolute; left: 0; right: 1px; bottom: 0; width: 163px; height: 84px; }
</style>
<div class="panel">
  <div class="halo"><div class="disc"><img src="data:image/png;base64,${source}"></div></div>
  <div class="brand">OrcaPlayer</div>
  <div class="sub">Media Player</div>
  <div class="pill">${tag}</div>
  <svg class="waves" viewBox="0 0 326 168" preserveAspectRatio="none">
    <path d="M0 88c42-26 84-26 126 0s84 26 126 0 50-18 74-6v86H0z" fill="#121212"/>
    <path d="M0 116c46-22 92-22 138 0s92 22 138 0 34-12 50-4v56H0z" fill="#1b1b1b"/>
    <path d="M0 116c46-22 92-22 138 0s92 22 138 0 34-12 50-4" fill="none" stroke="#2e2e2e" stroke-width="1.5"/>
  </svg>
</div>`;

async function render(win, html, width, height) {
  win.setContentSize(width, height);
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  await new Promise((r) => setTimeout(r, 250));
  return win.webContents.capturePage();
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 512, height: 512, show: false, transparent: true, frame: false, useContentSize: true, webPreferences: { offscreen: true } });

  const iconImg = await render(win, iconPage, 512, 512);
  const png = iconImg.resize({ width: 512, height: 512, quality: 'best' }).toPNG();
  for (const target of ['build/icon.png', 'src/renderer/assets/orca.png']) {
    const file = path.join(root, target);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, png);
  }

  const headerImg = await render(win, headerPage, 150, 57);
  fs.writeFileSync(path.join(root, 'build', 'installerHeader.bmp'), toBmp24(headerImg, 150, 57));

  const sidebarImg = await render(win, sidebarPage('SETUP'), 164, 314);
  fs.writeFileSync(path.join(root, 'build', 'installerSidebar.bmp'), toBmp24(sidebarImg, 164, 314));

  const unSidebarImg = await render(win, sidebarPage('UNINSTALL'), 164, 314);
  fs.writeFileSync(path.join(root, 'build', 'uninstallerSidebar.bmp'), toBmp24(unSidebarImg, 164, 314));

  app.quit();
});
