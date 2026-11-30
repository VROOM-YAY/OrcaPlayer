// Runs before the interface on every page load and exposes window.orca, the same API the
// Electron preload and the WebView2 shell provided. Requests go to the host's own 127.0.0.1
// server (with this run's token); events come back through window.__orcaEmit.
(() => {
  'use strict';
  if (window.orca || window.top !== window) return;
  const BASE = /*BASE*/'';
  const TOKEN = /*TOKEN*/'';
  const OS = /*OS*/'windows';
  if (!BASE || location.origin !== BASE) return;

  const listeners = {};
  // State events (not one-off ones like open-paths): the latest value is kept and handed to
  // a listener that subscribes later. The window opens maximized before the page has set up
  // its listeners, and the caption must still show Restore.
  const STICKY = new Set(['window-state']);
  const latest = {};
  const fire = (name, payload) => {
    if (STICKY.has(name)) latest[name] = payload;
    (listeners[name] || []).forEach((fn) => { try { fn(payload); } catch (e) { console.error(e); } });
  };
  Object.defineProperty(window, '__orcaEmit', { value: (name, payload) => (name === 'native-drag' ? nativeDrag(payload) : fire(name, payload)) });

  const send = async (name, args) => {
    const r = await fetch(`${BASE}/ipc/${encodeURIComponent(name)}`, {
      method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-Orca-Token': TOKEN },
      body: JSON.stringify(args),
    });
    const m = await r.json();
    if (!m.ok) throw new Error(m.error);
    return m.result;
  };
  const call = (name) => (...args) => send(name, args.map((a) => (a === undefined ? null : a)));
  const on = (name) => (fn) => {
    (listeners[name] = listeners[name] || []).push(fn);
    if (name in latest) fn(latest[name]);
  };
  const getState = call('state:get');

  // ---- Files dropped on the window ---------------------------------------------------
  // The host's native drop handler knows the real paths (web pages never do). It is turned
  // into the drag events the interface already listens for, carrying stand-in File objects
  // whose paths pathsForFiles looks up.
  const dropped = new WeakMap();
  let lastDrop = [];
  const transfer = (paths) => {
    const dt = new DataTransfer();
    for (const p of paths) {
      const file = new File([], p.split(/[\\/]/).pop() || p);
      dropped.set(file, p);
      dt.items.add(file);
    }
    return dt;
  };
  const dispatch = (type, paths) => {
    const ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer(paths) });
    (document.elementFromPoint(innerWidth / 2, innerHeight / 2) || document.body).dispatchEvent(ev);
  };
  let entered = [];
  const nativeDrag = (m) => {
    if (!m) return;
    if (m.type === 'enter') { entered = m.paths || []; dispatch('dragenter', entered); }
    else if (m.type === 'leave') { dispatch('dragleave', entered); entered = []; }
    else if (m.type === 'drop') { lastDrop = m.paths || []; dispatch('drop', lastDrop); entered = []; }
  };
  const pathsForFiles = async (files) => [...files].map((f, i) => dropped.get(f) || lastDrop.find((p) => p.split(/[\\/]/).pop() === f.name) || lastDrop[i]).filter(Boolean);

  Object.defineProperty(window, 'orca', {
    value: Object.freeze({
      platform: OS,
      server: call('server'),
      encoder: call('encoder'),
      getState: () => getState().then((s) => (s === undefined ? null : s)),
      setState: call('state:set'),
      startupPaths: call('startup-paths'),
      expand: call('expand'),
      probe: call('probe'),
      seekPoint: call('seek-point'),
      subtitleFile: call('subs:file'),
      subtitleEmbedded: call('subs:embedded'),
      openFiles: call('open:files'),
      openFolder: call('open:folder'),
      openSubtitle: call('open:subtitle'),
      savePlaylist: call('playlist:save'),
      snapshot: call('snapshot'),
      reveal: call('reveal'),
      convert: call('convert:start'),
      cancelConvert: call('convert:cancel'),
      minimize: call('win:minimize'),
      maximize: call('win:maximize'),
      close: call('win:close'),
      fullscreen: (...args) => send('win:fullscreen', args.length && args[0] !== undefined ? [args[0]] : []),
      onTop: call('win:ontop'),
      setTitle: call('win:title'),
      mini: call('win:mini'),
      keepAwake: call('awake'),
      bounds: call('win:bounds'),
      testConvert: call('test:convert'),
      pathsForFiles: (files) => (files.length ? pathsForFiles(files) : Promise.resolve([])),
      onOpenPaths: on('open-paths'),
      onWindowState: on('window-state'),
      onConvertProgress: on('convert:progress'),
    }),
  });

  // macOS and Linux keep the system's own title bar and window buttons.
  if (OS !== 'windows') {
    const style = document.createElement('style');
    style.textContent = '.win-buttons { display: none !important; }';
    const add = () => document.head.appendChild(style);
    if (document.head) add(); else document.addEventListener('DOMContentLoaded', add, { once: true });
  }
})();
