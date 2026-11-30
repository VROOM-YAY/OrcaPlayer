'use strict';
// Interface layer: everything the user sees and touches.
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const api = window.orca;
const video = $('#video');
const body = document.body;

const S = {
  volume: 100, muted: false, theme: 'dark', queue: [], current: -1, repeat: 'off', shuffle: false,
  resumeOn: true, resume: {}, recents: [], eqPreset: 'Flat', eq: [...EQ_PRESETS.Flat], leveler: false,
  subSize: 100, subPos: 8, showRemaining: false,
};
const PICTURE_DEFAULT = { aspect: 'fit', rotate: 0, flipH: false, flipV: false, zoom: 1, brightness: 100, contrast: 100, saturate: 100, hue: 0, look: 'Normal' };
let P = { ...PICTURE_DEFAULT };
let engine;
let chain;
let subs;
let media = null;
let subChoice = 'off';
let extraSubs = [];
let abLoop = { a: null, b: null };
let dragging = false;
let idleTimer;
let saveTimer;
let failStreak = 0;
let loadToken = 0;

const name = (input) => (/^[a-z]+:\/\//i.test(input) ? input : input.split(/[\\/]/).pop());

function fmt(t) {
  if (!Number.isFinite(t) || t < 0) t = 0;
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s).padStart(2, '0')}`;
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api.setState(S), 600);
}

let osdTimer;
function osd(text) {
  const el = $('#osd');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(osdTimer);
  osdTimer = setTimeout(() => el.classList.remove('show'), 1400);
}

let toastTimer;
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4500);
}

function paintRange(el) {
  const pct = ((el.value - el.min) / (el.max - el.min)) * 100;
  el.style.setProperty('--pct', `${pct}%`);
}

// ---------- Queue and loading ----------
function addToQueue(items, playFirst) {
  if (!items.length) return;
  const first = S.queue.length;
  S.queue.push(...items);
  renderQueue();
  save();
  if (playFirst) playIndex(first);
  else osd(`Added ${items.length} to queue`);
}

async function playIndex(i, { start } = {}) {
  if (i < 0 || i >= S.queue.length) return;
  rememberPosition();
  const token = ++loadToken;
  S.current = i;
  const input = S.queue[i];
  body.classList.add('buffering');
  body.classList.remove('is-home');
  $('#now-title').textContent = name(input);
  renderQueue();
  try {
    const info = await api.probe(input);
    if (token !== loadToken) return;
    media = info;
    const resumeAt = start ?? (S.resumeOn && S.resume[input] && info.duration ? S.resume[input] : 0);
    subs.clear();
    subChoice = 'off';
    extraSubs = [];
    abLoop = { a: null, b: null };
    engine.deinterlace = false;
    $('#deinterlace').checked = false;
    await engine.load(info, { start: resumeAt });
    if (token !== loadToken) return;
    if (resumeAt > 1) osd(`Continuing from ${fmt(resumeAt)}`);
    afterLoad(info);
    failStreak = 0;
  } catch (e) {
    if (token !== loadToken) return;
    onPlayFailed(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  }
}

function onPlayFailed(message) {
  body.classList.remove('buffering');
  toast(`${name(S.queue[S.current] || '')}: ${message}`);
  failStreak += 1;
  if (failStreak < S.queue.length && S.current < S.queue.length - 1) next(false);
  else { failStreak = 0; stop(); }
}

function afterLoad(info) {
  const title = [info.artist, info.name].filter(Boolean).join(' – ');
  $('#now-title').textContent = title;
  api.setTitle(`${title} – OrcaPlayer`);
  body.classList.toggle('audio-only', !info.video);
  const art = $('#art');
  const artUrl = engine.artUrl();
  art.classList.toggle('has-art', !!artUrl);
  if (artUrl) art.src = artUrl; else art.removeAttribute('src');
  S.recents = [S.queue[S.current], ...S.recents.filter((r) => r !== S.queue[S.current])].slice(0, 6);
  renderMarks();
  renderTracks();
  layoutVideo();
  if (info.sidecars.length) chooseSub(`file:${addSubFile(info.sidecars[0])}`);
  else renderTracks();
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: info.name, artist: info.artist, album: info.album });
  }
  save();
}

function rememberPosition() {
  if (!media) return;
  const t = engine.time;
  const d = media.duration;
  if (d && t > 10 && t < d - 15) S.resume[media.input] = Math.floor(t);
  else delete S.resume[media.input];
  const keys = Object.keys(S.resume);
  if (keys.length > 200) delete S.resume[keys[0]];
  save();
}

function next(manual = true) {
  if (!S.queue.length) return;
  if (S.repeat === 'one' && !manual) { playIndex(S.current, { start: 0 }); return; }
  if (S.shuffle && S.queue.length > 1) {
    let i = S.current;
    while (i === S.current) i = Math.floor(Math.random() * S.queue.length);
    playIndex(i, { start: 0 });
    return;
  }
  if (S.current + 1 < S.queue.length) playIndex(S.current + 1, { start: manual ? undefined : 0 });
  else if (S.repeat === 'all') playIndex(0, { start: 0 });
  else if (!manual) stop();
}

function prev() {
  if (engine.time > 4) { engine.seek(0); return; }
  if (S.current > 0) playIndex(S.current - 1);
  else if (S.repeat === 'all') playIndex(S.queue.length - 1);
}

function stop() {
  unlockScreen();
  endTapRun();
  rememberPosition();
  loadToken += 1;
  engine.unload();
  media = null;
  subs.clear();
  body.classList.add('is-home');
  body.classList.remove('audio-only', 'buffering', 'idle');
  $('#now-title').textContent = '';
  api.setTitle('OrcaPlayer');
  api.keepAwake(false);
  setPlayIcon();
  renderRecents();
  renderTracks();
  renderMarks();
  updateTimeline();
}

function togglePlay() {
  if (!media) {
    if (S.queue.length) playIndex(Math.max(0, S.current));
    return;
  }
  chain.resume();
  const willPlay = video.paused;
  if (willPlay) video.play().catch(() => {}); else video.pause();
  flashPlayState(willPlay);
}

// A big play or pause icon that pops up in the middle and fades, like on YouTube.
let flashTimer;
function flashPlayState(playing) {
  if (locked) return;
  const f = $('#play-flash');
  $('#play-flash-icon').setAttribute('href', playing ? '#i-play' : '#i-pause');
  f.classList.remove('show');
  void f.offsetWidth; // restart the animation
  f.classList.add('show');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => f.classList.remove('show'), 650);
}

function setPlayIcon() {
  $('#play-icon').setAttribute('href', video.paused ? '#i-play' : '#i-pause');
}

function renderQueue() {
  const list = $('#queue');
  list.textContent = '';
  S.queue.forEach((input, i) => {
    const li = document.createElement('li');
    li.dataset.index = i;
    li.classList.toggle('current', i === S.current);
    const label = document.createElement('span');
    label.className = 'name';
    label.textContent = name(input);
    label.title = input;
    const remove = document.createElement('button');
    remove.className = 'remove';
    remove.setAttribute('aria-label', `Remove ${name(input)}`);
    remove.innerHTML = '<svg><use href="#i-close"/></svg>';
    remove.onclick = (e) => { e.stopPropagation(); removeFromQueue(i); };
    li.append(label, remove);
    li.ondblclick = () => playIndex(i);
    li.onpointerdown = (e) => startQueueDrag(e, i);
    list.append(li);
  });
  $('#queue-empty').hidden = S.queue.length > 0;
  $('#btn-shuffle').textContent = `Shuffle: ${S.shuffle ? 'on' : 'off'}`;
  $('#btn-shuffle').classList.toggle('on', S.shuffle);
  $('#btn-repeat').textContent = `Repeat: ${{ off: 'off', all: 'all', one: 'this one' }[S.repeat]}`;
  $('#btn-repeat').classList.toggle('on', S.repeat !== 'off');
}

function removeFromQueue(i) {
  const wasCurrent = i === S.current;
  S.queue.splice(i, 1);
  if (i < S.current) S.current -= 1;
  if (wasCurrent) { S.current = -1; stop(); }
  renderQueue();
  save();
}

// Reorder the queue by dragging a row onto another (it lands above that row). Pointer events
// rather than HTML drag and drop, which the window's native file dropping takes over on macOS.
function startQueueDrag(e, from) {
  if (e.button !== 0 || e.target.closest('button')) return;
  e.preventDefault(); // no text selection while dragging; clicks and double-clicks still arrive
  const list = $('#queue');
  const startY = e.clientY;
  let target = -1;
  let moved = false;
  const clear = () => list.querySelectorAll('.drop-above').forEach((x) => x.classList.remove('drop-above'));
  const move = (ev) => {
    if (!moved && Math.abs(ev.clientY - startY) < 4) return;
    moved = true;
    clear();
    const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('#queue li');
    target = over ? Number(over.dataset.index) : -1;
    if (over && target !== from) over.classList.add('drop-above');
  };
  const up = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', up);
    clear();
    if (moved && target >= 0) moveInQueue(from, target);
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
}

function moveInQueue(from, to) {
  if (from === to) return;
  const currentItem = S.queue[S.current];
  const [item] = S.queue.splice(from, 1);
  S.queue.splice(from < to ? to - 1 : to, 0, item);
  S.current = S.queue.indexOf(currentItem);
  renderQueue();
  save();
}

function renderRecents() {
  const list = $('#recents');
  list.textContent = '';
  S.recents.forEach((input) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    const n = document.createElement('span');
    n.className = 'name';
    n.textContent = name(input);
    const at = document.createElement('span');
    at.className = 'at';
    at.textContent = S.resume[input] ? fmt(S.resume[input]) : '';
    b.append(n, at);
    b.onclick = () => {
      const i = S.queue.indexOf(input);
      if (i >= 0) playIndex(i); else addToQueue([input], true);
    };
    li.append(b);
    list.append(li);
  });
  $('#recents-wrap').hidden = !S.recents.length;
}

// ---------- Timeline ----------
function updateTimeline(preview) {
  const d = media ? media.duration : 0;
  const t = preview ?? engine.time;
  const pct = d ? Math.min(100, (t / d) * 100) : 0;
  $('#seek-fill').style.width = `${pct}%`;
  $('#seek-thumb').style.left = `${pct}%`;
  $('#t-now').textContent = fmt(t);
  $('#t-end').textContent = !media ? '0:00' : !d ? 'Live' : S.showRemaining ? `-${fmt(d - t)}` : fmt(d);
  const b = video.buffered;
  let end = 0;
  for (let i = 0; i < b.length; i += 1) if (t >= b.start(i) - 1 && t <= b.end(i) + 1) end = b.end(i);
  $('#seek-buffer').style.width = d ? `${Math.min(100, (end / d) * 100)}%` : '0';
}

function renderMarks() {
  const box = $('#seek-marks');
  box.textContent = '';
  if (!media || !media.duration) return;
  media.chapters.filter((c) => c.start > 0).forEach((c) => {
    const i = document.createElement('i');
    i.style.left = `${(c.start / media.duration) * 100}%`;
    box.append(i);
  });
  renderAbRange();
}

function renderAbRange() {
  const el = $('#ab-range');
  const d = media ? media.duration : 0;
  el.hidden = !(d && abLoop.a !== null);
  if (el.hidden) return;
  const b = abLoop.b ?? engine.time;
  el.style.left = `${(abLoop.a / d) * 100}%`;
  el.style.width = `${(Math.max(0, b - abLoop.a) / d) * 100}%`;
}

function seekFromEvent(e) {
  const r = $('#seek').getBoundingClientRect();
  const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  return { x, t: x * (media ? media.duration : 0), px: x * r.width };
}

function chapterAt(t) {
  return media ? media.chapters.find((c) => t >= c.start && t < c.end) : null;
}

function initSeek() {
  const bar = $('#seek');
  const tip = $('#seek-tip');
  const showTip = (e) => {
    if (!media || !media.duration) return;
    const { t, px } = seekFromEvent(e);
    const c = chapterAt(t);
    tip.textContent = c && c.title ? `${fmt(t)} · ${c.title}` : fmt(t);
    tip.style.left = `${px}px`;
    tip.hidden = false;
  };
  bar.onpointerenter = showTip;
  bar.onpointerleave = () => { if (!dragging) tip.hidden = true; };
  bar.onpointerdown = (e) => {
    if (!media || !media.duration) return;
    dragging = true;
    bar.setPointerCapture(e.pointerId);
    updateTimeline(seekFromEvent(e).t);
  };
  bar.onpointermove = (e) => {
    showTip(e);
    if (dragging) updateTimeline(seekFromEvent(e).t);
  };
  bar.onpointerup = (e) => {
    if (!dragging) return;
    dragging = false;
    tip.hidden = true;
    engine.seek(seekFromEvent(e).t);
  };
}

function skip(seconds) {
  if (!media) return;
  engine.seek(engine.time + seconds);
  osd(`${seconds > 0 ? '+' : '−'}${Math.abs(seconds)} s`);
}

// Double-click skipping, like YouTube: double-click the left or right side to go back or forward
// 10 seconds. Each further click on the same side soon after adds another 10 seconds.
const TAP_SKIP = 10;
const TAP_SKIP_WINDOW_MS = 700;
let tapRun = null;

function stageSide(e) {
  const r = $('#stage').getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width;
  return x < 0.3 ? -1 : x > 0.7 ? 1 : 0;
}

function endTapRun() {
  if (!tapRun) return;
  clearTimeout(tapRun.timer);
  $(tapRun.dir < 0 ? '#skip-back' : '#skip-fwd').classList.remove('show');
  tapRun = null;
}

function tapSkip(dir) {
  if (!media) return;
  if (tapRun && tapRun.dir !== dir) endTapRun();
  if (!tapRun) tapRun = { dir, total: 0, timer: 0 };
  tapRun.total += TAP_SKIP;
  engine.seek(engine.time + dir * TAP_SKIP);
  updateTimeline();
  const el = $(dir < 0 ? '#skip-back' : '#skip-fwd');
  el.querySelector('.skip-text').textContent = `${tapRun.total} seconds`;
  el.classList.add('show');
  clearTimeout(tapRun.timer);
  tapRun.timer = setTimeout(endTapRun, TAP_SKIP_WINDOW_MS);
}

function jumpChapter(dir) {
  if (!media || !media.chapters.length) return;
  const t = engine.time;
  const list = media.chapters;
  const at = list.findIndex((c) => t >= c.start && t < c.end);
  const target = list[Math.max(0, Math.min(list.length - 1, at + dir))];
  engine.seek(target.start);
  osd(target.title || 'Chapter');
}

function setAbLoop() {
  if (!media) return;
  const label = $('#ab-label');
  if (abLoop.a === null) { abLoop.a = engine.time; label.textContent = 'Loop a section: set end'; osd(`Loop starts at ${fmt(abLoop.a)}`); }
  else if (abLoop.b === null) { abLoop.b = Math.max(engine.time, abLoop.a + 0.5); label.textContent = 'Stop looping'; osd(`Looping to ${fmt(abLoop.b)}`); engine.seek(abLoop.a); }
  else { abLoop = { a: null, b: null }; label.textContent = 'Loop a section: set start'; osd('Loop off'); }
  renderAbRange();
}

// ---------- Sound ----------
function applyVolume(show) {
  chain.setVolume(S.volume, S.muted);
  const el = $('#volume');
  el.value = S.volume;
  paintRange(el);
  $('#vol-label').textContent = `${S.volume}%`;
  $('#vol-icon').setAttribute('href', S.muted || S.volume === 0 ? '#i-mute' : '#i-vol');
  if (show) osd(S.muted ? 'Muted' : `Volume ${S.volume}%`);
  save();
}

function changeVolume(delta) {
  S.muted = false;
  S.volume = Math.max(0, Math.min(200, S.volume + delta));
  applyVolume(true);
}

function renderEq() {
  const box = $('#eq');
  box.textContent = '';
  EQ_BANDS.forEach((f, i) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'range';
    input.min = -12;
    input.max = 12;
    input.step = 1;
    input.value = S.eq[i];
    input.setAttribute('aria-label', `${f} hertz`);
    input.oninput = () => {
      S.eq[i] = Number(input.value);
      S.eqPreset = 'Custom';
      $('#eq-preset').value = 'Custom';
      chain.setBands(S.eq);
      save();
    };
    label.append(input, f >= 1000 ? `${f / 1000}k` : String(f));
    box.append(label);
  });
}

function initSound() {
  const select = $('#eq-preset');
  [...Object.keys(EQ_PRESETS), 'Custom'].forEach((n) => select.add(new Option(n, n)));
  select.value = S.eqPreset;
  select.onchange = () => {
    S.eqPreset = select.value;
    if (EQ_PRESETS[select.value]) S.eq = [...EQ_PRESETS[select.value]];
    chain.setBands(S.eq);
    renderEq();
    save();
  };
  renderEq();
  chain.setBands(S.eq);
  chain.setLeveler(S.leveler);
  const lev = $('#leveler');
  lev.checked = S.leveler;
  lev.onchange = () => { S.leveler = lev.checked; chain.setLeveler(S.leveler); save(); };
  const delay = $('#adelay');
  delay.oninput = () => { chain.setDelay(Number(delay.value)); $('#adelay-label').textContent = `${delay.value} ms`; paintRange(delay); };
  paintRange(delay);
  const out = $('#audio-out');
  const list = async () => {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
    out.textContent = '';
    devices.forEach((d, i) => out.add(new Option(d.label || (i ? `Output ${i + 1}` : 'System default'), d.deviceId)));
  };
  list().catch(() => {});
  navigator.mediaDevices.addEventListener('devicechange', () => list().catch(() => {}));
  out.onchange = () => chain.setOutput(out.value).catch(() => toast('Could not switch to that output.'));
}

const LANGS = { eng: 'English', jpn: 'Japanese', spa: 'Spanish', fre: 'French', fra: 'French', ger: 'German', deu: 'German', ita: 'Italian', por: 'Portuguese', rus: 'Russian', chi: 'Chinese', zho: 'Chinese', kor: 'Korean', ara: 'Arabic', hin: 'Hindi', ind: 'Indonesian', tur: 'Turkish', dut: 'Dutch', nld: 'Dutch', pol: 'Polish', swe: 'Swedish' };
const lang = (code) => (code === 'und' ? '' : LANGS[code] || code || '');

function trackLabel(t, fallback) {
  const parts = [t.title, lang(t.language)].filter(Boolean);
  const unique = [...new Set(parts)];
  return unique.join(' · ') || `${fallback} ${t.ord + 1}`;
}

function listButton(label, on, onclick, disabled) {
  const b = document.createElement('button');
  b.textContent = label;
  b.classList.toggle('on', !!on);
  b.disabled = !!disabled;
  b.onclick = onclick;
  return b;
}

function renderTracks() {
  const audio = $('#audio-tracks');
  audio.textContent = '';
  (media ? media.audio : []).forEach((t) => {
    const detail = `${t.codec.toUpperCase()}${t.channels ? `, ${t.channels === 6 ? '5.1' : t.channels === 2 ? 'stereo' : t.channels === 1 ? 'mono' : `${t.channels} ch`}` : ''}`;
    audio.append(listButton(`${trackLabel(t, 'Track')} (${detail})`, t.ord === engine.audioOrd, () => setAudioTrack(t.ord)));
  });
  if (!audio.children.length) audio.append(listButton('Nothing playing', false, null, true));

  const box = $('#sub-tracks');
  box.textContent = '';
  box.append(listButton('Off', subChoice === 'off', () => chooseSub('off')));
  (media ? media.subs : []).forEach((t) => {
    const label = trackLabel(t, 'Subtitle');
    box.append(t.text
      ? listButton(label, subChoice === `embed:${t.index}`, () => chooseSub(`embed:${t.index}`))
      : listButton(`${label} (picture subtitles aren't supported)`, false, null, true));
  });
  extraSubs.forEach((file, i) => box.append(listButton(name(file), subChoice === `file:${i}`, () => chooseSub(`file:${i}`))));
}

async function setAudioTrack(ord) {
  if (!media || ord === engine.audioOrd) return;
  await engine.reconfigure({ audioOrd: ord });
  renderTracks();
  osd(`Audio: ${trackLabel(media.audio[ord], 'Track')}`);
}

function cycleAudio() {
  if (media && media.audio.length > 1) setAudioTrack((engine.audioOrd + 1) % media.audio.length);
}

// ---------- Subtitles ----------
function addSubFile(file) {
  if (!extraSubs.includes(file)) extraSubs.push(file);
  return extraSubs.indexOf(file);
}

async function chooseSub(choice) {
  subChoice = choice;
  renderTracks();
  if (choice === 'off') { subs.clear(); return; }
  const [kind, id] = choice.split(':');
  const input = media.input;
  osd('Loading subtitles…');
  try {
    const text = kind === 'embed' ? await api.subtitleEmbedded(input, Number(id)) : await api.subtitleFile(extraSubs[Number(id)]);
    if (subChoice !== choice || !media || media.input !== input) return;
    const count = subs.set(text);
    osd(count ? 'Subtitles on' : 'That subtitle track is empty');
  } catch {
    subChoice = 'off';
    renderTracks();
    toast('Could not read those subtitles.');
  }
}

function cycleSub() {
  if (!media) return;
  const options = ['off', ...media.subs.filter((t) => t.text).map((t) => `embed:${t.index}`), ...extraSubs.map((_, i) => `file:${i}`)];
  if (options.length > 1) chooseSub(options[(options.indexOf(subChoice) + 1) % options.length]);
}

function setSubDelay(value) {
  subs.delay = Math.round(value * 10) / 10;
  const el = $('#sub-delay');
  el.value = subs.delay;
  paintRange(el);
  $('#sub-delay-label').textContent = `${subs.delay > 0 ? '+' : ''}${subs.delay.toFixed(1)} s`;
}

function applySubStyle() {
  document.documentElement.style.setProperty('--sub-scale', S.subSize / 100);
  document.documentElement.style.setProperty('--sub-bottom', `${S.subPos}%`);
  $('#sub-size-label').textContent = `${S.subSize}%`;
  $('#sub-pos-label').textContent = `${S.subPos}%`;
  for (const id of ['#sub-size', '#sub-pos']) paintRange($(id));
  save();
}

function initSubtitles() {
  const size = $('#sub-size');
  const pos = $('#sub-pos');
  size.value = S.subSize;
  pos.value = S.subPos;
  size.oninput = () => { S.subSize = Number(size.value); applySubStyle(); };
  pos.oninput = () => { S.subPos = Number(pos.value); applySubStyle(); };
  $('#sub-delay').oninput = (e) => setSubDelay(Number(e.target.value));
  setSubDelay(0);
  applySubStyle();
}

// ---------- Picture ----------
const ASPECTS = { Fit: 'fit', Fill: 'fill', Stretch: 'stretch', '16:9': 16 / 9, '4:3': 4 / 3, '21:9': 21 / 9, '1:1': 1 };
const LOOKS = { Normal: '', 'Black & white': 'grayscale(1)', Sepia: 'sepia(.85)', Negative: 'invert(1)' };

function layoutVideo() {
  const stage = $('#stage').getBoundingClientRect();
  const sideways = P.rotate % 180 !== 0;
  const W = sideways ? stage.height : stage.width;
  const H = sideways ? stage.width : stage.height;
  let w = W;
  let h = H;
  let fit = P.aspect === 'fill' ? 'cover' : P.aspect === 'stretch' ? 'fill' : 'contain';
  if (typeof P.aspect === 'number') {
    fit = 'fill';
    if (W / H > P.aspect) w = H * P.aspect; else h = W / P.aspect;
  }
  video.style.width = `${w}px`;
  video.style.height = `${h}px`;
  video.style.objectFit = fit;
  video.style.transform = `translate(-50%, -50%) rotate(${P.rotate}deg) scale(${(P.flipH ? -1 : 1) * P.zoom}, ${(P.flipV ? -1 : 1) * P.zoom})`;
}

function applyPicture() {
  video.style.filter = `brightness(${P.brightness}%) contrast(${P.contrast}%) saturate(${P.saturate}%) hue-rotate(${P.hue}deg) ${LOOKS[P.look]}`;
  layoutVideo();
  $$('#aspect button').forEach((b) => b.classList.toggle('on', ASPECTS[b.textContent] === P.aspect));
  $$('#look button').forEach((b) => b.classList.toggle('on', b.textContent === P.look));
  $$('#picture-sliders input').forEach((el) => {
    el.value = P[el.dataset.key];
    paintRange(el);
    el.parentElement.querySelector('b').textContent = `${el.value}${el.dataset.unit}`;
  });
}

function initPicture() {
  const seg = (box, values, onPick) => Object.keys(values).forEach((k) => {
    const b = document.createElement('button');
    b.textContent = k;
    b.onclick = () => onPick(k);
    $(box).append(b);
  });
  seg('#aspect', ASPECTS, (k) => { P.aspect = ASPECTS[k]; applyPicture(); });
  seg('#look', LOOKS, (k) => { P.look = k; applyPicture(); });
  const sliders = [['Brightness', 'brightness', 30, 200, '%'], ['Contrast', 'contrast', 30, 200, '%'], ['Colour strength', 'saturate', 0, 250, '%'], ['Colour shift', 'hue', -180, 180, '°'], ['Zoom', 'zoom', 1, 4, '×']];
  sliders.forEach(([label, key, min, max, unit]) => {
    const wrap = document.createElement('label');
    wrap.className = 'field';
    wrap.innerHTML = `<span>${label} <b></b></span><input type="range" min="${min}" max="${max}" step="${key === 'zoom' ? 0.1 : 1}" data-key="${key}" data-unit="${unit}">`;
    wrap.querySelector('input').oninput = (e) => { P[key] = Number(e.target.value); applyPicture(); };
    $('#picture-sliders').append(wrap);
  });
  const de = $('#deinterlace');
  de.onchange = async () => {
    if (!media) { de.checked = false; return; }
    await engine.reconfigure({ deinterlace: de.checked });
    osd(de.checked ? 'Deinterlace on' : 'Deinterlace off');
  };
  new ResizeObserver(layoutVideo).observe($('#stage'));
  applyPicture();
}

function cycleAspect() {
  const keys = Object.keys(ASPECTS);
  const at = keys.findIndex((k) => ASPECTS[k] === P.aspect);
  const k = keys[(at + 1) % keys.length];
  P.aspect = ASPECTS[k];
  applyPicture();
  osd(`Shape: ${k}`);
}

async function snapshot() {
  if (!media || !media.video || !video.videoWidth) { toast('There is no picture to save right now.'); return; }
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  ctx.filter = video.style.filter;
  ctx.drawImage(video, 0, 0);
  const file = await api.snapshot(canvas.toDataURL('image/png'), media.name);
  osd('Picture saved to Pictures › OrcaPlayer');
  return file;
}

// ---------- Visualiser ----------
function drawViz() {
  requestAnimationFrame(drawViz);
  if (!body.classList.contains('audio-only')) return;
  const c = $('#viz');
  const dpr = devicePixelRatio || 1;
  const w = c.clientWidth * dpr;
  const h = c.clientHeight * dpr;
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext('2d');
  const dark = document.documentElement.dataset.theme === 'dark';
  g.fillStyle = dark ? '#000' : '#fff';
  g.fillRect(0, 0, w, h);
  const data = new Uint8Array(chain.analyser.frequencyBinCount);
  chain.analyser.getByteFrequencyData(data);
  const bars = 72;
  const gap = 3 * dpr;
  const bw = (w - gap * (bars - 1)) / bars;
  const baseline = h * 0.72;
  g.fillStyle = dark ? '#fff' : '#000';
  for (let i = 0; i < bars; i += 1) {
    const v = data[Math.floor((i / bars) ** 1.6 * data.length * 0.8)] / 255;
    const bh = Math.max(2 * dpr, v * v * h * 0.48);
    g.globalAlpha = 0.28 + v * 0.72;
    g.fillRect(i * (bw + gap), baseline - bh, bw, bh);
    g.globalAlpha = 0.12 * v;
    g.fillRect(i * (bw + gap), baseline + 2 * dpr, bw, bh * 0.4);
  }
  g.globalAlpha = 1;
}

// ---------- Info and conversion ----------
function renderInfo() {
  const box = $('#info');
  box.textContent = '';
  const add = (k, v) => {
    if (!v) return;
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = k;
    dd.textContent = v;
    box.append(dt, dd);
  };
  if (!media) { add('Status', 'Nothing is playing.'); return; }
  const v = media.video;
  const a = media.audio[engine.audioOrd];
  const q = video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality() : null;
  const how = { direct: 'Played directly', remux: 'Repackaged on the fly', transcode: 'Converted on the fly' }[engine.mode];
  add('Title', media.name);
  add('Artist', media.artist);
  add('Album', media.album);
  add('Location', media.input);
  add('Length', media.duration ? fmt(media.duration) : 'Live');
  add('Format', media.formatLong);
  add('File size', media.size ? `${(media.size / 1048576).toFixed(1)} MB` : '');
  add('Bitrate', media.bitRate ? `${Math.round(media.bitRate / 1000)} kb/s` : '');
  if (v) add('Video', `${v.codec.toUpperCase()}, ${v.width}×${v.height}${v.fps ? `, ${v.fps.toFixed(2)} fps` : ''}`);
  if (a) add('Audio', `${a.codec.toUpperCase()}, ${a.channels} ch, ${a.sampleRate} Hz`);
  add('Chapters', media.chapters.length ? String(media.chapters.length) : '');
  add('Playback', how);
  if (q && v) add('Frames', `${q.totalVideoFrames} shown, ${q.droppedVideoFrames} dropped`);
}

async function startConvert(preset) {
  if (!media) { toast('Play something first, then convert it.'); return; }
  $('#convert-fill').style.width = '0';
  $('#convert-text').textContent = 'Converting…';
  try {
    const pending = api.convert(media.input, preset);
    $('#convert-status').hidden = false;
    const out = await pending;
    $('#convert-status').hidden = true;
    if (out) { toast(`Saved to ${out}`); api.reveal(out); }
  } catch (e) {
    $('#convert-status').hidden = true;
    toast(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  }
}

// ---------- Panels and menus ----------
const PANELS = { queue: 'Queue', sound: 'Sound', picture: 'Picture', subtitles: 'Subtitles', info: 'About this media', convert: 'Convert', settings: 'Settings' };
let infoTimer;

function openPanel(id) {
  const panel = $('#panel');
  const same = !panel.hidden && panel.dataset.open === id;
  closeMenus();
  $$('[data-panel]').forEach((b) => b.classList.remove('active'));
  clearInterval(infoTimer);
  if (same) { panel.hidden = true; panel.dataset.open = ''; return; }
  panel.hidden = false;
  panel.dataset.open = id;
  $('#panel-title').textContent = PANELS[id];
  $$('.pane').forEach((p) => p.classList.toggle('show', p.dataset.pane === id));
  $$(`.label[data-panel="${id}"]`).forEach((b) => b.classList.add('active'));
  if (id === 'info') { renderInfo(); infoTimer = setInterval(renderInfo, 1000); }
}

function closePanel() {
  if (!$('#panel').hidden) openPanel($('#panel').dataset.open);
}

function closeMenus() { $$('.menu').forEach((m) => { m.hidden = true; }); }

function toggleMenu(id) {
  const m = $(`#menu-${id}`);
  const open = m.hidden;
  closeMenus();
  m.hidden = !open;
}

function setSpeed(rate) {
  const r = Math.max(0.25, Math.min(4, Math.round(rate * 100) / 100));
  video.playbackRate = r;
  video.defaultPlaybackRate = r;
  $('#btn-speed').textContent = `${r}×`;
  $$('#menu-speed button').forEach((b) => b.classList.toggle('on', Number(b.dataset.rate) === r));
  osd(`Speed ${r}×`);
}

function setTheme(theme) {
  S.theme = theme;
  document.documentElement.dataset.theme = theme;
  $$('#theme button').forEach((b) => b.classList.toggle('on', b.dataset.value === theme));
  save();
}

function toggleFullscreen() { api.fullscreen(); }

let mini = false;
function toggleMini() {
  mini = !mini;
  body.classList.toggle('mini', mini);
  closeMenus();
  closePanel();
  $('#mini-label').textContent = mini ? 'Exit mini player' : 'Mini player';
  api.mini(mini);
  wake();
}

async function toggleOnTop() {
  const on = !body.classList.contains('on-top');
  await api.onTop(on);
  body.classList.toggle('on-top', on);
  $('#ontop-label').textContent = on ? 'Stop keeping on top' : 'Keep on top of other windows';
  osd(on ? 'Staying on top' : 'Normal window');
}

function frameStep() {
  if (!media || !media.video) return;
  video.pause();
  engine.seek(engine.time + 1 / (media.video.fps || 25));
}

// ---------- Screen lock ----------
// Like Netflix's lock: everything but the video disappears and input is ignored. A small pill
// comes back when the user reaches for the mouse or keyboard, and unlocking takes two deliberate
// presses so that a stray click or keystroke can't undo it.
const LOCK_PILL_MS = 3000;
let locked = false;
let lockArmed = false;
let lockTimer;

function setLockPill(text, armed) {
  lockArmed = armed;
  $('#lock-text').textContent = text;
  $('#lock-icon').setAttribute('href', armed ? '#i-unlock' : '#i-lock');
  const pill = $('#lock-pill');
  pill.classList.add('show');
  pill.classList.toggle('armed', armed);
  body.classList.remove('lock-quiet');
  clearTimeout(lockTimer);
  lockTimer = setTimeout(() => {
    lockArmed = false;
    pill.classList.remove('show', 'armed');
    body.classList.add('lock-quiet');
  }, LOCK_PILL_MS);
}

function lockScreen() {
  if (!media) { toast('Play something first, then lock the screen.'); return; }
  closeMenus();
  closePanel();
  $('#modal').hidden = true;
  clearTimeout(idleTimer);
  locked = true;
  body.classList.remove('idle');
  body.classList.add('locked');
  setLockPill('Screen locked', false);
}

function unlockScreen() {
  if (!locked) return;
  locked = false;
  lockArmed = false;
  clearTimeout(lockTimer);
  $('#lock-pill').classList.remove('show', 'armed');
  body.classList.remove('locked', 'lock-quiet');
  wake();
  osd('Screen unlocked');
}

function nudgeLock(hint) {
  if (locked && !lockArmed) setLockPill(hint, false);
}

function pressUnlock(prompt) {
  if (lockArmed) unlockScreen();
  else setLockPill(prompt, true);
}

function initLock() {
  const shield = $('#lock-shield');
  const hint = 'Screen locked. Click here to unlock';
  shield.addEventListener('pointermove', () => nudgeLock(hint));
  shield.addEventListener('pointerdown', () => nudgeLock(hint));
  $('#lock-pill').addEventListener('click', () => pressUnlock('Click again to unlock'));
}

const ACTIONS = {
  'open-files': async () => addToQueue(await api.openFiles(), true),
  'open-folder': async () => addToQueue(await api.openFolder(), true),
  'open-url': () => { closeMenus(); $('#modal').hidden = false; $('#url-input').value = ''; $('#url-input').focus(); },
  'add-files': async () => addToQueue(await api.openFiles(), !media),
  'add-folder': async () => addToQueue(await api.openFolder(), !media),
  'close-modal': () => { $('#modal').hidden = true; },
  'play-pause': togglePlay,
  prev,
  next: () => next(true),
  stop,
  mute: () => { S.muted = !S.muted; applyVolume(true); },
  fullscreen: toggleFullscreen,
  'toggle-remaining': () => { S.showRemaining = !S.showRemaining; updateTimeline(); save(); },
  snapshot,
  'ab-loop': setAbLoop,
  'frame-step': frameStep,
  lock: lockScreen,
  'toggle-ontop': toggleOnTop,
  mini: toggleMini,
  'close-panel': closePanel,
  shuffle: () => { S.shuffle = !S.shuffle; renderQueue(); save(); },
  repeat: () => { S.repeat = { off: 'all', all: 'one', one: 'off' }[S.repeat]; renderQueue(); osd(`Repeat: ${S.repeat}`); save(); },
  'clear-queue': () => { S.queue = []; S.current = -1; stop(); renderQueue(); save(); },
  'save-queue': async () => { if (S.queue.length && await api.savePlaylist(S.queue)) osd('Queue saved'); },
  rotate: () => { P.rotate = (P.rotate + 90) % 360; applyPicture(); },
  'flip-h': () => { P.flipH = !P.flipH; applyPicture(); },
  'flip-v': () => { P.flipV = !P.flipV; applyPicture(); },
  'reset-picture': () => { P = { ...PICTURE_DEFAULT }; applyPicture(); },
  'add-subtitle': async () => {
    if (!media) { toast('Play something first, then add its subtitles.'); return; }
    const file = await api.openSubtitle();
    if (file) chooseSub(`file:${addSubFile(file)}`);
  },
  'cancel-convert': () => api.cancelConvert(),
  minimize: () => api.minimize(),
  maximize: () => (mini ? toggleMini() : api.maximize()),
  quit: () => { rememberPosition(); api.setState(S).finally(() => api.close()); },
};

const KEYS = [
  ['Play or pause', 'Space', () => togglePlay()],
  ['Back / forward 10 seconds', '← →', null],
  ['Back / forward 1 minute', 'Ctrl ← →', null],
  ['Back / forward 10 seconds (mouse)', 'Double-click left / right side', null],
  ['Volume up / down', '↑ ↓', null],
  ['Mute', 'M', () => ACTIONS.mute()],
  ['Full screen', 'F', toggleFullscreen],
  ['Next / previous in queue', 'N  P', null],
  ['Next / previous chapter', 'PgDn  PgUp', null],
  ['Stop', 'S', stop],
  ['Slower / faster', '[  ]', null],
  ['Normal speed', '=', () => setSpeed(1)],
  ['Next frame', 'E', frameStep],
  ['Loop a section', 'L', setAbLoop],
  ['Next subtitle track', 'V', cycleSub],
  ['Subtitles earlier / later', 'G  H', null],
  ['Next audio track', 'B', cycleAudio],
  ['Change picture shape', 'A', cycleAspect],
  ['Save picture of frame', 'Shift S', snapshot],
  ['Keep on top', 'T', toggleOnTop],
  ['Lock screen (K twice to unlock)', 'K', lockScreen],
  ['Open files', 'Ctrl O', ACTIONS['open-files']],
  ['Queue', 'Q', () => openPanel('queue')],
  ['About this media', 'I', () => openPanel('info')],
  ['This list', '?', () => openPanel('settings')],
];

function onKey(e) {
  if (locked) {
    if (e.altKey || e.metaKey) return; // Leave system shortcuts such as Alt+F4 and Alt+Tab working.
    e.preventDefault();
    if (e.repeat) return; // Holding K down must not count as two presses.
    if (e.key.toLowerCase() === 'k') pressUnlock('Press K again to unlock');
    else nudgeLock('Screen locked. Press K twice to unlock');
    return;
  }
  const inText = e.target.tagName === 'INPUT' && e.target.type === 'text';
  if (e.key === 'Escape') {
    if (!$('#modal').hidden) { $('#modal').hidden = true; return; }
    if (body.classList.contains('fullscreen')) { api.fullscreen(false); return; }
    const menuOrPanel = $$('.menu').some((m) => !m.hidden) || !$('#panel').hidden;
    if (mini && !menuOrPanel) { toggleMini(); return; }
    closeMenus();
    closePanel();
    return;
  }
  if (inText) return;
  const k = e.key;
  const lower = k.toLowerCase();
  const handled = () => { e.preventDefault(); wake(); };
  if (e.ctrlKey && lower === 'o') { handled(); ACTIONS['open-files'](); return; }
  if (e.ctrlKey && lower === 'm') { handled(); toggleMini(); return; }
  if (e.shiftKey && lower === 's') { handled(); snapshot(); return; }
  if (e.ctrlKey || e.altKey) {
    if (k === 'ArrowLeft') { handled(); skip(-60); }
    if (k === 'ArrowRight') { handled(); skip(60); }
    return;
  }
  const table = {
    ' ': togglePlay, ArrowLeft: () => skip(-10), ArrowRight: () => skip(10), ArrowUp: () => changeVolume(5), ArrowDown: () => changeVolume(-5),
    m: ACTIONS.mute, f: toggleFullscreen, n: () => next(true), p: prev, s: stop, e: frameStep, l: setAbLoop, v: cycleSub, b: cycleAudio, a: cycleAspect, t: toggleOnTop, k: lockScreen,
    q: () => openPanel('queue'), i: () => openPanel('info'), '?': () => openPanel('settings'),
    '[': () => setSpeed(video.playbackRate - 0.1), ']': () => setSpeed(video.playbackRate + 0.1), '=': () => setSpeed(1),
    g: () => { setSubDelay(subs.delay - 0.1); osd(`Subtitle timing ${subs.delay.toFixed(1)} s`); },
    h: () => { setSubDelay(subs.delay + 0.1); osd(`Subtitle timing ${subs.delay.toFixed(1)} s`); },
    Home: () => engine.seek(0), PageDown: () => jumpChapter(1), PageUp: () => jumpChapter(-1),
  };
  const fn = table[k] || table[lower];
  if (fn) { handled(); fn(); }
}

// ---------- Idle, drag and drop, wiring ----------
function wake() {
  if (locked) return;
  body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const busy = video.paused || !media || !media.video || !$('#panel').hidden || !$('#menu-more').hidden || !$('#menu-speed').hidden || dragging;
    if (!busy) body.classList.add('idle');
  }, 2600);
}

function initDrop() {
  let depth = 0;
  const external = (e) => !locked && [...e.dataTransfer.types].includes('Files');
  addEventListener('dragenter', (e) => { if (external(e)) { depth += 1; body.classList.add('dragging'); } });
  addEventListener('dragleave', (e) => { if (external(e)) { depth -= 1; if (depth <= 0) { depth = 0; body.classList.remove('dragging'); } } });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', async (e) => {
    e.preventDefault();
    depth = 0;
    body.classList.remove('dragging');
    const files = [...e.dataTransfer.files];
    if (locked || !files.length) return;
    const subFile = files.length === 1 && /\.(srt|vtt|ass|ssa|sub)$/i.test(files[0].name);
    const paths = await api.pathsForFiles(files);
    if (subFile && media) { chooseSub(`file:${addSubFile(paths[0])}`); return; }
    addToQueue(await api.expand(paths), true);
  });
}

function initControls() {
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-action],[data-panel],[data-menu],[data-convert]');
    if (!t) { if (!e.target.closest('.menu')) closeMenus(); return; }
    if (t.dataset.menu) { toggleMenu(t.dataset.menu); t.blur(); return; }
    closeMenus();
    if (t.dataset.panel) openPanel(t.dataset.panel);
    else if (t.dataset.convert) startConvert(t.dataset.convert);
    else ACTIONS[t.dataset.action]();
    if (t.tagName === 'BUTTON') t.blur();
  });
  $('#url-form').onsubmit = (e) => {
    e.preventDefault();
    const url = $('#url-input').value.trim();
    if (!url) return;
    $('#modal').hidden = true;
    addToQueue([url], true);
  };
  const vol = $('#volume');
  vol.oninput = () => { S.volume = Number(vol.value); S.muted = false; applyVolume(false); };
  vol.onchange = () => vol.blur();
  // A single click waits briefly so that a double-click can mean full screen (middle) or a skip
  // (left or right side) without also pausing.
  let clickTimer;
  let clickWasSkip = false;
  $('#stage').addEventListener('click', (e) => {
    clickWasSkip = false;
    if (e.target.closest('#home')) return;
    const menuOpen = $$('.menu').some((m) => !m.hidden);
    closeMenus();
    if (!$('#panel').hidden) { closePanel(); return; }
    if (menuOpen) return;
    clearTimeout(clickTimer);
    const side = stageSide(e);
    if (tapRun && side === tapRun.dir) { clickWasSkip = true; tapSkip(side); return; }
    clickTimer = setTimeout(togglePlay, 230);
  });
  $('#stage').addEventListener('dblclick', (e) => {
    if (e.target.closest('#home')) return;
    clearTimeout(clickTimer);
    if (clickWasSkip) return;
    const side = stageSide(e);
    if (side && media) tapSkip(side);
    else if (mini) toggleMini();
    else toggleFullscreen();
  });
  $('#stage').addEventListener('wheel', (e) => { if (media) changeVolume(e.deltaY < 0 ? 5 : -5); }, { passive: true });
  addEventListener('mousemove', wake);
  addEventListener('keydown', onKey);

  [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3].forEach((r) => {
    const b = document.createElement('button');
    b.textContent = r === 1 ? 'Normal' : `${r}×`;
    b.dataset.rate = r;
    b.onclick = () => { setSpeed(r); closeMenus(); };
    $('#menu-speed').append(b);
  });

  [['Orca (dark)', 'dark'], ['Belly (light)', 'light']].forEach(([label, value]) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.dataset.value = value;
    b.onclick = () => setTheme(value);
    $('#theme').append(b);
  });
  const resume = $('#resume-on');
  resume.checked = S.resumeOn;
  resume.onchange = () => { S.resumeOn = resume.checked; save(); };

  const keys = $('#keys');
  KEYS.forEach(([label, combo]) => {
    const row = keys.insertRow();
    row.insertCell().textContent = label;
    row.insertCell().textContent = combo;
  });

  api.onConvertProgress((p) => {
    $('#convert-fill').style.width = `${p * 100}%`;
    $('#convert-text').textContent = `Converting… ${Math.round(p * 100)}%`;
  });
  api.onOpenPaths((items) => addToQueue(items, true));
  api.onWindowState((w) => {
    body.classList.toggle('fullscreen', w.fullscreen);
    // Maximize turns into Restore while the window is maximized, like the Windows caption buttons.
    const max = $('.win-buttons .max');
    const label = w.maximized ? 'Restore' : 'Maximize';
    max.querySelector('use').setAttribute('href', w.maximized ? '#i-restore' : '#i-max');
    max.title = label;
    max.setAttribute('aria-label', label);
  });
  api.encoder().then((e) => { $('#about-encoder').textContent = e === 'libx264' ? 'software' : `hardware (${e})`; });

  if ('mediaSession' in navigator) {
    const ms = navigator.mediaSession;
    const unlessLocked = (fn) => () => { if (!locked) fn(); };
    ms.setActionHandler('play', unlessLocked(togglePlay));
    ms.setActionHandler('pause', unlessLocked(togglePlay));
    ms.setActionHandler('previoustrack', unlessLocked(prev));
    ms.setActionHandler('nexttrack', unlessLocked(() => next(true)));
    ms.setActionHandler('stop', unlessLocked(stop));
  }
}

function initVideoEvents() {
  video.addEventListener('play', () => { setPlayIcon(); chain.resume(); api.keepAwake(true); wake(); });
  video.addEventListener('pause', () => { setPlayIcon(); api.keepAwake(false); wake(); });
  video.addEventListener('playing', () => body.classList.remove('buffering'));
  video.addEventListener('canplay', () => body.classList.remove('buffering'));
  video.addEventListener('waiting', () => body.classList.add('buffering'));
  video.addEventListener('seeking', () => { if (engine.mode !== 'direct') body.classList.add('buffering'); });
  video.addEventListener('seeked', () => body.classList.remove('buffering'));
  video.addEventListener('ended', () => { if (media) { delete S.resume[media.input]; media = null; next(false); } });
  video.addEventListener('timeupdate', () => {
    if (!dragging) updateTimeline();
    if (abLoop.b !== null && engine.time >= abLoop.b) engine.seek(abLoop.a);
    if (abLoop.a !== null) renderAbRange();
  });
  engine.addEventListener('stream-error', (e) => onPlayFailed(e.detail));
  engine.addEventListener('fallback', () => osd('Switching to compatibility mode…'));
  const tick = () => { requestAnimationFrame(tick); subs.update(engine.time); };
  tick();
  setInterval(() => { if (media && !video.paused) rememberPosition(); }, 15000);
}

async function main() {
  Object.assign(S, (await api.getState()) || {});
  S.current = -1;
  engine = new Engine(video, await api.server());
  chain = new AudioChain(video);
  subs = new Subtitles($('#subs'));
  setTheme(S.theme);
  initControls();
  initVideoEvents();
  initSeek();
  initDrop();
  initLock();
  initSound();
  initSubtitles();
  initPicture();
  applyVolume(false);
  renderQueue();
  renderRecents();
  setSpeed(1);
  $('#osd').classList.remove('show');
  drawViz();
  addEventListener('beforeunload', () => rememberPosition());
  const items = await api.startupPaths();
  if (items.length) addToQueue(items, true);
  window.__orca = { engine, chain, subs, video, S, get media() { return media; }, get locked() { return locked; }, playIndex, addToQueue, stop, chooseSub, setAudioTrack, snapshot, setSpeed, openPanel, setTheme, get P() { return P; }, applyPicture, setAbLoop };
}

main();
