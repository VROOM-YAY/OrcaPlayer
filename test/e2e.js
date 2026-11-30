'use strict';
// End-to-end test: launches the real app, plays every path and asserts on the live player.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch } = require('./launch');

const dir = path.join(__dirname, 'media');
const shots = process.env.ORCA_SHOTS || path.join(__dirname, 'shots');
fs.mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? `  [${detail}]` : ''}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-test-'));
  // Set ORCA_EXE to run the same checks against the packaged application.
  const app = await launch({ userData });
  const { page } = app;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') { errors.push(m.text()); if (process.env.ORCA_TRACE) console.log('      console:', m.text(), decodeURIComponent(m.location().url || '').replace(/t=[0-9a-f]+/, 't=…')); } });
  await page.waitForFunction(() => window.__orca);
  await page.setViewportSize({ width: 1180, height: 720 }).catch(() => {});
  await wait(400);
  await page.screenshot({ path: path.join(shots, '01-home.png') });

  const state = () => page.evaluate(() => {
    const o = window.__orca;
    const v = o.video;
    return { t: v.currentTime, paused: v.paused, w: v.videoWidth, ready: v.readyState, mode: o.engine.mode, err: v.error && v.error.message, dur: o.media ? o.media.duration : 0, idx: o.S.current, sub: document.querySelector('#subs').textContent, rms: (() => { const a = o.chain.analyser; const d = new Uint8Array(a.frequencyBinCount); a.getByteFrequencyData(d); return Math.max(...d); })() };
  });
  const advancing = async (ms = 1500) => { const a = await state(); await wait(ms); const b = await state(); return { ok: b.t > a.t + 0.3, a, b }; };
  const waitPlaying = async (timeout = 25000) => {
    await page.waitForFunction(() => { const v = window.__orca.video; return v.readyState >= 3 && !v.paused && v.currentTime > 0; }, null, { timeout }).catch(() => {});
  };
  const seekAndCheck = async (target) => {
    await page.evaluate((t) => window.__orca.engine.seek(t), target);
    await page.waitForFunction((t) => { const v = window.__orca.video; return v.readyState >= 3 && Math.abs(v.currentTime - t) < 2.5 && !v.seeking; }, target, { timeout: 25000 }).catch(() => {});
    return advancing();
  };
  const open = async (file) => {
    const full = path.join(dir, file);
    await page.evaluate(() => window.__orca.stop());
    const started = Date.now();
    await page.evaluate((f) => { const o = window.__orca; o.S.queue = []; o.addToQueue([f], true); }, full);
    await page.waitForFunction((f) => window.__orca.media && window.__orca.media.input === f, full, { timeout: 25000 }).catch(() => {});
    await waitPlaying();
    console.log(`      ${file}: first frame after ${Date.now() - started} ms`);
  };

  const paths = [
    ['sidecar.mp4', 'direct', 1280], ['remux-h264-ac3.mkv', 'remux', 1280], ['transcode-hevc-2audio.mkv', 'transcode', 1280],
    ['legacy.avi', 'transcode', 1280], ['audio.flac', 'direct', 0], ['audio.wma', 'remux', 0],
  ];
  for (const [file, mode, width] of paths) {
    await open(file);
    const p = await advancing();
    check(`${file}: plays`, p.ok, `t=${p.b.t.toFixed(2)} ready=${p.b.ready}`);
    check(`${file}: uses ${mode}`, p.b.mode === mode, p.b.mode);
    check(`${file}: picture`, p.b.w === width, p.b.w);
    check(`${file}: duration known`, Math.abs(p.b.dur - 40) < 1, p.b.dur);
    check(`${file}: sound reaches analyser`, p.b.rms > 0, p.b.rms);
    const f = await seekAndCheck(31);
    check(`${file}: seek forward`, f.ok && Math.abs(f.a.t - 31) < 2.5, `t=${f.b.t.toFixed(2)}`);
    const r = await seekAndCheck(6);
    check(`${file}: seek back`, r.ok && Math.abs(r.a.t - 6) < 2.5, `t=${r.b.t.toFixed(2)}`);
    if (file === 'transcode-hevc-2audio.mkv') await page.screenshot({ path: path.join(shots, '02-playing-hevc.png') });
  }

  // Rapid seeking, as when someone holds an arrow key, must settle on the last target.
  await open('remux-h264-ac3.mkv');
  await page.evaluate(async () => { const e = window.__orca.engine; for (const t of [30, 5, 25, 12, 33, 18]) { e.seek(t); await new Promise((r) => setTimeout(r, 60)); } });
  await page.waitForFunction(() => { const v = window.__orca.video; return v.readyState >= 3 && !v.seeking; }, null, { timeout: 25000 }).catch(() => {});
  const rapid = await advancing();
  check('rapid seeks settle and keep playing', rapid.ok && Math.abs(rapid.a.t - 18) < 3, `t=${rapid.b.t.toFixed(2)}`);

  // Stopping must not leave FFmpeg running.
  await page.evaluate(() => window.__orca.stop());
  await wait(800);
  const running = require('child_process').execSync('tasklist /FI "IMAGENAME eq ffmpeg.exe" /NH').toString();
  check('no ffmpeg left after stop', !running.includes('ffmpeg.exe'), running.trim().slice(0, 60));

  // Position is remembered and restored.
  await open('sidecar.mp4');
  await seekAndCheck(20);
  await page.evaluate(() => window.__orca.stop());
  await open('sidecar.mp4');
  const resumed = await state();
  check('continues where it left off', resumed.t > 19, `t=${resumed.t.toFixed(2)}`);
  await page.evaluate(() => { window.__orca.S.resume = {}; });

  // Volume boost above 100% and the equalizer reach the audio graph.
  const gain = await page.evaluate(async () => { const o = window.__orca; o.chain.setVolume(150, false); await new Promise((r) => setTimeout(r, 200)); const g = o.chain.volume.gain.value; o.chain.setVolume(100, false); return g; });
  check('volume boost above 100%', gain > 1.4, gain.toFixed(2));

  // Audio track switch, including moving away from direct playback.
  await open('transcode-hevc-2audio.mkv');
  await page.evaluate(() => window.__orca.setAudioTrack(1));
  await waitPlaying();
  const sw = await advancing();
  check('audio track switch keeps playing', sw.ok && (await page.evaluate(() => window.__orca.engine.audioOrd)) === 1, `t=${sw.b.t.toFixed(2)}`);

  // Embedded subtitles, shown at the right time after seeking.
  const embed = await page.evaluate(() => window.__orca.media.subs[0].index);
  await page.evaluate((i) => window.__orca.chooseSub(`embed:${i}`), embed);
  await page.waitForFunction(() => window.__orca.subs.cues.length === 2, null, { timeout: 15000 }).catch(() => {});
  await seekAndCheck(22);
  check('embedded subtitle shows after seek', (await state()).sub.includes('Second line'), (await state()).sub);
  await page.screenshot({ path: path.join(shots, '03-subtitles.png') });

  // Sidecar subtitle is detected automatically; tags are stripped.
  await open('sidecar.mp4');
  await seekAndCheck(2);
  await page.waitForFunction(() => window.__orca.subs.cues.length === 2, null, { timeout: 8000 }).catch(() => {});
  await wait(300);
  check('sidecar subtitle auto-loads', (await state()).sub === 'Hello from the orca pod', (await state()).sub);
  check('chapters read', (await page.evaluate(() => window.__orca.media.chapters.length)) === 2);
  check('metadata read', (await page.evaluate(() => window.__orca.media.artist)) === 'Test Pod');

  const shot = await page.evaluate(() => window.__orca.snapshot());
  check('snapshot saved', !!shot && fs.statSync(shot).size > 1000, shot);
  if (shot) fs.rmSync(shot, { force: true });

  await page.evaluate(() => { const o = window.__orca; o.setSpeed(2); });
  const sp = await advancing(1000);
  check('speed 2x', sp.b.t - sp.a.t > 1.5, (sp.b.t - sp.a.t).toFixed(2));
  await page.evaluate(() => window.__orca.setSpeed(1));

  // Real input, the way a person would use it.
  const paused = () => page.evaluate(() => window.__orca.video.paused);
  await page.mouse.move(400, 300);
  await page.keyboard.press('Space');
  await wait(150);
  check('Space pauses', await paused());
  await page.click('#btn-play');
  await wait(150);
  check('play button resumes', !(await paused()));
  const volBefore = await page.evaluate(() => window.__orca.S.volume);
  await page.keyboard.press('ArrowUp');
  check('Up arrow raises volume', (await page.evaluate(() => window.__orca.S.volume)) === volBefore + 5);
  await page.keyboard.press('ArrowDown');
  const t0 = (await state()).t;
  await page.keyboard.press('ArrowRight');
  await wait(300);
  check('Right arrow skips 10 s', (await state()).t > t0 + 9, (await state()).t.toFixed(1));
  await page.mouse.click(600, 300);
  await wait(400);
  check('clicking the picture pauses', await paused());
  await page.mouse.click(600, 300);
  await wait(400);
  check('clicking again resumes', !(await paused()));
  await page.mouse.dblclick(600, 300);
  await wait(900);
  check('double-click goes full screen without pausing', (await page.evaluate(() => document.body.classList.contains('fullscreen'))) && !(await paused()));
  await page.keyboard.press('Escape');
  await wait(900);
  check('Escape leaves full screen', !(await page.evaluate(() => document.body.classList.contains('fullscreen'))));

  // YouTube-style skipping: double-click a side to skip 10 s; more clicks on that side add 10 s each.
  const isFull = () => page.evaluate(() => document.body.classList.contains('fullscreen'));
  await page.evaluate(() => window.__orca.engine.seek(15));
  await wait(600);
  let s0 = (await state()).t;
  await page.mouse.dblclick(1000, 300);
  await wait(150);
  check('double-click right side skips forward 10 s', Math.abs((await state()).t - (s0 + 10)) < 1.5 && !(await paused()) && !(await isFull()), `${s0.toFixed(1)} → ${(await state()).t.toFixed(1)}`);
  check('skip ripple shows the amount', (await page.textContent('#skip-fwd .skip-text')) === '10 seconds' && await page.evaluate(() => document.querySelector('#skip-fwd').classList.contains('show')));
  await page.mouse.click(1000, 300);
  await wait(150);
  check('another click on the same side adds 10 s', Math.abs((await state()).t - (s0 + 20)) < 1.5 && !(await paused()), (await state()).t.toFixed(1));
  check('ripple counts up', (await page.textContent('#skip-fwd .skip-text')) === '20 seconds');
  await wait(1000);
  s0 = (await state()).t;
  await page.mouse.dblclick(150, 300);
  await wait(150);
  check('double-click left side skips back 10 s', Math.abs((await state()).t - (s0 - 10)) < 1.5 && !(await paused()) && !(await isFull()), `${s0.toFixed(1)} → ${(await state()).t.toFixed(1)}`);
  await page.screenshot({ path: path.join(shots, '09-skip-back.png') });
  await wait(1000);
  await page.mouse.click(150, 300);
  await wait(400);
  check('a single click on a side still pauses', await paused());
  await page.keyboard.press('Space');
  await seekAndCheck(2); // The lock checks below need the rest of the clip to keep playing.
  await page.mouse.move(420, 320);
  await page.click('.label[data-panel="sound"]');
  check('Sound button opens its panel', await page.isVisible('[data-pane="sound"]'));
  await page.click('.label[data-panel="queue"]');
  check('bar stays usable with a panel open', await page.isVisible('[data-pane="queue"]'));
  await page.click('.label[data-panel="queue"]');
  check('same button closes the panel', !(await page.isVisible('#panel')));
  await page.click('[data-menu="speed"]');
  await page.click('#menu-speed button[data-rate="1.5"]');
  check('speed menu works', (await page.evaluate(() => window.__orca.video.playbackRate)) === 1.5);
  await page.evaluate(() => window.__orca.setSpeed(1));
  await page.click('[data-menu="more"]');
  await wait(100);
  await page.screenshot({ path: path.join(shots, '05-more-menu.png') });
  await page.keyboard.press('Escape');

  // Screen lock: only the video stays, input is ignored, and unlocking takes two deliberate presses.
  const isLocked = () => page.evaluate(() => window.__orca.locked);
  const volume = () => page.evaluate(() => window.__orca.S.volume);
  const pillShown = () => page.evaluate(() => document.querySelector('#lock-pill').classList.contains('show'));
  await page.mouse.move(420, 320);
  await page.click('#btn-lock');
  await wait(200);
  check('lock button locks', await isLocked());
  check('lock hides the bars', !(await page.isVisible('#controls')) && !(await page.isVisible('#titlebar')));
  await wait(3300);
  check('lock leaves only the video', !(await pillShown()) && await page.isVisible('#video'));
  await page.screenshot({ path: path.join(shots, '07-locked-clean.png') });
  check('cursor hides while locked', (await page.evaluate(() => getComputedStyle(document.querySelector('#lock-shield')).cursor)) === 'none');
  const lockVol = await volume();
  const lockT = (await state()).t;
  await page.mouse.click(600, 300);
  await page.mouse.dblclick(600, 300);
  await page.mouse.wheel(0, -200);
  for (const key of ['Space', 'ArrowUp', 'ArrowRight', 'm', 'f', 's', 'n', 'Escape']) await page.keyboard.press(key);
  await wait(500);
  const during = await state();
  check('locked: clicks and keys do nothing', !during.paused && (await volume()) === lockVol && during.t < lockT + 4 && (await isLocked()) && !(await page.evaluate(() => document.body.classList.contains('fullscreen'))), `t=${during.t.toFixed(1)}`);
  check('playback continues while locked', during.t > lockT);
  check('reaching for the keyboard shows the unlock hint', await pillShown(), await page.textContent('#lock-text'));
  await page.screenshot({ path: path.join(shots, '08-locked-hint.png') });
  await wait(3300);
  await page.mouse.move(590, 200);
  await wait(100);
  check('moving the mouse shows the unlock pill', await pillShown(), await page.textContent('#lock-text'));
  await page.click('#lock-pill');
  check('one click only arms the unlock', (await isLocked()) && (await page.textContent('#lock-text')).includes('again'), await page.textContent('#lock-text'));
  await wait(3300);
  check('armed state expires by itself', !(await page.evaluate(() => document.querySelector('#lock-pill').classList.contains('armed'))) && (await isLocked()));
  await page.mouse.move(600, 210);
  await wait(100);
  await page.click('#lock-pill');
  await page.click('#lock-pill');
  await wait(200);
  check('second click unlocks and controls return', !(await isLocked()) && await page.isVisible('#controls'));
  await page.keyboard.press('k');
  await wait(100);
  check('K locks', await isLocked());
  await page.keyboard.press('k');
  await wait(100);
  check('first K only arms', await isLocked());
  await page.keyboard.press('k');
  await wait(100);
  check('second K unlocks', !(await isLocked()));
  await page.keyboard.press('k');
  await wait(100);
  await page.keyboard.down('k');
  for (let i = 0; i < 6; i += 1) await page.keyboard.down('k');
  await page.keyboard.up('k');
  await wait(100);
  check('holding K does not unlock by itself', await isLocked());
  await page.keyboard.press('k');
  await wait(100);
  check('next separate K press unlocks', !(await isLocked()));

  for (const panel of ['queue', 'sound', 'picture', 'subtitles', 'info', 'convert', 'settings']) {
    await page.evaluate((p) => window.__orca.openPanel(p), panel);
    await wait(150);
    await page.screenshot({ path: path.join(shots, `panel-${panel}.png`) });
    await page.evaluate((p) => window.__orca.openPanel(p), panel);
  }

  // Unplayable file: friendly message, the app survives and moves on.
  const openList = async (files) => {
    const full = files.map((f) => path.join(dir, f));
    await page.evaluate(() => window.__orca.stop());
    await page.evaluate((f) => { const o = window.__orca; o.S.queue = []; o.addToQueue(f, true); }, full);
  };
  await openList(['broken.mp4', 'audio.flac']);
  await page.waitForFunction(() => window.__orca.S.current === 1 && window.__orca.media, null, { timeout: 15000 }).catch(() => {});
  await waitPlaying();
  const br = await state();
  check('broken file skipped to next', br.idx === 1 && !br.paused, `idx=${br.idx}`);
  check('broken file explained to the user', (await page.textContent('#toast')).includes('damaged'), await page.textContent('#toast'));
  await wait(1200);
  await page.screenshot({ path: path.join(shots, '06-audio-only.png') });

  // Natural end of a track moves on to the next, on the Media Source path too.
  await openList(['remux-h264-ac3.mkv', 'audio.flac']);
  await page.waitForFunction(() => window.__orca.media && window.__orca.engine.mode === 'remux', null, { timeout: 15000 }).catch(() => {});
  await waitPlaying();
  await page.evaluate(() => window.__orca.engine.seek(38));
  await page.waitForFunction(() => window.__orca.S.current === 1 && window.__orca.video.currentTime > 0, null, { timeout: 20000 }).catch(() => {});
  check('advances to next at end', (await state()).idx === 1, (await state()).idx);

  // If the last item ends while locked, the player must not strand the user on a locked home screen.
  await waitPlaying();
  await page.keyboard.press('k');
  await page.evaluate(() => window.__orca.engine.seek(38));
  await page.waitForFunction(() => document.body.classList.contains('is-home'), null, { timeout: 15000 }).catch(() => {});
  check('lock releases when the queue ends', !(await page.evaluate(() => window.__orca.locked)) && await page.isVisible('#controls'));
  await page.keyboard.press('k');
  await wait(100);
  check('cannot lock with nothing playing', !(await page.evaluate(() => window.__orca.locked)), await page.textContent('#toast'));

  await page.evaluate(() => window.__orca.stop());
  await page.evaluate(() => window.__orca.setTheme('light'));
  await wait(200);
  await page.screenshot({ path: path.join(shots, '04-home-light.png') });
  await page.evaluate(() => window.__orca.setTheme('dark'));

  check('no renderer errors', errors.length === 0, errors.slice(0, 4).join(' | '));
  await app.close();
  fs.rmSync(userData, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
