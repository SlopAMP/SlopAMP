'use strict';
// SlopAMP's movable windows, main-process side.
//
// The renderer (src/renderer/winmgr.js) opens one real window per panel with window.open(): the player
// ("main"), the equalizer, the video/visualizer, the playlist, the Skin Editor (1.7), CLIP and YOUTUBE (2.3), plus two hidden helper windows that
// host popup menus and dialogs. All of them share one renderer process, so the player code drives every
// window directly. This file owns the geometry: where each window is, snapping, docked groups, layout
// presets, "Reset layout" and saving the layout between launches.
//
// Saved layout (state.layout):
//   { version: 1, skin: 'default', preset: 'classic', snap: true, onTop: false,
//     windows: { main: {x,y,w,h}, eq: {...}, video: {...}, playlist: {...}, skined: {...}, clip: {...}, ytweb: {...} },
//     ytFree: true,                      // the user moved/resized the YOUTUBE window: it opens where they left it (2.3)
//     heights: { main: 171, ... },       // on-screen heights (a rolled-up window is just its title bar)
//     panels: { skins: {x,y} } }          // where the skin picker was dragged to
// `skin` is the chosen skin's id (src/renderer/skins.js); "Reset layout" and the lightning bolt never change it.

const { BrowserWindow, screen } = require('electron');

// (2.3.1: SLOP's window is gone; a 'slop' entry in an older saved layout is simply ignored)
const PANELS = ['main', 'eq', 'video', 'playlist', 'skined', 'clip', 'ytweb', 'xweb', 'settings'];   // xweb: X PLAYER (2.8); settings: SETTINGS (2.9.2)
const STACK = ['main', 'eq', 'video', 'playlist'];   // the column the layout presets arrange
// the Skin Editor (1.7), CLIP and YOUTUBE (2.3) float beside it
const FLOAT = ['skined', 'clip', 'ytweb', 'xweb', 'settings'];
const HOSTS = ['popup', 'dialog'];
const FIT = new Set(['main', 'eq']);            // height follows the content
const MIN = { main: [420, 60], eq: [420, 40], video: [320, 180], playlist: [300, 150], skined: [460, 420], clip: [600, 420], ytweb: [800, 400], xweb: [420, 360], settings: [600, 400] };
const DEF = { w: 420, main: 190, eq: 160, video: 240, playlist: 300, skined: 680, skinedW: 540, clip: 770, clipW: 860, ytweb: 800, ytwebW: 1100, xweb: 640, xwebW: 620, settings: 600, settingsW: 780 };
const MINI_W = 480;       // mini mode (2.4): the player window becomes a bar this wide
const YT_MIN_W = 800;     // the YOUTUBE window is never narrower: on a small screen it overlaps the stack instead
const SNAP = 10;          // px: how close an edge must be to snap
const TOUCH = 1;          // px: edges this close count as docked
// classic-noeq (2.3): Classic (stacked) with the EQ window hidden (the renderer hides it first)
const PRESETS = ['classic', 'classic-noeq', 'side', 'bigvis'];

const r4 = (b) => ({ x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) });
const overlap = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0);

class WindowManager {
  constructor({ getLayout, saveLayout, log, legacyWindow, legacyPlHeight, version, x11, mac }) {
    this.mac = !!mac;               // macOS
    this.log = log || (() => {});
    this.x11 = !!x11;               // Linux on X11 / XWayland (3.2.0)
    this.version = version || '';
    this.saveLayout = saveLayout;
    this.wins = new Map();          // id -> BrowserWindow (panels and hosts)
    this.visible = { main: true, eq: false, video: false, playlist: false, skined: false, clip: false, ytweb: false, xweb: false, settings: false };
    this.onPanel = null;            // (id, shown) for windows with their own content (the YOUTUBE window's web page)
    this.shade = {};
    this.fitH = {};
    this.applied = {};              // id -> last bounds we set (to tell our moves from the user's)
    this.fsMoving = false;          // macOS: the video window is going into or out of fullscreen (see fsChange)
    this.drag = null;
    this.mini = false;
    this.savedH = {};
    this.minH = {};                 // id -> smallest height the system allowed (see apply)
    this.layout = this.normalize(getLayout(), legacyWindow, legacyPlHeight);
    this.started = false;
  }

  // ---------- layout model ----------
  normalize(l, legacy, legacyPl) {
    const ok = (b) => b && [b.x, b.y, b.w, b.h].every(Number.isFinite);
    const out = { version: 1, clip294: true, skin: 'default', preset: 'classic', snap: true, onTop: false, windows: {}, heights: {}, panels: {} };
    if (l && typeof l === 'object') {
      if (typeof l.skin === 'string' && /^(user:)?[a-z0-9-]{1,60}$/.test(l.skin)) out.skin = l.skin;   // user:<slug> = a user skin (1.7)
      if (PRESETS.includes(l.preset) || l.preset === 'custom') out.preset = l.preset;
      // the last layout picked (2.3.1): moving a window makes `preset` "custom", this stays (the lightning bolt reads it)
      if (PRESETS.includes(l.lastPreset)) out.lastPreset = l.lastPreset; else if (PRESETS.includes(out.preset)) out.lastPreset = out.preset;
      out.snap = l.snap !== false; out.onTop = !!l.onTop; if (l.ytFree) out.ytFree = true;
      // mini mode (2.4): on at the last quit? and where the bar was (windows.main stays the full player's spot)
      if (l.mini === true) out.mini = true;
      if (l.miniPos && Number.isFinite(l.miniPos.x) && Number.isFinite(l.miniPos.y)) out.miniPos = { x: Math.round(l.miniPos.x), y: Math.round(l.miniPos.y) };
      for (const id of PANELS) if (l.windows && ok(l.windows[id])) out.windows[id] = r4(l.windows[id]);
      // heights the windows really had (rolled-up windows are shorter than windows[id].h)
      if (l.heights && typeof l.heights === 'object') for (const id of PANELS) if (Number.isFinite(l.heights[id])) out.heights[id] = Math.round(l.heights[id]);
      // where movable popups (the skin picker) were left: { skins: {x, y} }
      if (l.panels && typeof l.panels === 'object') for (const [k, v] of Object.entries(l.panels)) if (/^[a-z]{1,20}$/.test(k) && v && Number.isFinite(v.x) && Number.isFinite(v.y)) out.panels[k] = { x: Math.round(v.x), y: Math.round(v.y) };
    }
    if (STACK.every(id => out.windows[id])) {
      for (const id of FLOAT) if (!out.windows[id]) out.windows[id] = this.floatSpot(out.windows, id);   // layouts saved before 1.6 / 1.7
      for (const id of PANELS) { const b = out.windows[id]; b.w = Math.max(MIN[id][0], b.w); b.h = Math.max(MIN[id][1], b.h); }
      // 2.9.4: CLIP has tabs now and needs more room: a CLIP window saved smaller than the new size grows once
      if (!(l && l.clip294)) {
        const b = out.windows.clip, wa = screen.getDisplayMatching({ x: b.x, y: b.y, width: b.w, height: b.h }).workArea;
        b.w = Math.max(b.w, Math.min(DEF.clipW, wa.width)); b.h = Math.max(b.h, Math.min(DEF.clip, wa.height));
        b.x = Math.max(wa.x, Math.min(b.x, wa.x + wa.width - b.w)); b.y = Math.max(wa.y, Math.min(b.y, wa.y + wa.height - b.h));
      }
      out.clip294 = true;
      return out;
    }
    // First launch of 1.3 (or a broken layout): the classic stack, where the old single window was.
    // 4.0.1: a new install (no layout, no older single window) starts in Classic (stacked, No EQ): the EQ window is
    // hidden (app.js) and the video window sits right under the player; E brings the EQ back as Classic (stacked).
    const fresh = !l && !legacy;
    if (fresh) out.preset = out.lastPreset = 'classic-noeq';
    const wa = screen.getPrimaryDisplay().workArea;
    const w = legacy && Number.isFinite(legacy.width) ? Math.max(420, Math.min(legacy.width, wa.width)) : DEF.w;
    let x = legacy && Number.isFinite(legacy.x) ? legacy.x : Math.round(wa.x + (wa.width - w) / 2);
    let y = legacy && Number.isFinite(legacy.y) ? legacy.y : wa.y + 40;
    const plH = Math.max(150, Math.min(600, legacyPl || DEF.playlist));
    const vidH = legacy && Number.isFinite(legacy.height) ? Math.max(180, legacy.height - DEF.main - DEF.eq - plH) : DEF.video;
    let cy = y;
    for (const id of STACK) {
      const h = id === 'video' ? vidH : id === 'playlist' ? plH : DEF[id];
      out.windows[id] = { x, y: cy, w, h }; if (!(fresh && id === 'eq')) cy += h;
    }
    for (const id of FLOAT) out.windows[id] = this.floatSpot(out.windows, id);
    return out;
  }
  // Where a floating window (Skin Editor, CLIP, YOUTUBE when it isn't docked) opens: beside the player's windows (right or left, whichever covers less of them), on the
  // player's screen, top edge level with the player. W: the layout's windows.
  floatSpot(W, id) {
    const m = W.main, rs = STACK.map(k => W[k]).filter(Boolean);
    const x0 = Math.min(...rs.map(r => r.x)), x1 = Math.max(...rs.map(r => r.x + r.w));
    const wa = screen.getDisplayMatching({ x: m.x, y: m.y, width: m.w, height: 40 }).workArea;
    const w = Math.min(DEF[`${id}W`], wa.width), h = Math.min(DEF[id], wa.height);
    const xr = Math.max(wa.x, Math.min(x1, wa.x + wa.width - w)), xl = Math.max(wa.x, Math.min(x0 - w, wa.x + wa.width - w));
    let x = Math.max(0, x1 - xr) <= Math.max(0, xl + w - x0) ? xr : xl;
    let y = Math.max(wa.y, Math.min(m.y, wa.y + wa.height - h));
    // the other floating windows: try the other side of the player, else step down-right so both title bars show
    const others = FLOAT.filter(k => k !== id && W[k]).map(k => W[k]);
    const hits = (px, py) => others.some(o => px < o.x + o.w && o.x < px + w && py < o.y + o.h && o.y < py + h);
    if (others.length && hits(x, y)) {
      const alt = x === xr ? xl : xr;
      if (!hits(alt, y)) x = alt;
      else { x = Math.min(x + 40, wa.x + wa.width - w); y = Math.min(y + 40, wa.y + wa.height - h); }
    }
    return { x: Math.round(x), y: Math.round(y), w, h };
  }
  // ---------- the YOUTUBE window (2.3) ----------
  // Opening it moves SlopAMP's windows (everything docked to the player) to the left edge of their screen and
  // the YOUTUBE window fills the rest, full height. It's never narrower than YT_MIN_W: on a small screen it
  // overlaps the stack instead of squeezing it. Once the user moves or resizes it (layout.ytFree), it opens
  // where they left it and nothing else moves. Closing it moves the stack back across (docking only moves it
  // sideways), unless the user dragged the stack meanwhile.
  dockYt() {
    const W = this.layout.windows;
    if (this.layout.ytFree) {
      if (!this.onScreen(this.rect('ytweb'))) Object.assign(W.ytweb, this.floatSpot(W, 'ytweb'));
      this.ytPrev = null;
      return;
    }
    const ids = this.group('main').filter(id => id !== 'ytweb' && !FLOAT.includes(id));
    const rs = ids.map(id => this.rect(id));
    const m = this.rect('main');
    const wa = screen.getDisplayMatching({ x: m.x, y: m.y, width: m.w, height: Math.max(20, m.h) }).workArea;
    const x0 = Math.min(...rs.map(r => r.x)), x1 = Math.max(...rs.map(r => r.x + r.w));
    const dx = wa.x - x0;
    this.ytPrev = { dx, ids, moved: false };
    for (const id of ids) { W[id].x += dx; this.apply(id); }
    const right = x1 + dx, room = wa.x + wa.width - right;
    const w = Math.min(wa.width, Math.max(YT_MIN_W, room));
    W.ytweb = { x: room >= YT_MIN_W ? right : wa.x + wa.width - w, y: wa.y, w, h: wa.height };
  }
  undockYt() {
    const p = this.ytPrev; this.ytPrev = null;
    if (!p || p.moved || !p.dx) return;     // the user moved the stack while YOUTUBE was open: leave it there
    const W = this.layout.windows;
    for (const id of p.ids) { if (!W[id]) continue; W[id].x -= p.dx; this.apply(id); }
    this.persist();
  }
  b(id) { return this.layout.windows[id]; }
  // Height the window really has: content height for fit windows and shaded windows.
  hOf(id) {
    if (!((FIT.has(id) || this.shade[id]) && this.fitH[id])) return this.b(id).h;
    return Math.max(this.fitH[id], this.minH[id] || 0);
  }
  rect(id) { const b = this.b(id); return { x: b.x, y: b.y, w: b.w, h: this.hOf(id) }; }
  shown(id) { return !!this.visible[id] && this.wins.has(id); }
  others(ids) { return PANELS.filter(id => !ids.includes(id) && this.shown(id)); }
  persist() {
    clearTimeout(this.saveT);
    this.saveT = setTimeout(() => this.flush(), 300);
  }
  flush() {
    clearTimeout(this.saveT);
    if (this.started) this.layout.heights = Object.fromEntries(PANELS.map(id => [id, this.hOf(id)]));
    const out = JSON.parse(JSON.stringify(this.layout));
    if (this.mini && this.preMini) {        // mini mode: save the full player's spot, and the bar's separately
      const b = this.b('main');
      out.miniPos = { x: b.x, y: b.y };
      out.windows.main = r4(this.preMini.b); out.heights.main = this.preMini.h;
    }
    try { this.saveLayout(out); } catch (e) { this.log('layout save failed', e); }
  }

  // ---------- window creation ----------
  mainOptions(base) {
    const b = this.rect('main');
    // Not natively resizable: Windows won't make a resizable window shorter than about 39 px (too tall for
    // a rolled-up title bar), and SlopAMP resizes its windows itself (grip and edges) anyway.
    return { ...base, x: b.x, y: b.y, width: b.w, height: b.h, resizable: false, maximizable: false, fullscreenable: false, thickFrame: false };
  }
  // Options for a window the renderer opens with window.open(url, id).
  childOptions(id, base) {
    const main = this.wins.get('main');
    // thickFrame off (Windows): square corners and no drop shadows, so docked windows meet cleanly.
    // Resizing is done by SlopAMP itself (grip and edges), with snapping.
    const common = { ...base, show: false, frame: false, thickFrame: false, skipTaskbar: true, parent: main || undefined, minimizable: false, maximizable: false };
    if (PANELS.includes(id)) {
      const b = this.rect(id);
      const o = { ...common, x: b.x, y: b.y, width: b.w, height: b.h, resizable: false, fullscreenable: id === 'video' };
      // Linux X11 (3.2.0): Electron makes every window created with a parent a dialog (_NET_WM_WINDOW_TYPE_DIALOG), and
      // GNOME never lets a dialog go fullscreen. The video window (fullscreen video and visualizer) is created without
      // one and gets the player as its parent right after (attach), so it still stays with the player.
      if (this.x11 && id === 'video') delete o.parent;
      // macOS: a child window there is carried along by every move of its parent, by the system itself, whether it's
      // docked to the player or not (and it can't have a fullscreen Space of its own). SlopAMP moves the docked
      // windows itself, so on macOS the panels are plain windows; macPanels() does what the parent did for them.
      if (this.mac) delete o.parent;
      return o;
    }
    // popup menus / dialogs: positioned and sized when they're used
    return { ...common, width: 300, height: 200, resizable: false, fullscreenable: false, alwaysOnTop: id === 'popup', focusable: true };
  }
  attach(id, win) {
    this.wins.set(id, win);
    if (this.x11 && id === 'video' && !win.getParentWindow()) {   // see childOptions (3.2.0)
      const m = this.wins.get('main');
      if (m && !m.isDestroyed()) win.setParentWindow(m);
      // GNOME keeps only dialogs out of the dock, Alt+Tab and the Overview, and Electron's skipTaskbar does nothing on
      // Linux: ask the window manager (x11.js) each time the window is shown
      win.on('show', () => {
        if (win.isDestroyed()) return;
        require('./x11').netWmState(win.getNativeWindowHandle().readUInt32LE(0), true, ['_NET_WM_STATE_SKIP_TASKBAR', '_NET_WM_STATE_SKIP_PAGER'])
          .then((r) => { if (r !== 'ok') this.log('video window: skip taskbar:', r); }, (e) => this.log('video window: skip taskbar failed:', e.message));
      });
    }
    if (id === 'main' || id === 'video') this.watchShown(win);     // 4.0.1
    if (id === 'main') { this.watch(id, win); win.on('focus', () => this.dialogUp()); if (this.layout.onTop) win.setAlwaysOnTop(true); if (this.mac) this.macPanels(win); return; }
    if (!PANELS.includes(id) && !HOSTS.includes(id)) return;
    win.setMenu(null);
    // Alt+F4 on a panel hides it like its ✕ button; the windows only really close when SlopAMP quits.
    win.on('close', (e) => {
      if (this.quitting) return;
      e.preventDefault();
      if (this.onOutsideClose) this.onOutsideClose();      // 4.1.1: Setup asking SlopAMP to close (main.js)
      this.toRenderer('wm:closed', id);      // panels: like their ✕ · popup: close the menu · dialog: cancel it
      if (id === 'popup') this.hidePopup();
    });
    if (id === 'popup') win.on('blur', () => setTimeout(() => {
      const f = BrowserWindow.getFocusedWindow();
      if (!f || ![...this.wins.values()].includes(f)) this.toRenderer('wm:popup-blur');
    }, 0));
    if (PANELS.includes(id)) {
      this.watch(id, win);
      win.on('focus', () => this.dialogUp());
      if (this.layout.onTop) win.setAlwaysOnTop(true);
      if (id === 'video') {
        win.on('enter-full-screen', () => { this.fsMoving = false; this.toRenderer('fullscreen', true); });
        win.on('leave-full-screen', () => {
          this.toRenderer('fullscreen', false);
          if (!this.mac) { setTimeout(() => this.apply('video'), 50); return; }
          // macOS: every window back where the model has it, and once more after its last moves of its own
          setTimeout(() => { this.applyAll(); setTimeout(() => { this.applyAll(); this.fsMoving = false; }, 250); }, 50);
        });
      }
    }
  }
  // macOS (the panels have no parent window there, see childOptions): they go to the Dock with the player and come
  // back with it, and all come to the front together when SlopAMP is switched to with a click on one of them.
  macPanels(main) {
    const panels = () => PANELS.filter(id => id !== 'main').map(id => [id, this.wins.get(id)]).filter(([, w]) => w && !w.isDestroyed());
    main.on('minimize', () => { for (const [, w] of panels()) if (w.isVisible() && !w.isFullScreen()) w.hide(); });
    main.on('restore', () => {
      for (const [id, w] of panels()) if (this.visible[id] && !w.isVisible()) w.showInactive();
      this.applyAll();
    });
  }
  macRaise() {
    const f = BrowserWindow.getFocusedWindow();
    for (const id of PANELS) { const w = this.wins.get(id); if (w && !w.isDestroyed() && w.isVisible() && w !== f && !w.isFullScreen()) w.moveTop(); }
    if (f && !f.isDestroyed() && [...this.wins.values()].includes(f)) f.moveTop();
  }
  // 4.0.1: the page hears when the player or the video window goes off screen (minimized, hidden, in the tray) and
  // comes back, so the visualizer, the clock and the seek bar stop drawing meanwhile (app.js). Chromium's own
  // throttling is off (main.js: backgroundThrottling false, so sound and video never stall), so it can't be relied on.
  watchShown(win) {
    const send = () => { clearTimeout(this.shownT); this.shownT = setTimeout(() => this.toRenderer('wm:onscreen', this.onScreenNow()), 40); };
    for (const ev of ['minimize', 'restore', 'hide', 'show', 'enter-full-screen', 'leave-full-screen']) win.on(ev, send);
  }
  // The video window counts as off screen while the player is minimized or hidden too (Windows and GNOME take the
  // player's own windows away with it, macOS hides them: see macPanels), except in fullscreen.
  onScreenNow() {
    const up = (id) => { const w = this.wins.get(id); return !!w && !w.isDestroyed() && w.isVisible() && !w.isMinimized(); };
    const v = this.wins.get('video'), fs = !!v && !v.isDestroyed() && v.isFullScreen();
    return { main: up('main'), video: up('video') && (up('main') || fs) };
  }
  toRenderer(ch, ...a) { const m = this.wins.get('main'); if (m && !m.isDestroyed()) m.webContents.send(ch, ...a); }
  // Follow moves/resizes the user makes outside our own drag code (window edges, Win+arrow keys).
  watch(id, win) {
    let userResize = false, busy = false;
    win.on('will-resize', () => { userResize = true; });       // only for real user resizes (Windows/macOS)
    const onChange = () => {
      if (busy || this.drag || win.isDestroyed() || win.isFullScreen() || win.isMinimized() || !win.isVisible()) return;
      if (this.fsMoving) return;      // macOS moving windows for the video window's fullscreen, not the user (fsChange)
      const nb = win.getBounds(), a = this.applied[id];
      if (a && Math.abs(nb.x - a.x) <= 1 && Math.abs(nb.y - a.y) <= 1 && Math.abs(nb.width - a.w) <= 1 && Math.abs(nb.height - a.h) <= 1) return;
      busy = true;
      try {
        const b = this.b(id), old = this.rect(id);
        const fixedH = FIT.has(id) || this.shade[id];
        const grew = userResize && !fixedH && nb.y === old.y && nb.height !== old.h;
        const chain = grew ? this.below(id) : [];
        b.x = nb.x; b.y = nb.y; b.w = nb.width;
        if (!fixedH) b.h = nb.height;
        this.applied[id] = { x: nb.x, y: nb.y, w: nb.width, h: fixedH ? old.h : nb.height };
        if (chain.length) this.shift(chain, 0, nb.height - old.h);
        if (id === 'ytweb') this.layout.ytFree = true;
        else if (this.ytPrev && this.ytPrev.ids.includes(id)) this.ytPrev.moved = true;
        if (!(this.mini && id === 'main')) this.layout.preset = 'custom';   // moving the mini bar isn't a layout change
        this.persist();
      } finally { busy = false; }
    };
    win.on('resize', onChange);
    win.on('move', onChange);
    win.on('resized', () => { userResize = false; });
  }

  // ---------- applying the model to real windows ----------
  apply(id) {
    const win = this.wins.get(id);
    if (!win || win.isDestroyed() || win.isFullScreen()) return;
    if (win.isResizable()) win.setResizable(false);     // (left on by fullscreen)
    const r = this.rect(id);
    this.applied[id] = { ...r };
    win.setBounds({ x: r.x, y: r.y, width: r.w, height: r.h });
    // Safety net: if the system still made the window taller than asked (a minimum window height), use its
    // real height so the windows docked underneath sit below it instead of hiding under it.
    if (!win.isVisible()) return;
    const got = win.getBounds().height;
    if (got > r.h + 1 && (FIT.has(id) || this.shade[id])) {
      this.log(`window ${id}: asked for height ${r.h}, got ${got}`);
      const chain = this.belowRect(r, id);
      this.minH[id] = got;
      this.applied[id].h = got;
      this.shift(chain, 0, got - r.h);
    }
  }
  applyAll() { for (const id of PANELS) this.apply(id); }

  // Visible windows docked under `id` (top edge touching its bottom edge), and everything docked under those.
  below(id, seen = new Set([id])) {
    const a = this.rect(id), out = [];
    for (const o of PANELS) {
      if (seen.has(o) || !this.shown(o)) continue;
      const r = this.rect(o);
      if (Math.abs(r.y - (a.y + a.h)) <= TOUCH && overlap(a.x, a.x + a.w, r.x, r.x + r.w) > 0) { seen.add(o); out.push(o, ...this.below(o, seen)); }
    }
    return out;
  }
  // Same, for a window that had the rectangle `a` (before a height change).
  belowRect(a, id) {
    const seen = new Set([id]), out = [];
    for (const o of PANELS) {
      if (seen.has(o) || !this.shown(o)) continue;
      const r = this.rect(o);
      if (Math.abs(r.y - (a.y + a.h)) <= TOUCH && overlap(a.x, a.x + a.w, r.x, r.x + r.w) > 0) { seen.add(o); out.push(o, ...this.below(o, seen)); }
    }
    return out;
  }
  // Visible windows docked to `id` on any side, recursively: the group that moves with the player.
  group(id) {
    const seen = new Set([id]), queue = [id];
    while (queue.length) {
      const a = this.rect(queue.shift());
      for (const o of PANELS) {
        if (seen.has(o) || !this.shown(o)) continue;
        const r = this.rect(o);
        const vTouch = (Math.abs(r.y - (a.y + a.h)) <= TOUCH || Math.abs(a.y - (r.y + r.h)) <= TOUCH) && overlap(a.x, a.x + a.w, r.x, r.x + r.w) > 0;
        const hTouch = (Math.abs(r.x - (a.x + a.w)) <= TOUCH || Math.abs(a.x - (r.x + r.w)) <= TOUCH) && overlap(a.y, a.y + a.h, r.y, r.y + r.h) > 0;
        if (vTouch || hTouch) { seen.add(o); queue.push(o); }
      }
    }
    return [...seen];
  }
  shift(ids, dx, dy) {
    for (const id of ids) { const b = this.b(id); b.x += dx; b.y += dy; this.apply(id); }
  }

  // ---------- renderer requests ----------
  // Visibility / shade / content heights of every panel. `reflow`: windows docked below a window that
  // grows, shrinks, appears or disappears move with it (off for mini mode and while restoring).
  sync(list, reflow) {
    for (const p of list || []) {
      const id = p && p.id;
      if (!PANELS.includes(id)) continue;
      const win = this.wins.get(id);
      const wasShown = this.shown(id), old = this.rect(id);
      const oldChain = wasShown && this.started ? this.below(id) : [];    // docked under the old bottom edge
      if (Number.isFinite(p.h) && p.h > 0) this.fitH[id] = Math.round(p.h);
      this.shade[id] = !!p.shade && !FIT.has(id);
      // the player/EQ heights saved last time may differ from now (update bar, fonts): fixed in start()
      if (!this.started && !(id in this.savedH)) this.savedH[id] = Number.isFinite(this.layout.heights[id]) ? this.layout.heights[id] : old.h;
      if (FIT.has(id) && this.fitH[id]) this.b(id).h = this.fitH[id];
      const vis = id === 'main' ? true : !!p.visible;
      if (!win) { this.visible[id] = vis; continue; }
      if (vis && !wasShown) {
        // a floating window opens where it was, unless that's off screen now (monitor gone, layout moved): then beside the player
        if (id === 'ytweb' && this.started) this.dockYt();
        else if (FLOAT.includes(id) && !this.onScreen(this.rect(id))) Object.assign(this.b(id), this.floatSpot(this.layout.windows, id));
        if (reflow && this.started && !FLOAT.includes(id)) {
          // windows that moved up into this window's slot move back down
          const top = this.b(id).y, a = this.rect(id), seen = new Set([id]), chain = [];
          for (const o of PANELS) {
            if (seen.has(o) || !this.shown(o)) continue;
            const r = this.rect(o);
            if (Math.abs(r.y - top) <= TOUCH && overlap(a.x, a.x + a.w, r.x, r.x + r.w) > 0) { seen.add(o); chain.push(o, ...this.below(o, seen)); }
          }
          this.shift(chain, 0, a.h);
        }
        this.visible[id] = true;
        this.apply(id);
        if (this.started) { win.showInactive(); this.apply(id); }   // again once visible (height check)
        if (this.onPanel) this.onPanel(id, true);
      } else if (!vis && wasShown) {
        this.visible[id] = false;
        if (win.isFullScreen()) this.fsChange(win, false);
        if (this.onPanel) this.onPanel(id, false);
        win.hide();
        if (id === 'ytweb') this.undockYt();
        else if (reflow) this.shift(oldChain, 0, -old.h);
      } else if (vis) {
        const nh = this.hOf(id);
        const miniSwap = id === 'main' && this.miniMoving;   // entering / leaving mini mode: nothing docked moves
        if (nh !== old.h && this.started && !miniSwap) this.shift(oldChain, 0, nh - old.h);
        if (nh !== old.h || !this.started || miniSwap) this.apply(id);
        if (miniSwap) this.miniMoving = false;
      } else this.visible[id] = false;
    }
    if (!this.started) this.start();
    this.persist();
  }
  // First sync from the renderer: check the layout is on screen, then show everything at once.
  start() {
    this.started = true;
    // Windows that were docked under another one last time stay docked to its (possibly new) bottom edge:
    // the player and equalizer heights can differ from last time (update bar, fonts, first launch).
    const saved = {};
    for (const id of PANELS) saved[id] = { ...this.rect(id), h: Number.isFinite(this.savedH[id]) ? this.savedH[id] : this.hOf(id) };
    const order = PANELS.filter(id => this.shown(id)).sort((p, q) => saved[p].y - saved[q].y);
    for (const c of order) {
      const rc = saved[c];
      const parent = order.find(a => a !== c && Math.abs(rc.y - (saved[a].y + saved[a].h)) <= TOUCH && overlap(rc.x, rc.x + rc.w, saved[a].x, saved[a].x + saved[a].w) > 0);
      if (parent) this.b(c).y = this.b(parent).y + this.hOf(parent);
    }
    // A window that opens where another one sits (the equalizer always opens at launch, even if it was
    // closed last time and the windows below it had moved up): push the later one down.
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (let i = 0; i < PANELS.length; i++) for (let j = i + 1; j < PANELS.length; j++) {
        const a = PANELS[i], c = PANELS[j];
        if (!this.shown(a) || !this.shown(c)) continue;
        const ra = this.rect(a), rc = this.rect(c);
        if (Math.abs(ra.y - rc.y) <= TOUCH && overlap(ra.x, ra.x + ra.w, rc.x, rc.x + rc.w) > 0) {
          const chain = [c, ...this.below(c)].filter(o => o !== a);
          for (const o of chain) this.b(o).y += ra.h;
          moved = true;
        }
      }
      if (!moved) break;
    }
    if (!this.allOnScreen()) { this.log('layout was off screen; resetting it'); this.preset('rescue'); }
    this.applyAll();
    for (const id of PANELS) {
      const w = this.wins.get(id);
      if (w && this.visible[id] && !w.isVisible()) { if (id === 'main') w.show(); else w.showInactive(); }
    }
    this.applyAll();      // once more now they're visible: checks the system gave each window its height
    if (!this.screenHooked) {
      this.screenHooked = true;
      // a monitor unplugged or its resolution changed: bring back any window that ended up off screen
      screen.on('display-removed', () => this.rescue());
      screen.on('display-metrics-changed', () => this.rescue());
    }
  }
  rescue() { setTimeout(() => { if (!this.allOnScreen()) { this.log('a window ended up off screen; resetting the layout'); this.preset('rescue'); } }, 500); }
  // A window counts as on screen when a decent piece of its title bar is on some display.
  onScreen(r) {
    return screen.getAllDisplays().some(d => {
      const a = d.workArea;
      return overlap(r.x, r.x + r.w, a.x, a.x + a.width) >= 60 && overlap(r.y, r.y + 14, a.y, a.y + a.height) >= 10;
    });
  }
  allOnScreen() { return PANELS.every(id => !this.visible[id] && id !== 'main' ? true : this.onScreen(this.rect(id))); }

  // ---------- dragging (title bars) and resizing (corner grip, right/bottom edges) ----------
  // mode: 'move' | 'resize' (corner) | 'resize-x' (right edge) | 'resize-y' (bottom edge)
  dragStart(id, mode) {
    if (!PANELS.includes(id) || !this.shown(id)) return;
    const win = this.wins.get(id);
    if (win.isFullScreen()) return;
    const cur = screen.getCursorScreenPoint();
    const resize = mode !== 'move';
    const ids = resize ? [id] : id === 'main' && !this.mini ? this.group('main') : [id];   // the mini bar moves alone
    const start = {};
    for (const o of ids) start[o] = { ...this.rect(o) };
    this.drag = { id, mode, resize, ids, cur, start, chain: resize ? this.below(id) : [], lastH: this.hOf(id) };
    // Follow the cursor ourselves: while a window moves with the mouse the page may see no mouse moves.
    clearInterval(this.dragTimer);
    this.dragTimer = setInterval(() => { try { this.dragMove(); } catch (e) { this.log('drag failed', e); this.dragEnd(); } }, 15);
    this.dragKill = setTimeout(() => this.dragEnd(), 120000);
  }
  dragMove() {
    const d = this.drag; if (!d) return;
    const c = screen.getCursorScreenPoint();
    let dx = c.x - d.cur.x, dy = c.y - d.cur.y;
    const marks = [];
    if (d.resize) {
      const s = d.start[d.id], b = this.b(d.id);
      const fixedH = FIT.has(d.id) || this.shade[d.id] || d.mode === 'resize-x';
      const fixedW = d.mode === 'resize-y';
      let w = fixedW ? s.w : Math.max(MIN[d.id][0], s.w + dx), h = fixedH ? s.h : Math.max(MIN[d.id][1], s.h + dy);
      if (this.layout.snap) {
        if (!fixedW) { const right = this.snapEdge(s.x + w, 'x', s, d.ids, marks, 'right'); if (right != null) w = Math.max(MIN[d.id][0], right - s.x); }
        if (!fixedH) { const bot = this.snapEdge(s.y + h, 'y', { ...s, w }, d.ids.concat(d.chain), marks, 'bottom'); if (bot != null) h = Math.max(MIN[d.id][1], bot - s.y); }
      }
      b.w = Math.round(w); if (!fixedH && !FIT.has(d.id) && !this.shade[d.id]) b.h = Math.round(h);
      const nh = this.hOf(d.id);
      if (nh !== d.lastH) { this.shift(d.chain, 0, nh - d.lastH); d.lastH = nh; }
      this.apply(d.id);
    } else {
      if (this.layout.snap) {
        const moved = d.ids.map(o => ({ id: o, ...d.start[o], x: d.start[o].x + dx, y: d.start[o].y + dy }));
        const sx = this.snapDelta(moved, 'x', d.ids, marks); dx += sx;
        for (const m of moved) m.x += sx;
        const sy = this.snapDelta(moved, 'y', d.ids, marks); dy += sy;
      }
      for (const o of d.ids) { const b = this.b(o); b.x = d.start[o].x + dx; b.y = d.start[o].y + dy; this.apply(o); }
    }
    this.mark(marks);
  }
  dragEnd() {
    clearInterval(this.dragTimer); clearTimeout(this.dragKill);
    if (!this.drag) return;
    this.drag0 = this.drag.id;
    const dragMode = this.drag.mode;
    const moved = this.drag.ids.some(o => { const s = this.drag.start[o], r = this.rect(o); return s.x !== r.x || s.y !== r.y || s.w !== r.w || s.h !== r.h; });
    this.drag = null;
    this.mark([]);
    if (moved && this.drag0 === 'ytweb') this.layout.ytFree = true;
    else if (moved && this.ytPrev && dragMode === 'move' && this.ytPrev.ids.includes(this.drag0)) this.ytPrev.moved = true;   // the stack was dragged
    if (moved && !(this.mini && this.drag0 === 'main')) { this.layout.preset = 'custom'; this.persist(); this.toRenderer('wm:layout', this.info()); }
    else if (moved) this.persist();
  }
  // Snap targets: the other visible windows' edges and the screens' work-area edges.
  targets(exclude) {
    const t = this.others(exclude).map(o => ({ id: o, ...this.rect(o) }));
    return t;
  }
  // How far to nudge a moving group along one axis so an edge lands exactly on a nearby edge.
  snapDelta(moved, axis, exclude, marks) {
    const X = axis === 'x';
    let best = null;
    const consider = (delta, mark) => { if (Math.abs(delta) <= SNAP && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { delta, mark }; };
    const lo = (r) => (X ? r.x : r.y), hi = (r) => (X ? r.x + r.w : r.y + r.h);
    const plo = (r) => (X ? r.y : r.x), phi = (r) => (X ? r.y + r.h : r.x + r.w);
    const [eLo, eHi] = X ? ['left', 'right'] : ['top', 'bottom'];
    for (const m of moved) {
      for (const o of this.targets(exclude)) {
        const near = overlap(plo(m), phi(m), plo(o), phi(o)) > -SNAP;
        if (!near) continue;
        // edge to edge (side by side / stacked): never overlapping
        consider(hi(o) - lo(m), [[o.id, eHi], [m.id, eLo]]);
        consider(lo(o) - hi(m), [[o.id, eLo], [m.id, eHi]]);
        // line up with a neighbour that sits directly above/below (or beside) us
        const touching = Math.abs(plo(m) - phi(o)) <= SNAP || Math.abs(phi(m) - plo(o)) <= SNAP;
        if (touching) { consider(lo(o) - lo(m), [[o.id, eLo], [m.id, eLo]]); consider(hi(o) - hi(m), [[o.id, eHi], [m.id, eHi]]); }
      }
      for (const disp of screen.getAllDisplays()) {
        const a = disp.workArea, A = { x: a.x, y: a.y, w: a.width, h: a.height };
        if (overlap(plo(m), phi(m), plo(A), phi(A)) <= 0) continue;
        consider(lo(A) - lo(m), [[m.id, eLo]]);
        consider(hi(A) - hi(m), [[m.id, eHi]]);
      }
    }
    if (!best) return 0;
    marks.push(...best.mark);
    return best.delta;
  }
  // Snap one moving edge (resize): returns the snapped coordinate or null.
  snapEdge(v, axis, r, exclude, marks, edge) {
    const X = axis === 'x';
    let best = null;
    const consider = (t, mark) => { if (Math.abs(t - v) <= SNAP && (!best || Math.abs(t - v) < Math.abs(best.t - v))) best = { t, mark }; };
    for (const o of this.targets(exclude)) {
      const near = X ? overlap(r.y, r.y + r.h, o.y, o.y + o.h) > -SNAP : overlap(r.x, r.x + r.w, o.x, o.x + o.w) > -SNAP;
      if (!near) continue;
      if (X) { consider(o.x, [[o.id, 'left'], [this.drag.id, edge]]); consider(o.x + o.w, [[o.id, 'right'], [this.drag.id, edge]]); }
      else { consider(o.y, [[o.id, 'top'], [this.drag.id, edge]]); consider(o.y + o.h, [[o.id, 'bottom'], [this.drag.id, edge]]); }
    }
    for (const disp of screen.getAllDisplays()) {
      const a = disp.workArea;
      consider(X ? a.x + a.width : a.y + a.height, [[this.drag.id, edge]]);
    }
    if (!best) return null;
    marks.push(...best.mark);
    return best.t;
  }
  mark(marks) {
    const key = JSON.stringify(marks);
    if (key === this.lastMarks) return;
    this.lastMarks = key;
    this.toRenderer('wm:snap', marks);
  }

  // ---------- presets, reset, options ----------
  // classic: everything stacked under the player · side: playlist to the right of the player column ·
  // bigvis: a large video/visualizer to the right · reset: default sizes, on the main screen, as a new install has
  // it: Classic (stacked, No EQ) since 4.0.1 (app.js hides the EQ window first) ·
  // rescue (windows off screen, a monitor unplugged): the same, but the EQ window stays as it is, and so does the
  // layout's name (Classic (stacked), or No EQ when that was the last layout picked)
  preset(name) {
    if (!['reset', 'rescue', ...PRESETS].includes(name)) return this.info();
    const rescue = name === 'rescue';
    const resetTo = rescue ? (this.layout.lastPreset === 'classic-noeq' ? 'classic-noeq' : 'classic') : 'classic-noeq';
    if (rescue) name = 'reset';
    const W = this.layout.windows;
    const mainR = this.rect('main');
    const disp = name === 'reset' ? screen.getPrimaryDisplay() : screen.getDisplayMatching({ x: mainR.x, y: mainR.y, width: mainR.w, height: Math.max(20, mainR.h) });
    const wa = disp.workArea;
    let w = Math.max(MIN.main[0], mainR.w);
    if (name === 'reset') { w = DEF.w; W.video.h = DEF.video; W.playlist.h = DEF.playlist; W.video.w = w; W.playlist.w = w; }
    // reset brings every window back (in the geometry), but the EQ: hidden by Reset layout, as it is on a rescue
    const on = (id) => (id === 'eq' ? !(name === 'reset' && !rescue) && this.visible.eq : this.visible[id] || name === 'reset');
    const free = (id) => on(id) && !FIT.has(id) && !this.shade[id];            // windows whose height we may change
    const H = (id) => (!on(id) ? 0 : FIT.has(id) || this.shade[id] ? this.fitH[id] || DEF[id] : W[id].h);
    // make a column fit the screen height by shrinking its resizable windows
    const fitColumn = (ids) => {
      const total = ids.reduce((t, id) => t + H(id), 0), room = wa.height;
      if (total <= room) return;
      const flex = ids.filter(free), flexH = flex.reduce((t, id) => t + W[id].h, 0);
      if (!flexH) return;
      const k = Math.max(0, (room - (total - flexH)) / flexH);
      for (const id of flex) W[id].h = Math.max(MIN[id][1], Math.floor(W[id].h * k));
    };
    const stack = (ids, x, y, width) => { let cy = y; for (const id of ids) { W[id].x = x; W[id].y = cy; W[id].w = width; cy += H(id); } return cy - y; };
    let x0 = mainR.x, y0 = mainR.y;
    if (name === 'classic' || name === 'classic-noeq' || name === 'reset') {
      const col = ['main', 'eq', 'video', 'playlist'];
      fitColumn(col);
      if (name === 'reset') {
        const total = col.reduce((t, id) => t + H(id), 0);
        x0 = Math.round(wa.x + (wa.width - w) / 2); y0 = Math.round(wa.y + Math.max(0, (wa.height - total) / 2));
      }
      stack(col, x0, y0, w);
      if (name === 'reset') { for (const id of FLOAT) Object.assign(W[id], this.floatSpot(W, id)); delete this.layout.ytFree; this.ytPrev = null; }
    } else if (name === 'side') {
      const col = ['main', 'eq', 'video'];
      fitColumn(col);
      const colH = stack(col, x0, y0, w);
      W.playlist.x = x0 + w; W.playlist.y = y0;
      W.playlist.w = Math.max(MIN.playlist[0], Math.min(W.playlist.w, 640));
      W.playlist.h = Math.max(MIN.playlist[1], colH);
    } else if (name === 'bigvis') {
      const col = ['main', 'eq', 'playlist'];
      fitColumn(col);
      const colH = stack(col, x0, y0, w);
      const vh = Math.max(360, colH);
      W.video.x = x0 + w; W.video.y = y0;
      W.video.w = Math.max(640, Math.min(1280, Math.round(vh * 16 / 9), wa.width - w));
      W.video.h = Math.min(vh, wa.height);
    }
    // move the whole arrangement onto the screen (the top edge wins if it can't all fit)
    const rs = PANELS.filter(on).map(id => this.rect(id));
    const bx = { x0: Math.min(...rs.map(r => r.x)), y0: Math.min(...rs.map(r => r.y)), x1: Math.max(...rs.map(r => r.x + r.w)), y1: Math.max(...rs.map(r => r.y + r.h)) };
    let dx = 0, dy = 0;
    if (bx.x1 > wa.x + wa.width) dx = wa.x + wa.width - bx.x1;
    if (bx.x0 + dx < wa.x) dx = wa.x - bx.x0;
    if (bx.y1 > wa.y + wa.height) dy = wa.y + wa.height - bx.y1;
    if (bx.y0 + dy < wa.y) dy = wa.y - bx.y0;
    for (const id of STACK) { W[id].x += dx; W[id].y += dy; }
    for (const id of FLOAT) {
      if (this.visible[id]) { W[id].x += dx; W[id].y += dy; }        // a floating window moves along only when it's showing
      if (!this.onScreen(this.rect(id))) Object.assign(W[id], this.floatSpot(W, id));
    }
    this.layout.preset = name === 'reset' ? resetTo : name;
    this.layout.lastPreset = this.layout.preset;          // Reset layout counts as Classic (stacked, No EQ) (4.0.1; before: Classic (stacked))
    if (this.started) this.applyAll();
    this.persist();
    const info = this.info();
    this.toRenderer('wm:layout', info);
    return info;
  }
  setOption(key, value) {
    if (key === 'snap') this.layout.snap = !!value;
    else if (key === 'skin') { if (typeof value === 'string' && /^(user:)?[a-z0-9-]{1,60}$/.test(value)) this.layout.skin = value; }
    else if (key === 'onTop') {
      this.layout.onTop = !!value;
      for (const id of PANELS) { const w = this.wins.get(id); if (w && !w.isDestroyed()) w.setAlwaysOnTop(this.layout.onTop || (id === 'main' && this.mini)); }
      const dlg = this.wins.get('dialog'); if (dlg && !dlg.isDestroyed() && dlg.isVisible()) this.dialogLevel();
    }
    this.persist();
    return this.info();
  }
  // Mini mode (2.4, idea #20): the player window becomes a bar, always on top, where the bar was last time.
  // Only the model changes here; the renderer then switches body.mini and syncs, which resizes the window.
  // The other windows stay where they are (the video window too, when it stays open), and come back as they were.
  setMini(on) {
    on = !!on;
    if (on !== this.mini) {
      const b = this.b('main');
      if (on) {
        this.preMini = { b: { ...b }, h: this.hOf('main') };
        const p = this.layout.miniPos;
        const spot = p && this.onScreen({ x: p.x, y: p.y, w: MINI_W, h: 30 }) ? p : { x: b.x, y: b.y };   // monitor gone: where the player was
        Object.assign(b, { x: spot.x, y: spot.y, w: MINI_W });
      } else {
        this.layout.miniPos = { x: b.x, y: b.y };
        if (this.preMini) Object.assign(b, this.preMini.b);
        this.preMini = null;
      }
      this.mini = on; this.miniMoving = true;      // the next sync resizes the player without moving docked windows
      this.layout.mini = on || undefined;
      this.persist();
    }
    const m = this.wins.get('main');
    if (m && !m.isDestroyed()) m.setAlwaysOnTop(this.mini || this.layout.onTop, this.mini ? 'floating' : 'normal');
    const dlg = this.wins.get('dialog'); if (dlg && !dlg.isDestroyed() && dlg.isVisible()) this.dialogLevel();
    return this.mini;
  }
  info() { return { preset: this.layout.preset, lastPreset: this.layout.lastPreset || 'classic', snap: this.layout.snap, onTop: this.layout.onTop, skin: this.layout.skin, mini: !!this.mini, miniAtStart: !!this.layout.mini, version: this.version }; }

  // ---------- popup menus and dialogs ----------
  // x, y (and flipY: the anchor's top edge) are in the coordinates of window `from`.
  // `remember`: a movable popup (the skin picker) that reopens where it was last dragged to.
  showPopup({ from, x, y, w, h, flipY, above, remember }) {
    const pop = this.wins.get('popup'), src = this.wins.get(PANELS.includes(from) || HOSTS.includes(from) ? from : 'main');
    if (!pop || !src) return;
    const cb = src.getContentBounds();
    let sx = Math.round(cb.x + x), sy = Math.round(cb.y + y);
    w = Math.max(40, Math.ceil(w)); h = Math.max(20, Math.ceil(h));
    this.popupRemember = typeof remember === 'string' && /^[a-z]{1,20}$/.test(remember) ? remember : null;
    const saved = this.popupRemember && this.layout.panels && this.layout.panels[this.popupRemember];
    if (saved) {
      const r = this.onScreenRect({ x: saved.x, y: saved.y, width: w, height: h });
      pop.setBounds({ ...r, width: w, height: h });
    } else {
      const disp = screen.getDisplayNearestPoint({ x: sx, y: sy });
      const a = src.isFullScreen() ? disp.bounds : disp.workArea;
      if (Number.isFinite(flipY) && (above || sy + h > a.y + a.height - 4)) sy = Math.round(cb.y + flipY - h - 3);
      sx = Math.max(a.x + 4, Math.min(sx, a.x + a.width - w - 4));
      sy = Math.max(a.y + 4, Math.min(sy, a.y + a.height - h - 4));
      pop.setBounds({ x: sx, y: sy, width: w, height: h });
    }
    if (!pop.isVisible()) { pop.setAlwaysOnTop(true, 'pop-up-menu'); pop.show(); }
    pop.focus();
  }
  resizePopup({ w, h }) {
    const pop = this.wins.get('popup'); if (!pop || !pop.isVisible()) return;
    const b = pop.getBounds();
    w = Math.ceil(w); h = Math.ceil(h);
    pop.setBounds(this.onScreenRect({ x: b.x, y: b.y, width: w, height: h }));
  }
  // A rectangle moved fully onto the screen it's (mostly) on.
  onScreenRect(r) {
    const a = screen.getDisplayMatching(r).workArea;
    const x = Math.max(a.x, Math.min(r.x, a.x + a.width - r.width));
    const y = Math.max(a.y, Math.min(r.y, a.y + a.height - r.height));
    return { x: Math.round(x), y: Math.round(y), width: r.width, height: r.height };
  }
  // Drag the popup window by the cursor (the skin picker's title); it's kept on screen and remembered.
  popupDrag(phase) {
    const pop = this.wins.get('popup'); if (!pop || pop.isDestroyed()) return;
    if (phase === 'start') {
      this.popDrag = { cur: screen.getCursorScreenPoint(), b: pop.getBounds() };
      clearInterval(this.popTimer); clearTimeout(this.popKill);
      this.popTimer = setInterval(() => { try { this.popupDrag('move'); } catch (e) { this.log('popup drag failed', e); this.popupDrag('end'); } }, 15);
      this.popKill = setTimeout(() => this.popupDrag('end'), 120000);
      return;
    }
    if (phase === 'end') {
      clearInterval(this.popTimer); clearTimeout(this.popKill);
      if (!this.popDrag) return;
      this.popDrag = null;
      const r = this.onScreenRect(pop.getBounds());
      pop.setBounds(r);
      if (this.popupRemember) { this.layout.panels = { ...(this.layout.panels || {}), [this.popupRemember]: { x: r.x, y: r.y } }; this.persist(); }
      return;
    }
    const d = this.popDrag; if (!d) return;
    const c = screen.getCursorScreenPoint();
    pop.setBounds({ ...d.b, x: d.b.x + c.x - d.cur.x, y: d.b.y + c.y - d.cur.y });
  }
  hidePopup() { const pop = this.wins.get('popup'); if (pop && !pop.isDestroyed() && pop.isVisible()) pop.hide(); }
  // Dialogs open centred over the player's screen area.
  showDialog({ w, h, resize }) {
    const dlg = this.wins.get('dialog'); if (!dlg) return;
    w = Math.ceil(w); h = Math.ceil(h);
    if (!(w >= 40 && h >= 40)) { this.log(`dialog: ignored a ${w}x${h} size`); return; }   // measured before layout: wait for the real size
    if (resize && dlg.isVisible()) {
      const b = dlg.getBounds();
      const a = screen.getDisplayMatching(b).workArea;
      const x = Math.round(b.x + (b.width - w) / 2), y = Math.max(a.y, Math.min(b.y, a.y + a.height - h));
      dlg.setBounds({ x, y, width: w, height: h });
      return;
    }
    const m = this.rect('main');
    const ids = this.group('main');
    const rs = ids.map(id => this.rect(id));
    const box = { x0: Math.min(...rs.map(r => r.x)), x1: Math.max(...rs.map(r => r.x + r.w)), y0: m.y };
    const a = screen.getDisplayMatching({ x: m.x, y: m.y, width: m.w, height: Math.max(20, m.h) }).workArea;
    let x = Math.round((box.x0 + box.x1) / 2 - w / 2), y = Math.round(box.y0 + 60);
    x = Math.max(a.x + 4, Math.min(x, a.x + a.width - w - 4));
    y = Math.max(a.y + 4, Math.min(y, a.y + a.height - h - 4));
    dlg.setBounds({ x, y, width: w, height: h });
    this.dialogLevel();
    if (!dlg.isVisible()) dlg.show();
    dlg.focus();
    if (!this.dlgLogged) {      // once per session: what Windows really gave the dialog (for bug reports)
      this.dlgLogged = true;
      const d = screen.getDisplayMatching(dlg.getBounds());
      this.log(`dialog: asked ${w}x${h} at ${x},${y}; got ${JSON.stringify(dlg.getBounds())} content ${JSON.stringify(dlg.getContentBounds())}; scale ${d.scaleFactor}; onTop ${!!this.layout.onTop}`);
    }
  }
  // The dialog (Library, About, confirm boxes) follows Layout → Keep windows on top: on, it sits above the
  // on-top player windows; off, it's an ordinary window that other apps can cover. Clicking one of SlopAMP's
  // own windows while it's open lifts it back above them (dialogUp).
  // No moveTop() here: on Windows, Electron's moveTop() re-sets the window's position and size behind
  // Chromium's back, and the 1.7.0 build that used it showed the Library as a blank black window that
  // couldn't be moved. Only setAlwaysOnTop is used (Chromium's own call, which never moves or resizes).
  dialogLevel() {
    const dlg = this.wins.get('dialog'); if (!dlg || dlg.isDestroyed()) return;
    if (this.layout.onTop || this.mini) dlg.setAlwaysOnTop(true, 'modal-panel');   // the mini player floats: stay above it
    else dlg.setAlwaysOnTop(false);
  }
  // 2.9.6: the Library is already open (maybe behind another window): bring it to the front
  dialogFront() {
    const dlg = this.wins.get('dialog');
    if (!dlg || dlg.isDestroyed() || !dlg.isVisible()) return;
    this.dialogLevel();
    if (dlg.isMinimized()) dlg.restore();
    dlg.show(); dlg.focus();
  }
  dialogUp() {
    const dlg = this.wins.get('dialog');
    if (!dlg || dlg.isDestroyed() || !dlg.isVisible() || this.layout.onTop || this.mini) return;
    clearTimeout(this.dlgUpT);
    // on and straight off again: Windows puts a window leaving "topmost" above every normal window,
    // without moving, resizing or focusing it
    this.dlgUpT = setTimeout(() => { if (dlg.isDestroyed() || !dlg.isVisible() || this.layout.onTop || this.mini) return; dlg.setAlwaysOnTop(true); dlg.setAlwaysOnTop(false); }, 0);
  }
  hideDialog() {
    const dlg = this.wins.get('dialog'); if (!dlg || dlg.isDestroyed() || !dlg.isVisible()) return;     // destroyed: the exit question closes after closeAll() (4.1.1)
    dlg.hide();
    const m = this.wins.get('main'); if (m && !m.isDestroyed() && m.isVisible()) m.focus();
  }
  // Move the dialog window by the cursor (dragging its title).
  dialogDrag(phase) {
    const dlg = this.wins.get('dialog'); if (!dlg) return;
    if (phase === 'start') {
      this.dlgDrag = { cur: screen.getCursorScreenPoint(), b: dlg.getBounds() };
      clearInterval(this.dlgTimer); clearTimeout(this.dlgKill);
      this.dlgTimer = setInterval(() => { try { this.dialogDrag('move'); } catch (e) { this.log('dialog drag failed', e); this.dialogDrag('end'); } }, 15);
      this.dlgKill = setTimeout(() => this.dialogDrag('end'), 120000);
      return;
    }
    if (phase === 'end') { clearInterval(this.dlgTimer); clearTimeout(this.dlgKill); this.dlgDrag = null; return; }
    const d = this.dlgDrag; if (!d || dlg.isDestroyed()) return;
    const c = screen.getCursorScreenPoint();
    dlg.setBounds({ ...d.b, x: d.b.x + c.x - d.cur.x, y: d.b.y + c.y - d.cur.y });
  }

  // ---------- fullscreen & quitting ----------
  setFullscreen(on) {
    const v = this.wins.get('video'); if (!v || v.isDestroyed()) return false;
    const next = on === undefined || on === null ? !v.isFullScreen() : !!on;
    if (next && !v.isVisible()) { this.visible.video = true; this.apply('video'); v.show(); }
    if (next) v.setResizable(true);       // fullscreen needs a resizable window; apply() turns it off again
    this.fsChange(v, next);
    if (next) v.focus();
    return next;
  }
  // macOS reports the window as not fullscreen while it's still moving it out, and moves it (and can move the other
  // windows as it switches Spaces) on its own before leave-full-screen. watch() would take that for the user's moves:
  // save them as the windows' places and call the layout "custom". So on macOS every window's moves are ignored from
  // the request until it's fullscreen (enter-full-screen), or until every window has been put back where the model
  // has it after leave-full-screen. If macOS never answers, the windows are watched again after 10 s.
  fsChange(v, on) {
    if (this.mac && on !== v.isFullScreen()) {
      this.fsMoving = true;
      clearTimeout(this.fsMovingT);
      this.fsMovingT = setTimeout(() => { this.fsMoving = false; }, 10000);
    }
    v.setFullScreen(on);
  }
  isFullscreen() { const v = this.wins.get('video'); return !!(v && !v.isDestroyed() && v.isFullScreen()); }
  closeAll() {
    this.quitting = true;
    this.flush();
    for (const [id, w] of this.wins) if (id !== 'main' && !w.isDestroyed()) w.destroy();
  }
}

module.exports = { WindowManager, PANELS, HOSTS };
