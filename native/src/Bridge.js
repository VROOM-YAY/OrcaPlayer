// Runs before the interface on every page load and exposes window.orca, the same API the
// Electron preload used to provide. Requests go to the host as WebView2 web messages.
(() => {
  'use strict';
  const wv = window.chrome && window.chrome.webview;
  if (!wv || window.orca) return;
  let seq = 0;
  const pending = new Map();
  const listeners = {};
  // State events (not one-off ones like open-paths): the latest value is kept and handed to
  // a listener that subscribes later. The window opens maximized before the page has set up
  // its listeners, and the caption must still show Restore.
  const STICKY = new Set(['window-state']);
  const latest = {};
  wv.addEventListener('message', (e) => {
    const m = e.data;
    if (!m) return;
    if (m.id !== undefined) {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error));
    } else if (m.event) {
      if (STICKY.has(m.event)) latest[m.event] = m.payload;
      (listeners[m.event] || []).forEach((fn) => fn(m.payload));
    }
  });
  const send = (name, args, extra) => new Promise((resolve, reject) => {
    seq += 1;
    pending.set(seq, { resolve, reject });
    const msg = { id: seq, name, args };
    if (extra && extra.length) wv.postMessageWithAdditionalObjects(msg, extra); else wv.postMessage(msg);
  });
  const call = (name) => (...args) => send(name, args.map((a) => (a === undefined ? null : a)));
  const on = (name) => (fn) => {
    (listeners[name] = listeners[name] || []).push(fn);
    if (name in latest) fn(latest[name]);
  };
  const getState = call('state:get');

  Object.defineProperty(window, 'orca', {
    value: Object.freeze({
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
      // Dropped File objects only carry their real paths across the bridge.
      pathsForFiles: (files) => (files.length ? send('paths', [], files) : Promise.resolve([])),
      onOpenPaths: on('open-paths'),
      onWindowState: on('window-state'),
      onConvertProgress: on('convert:progress'),
    }),
  });
})();
