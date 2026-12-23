'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('phosphor', {
  platform: process.platform,     // 3.2.0: 'win32' / 'linux' (app.js words a few things differently on Linux)
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch (_) { return ''; } },
  describeFiles: (paths) => ipcRenderer.invoke('files:describe', paths),
  filesExpand: (paths) => ipcRenderer.invoke('files:expand', paths),   // 2.9.6
  openDialog: (kind) => ipcRenderer.invoke('files:open-dialog', kind),
  savePlaylist: (items, name) => ipcRenderer.invoke('playlist:save', items, name),
  quickSaveAll: (tabs) => ipcRenderer.invoke('playlist:quicksave-all', tabs),
  unsaved: (tabs) => ipcRenderer.invoke('playlist:unsaved', tabs),       // 4.1.1
  quickSave: (items, name) => ipcRenderer.invoke('playlist:quicksave', items, name),
  histMirror: (items, kind) => ipcRenderer.invoke('hist:mirror', items, kind),   // a History tab's synced copy ('yt' / 'x')
  plList: () => ipcRenderer.invoke('pl:list'),
  plOpen: (p, o) => ipcRenderer.invoke('pl:open', p, o),
  plLocs: (p) => ipcRenderer.invoke('pl:locs', p),             // 2.9.6
  // 2.4: #6 playlist files handed to SlopAMP, #5 Share playlist (.zip), "?" → Make SlopAMP open playlists…
  plOpenFile: (p) => ipcRenderer.invoke('pl:openFile', p),
  sharePlan: (items, name, o) => ipcRenderer.invoke('share:plan', items, name, o),
  shareDest: (cur) => ipcRenderer.invoke('share:dest', cur),
  shareMake: (o) => ipcRenderer.invoke('share:make', o),
  shareCancel: () => ipcRenderer.send('share:cancel'),
  onShareProgress: (cb) => ipcRenderer.on('share:progress', (_e, v) => cb(v)),
  shareOpen: (zip) => ipcRenderer.invoke('share:open', zip),
  appAssoc: () => ipcRenderer.invoke('app:assoc'),
  // 2.4 #19: Minimize to tray / Use media keys, the tray tooltip, Quit from the tray
  sysGet: () => ipcRenderer.invoke('sys:get'),
  sysSet: (k, v) => ipcRenderer.invoke('sys:set', k, v),
  sysTitle: (t) => ipcRenderer.send('sys:title', t),
  aoTray: (o) => ipcRenderer.send('ao:list', o),                     // 4.1.0: the tray's Sound output submenu
  onAoPick: (cb) => ipcRenderer.on('ao:pick', (_e, label) => cb(label)),
  onSysQuit: (cb) => ipcRenderer.on('sys:quit', () => cb()),
  onSysRestored: (cb) => ipcRenderer.on('sys:restored', () => cb()),
  plDelete: (paths) => ipcRenderer.invoke('pl:delete', paths),
  loadPlaylist: () => ipcRenderer.invoke('playlist:load'),
  dlInfo: () => ipcRenderer.invoke('dl:info'),
  dlStart: (job) => ipcRenderer.invoke('dl:start', job),
  dlCancel: (id) => ipcRenderer.send('dl:cancel', id),
  dlChooseDir: (kind) => ipcRenderer.invoke('dl:choose-dir', kind),
  dlResetDirs: () => ipcRenderer.invoke('dl:reset-dirs'),
  dlOpenDir: (kind) => ipcRenderer.send('dl:open-dir', kind),
  onDl: (cb) => ipcRenderer.on('dl:event', (_e, ev) => cb(ev)),
  dlLookup: (vids) => ipcRenderer.invoke('dl:lookup', vids),
  dlRemember: (vid, kind, file, title) => ipcRenderer.send('dl:remember', vid, kind, file, title),
  dlmList: () => ipcRenderer.invoke('dlm:list'),
  dlSize: (job) => ipcRenderer.invoke('dl:size', job),   // 2.9.1: a download's size before it starts
  dlmDelete: (rows) => ipcRenderer.invoke('dlm:delete', rows),
  dlmCleanMissing: () => ipcRenderer.invoke('dlm:clean-missing'),
  dlForget: (vid, kind) => ipcRenderer.send('dl:forget', vid, kind),
  filesExist: (paths) => ipcRenderer.invoke('files:exists', paths),
  trashFile: (p) => ipcRenderer.invoke('file:trash', p),
  fileRename: (p, base, check) => ipcRenderer.invoke('file:rename', p, base, !!check),   // 2.6 Rename
  plRename: (p, base, check) => ipcRenderer.invoke('pl:rename', p, base, !!check),
  dlTitle: (vid, title) => ipcRenderer.send('dl:title', vid, title),
  thumbGet: (file, kind, opts) => ipcRenderer.invoke('thumb:get', file, kind, opts),   // 2.7 Library preview
  plPeek: (p) => ipcRenderer.invoke('pl:peek', p),
  listSubs: (file, opts) => ipcRenderer.invoke('subs:list', file, opts),
  openSubDialog: (near) => ipcRenderer.invoke('subs:open-dialog', near),
  onMediaKey: (cb) => ipcRenderer.on('media-key', (_e, a) => cb(a)),
  prepare: (file, opts) => ipcRenderer.invoke('media:prepare', file, opts),
  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (s) => ipcRenderer.send('state:save', s),
  webMeta: (url) => ipcRenderer.invoke('web:meta', url),
  openExternal: (url) => ipcRenderer.send('shell:open', url),
  showInFolder: (p) => ipcRenderer.send('shell:show', p),
  minimize: () => ipcRenderer.send('win:minimize'),
  close: () => ipcRenderer.send('win:close'),
  closeForce: () => ipcRenderer.send('win:close-force'),                  // 2.9.2: Close anyway (a download is running)
  closeAck: () => ipcRenderer.send('win:close-ack'),                      // 4.1.1: got the question / showing it / staying
  closeShow: () => ipcRenderer.send('win:close-show'),
  closeCancel: () => ipcRenderer.send('win:close-cancel'),
  onCloseAsk: (cb) => ipcRenderer.on('app:close-ask', (_e, o) => cb(o || {})),
  onSysSettings: (cb) => ipcRenderer.on('sys:settings', () => cb()),
  setFullscreen: (on) => ipcRenderer.invoke('win:fullscreen', on),
  clipboardText: () => ipcRenderer.invoke('clipboard:read'),          // 3.2.0
  clipboardWrite: (s) => ipcRenderer.invoke('clipboard:write', s),
  dragAccepted: (id) => ipcRenderer.send('dnd:accepted', id),           // 3.2.0, Linux X11: see x11.js xdndAccept
  setMini: (on) => ipcRenderer.invoke('win:mini', on),
  // movable windows (renderer/winmgr.js <-> windows.js)
  wmSync: (list, reflow) => ipcRenderer.send('wm:sync', list, reflow),
  wmDrag: (phase, id, mode) => ipcRenderer.send('wm:drag', phase, id, mode),
  wmPreset: (name) => ipcRenderer.invoke('wm:preset', name),
  wmOption: (key, value) => ipcRenderer.invoke('wm:option', key, value),
  wmInfo: () => ipcRenderer.invoke('wm:info'),
  wmOnScreen: () => ipcRenderer.invoke('wm:onscreen'),
  wmPopup: (o) => ipcRenderer.send('wm:popup', o),
  wmPopupSize: (o) => ipcRenderer.send('wm:popup-size', o),
  wmPopupHide: () => ipcRenderer.send('wm:popup-hide'),
  wmPopupDrag: (phase) => ipcRenderer.send('wm:popup-drag', phase),
  wmDialog: (o) => ipcRenderer.send('wm:dialog', o),
  wmDialogHide: () => ipcRenderer.send('wm:dialog-hide'),
  wmDialogFront: () => ipcRenderer.send('wm:dialog-front'),     // 2.9.6
  wmDialogDrag: (phase) => ipcRenderer.send('wm:dialog-drag', phase),
  onWm: (cb) => { for (const ch of ['wm:snap', 'wm:layout', 'wm:closed', 'wm:popup-blur', 'wm:onscreen']) ipcRenderer.on(ch, (_e, v) => cb(ch, v)); },
  info: () => ipcRenderer.invoke('app:info'),
  updGet: () => ipcRenderer.invoke('upd:get'),
  updCheck: () => ipcRenderer.invoke('upd:check'),
  updMode: (mode) => ipcRenderer.invoke('upd:mode', mode),
  updDownload: (installAfter) => ipcRenderer.send('upd:download', installAfter),
  updCancel: () => ipcRenderer.send('upd:cancel'),
  updInstall: () => ipcRenderer.send('upd:install'),
  updSkip: () => ipcRenderer.send('upd:skip'),
  updDismiss: () => ipcRenderer.send('upd:dismiss'),
  updPage: () => ipcRenderer.send('upd:page'),
  onUpd: (cb) => ipcRenderer.on('upd:event', (_e, st) => cb(st)),
  // user skins (main.js "user skins (1.7)")
  resolveUrls: (urls) => ipcRenderer.invoke('web:resolve', urls),   // t.co short links (X)
  xResolve: (url, opts) => ipcRenderer.invoke('x:resolve', url, opts),
  radioProbe: (url) => ipcRenderer.invoke('radio:probe', url),                 // 4.1.0: internet radio
  radioOpen: (url) => ipcRenderer.invoke('radio:open', url),
  onRadioMeta: (cb) => ipcRenderer.on('radio:meta', (_e, key, info) => cb(key, info)),   // 2.8: an X post's video link (streamed in the player)
  skinList: () => ipcRenderer.invoke('skin:list'),
  skinCss: (id) => ipcRenderer.invoke('skin:css', id),
  skinSave: (o) => ipcRenderer.invoke('skin:save', o),
  skinRename: (o) => ipcRenderer.invoke('skin:rename', o),
  skinTrash: (ids) => ipcRenderer.invoke('skin:trash', ids),
  skinExport: (id) => ipcRenderer.invoke('skin:export', id),
  skinImport: () => ipcRenderer.invoke('skin:import'),
  skinFolder: () => ipcRenderer.send('skin:folder'),
  skinReveal: (id) => ipcRenderer.send('skin:reveal', id),
  // CLIP (2.3): clip.js
  clipOpen: (f) => ipcRenderer.invoke('clip:open', f),
  clipPeaks: (f) => ipcRenderer.invoke('clip:peaks', f),
  clipFrames: (f, times, h) => ipcRenderer.invoke('clip:frames', f, times, h),
  clipSave: (o) => ipcRenderer.invoke('clip:save', o),
  clipCancel: (job) => ipcRenderer.send('clip:cancel', job),
  clipList: () => ipcRenderer.invoke('clip:list'),
  clipDelete: (paths) => ipcRenderer.invoke('clip:delete', paths),
  clipRename: (p, name) => ipcRenderer.invoke('clip:rename', p, name),
  clipPick: () => ipcRenderer.invoke('clip:pick'),
  clipFolder: (kind) => ipcRenderer.send('clip:folder', kind),
  clipLoudness: (o) => ipcRenderer.invoke('clip:loudness', o),          // 2.9.4
  clipGifEstimate: (o) => ipcRenderer.invoke('clip:gif-estimate', o),
  clipOpenFile: (p) => ipcRenderer.send('clip:open-file', p),
  clipJoin: (o) => ipcRenderer.invoke('clip:join', o),                       // 2.9.7: Join v1
  clipSubsYouTube: (url) => ipcRenderer.invoke('clip:subs-youtube', url),    // 2.9.7: Captions from YouTube (yt-dlp)
  clipPickImage: () => ipcRenderer.invoke('clip:pick-image'),
  clipPickJoin: () => ipcRenderer.invoke('clip:pick-join'),          // 2.9.9
  clipPickConvert: () => ipcRenderer.invoke('clip:pick-convert'),    // 3.0.0: Batch convert
  clipSizes: (paths) => ipcRenderer.invoke('clip:sizes', paths),
  convertBusy: (on) => ipcRenderer.send('clip:convert-busy', !!on),
  clipImageUrl: (p) => ipcRenderer.invoke('clip:image-url', p),
  clipEntry: (p) => ipcRenderer.invoke('clip:entry', p),
  clipShapeFrame: (o) => ipcRenderer.invoke('clip:shape-frame', o),       // 2.9.8
  clipSoundInfo: (f) => ipcRenderer.invoke('clip:sound-info', f),
  clipPickSound: () => ipcRenderer.invoke('clip:pick-sound'),
  onClip: (cb) => ipcRenderer.on('clip:event', (_e, ev) => cb(ev)),
  // 2.5 #22: X-ready MP4s
  xStatus: (files) => ipcRenderer.invoke('x:status', files),
  xPlan: (f, acct) => ipcRenderer.invoke('x:plan', f, acct),      // 2.9.7: acct = the saved X account
  xFix: (o) => ipcRenderer.invoke('x:fix', o),
  xCancel: (job) => ipcRenderer.send('x:cancel', job),
  clipShots: (o) => ipcRenderer.invoke('clip:shots', o),          // SHOTS (SLOP's LOOK, in CLIP)
  clipShotAdd: (o) => ipcRenderer.invoke('clip:shot-add', o),
  clipShotSet: (o) => ipcRenderer.invoke('clip:shot-set', o),
  clipShotDel: (o) => ipcRenderer.invoke('clip:shot-del', o),
  clipShotBurst: (o) => ipcRenderer.invoke('clip:shot-burst', o),
  clipShotKeep: (o) => ipcRenderer.invoke('clip:shot-keep', o),
  clipShotFolder: (o) => ipcRenderer.send('clip:shot-folder', o),
  // the YOUTUBE window (2.3): ytweb.js
  ytwRect: (r) => ipcRenderer.send('ytweb:rect', r),
  ytwNav: (cmd, arg) => ipcRenderer.invoke('ytweb:nav', cmd, arg),
  ytwPause: () => ipcRenderer.send('ytweb:pause'),
  ytwClear: () => ipcRenderer.invoke('ytweb:clear'),
  onYtw: (cb) => ipcRenderer.on('ytweb:event', (_e, ev) => cb(ev)),
  onFullscreen: (cb) => ipcRenderer.on('fullscreen', (_e, v) => cb(v)),
  onOpenFiles: (cb) => ipcRenderer.on('open-files', (_e, v) => cb(v))
});
