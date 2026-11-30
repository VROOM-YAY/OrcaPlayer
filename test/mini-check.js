'use strict';
// Quick check: play/pause flash icon, and that the mini player's menu fits and can be exited.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch } = require('./launch');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shots = path.join(__dirname, 'shots');
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed += 1; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? `  [${detail}]` : ''}`); };
setTimeout(() => { console.log('HARD TIMEOUT'); process.exit(3); }, 90000);

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-mini-'));
  const app = await launch({ userData: path.join(tmp, 'profile') });
  const { page } = app;
  await page.waitForFunction(() => window.__orca);
  const file = path.join(__dirname, 'media', 'sidecar.mp4');
  await page.evaluate((f) => { const o = window.__orca; o.S.queue = []; o.addToQueue([f], true); }, file);
  await page.waitForFunction(() => { const v = window.__orca.video; return v.readyState >= 3 && !v.paused && v.currentTime > 0; }, null, { timeout: 20000 });

  // Click the middle to pause: the pause icon flashes.
  await page.mouse.click(590, 330);
  await wait(320);
  let flash = await page.evaluate(() => ({ show: document.querySelector('#play-flash').classList.contains('show'), icon: document.querySelector('#play-flash-icon').getAttribute('href'), paused: window.__orca.video.paused }));
  check('pause shows pause icon', flash.show && flash.icon === '#i-pause' && flash.paused, JSON.stringify(flash));
  await page.screenshot({ path: path.join(shots, 'flash-pause.png') });
  await wait(800);
  await page.keyboard.press(' ');
  await wait(80);
  flash = await page.evaluate(() => ({ show: document.querySelector('#play-flash').classList.contains('show'), icon: document.querySelector('#play-flash-icon').getAttribute('href'), paused: window.__orca.video.paused }));
  check('resume shows play icon', flash.show && flash.icon === '#i-play' && !flash.paused, JSON.stringify(flash));

  // Mini player.
  const before = await app.bounds();
  await page.keyboard.press('Control+m');
  await wait(700);
  await page.mouse.move(200, 150);
  await page.click('[data-menu="more"]');
  await wait(200);
  const fit = await page.evaluate(() => { const r = document.querySelector('#menu-more').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight, w: innerWidth, right: r.right }; });
  check('More menu fits inside the mini window', fit.top >= 0 && fit.bottom <= fit.h && fit.right <= fit.w, JSON.stringify(fit));
  await page.screenshot({ path: path.join(shots, 'mini-menu.png') });
  await page.keyboard.press('Escape');
  await wait(200);
  await page.mouse.move(200, 150);
  await page.screenshot({ path: path.join(shots, 'mini-controls.png') });
  const exitVisible = await page.isVisible('.mini-exit');
  check('exit button visible in mini player', exitVisible);
  await page.click('.mini-exit');
  await wait(700);
  const back = await app.bounds();
  check('exit button restores the window', Math.abs(back.width - before.width) <= 6 && !back.top, `${back.width}x${back.height}`);
  check('exit button hidden at full size', !(await page.isVisible('.mini-exit')));

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
