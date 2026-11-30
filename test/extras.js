'use strict';
// Checks for features the main suite skips: conversion, network playback, deinterlace, section loop, mini player.
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { launch } = require('./launch');

const dir = path.join(__dirname, 'media');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-extras-'));
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? `  [${detail}]` : ''}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { console.log('HARD TIMEOUT'); process.exit(3); }, 170000);

(async () => {
  // A plain HTTP server stands in for a network stream.
  const server = http.createServer((req, res) => {
    const file = path.join(dir, 'remux-h264-ac3.mkv');
    const size = fs.statSync(file).size;
    const m = /bytes=(\d+)-/.exec(req.headers.range || '');
    const start = m ? Number(m[1]) : 0;
    res.writeHead(m ? 206 : 200, { 'Accept-Ranges': 'bytes', 'Content-Length': size - start, ...(m ? { 'Content-Range': `bytes ${start}-${size - 1}/${size}` } : {}) });
    fs.createReadStream(file, { start }).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/clip.mkv`;

  const app = await launch({ userData: path.join(tmp, 'profile') });
  const { page } = app;
  await page.waitForFunction(() => window.__orca);

  // Conversion produces a file that probes as the requested format, at the original length.
  const source = path.join(dir, 'remux-h264-ac3.mkv');
  await page.evaluate((f) => window.orca.probe(f), source);
  for (const [preset, codec] of [['mp4', 'h264'], ['mp3', 'mp3'], ['flac', 'flac']]) {
    const output = path.join(tmp, `out.${preset}`);
    await page.evaluate(() => { window.__lastProgress = 0; if (!window.__progressHooked) { window.__progressHooked = true; window.orca.onConvertProgress((p) => { window.__lastProgress = p; }); } });
    await page.evaluate(([i, o, p]) => window.orca.testConvert(i, o, p), [source, output, preset]);
    const last = await page.evaluate(() => window.__lastProgress);
    const info = await page.evaluate((f) => window.orca.probe(f), output);
    const got = preset === 'mp4' ? info.video.codec : info.audio[0].codec;
    check(`convert to ${preset}`, got === codec && Math.abs(info.duration - 40) < 1 && last > 0.5, `${got}, ${info.duration.toFixed(1)} s, progress ${last.toFixed(2)}`);
  }

  const time = () => page.evaluate(() => window.__orca.video.currentTime);
  const playing = () => page.waitForFunction(() => { const v = window.__orca.video; return v.readyState >= 3 && !v.paused && v.currentTime > 0; }, null, { timeout: 25000 }).catch(() => {});
  const open = async (input) => {
    await page.evaluate(() => window.__orca.stop());
    await page.evaluate((f) => { const o = window.__orca; o.S.queue = []; o.addToQueue([f], true); }, input);
    await page.waitForFunction((f) => window.__orca.media && window.__orca.media.input === f, input, { timeout: 25000 }).catch(() => {});
    await playing();
  };

  await open(url);
  const n0 = await time();
  await wait(1500);
  check('plays from a link', (await time()) > n0 + 0.3, (await time()).toFixed(2));
  await page.evaluate(() => window.__orca.engine.seek(25));
  await page.waitForFunction(() => { const v = window.__orca.video; return v.readyState >= 3 && Math.abs(v.currentTime - 25) < 3; }, null, { timeout: 25000 }).catch(() => {});
  const n1 = await time();
  await wait(1200);
  check('seeks in a link', n1 > 22 && (await time()) > n1 + 0.3, (await time()).toFixed(2));
  await page.evaluate(() => window.__orca.stop());
  const refused = await page.evaluate(() => window.orca.probe('file:///C:/Windows/win.ini').then(() => 'accepted', () => 'refused'));
  check('refuses other address types', refused === 'refused', refused);

  await open(path.join(dir, 'sidecar.mp4'));
  await page.evaluate(() => window.__orca.engine.seek(10));
  await wait(500);
  await page.evaluate(() => window.__orca.setAbLoop());
  await wait(1500);
  await page.evaluate(() => window.__orca.setAbLoop());
  await wait(2600);
  const looped = await time();
  check('section loop stays inside the section', looped >= 10 && looped < 12.2, looped.toFixed(2));
  await page.evaluate(() => window.__orca.setAbLoop());

  await page.check('#deinterlace', { force: true }).catch(() => page.evaluate(() => { const d = document.querySelector('#deinterlace'); d.checked = true; d.onchange(); }));
  await wait(600);
  await playing();
  const d0 = await time();
  await wait(1500);
  check('deinterlace keeps playing', (await page.evaluate(() => window.__orca.engine.mode)) === 'transcode' && (await time()) > d0 + 0.3, (await time()).toFixed(2));

  const sizeOf = () => app.bounds();
  const before = await sizeOf();
  await page.mouse.move(300, 300);
  await page.keyboard.press('Control+m');
  await wait(500);
  const small = await sizeOf();
  // Windows rounds sizes at fractional display scaling, so allow a few pixels but not growth per toggle.
  check('mini player shrinks and stays on top', Math.abs(small.width - 480) <= 4 && small.top, `${small.width}x${small.height} top=${small.top}`);
  await page.keyboard.press('Control+m');
  await wait(500);
  const back = await sizeOf();
  check('mini player restores the window', Math.abs(back.width - before.width) <= 6 && !back.top, `before ${before.width}x${before.height}, after ${back.width}x${back.height} top=${back.top}`);
  for (let i = 0; i < 4; i += 1) { await page.keyboard.press('Control+m'); await wait(350); }
  const again = await sizeOf();
  check('repeated toggling does not keep resizing the window', Math.abs(again.width - back.width) <= 2, `${back.width} then ${again.width}`);

  await app.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
