'use strict';
// Application shell: window, dialogs, library scanning and persistence.
const { app, BrowserWindow, dialog, ipcMain, shell, powerSaveBlocker } = require('electron');
const fs = require('fs');
const path = require('path');
const media = require('./media');

const MEDIA_EXT = new Set(('3g2 3gp aac ac3 aiff alac amr ape asf avi dts dv f4v flac flv m2ts m2v m4a m4v mka mkv mov mp2 mp3 mp4 mpeg mpg mts mxf ogg oga ogv ogm opus rm rmvb ts tta vob wav webm wma wmv wv').split(' ').map((e) => `.${e}`));
const LIST_EXT = new Set(['.m3u', '.m3u8', '.pls']);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

let win;
let normalBounds = null;
let restored = null;
let sleepBlock = null;
const startupPaths = [];

if (!process.env.ORCA_TEST && !app.requestSingleInstanceLock()) app.quit();

function cliPaths(argv) {
  return argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && a !== '.' && (media.isUrl(a) || fs.existsSync(a))).map((a) => (media.isUrl(a) ? a : path.resolve(a)));
}

function scanFolder(dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  entries.sort((a, b) => collator.compare(a.name, b.name));
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) scanFolder(full, out);
    else if (MEDIA_EXT.has(path.extname(e.name).toLowerCase())) out.push(full);
  }
  return out;
}

function readPlaylist(file) {
  const dir = path.dirname(file);
  const lines = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/);
  const isPls = path.extname(file).toLowerCase() === '.pls';
  return lines
    .map((l) => (isPls ? (/^File\d+=(.*)$/i.exec(l.trim()) || [])[1] : l.trim()))
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => (media.isUrl(l) ? l : path.resolve(dir, l.replace(/^file:\/\/\/?/i, ''))));
}

// Turns anything dropped or opened (files, folders, playlists, addresses) into a flat play list.
function expand(items) {
  const out = [];
  for (const item of items) {
    if (media.isUrl(item)) { out.push(item); continue; }
    try {
      if (fs.statSync(item).isDirectory()) scanFolder(item, out);
      else if (LIST_EXT.has(path.extname(item).toLowerCase())) out.push(...readPlaylist(item));
      else out.push(item);
    } catch { /* skip paths that have vanished */ }
  }
  return out;
}

const stateFile = () => path.join(app.getPath('userData'), 'orca-state.json');

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 720, minWidth: 400, minHeight: 240, frame: false, show: false,
    backgroundColor: '#000000', title: 'OrcaPlayer',
    icon: path.join(__dirname, '../../build/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload.js'), contextIsolation: true, sandbox: true,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
  win.once('ready-to-show', () => { win.maximize(); win.show(); }); // opens maximized
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const sendWindowState = () => win.webContents.send('window-state', { maximized: win.isMaximized(), fullscreen: win.isFullScreen(), onTop: win.isAlwaysOnTop() });
  for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'always-on-top-changed']) win.on(ev, sendWindowState);
  win.webContents.on('did-finish-load', sendWindowState);
}

const dialogFilters = [
  { name: 'Media', extensions: [...MEDIA_EXT, ...LIST_EXT].map((e) => e.slice(1)) },
  { name: 'All files', extensions: ['*'] },
];

function registerIpc() {
  const handle = (name, fn) => ipcMain.handle(name, (_e, ...args) => fn(...args));
  handle('server', () => media.serverInfo());
  handle('encoder', async () => (await media.encoder()).name);
  handle('state:get', () => { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return null; } });
  handle('state:set', (state) => fs.promises.writeFile(stateFile(), JSON.stringify(state)));
  handle('startup-paths', () => expand(startupPaths.splice(0)));
  handle('expand', (items) => expand(items));
  handle('probe', (input) => media.probe(input));
  handle('seek-point', (input, t) => media.seekPoint(input, t));
  handle('subs:file', (file) => media.subtitleFile(file));
  handle('subs:embedded', (input, index) => media.subtitleEmbedded(input, index));

  handle('open:files', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose what to play', properties: ['openFile', 'multiSelections'], filters: dialogFilters });
    return r.canceled ? [] : expand(r.filePaths);
  });
  handle('open:folder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a folder', properties: ['openDirectory'] });
    return r.canceled ? [] : expand(r.filePaths);
  });
  handle('open:subtitle', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a subtitle file', properties: ['openFile'], filters: [{ name: 'Subtitles', extensions: media.SUB_EXT.map((e) => e.slice(1)) }] });
    return r.canceled ? null : r.filePaths[0];
  });

  handle('playlist:save', async (items) => {
    const r = await dialog.showSaveDialog(win, { title: 'Save queue', defaultPath: 'My queue.m3u8', filters: [{ name: 'Playlist', extensions: ['m3u8'] }] });
    if (r.canceled) return null;
    await fs.promises.writeFile(r.filePath, `#EXTM3U\n${items.join('\n')}\n`);
    return r.filePath;
  });

  handle('snapshot', async (dataUrl, name) => {
    const dir = path.join(app.getPath('pictures'), 'OrcaPlayer');
    await fs.promises.mkdir(dir, { recursive: true });
    const safe = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 80);
    const file = path.join(dir, `${safe} ${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
    await fs.promises.writeFile(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
    return file;
  });
  handle('reveal', (file) => shell.showItemInFolder(file));

  handle('convert:start', async (input, preset) => {
    const stem = media.isUrl(input) ? 'stream' : path.basename(input, path.extname(input));
    const r = await dialog.showSaveDialog(win, { title: 'Save converted file', defaultPath: `${stem} (converted).${preset}`, filters: [{ name: preset.toUpperCase(), extensions: [preset] }] });
    if (r.canceled) return null;
    return media.convert({ input, output: r.filePath, preset }, (p) => win.webContents.send('convert:progress', p));
  });
  handle('convert:cancel', () => media.cancelConvert());

  handle('win:minimize', () => win.minimize());
  handle('win:maximize', () => (win.isMaximized() ? win.unmaximize() : win.maximize()));
  handle('win:close', () => win.close());
  handle('win:fullscreen', (on) => win.setFullScreen(on === undefined ? !win.isFullScreen() : on));
  handle('win:ontop', (on) => { win.setAlwaysOnTop(on); return win.isAlwaysOnTop(); });
  handle('win:title', (title) => win.setTitle(title));
  handle('win:mini', (on) => {
    if (on) {
      // Windows rounds sizes at fractional scaling. Reusing the size we asked for stops it creeping per toggle.
      const now = win.getBounds();
      const unchanged = restored && ['x', 'y', 'width', 'height'].every((k) => now[k] === restored.actual[k]);
      normalBounds = unchanged ? restored.wanted : now;
      win.setAlwaysOnTop(true);
      win.setBounds({ ...normalBounds, width: 480, height: 270 });
    } else if (normalBounds) {
      win.setAlwaysOnTop(false);
      win.setBounds(normalBounds);
      restored = { wanted: normalBounds, actual: win.getBounds() };
      normalBounds = null;
    }
  });
  handle('awake', (on) => {
    if (on && sleepBlock === null) sleepBlock = powerSaveBlocker.start('prevent-display-sleep');
    if (!on && sleepBlock !== null) { powerSaveBlocker.stop(sleepBlock); sleepBlock = null; }
  });
}

app.on('second-instance', (_e, argv) => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  const items = expand(cliPaths(argv));
  if (items.length) win.webContents.send('open-paths', items);
});

app.whenReady().then(async () => {
  startupPaths.push(...cliPaths(process.argv));
  await media.startServer();
  media.encoder();
  registerIpc();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
