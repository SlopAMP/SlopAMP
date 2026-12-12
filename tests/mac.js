// macOS: what the Mac version does differently from Windows and Linux. The first part is plain Node and runs anywhere;
// the second starts SlopAMP and needs a Mac (it shows SlopAMP's windows on the desktop for half a minute: there is no
// xvfb there; nothing is clicked or typed outside them).
//   - the updater: a Mac looks for SlopAMP-X.Y.Z-mac-<arm64|x64>.dmg (+ its SHA256 line), skips a release without a
//     .dmg quietly and never installs by itself; Windows and Linux look for what they did before
//   - media.js: VideoToolbox's arguments; downloader.js: yt-dlp's whole process group ends (no /proc on macOS)
//   - the app: the menu bar (SlopAMP / Edit / Window), the encoder (VideoToolbox, else OpenH264), About's macOS line,
//     the panels are plain windows (no parent, no shadow) that stay where they are when the player is moved by the
//     system, Mac words (⌘V, Trash, Show in Finder, the menu bar; Ctrl+Tab stays) with nothing of Windows' left,
//     ⌘ working as Ctrl (⌘M mini mode, ⌘, Settings, ⌘-click adds to the selection, ⌘A), a file opened from the Finder
//     (open-file) added and played, a song (direct) and an MPEG-2 .mkv (converted on the fly) both playing,
//     minimize and restore taking the panels along, the menu bar ("tray") and back, the Dock icon bringing it back,
//     fullscreen and back
// Run (macOS): SLOPAMP_ELECTRON=vendor/mac-tools/electron-darwin-arm64/Electron.app/Contents/MacOS/Electron node tests/mac.js
'use strict';
const path = require('path'), os = require('os'), fs = require('fs');
const { spawn, execFileSync } = require('child_process');
const fails = []; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails.push(m); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 6000) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await sleep(100); return v; };
const APP = path.join(__dirname, '..');
const done = () => { console.log(fails.length ? `\n${fails.length} FAILED` : '\nALL OK'); process.exit(fails.length ? 1 : 0); };

(async () => {
  // ---------- plain Node
  const { parseRelease } = require(path.join(APP, 'src/updater.js'));
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64', dmg = `SlopAMP-9.9.9-mac-${arch}.dmg`, hash = 'a'.repeat(64);
  const asset = (name) => ({ name, size: 1, browser_download_url: `https://github.com/SlopAMP/SlopAMP/releases/download/v9.9.9/${name}` });
  const rel = (names, body = '') => ({ tag_name: 'v9.9.9', body, html_url: 'https://github.com/SlopAMP/SlopAMP/releases/tag/v9.9.9', assets: names.map(asset) });
  const all = ['SlopAMP-Setup-9.9.9.exe', 'SlopAMP-9.9.9-x86_64.AppImage', 'SlopAMP-9.9.9-mac-arm64.dmg', 'SlopAMP-9.9.9-mac-x64.dmg'];
  const body = `notes\nSHA256 (SlopAMP-Setup-9.9.9.exe): ${hash}\nSHA256 (SlopAMP-9.9.9-x86_64.AppImage): ${hash}\nSHA256 (SlopAMP-9.9.9-mac-arm64.dmg): ${hash}\nSHA256 (SlopAMP-9.9.9-mac-x64.dmg): ${hash}`;
  const m = parseRelease(rel(all, body), '3.2.2', null, 'darwin');
  ok(!m.error && m.file === dmg && m.newer && m.sha256 === hash, `updater: a Mac takes ${dmg} from a release (${m.error || m.file})`);
  ok(parseRelease(rel(all.slice(0, 2), body), '3.2.2', null, 'darwin').error === 'noplatform', 'updater: a release without a .dmg is not for the Mac (skipped quietly)');
  ok(parseRelease(rel(all, 'notes'), '3.2.2', null, 'darwin').error === 'nohash', 'updater: a .dmg without its SHA256 line is refused');
  ok(parseRelease(rel(all, body), '3.2.2', null, 'win32').file === 'SlopAMP-Setup-9.9.9.exe' && parseRelease(rel(all, body), '3.2.2', null, 'linux').file === 'SlopAMP-9.9.9-x86_64.AppImage', 'updater: Windows and Linux take their own files, as before');
  ok(parseRelease(rel(all.slice(2), body), '3.2.2', null, 'win32').error === 'noplatform' && parseRelease(rel(all.slice(2), body), '3.2.2', null, 'linux').error === 'noplatform', 'updater: a Mac-only release is skipped quietly on Windows and Linux');
  const { encoderArgs } = require(path.join(APP, 'src/media.js'));
  const va = encoderArgs('h264_videotoolbox');
  ok(va[0] === '-c:v' && va[1] === 'h264_videotoolbox' && va.includes('yuv420p'), `media.js: VideoToolbox's arguments (${va.join(' ')})`);
  if (process.platform !== 'win32') {
    const { killTree } = require(path.join(APP, 'src/downloader.js'));
    const p = spawn('/bin/sh', ['-c', 'sleep 60 & sleep 60 & wait'], { detached: true, stdio: 'ignore' });
    await sleep(300);
    const alive = () => { try { process.kill(-p.pid, 0); return true; } catch (_) { return false; } };
    const was = alive(); killTree(p, true);
    ok(was && !(await until(async () => !alive(), 3000) ? alive() : true), 'downloader.js: ending a download ends its whole process group (the program and what it started)');
  }
  if (process.platform !== 'darwin') { console.log('(not a Mac: the app checks are skipped)'); return done(); }

  // ---------- the app
  const { launch, docWin } = require('./lib');
  const H = path.join(os.tmpdir(), 'slopamp-test-mac');
  const ff = [path.join(APP, 'vendor/ffmpeg/darwin/ffmpeg'), 'ffmpeg'].find(f => { try { execFileSync(f, ['-version'], { stdio: 'ignore' }); return true; } catch (_) { return false; } });
  if (!ff) { console.log('FFmpeg is needed (bash build/fetch-mac-tools.sh)'); process.exit(2); }
  const M = path.join(os.tmpdir(), 'slopamp-test-mac-media'); fs.rmSync(M, { recursive: true, force: true }); fs.mkdirSync(M, { recursive: true });
  const song = (n, hz) => { const f = path.join(M, `Song ${n}.mp3`); execFileSync(ff, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=20`, '-c:a', 'libmp3lame', '-b:a', '128k', f]); return f; };
  const songs = [song(1, 220), song(2, 330), song(3, 440)];
  const mkv = path.join(M, 'Old Format.mkv');      // MPEG-2 + MP2: Chromium can't play it, so SlopAMP converts it as it plays
  execFileSync(ff, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=20', '-f', 'lavfi', '-i', 'sine=frequency=500:duration=20', '-c:v', 'mpeg2video', '-b:v', '2M', '-c:a', 'mp2', '-shortest', mkv]);

  const { app, win, errs } = await launch(H);
  const ev = (fn, arg) => win.evaluate(fn, arg);
  const main = (fn, arg) => app.evaluate(fn, arg);
  const bounds = () => main(() => Object.fromEntries([...global.__slopamp.wm.wins].map(([id, w]) => [id, { ...w.getBounds(), vis: w.isVisible(), min: w.isMinimized(), fs: w.isFullScreen(), parent: !!w.getParentWindow(), shadow: w.hasShadow() }])));
  await ev(() => { S.showVideo = true; S.showPlaylist = true; renderToggles(); });
  await sleep(1500);

  const menu = await main(({ Menu }) => { const mm = Menu.getApplicationMenu(); return mm ? mm.items.map(i => `${i.label}: ${i.submenu.items.map(x => x.label || x.role || '-').join(' | ')}`) : null; });
  ok(!!menu && menu.length === 3 && /^SlopAMP: About SlopAMP.*Settings….*Quit SlopAMP$/.test(menu[0]) && /Cut \| Copy \| Paste \| Select All/.test(menu[1]), `the menu bar: ${JSON.stringify(menu)}`);
  const enc = await until(() => main(() => global.__slopamp.server.encoder), 20000);
  ok(['h264_videotoolbox', 'libopenh264'].includes(enc), `the video converter is VideoToolbox, or OpenH264 where VideoToolbox can't (${enc})`);
  const info = await ev(() => window.phosphor.info());
  ok(info.platform === 'darwin' && info.mac && info.mac.kind === 'dev' && info.mac.arch === process.arch && info.hasFfmpeg, `About's info: ${JSON.stringify(info.mac)}, FFmpeg ${info.hasFfmpeg ? 'found' : 'MISSING'}`);
  const upd = await ev(() => window.phosphor.updGet ? window.phosphor.updGet() : null).catch(() => null);
  if (upd) ok(upd.canInstall === false && upd.platform === 'darwin', `the updater never installs by itself on a Mac (canInstall ${upd.canInstall}, ${upd.platform})`);

  let b = await bounds();
  const panels = ['eq', 'video', 'playlist'];
  ok(panels.every(id => !b[id].parent && !b[id].shadow) && !b.main.shadow && b.popup.parent && b.dialog.parent, 'the panels are plain windows without a shadow; the menu and dialog windows belong to the player');
  ok(b.video.vis && b.playlist.vis && b.main.vis, 'the player, the video window and the playlist are open');
  // the system moving the player (not SlopAMP's own drag) must not carry the panels along
  await main(() => { const w = global.__slopamp.wm.wins.get('main'), r = w.getBounds(); w.setPosition(r.x + 60, r.y + 30); });
  await sleep(600);
  let b2 = await bounds();
  ok(b2.main.x === b.main.x + 60 && panels.every(id => b2[id].x === b[id].x && b2[id].y === b[id].y), `the player moved by the system: the panels stay where they are (playlist ${b.playlist.x},${b.playlist.y} -> ${b2.playlist.x},${b2.playlist.y})`);
  await main(() => global.__slopamp.wm.preset('reset')); await sleep(800);

  const text = await ev(() => WM.docs.map(d => d.body.innerText + ' ' + [...d.querySelectorAll('[title]')].map(e => e.title).join(' ')).join('\n'));
  ok(/⌘V/.test(text) && !/Ctrl\+(?!Tab)/.test(text), `shortcuts are shown with ⌘ (${(text.match(/Ctrl\+(?!Tab)\S*/g) || []).slice(0, 5).join(' ') || 'no Ctrl+ left'})`);
  const every = await ev(() => WM.docs.map(d => d.body.textContent).join('\n')), trayRow = await ev(() => $('#sysTray').closest('.set-row').textContent);
  ok(!/Recycle Bin|Show in Explorer|Downloads\\/.test(every) && /Minimize to the menu bar/.test(trayRow) && /in the Dock/.test(trayRow) && !/tray/.test(trayRow), `Mac words: no Recycle Bin, Explorer or backslash paths; Settings: "${trayRow.trim().slice(0, 60)}…"`);

  // ⌘ is Ctrl
  await win.bringToFront(); await win.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await win.keyboard.press('Meta+m');
  ok(!!(await until(() => ev(() => WM.body.contains('mini')), 3000)), '⌘M: mini mode');
  await win.keyboard.press('Meta+m');
  ok(!!(await until(() => ev(() => !WM.body.contains('mini')), 3000)), '⌘M again: the full player');
  await sleep(500);

  // a file opened from the Finder; then the rest of the folder
  await main(({ app }, f) => app.emit('open-file', { preventDefault() {} }, f), songs[0]);
  ok(!!(await until(() => ev(() => S.items.length === 1 && __phosphor.status === 'playing'), 8000)), 'a song opened from the Finder (open-file) is added and plays');
  const t0 = await ev(() => __phosphor.currentTime()); await sleep(1500);
  const t1 = await ev(() => __phosphor.currentTime());
  ok(t1 > t0 + 0.8, `the song is really playing (${t0.toFixed(2)} s -> ${t1.toFixed(2)} s)`);
  await ev((list) => __phosphor.addPaths(list), [songs[1], songs[2], mkv]);
  ok(!!(await until(() => ev(() => S.items.length === 4), 8000)), 'three more files added (4 items)');
  const pl = await docWin(app, 'win-playlist') || win;
  const rows = pl.locator('#list li');
  await rows.nth(0).click(); await rows.nth(2).click({ modifiers: ['Meta'] });
  ok((await ev(() => S.sel.size)) === 2, `⌘-click adds to the selection (${await ev(() => S.sel.size)} selected)`);
  await rows.nth(1).click(); await pl.keyboard.press('Meta+a');
  ok((await ev(() => S.sel.size)) === 4, `⌘A selects everything (${await ev(() => S.sel.size)} of 4)`);

  // the .mkv: converted on the fly by the encoder found at startup
  await ev(() => __phosphor.playIndex(3));
  const playing = await until(() => ev(() => __phosphor.status === 'playing' && __phosphor.currentTime() > 1.5), 20000);
  const log = fs.readFileSync(path.join(H, require('./lib').PROFILE, 'slopamp.log'), 'utf8');
  ok(!!playing && new RegExp(`ffmpeg .*Old Format\\.mkv.*-c:v ${enc}`).test(log), `an MPEG-2 .mkv plays, converted with ${enc} as it goes (${(await ev(() => __phosphor.currentTime())).toFixed(2)} s in)`);
  await ev(() => __phosphor.stop());

  // minimize and restore: the panels go and come back with the player
  for (const round of [1, 2]) {
    await main(() => global.__slopamp.wm.wins.get('main').minimize());
    const hid = await until(async () => { const x = await bounds(); return x.main.min && !x.video.vis && !x.playlist.vis; });
    await main(() => global.__slopamp.wm.wins.get('main').restore());
    const back = await until(async () => { const x = await bounds(); return !x.main.min && x.main.vis && x.video.vis && x.playlist.vis; });
    ok(!!hid && !!back, `round ${round}: minimizing the player takes the video window and the playlist along; restoring brings them back`);
    await sleep(700);
  }
  // the menu bar ("tray"), back from its menu and from the Dock
  for (const how of ['fromTray', 'activate']) {
    await main(() => global.__slopamp.sys.toTray());
    const inTray = await until(async () => { const x = await bounds(); return (await main(() => global.__slopamp.sys.inTray && !!global.__slopamp.sys.tray)) && !x.main.vis && !x.video.vis && !x.playlist.vis; });
    if (how === 'fromTray') await main(() => global.__slopamp.sys.fromTray()); else await main(({ app }) => app.emit('activate'));
    const back = await until(async () => { const x = await bounds(); return (await main(() => !global.__slopamp.sys.inTray && !global.__slopamp.sys.tray)) && x.main.vis && x.video.vis && x.playlist.vis; });
    ok(!!inTray && !!back, `in the menu bar every window is hidden; ${how === 'fromTray' ? 'Show SlopAMP' : 'a click on the Dock icon'} brings them back`);
  }
  // fullscreen (a Space of its own) and back to where the video window was
  b = await bounds();
  const vstate = () => main(({ BrowserWindow }) => {
    const v = global.__slopamp.wm.wins.get('video'), f = BrowserWindow.getFocusedWindow();
    return { fullscreenable: v.isFullScreenable(), resizable: v.isResizable(), visible: v.isVisible(), focused: v.isFocused(),
      onTop: v.isAlwaysOnTop(), simple: v.isSimpleFullScreen(), keyWindow: f ? [...global.__slopamp.wm.wins].find(([, w]) => w === f)?.[0] || 'other' : null, events: global.__fsEvents };
  });
  // A timeline (ms since the request) of the video window's events, the app's activation, and every call SlopAMP's
  // own code makes on the window, with where it came from: tells a slow start from a window bounced back out
  await main(({ app }) => {
    const v = global.__slopamp.wm.wins.get('video'), log = global.__fsLog = []; global.__fsEvents = [];
    let t0 = Date.now(); global.__fsStart = () => { t0 = Date.now(); log.length = 0; };
    const note = global.__fsNote = (what) => { if (log.length < 150) log.push(`${Date.now() - t0}ms ${what}`); };
    for (const e of ['enter-full-screen', 'leave-full-screen']) v.on(e, () => { global.__fsEvents.push(e); note(e); });
    for (const e of ['focus', 'blur', 'show', 'hide']) v.on(e, () => note(`video ${e}`));
    for (const e of ['move', 'resize']) v.on(e, () => { const r = v.getBounds(); note(`video ${e} ${r.x},${r.y} ${r.width}x${r.height}`); });
    for (const e of ['did-become-active', 'did-resign-active']) app.on(e, () => note(e));
    // the other windows too: bringing one of them forward (macRaise) could take macOS back to their Space
    for (const [id, w] of global.__slopamp.wm.wins) if (w !== v && !w.isDestroyed()) for (const m of ['moveTop', 'show', 'showInactive', 'focus']) {
      const f = w[m].bind(w);
      w[m] = (...a) => { note(`${id}.${m}() <- ${((new Error().stack || '').split('\n')[2] || '').trim().replace(/^at /, '')}`); return f(...a); };
    }
    for (const m of ['setFullScreen', 'setResizable', 'setBounds', 'hide', 'showInactive', 'show', 'focus', 'moveTop', 'setAlwaysOnTop']) {
      const f = v[m].bind(v);
      v[m] = (...a) => { note(`video.${m}(${a.map(x => JSON.stringify(x)).join(', ')}) <- ${((new Error().stack || '').split('\n')[2] || '').trim().replace(/^at /, '')}`); return f(...a); };
    }
  });
  const before = await vstate();
  await main(() => { global.__fsStart(); global.__slopamp.wm.setFullscreen(true); });
  // watch for 20 s (not just the 8 s the check allows), so a slow start is measured instead of cut off
  const tReq = Date.now(); let tIn = null, tOut = null;
  while (Date.now() - tReq < 20000 && tOut === null) {
    const fs = (await bounds()).video.fs;
    if (fs && tIn === null) tIn = Date.now() - tReq;
    if (!fs && tIn !== null) tOut = Date.now() - tReq;
    if (tIn !== null && Date.now() - tReq > tIn + 1200) break;      // in, and stayed in for 1.2 s
    await sleep(50);
  }
  const full = tIn !== null && tIn <= 8000 && tOut === null;
  if (tIn !== null && tOut === null) { await main(() => global.__fsNote('the test asks to leave')); await main(() => global.__slopamp.wm.setFullscreen(false)); }
  const unfull = await until(async () => { const x = await bounds(); return !x.video.fs && x.video.width === b.video.width && x.video.x === b.video.x && x.video.y === b.video.y; }, 8000);
  // where it ended up, where SlopAMP's model wants it, and what apply() last set (a move after that isn't SlopAMP's)
  const place = await main(() => { const wm = global.__slopamp.wm, v = wm.wins.get('video'), r = wm.rect('video'); return { window: v.getBounds(), model: { x: r.x, y: r.y, width: r.w, height: r.h }, applied: wm.applied.video, preset: wm.layout.preset }; });
  const timeline = `${(await main(() => global.__fsLog)).join(' | ')}; before ${JSON.stringify(b.video)}, after ${JSON.stringify(place)}`;
  if (full && unfull) ok(true, `the video window goes fullscreen (in ${tIn} ms) and comes back to its place`);
  else if (tIn !== null) ok(false, tOut !== null ? `the video window goes fullscreen and stays: it left again by itself, in at ${tIn} ms, out at ${tOut} ms (${timeline})`
    : tIn > 8000 ? `the video window goes fullscreen within 8 s: it took ${tIn} ms (${timeline})`
    : `the video window comes back to its place after fullscreen (in at ${tIn} ms; ${timeline})`);
  else {
    // Tell a SlopAMP bug from a machine that can't (CI): the same request on a plain new window, as SlopAMP is now
    // and then with SlopAMP made the active app (the tray / Dock round trip above brings it back without a real click,
    // and macOS starts no fullscreen Space for an app that isn't active)
    const after = await vstate();
    const control = (steal) => main(async ({ app, BrowserWindow }, steal) => {
      if (steal) app.focus({ steal: true });
      const w = new BrowserWindow({ width: 400, height: 300, show: true });
      const went = await new Promise((r) => { const t = setTimeout(() => r(false), 8000); w.once('enter-full-screen', () => { clearTimeout(t); r(true); }); w.setFullScreen(true); });
      if (went) await new Promise((r) => { const t = setTimeout(r, 8000); w.once('leave-full-screen', () => { clearTimeout(t); r(); }); w.setFullScreen(false); });
      w.destroy();
      return went;
    }, steal);
    const plain = await control(false), plainActive = plain ? true : await control(true);
    let again = false;
    if (!plain && plainActive) {       // the app wasn't active: try SlopAMP's video window again now that it is
      await main(() => global.__slopamp.wm.setFullscreen(true));
      again = await until(async () => (await bounds()).video.fs, 8000);
      await main(() => global.__slopamp.wm.setFullscreen(false));
      await until(async () => !(await bounds()).video.fs, 8000);
    }
    const why = `before ${JSON.stringify(before)}, after ${JSON.stringify(after)}, timeline ${timeline}; a plain window: ${plain ? 'goes fullscreen' : 'doesn\'t'}, `
      + `with SlopAMP active: ${plainActive ? 'goes fullscreen' : 'doesn\'t'}; SlopAMP's video window then: ${plain ? '-' : again ? 'goes fullscreen' : 'doesn\'t'}`;
    if (!plain && !plainActive && process.env.CI) console.log(`skip the video window goes fullscreen: this machine starts no fullscreen Space at all (${why})`);
    else if (!plain && plainActive && again) console.log(`note the video window goes fullscreen, once SlopAMP is the active app (the test's tray round trip leaves it inactive; a user's click makes it active) (${why})`);
    else ok(false, `the video window goes fullscreen and comes back to its place (${JSON.stringify((await bounds()).video)}; ${why})`);
  }

  ok(!errs.length, `no errors in the windows ${JSON.stringify(errs.slice(0, 3))}`);
  await app.close();
  done();
})().catch((e) => { console.error(e); process.exit(2); });
