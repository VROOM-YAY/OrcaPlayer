'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (name) => (...args) => ipcRenderer.invoke(name, ...args);
const on = (name) => (fn) => ipcRenderer.on(name, (_e, payload) => fn(payload));

contextBridge.exposeInMainWorld('orca', {
  server: call('server'),
  encoder: call('encoder'),
  getState: call('state:get'),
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
  fullscreen: call('win:fullscreen'),
  onTop: call('win:ontop'),
  setTitle: call('win:title'),
  mini: call('win:mini'),
  keepAwake: call('awake'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  onOpenPaths: on('open-paths'),
  onWindowState: on('window-state'),
  onConvertProgress: on('convert:progress'),
});
