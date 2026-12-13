// 4.0.1: the default layout, the player's keys while typing, the Play next queue (Q), Jump to file (J), and the
// loops that stop while their window is off screen. Under xvfb with tests/fake-wm.py (GNOME's minimize) and a private
// D-Bus (as linux-tray-320.js), so minimize / the tray behave as on a desktop.
//   - a new install: Classic (stacked, No EQ), the EQ window closed, the video window right under the player; E brings
//     the EQ back as Classic (stacked); Reset layout (Ctrl+Alt+R) gives No EQ again, and the lightning bolt after it;
//     a rescue (windows off screen) keeps the EQ as it is (open or closed); kept after a restart; a layout saved
//     by 4.0.0 (Classic) stays Classic with its EQ
//   - typing never triggers the keys: a search field (it did before 4.0.1), Settings' search and the Settings window
//     itself, a tab being renamed; the keys still work in the player
//   - Q: queues the selection in order (Q1 Q2 in the rows, "Q 2 ✕" on the playlist bar), Next / a song's end / shuffle take the queue
//     first, then the playlist goes on after the last one; Repeat one keeps the song until Next; Q again, playing by
//     hand, removing and ✕ take items out; an item in another tab plays from there; the right-click entries
//   - J: the box over the playlist, focused, opens on the playing item; every word must match the title or the file
//     name, accents and case don't matter; arrows, Enter plays, Shift+Enter queues and the box stays, Esc closes
//   - loops: drawing in the player and the video window, none while minimized or in the tray, back after; the video
//     window's loop stops when it's closed; paused, the player's loop (and the video window's) slows to a few frames a second; a lost
//     "back on screen" message is caught within seconds
//   - Butterchurn (WebGL by SwiftShader, its own launch): draws while playing; paused or stopped it holds its frame and
//     draws nothing, its clock stops; Play goes on from the same frame at once; a preset chosen while paused draws
//     through its blend, then holds; a resize while paused redraws the held frame at the new size (no frames); the
//     visualizer turned on while paused draws a moment, then holds; minimized and back while paused: still held
// Run (Linux, xvfb): SLOPAMP_ELECTRON=… xvfb-run -a node tests/play-401.js
'use strict';
const path = require('path'), os = require('os'), fs = require('fs');
const { spawn } = require('child_process');
const { launch, docWin, sleep } = require('./lib');
const fails = []; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails.push(m); };
const MEDIA = process.env.SLOPAMP_TEST_MEDIA || path.join(__dirname, 'media');
const until = async (fn, ms = 4000) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await sleep(100); return v; };
const near = (a, b) => Math.abs(a - b) <= 2;

(async () => {
  const bus = spawn('dbus-daemon', ['--session', '--nofork', '--print-address=1'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const addr = await new Promise((resolve) => { bus.stdout.once('data', (d) => resolve(String(d).trim())); setTimeout(() => resolve(''), 5000); });
  if (!addr) { console.log('dbus-daemon did not start'); process.exit(2); }
  process.env.DBUS_SESSION_BUS_ADDRESS = addr;
  const wmLog = [];
  const fwm = spawn('python3', [path.join(__dirname, 'fake-wm.py')], { stdio: ['ignore', 'pipe', 'inherit'] });
  fwm.stdout.on('data', (d) => wmLog.push(...String(d).split('\n').filter(Boolean)));
  if (!(await until(() => wmLog.includes('ready')))) { console.log('fake-wm.py did not start'); process.exit(2); }
  const quit = (code) => { fwm.kill(); bus.kill(); process.exit(code); };
  const allErrs = [];
  const trace = (w) => w.on('pageerror', (e) => console.log('pageerror', String(e.stack || e).split('\n').slice(0, 4).join(' | ')));

  // ---------------------------------------------------------------- 1. the default layout
  const H1 = path.join(os.tmpdir(), 'slopamp-test-401-fresh');
  let { app, win, errs } = await launch(H1, { fresh: true });
  let ev = (fn, arg) => win.evaluate(fn, arg); trace(win);
  const bounds = () => app.evaluate(() => Object.fromEntries(['main', 'eq', 'video', 'playlist'].map(id => [id, global.__slopamp.wm.wins.get(id).getBounds()])));
  const lay = () => ev(() => ({ preset: WM.info.preset, last: WM.info.lastPreset, eq: WM.isShown('eq'), panel: S.eq.panel }));
  const under = (b, top, id) => near(b[id].y, b[top].y + b[top].height);
  await sleep(800);
  let L = await lay(), B = await bounds();
  ok(L.preset === 'classic-noeq' && L.last === 'classic-noeq' && !L.eq && L.panel === 'hidden', `a new install: Classic (stacked, No EQ), the EQ window closed (${JSON.stringify(L)})`);
  ok(under(B, 'main', 'video') && under(B, 'video', 'playlist'), `a new install: the video window right under the player, the playlist under it (${JSON.stringify(B)})`);
  await win.keyboard.press('e'); await sleep(900);
  L = await lay(); B = await bounds();
  ok(L.preset === 'classic' && L.eq && under(B, 'main', 'eq') && under(B, 'eq', 'video'), `E brings the EQ back in its place: Classic (stacked) (${JSON.stringify(L)})`);
  await win.keyboard.press('Control+Alt+r'); await sleep(900);
  L = await lay(); B = await bounds();
  ok(L.preset === 'classic-noeq' && L.last === 'classic-noeq' && !L.eq && under(B, 'main', 'video'), `Reset layout (Ctrl+Alt+R): Classic (stacked, No EQ), the EQ window closed (${JSON.stringify(L)})`);
  await ev(() => $('#bRestore').click()); await sleep(900);
  L = await lay();
  ok(L.preset === 'classic-noeq' && !L.eq, `the lightning bolt after Reset layout: No EQ (${JSON.stringify(L)})`);
  await win.keyboard.press('e'); await sleep(900);
  await app.evaluate(() => global.__slopamp.wm.preset('rescue')); await sleep(900);
  L = await lay(); B = await bounds();
  ok(L.preset === 'classic' && L.eq && under(B, 'main', 'eq'), `a rescue (windows off screen) keeps an open EQ open, in Classic (stacked) (${JSON.stringify(L)})`);
  await win.keyboard.press('e'); await sleep(700);      // E under Classic (stacked): the EQ closes, the layout stays
  await app.evaluate(() => global.__slopamp.wm.preset('rescue')); await sleep(900);
  L = await lay(); B = await bounds();
  ok(!L.eq && L.panel === 'hidden' && under(B, 'main', 'video'), `a rescue keeps a closed EQ closed (${JSON.stringify(L)})`);
  await win.keyboard.press('Control+Alt+r'); await sleep(900);
  allErrs.push(...errs); await app.close();
  ({ app, win, errs } = await launch(H1, { keep: true })); ev = (fn, arg) => win.evaluate(fn, arg); trace(win); await sleep(800);
  L = await lay();
  ok(L.preset === 'classic-noeq' && !L.eq, `after a restart: still No EQ, the EQ window closed (${JSON.stringify(L)})`);
  allErrs.push(...errs); await app.close();

  const H2 = path.join(os.tmpdir(), 'slopamp-test-401');
  ({ app, win, errs } = await launch(H2)); ev = (fn, arg) => win.evaluate(fn, arg); trace(win); await sleep(800);
  L = await lay();
  ok(L.preset === 'classic' && L.eq, `a layout saved by 4.0.0 (Classic (stacked)) stays Classic with the EQ open (${JSON.stringify(L)})`);

  // ---------------------------------------------------------------- 2. typing never triggers the keys
  const files = fs.readdirSync(MEDIA).filter(f => /\.(mp3|mp4)$/i.test(f)).sort().slice(0, 7).map(f => path.join(MEDIA, f));
  await ev((p) => addPaths(p), files);
  await until(() => ev((n) => S.items.length === n && S.items.every(i => i.title), files.length), 8000);
  const pl = await docWin(app, 'win-playlist');
  await sleep(800); await ev(() => stop()); await sleep(300);      // (adding files may start one)
  const t0 = await ev(() => S.tab);
  const keysState = () => ev(() => ({ shuffle: S.shuffle, repeat: S.repeat, q: QUEUE.length, pop: !$('#popMenu').classList.contains('hidden'), status, eq: S.eq.panel }));
  const k0 = await keysState();
  await pl.evaluate(() => { const i = document.createElement('input'); i.type = 'search'; i.id = 't401'; document.body.appendChild(i); i.focus(); });
  await pl.keyboard.type('sqjrxe');
  let k1 = await keysState();
  ok(JSON.stringify(k1) === JSON.stringify(k0) && (await pl.evaluate(() => document.getElementById('t401').value)) === 'sqjrxe', `typing in a search field triggers nothing (before 4.0.1, S / R / X / E did) (${JSON.stringify(k1)})`);
  await pl.evaluate(() => document.getElementById('t401').remove());
  await ev(() => setOpen()); await sleep(800);
  const sw = await docWin(app, 'win-settings');
  await sw.focus('#setSearch'); await sw.keyboard.type('sqjx');
  await sw.evaluate(() => { const s = document.getElementById('setSearch'); s.value = ''; s.dispatchEvent(new Event('input')); s.blur(); });
  await sw.keyboard.press('s'); await sw.keyboard.press('j'); await sw.keyboard.press('q'); await sw.keyboard.press('x');
  k1 = await keysState();
  ok(JSON.stringify(k1) === JSON.stringify(k0), `in Settings (its search, and the window itself) the letters trigger nothing (${JSON.stringify(k1)})`);
  await ev(() => setClose()); await sleep(500);
  await ev(() => renameTab(S.tab)); await sleep(300);
  await pl.keyboard.press('j'); await pl.keyboard.press('q');
  k1 = await keysState();
  ok(!k1.pop && k1.q === 0, 'while a tab is renamed, J and Q do nothing');
  await pl.keyboard.press('Escape'); await sleep(200);
  ok((await ev(() => renamingTab)) === -1, 'the rename closed');
  await win.keyboard.press('s');
  ok((await ev(() => S.shuffle)) === !k0.shuffle, 'the keys still work in the player (S: shuffle)');
  await win.keyboard.press('s');

  // ---------------------------------------------------------------- 3. Q: Play next
  const ids = await ev(() => S.items.map(i => i.id));
  const sel = (is) => ev((is) => { S.sel = new Set(is.map(i => S.items[i].id)); S.anchor = is[0]; renderList(); }, is);
  const cur = () => ev(() => { const c = curItem(); return c ? c.id : null; });
  const tags = () => pl.evaluate(() => [...document.querySelectorAll('#list li')].map(li => { const t = li.querySelector('.tag.q'); return t ? t.textContent : ''; }));
  await sel([4, 2]);
  await pl.keyboard.press('q');
  let Q = await ev(() => QUEUE.slice());
  let T = await tags();
  ok(JSON.stringify(Q) === JSON.stringify([ids[2], ids[4]]) && T[2] === 'Q1' && T[4] === 'Q2' && T.filter(Boolean).length === 2, `Q queues the selection in playlist order: Q1, Q2 in the rows (${JSON.stringify(T)})`);
  const qb = await pl.evaluate(() => { const b = document.getElementById('pQueue'); return { shown: !b.classList.contains('hidden'), text: b.textContent, title: b.title }; });
  ok(qb.shown && qb.text === 'Q 2 ✕' && /Next: /.test(qb.title), `the playlist bar: "${qb.text}" (${qb.title.replace(/\n/g, ' | ')})`);
  await ev(() => playIndex(0)); await sleep(700);
  await ev(() => next(false)); await sleep(500);
  ok((await cur()) === ids[2] && JSON.stringify(await ev(() => QUEUE.slice())) === JSON.stringify([ids[4]]) && (await tags())[4] === 'Q1', 'Next plays Q1, the other moves up to Q1');
  await ev(() => { S.shuffle = true; }); await ev(() => next(true)); await sleep(500);
  ok((await cur()) === ids[4] && (await ev(() => QUEUE.length)) === 0, 'with shuffle on, a song’s end takes the queue first');
  await ev(() => { S.shuffle = false; }); await ev(() => next(false)); await sleep(500);
  ok((await cur()) === ids[5], 'after the queue, the playlist goes on after the last queued item');
  await sel([1]); await pl.keyboard.press('q');
  await ev(() => { S.repeat = 'one'; }); await ev(() => next(true)); await sleep(500);
  const r1 = await cur();
  await ev(() => next(false)); await sleep(500);
  ok(r1 === ids[5] && (await cur()) === ids[1], 'Repeat one: a song’s end repeats it, Next plays the queue');
  await ev(() => { S.repeat = 'off'; });
  await sel([0, 3]); await pl.keyboard.press('q');
  Q = await ev(() => QUEUE.slice());
  await pl.keyboard.press('q');
  ok(Q.length === 2 && (await ev(() => QUEUE.length)) === 0, 'Q on items that are all queued takes them out');
  await sel([3]); await pl.keyboard.press('q'); await ev(() => playIndex(3)); await sleep(500);
  ok((await ev(() => QUEUE.length)) === 0, 'playing a queued item by hand takes it out of the queue');
  await sel([6]); await pl.keyboard.press('q'); await ev((id) => removeIds([id]), ids[6]); await sleep(300);
  ok((await ev(() => QUEUE.length)) === 0 && (await pl.evaluate(() => document.getElementById('pQueue').classList.contains('hidden'))), 'a removed item leaves the queue (and the queue button goes)');
  // another tab
  const t2 = await ev(() => newTab());
  await ev((t) => switchTab(t), t2);
  await ev((p) => addPaths(p), [files[0]]);
  await until(() => ev((t) => S.tabs[t].items.length === 1, t2), 5000);
  await sel([0]); await pl.keyboard.press('q');
  const other = await ev((t) => S.tabs[t].items[0].id, t2);
  await ev((t) => switchTab(t), t0); await ev(() => playIndex(0)); await sleep(500);
  await ev(() => next(false)); await sleep(500);
  ok((await cur()) === other && (await ev(() => S.playTab)) === t2, 'an item queued in another tab plays from its own tab');
  await ev((t) => switchTab(t), t0);
  // right-click and ✕
  await sel([1, 2]);
  await pl.evaluate(() => { const li = document.querySelector('#list li[data-i="1"]'); li.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 })); });
  let ctxT = await ev(() => [...$('#ctx').children].map(d => d.textContent));
  ok(ctxT.includes('Play next (2)Q'), `right-click: "Play next (2)" with Q (${ctxT.slice(0, 3).join(' / ')})`);
  await ev(() => [...$('#ctx').children].find(d => d.textContent.startsWith('Play next')).click());
  await pl.evaluate(() => { const li = document.querySelector('#list li[data-i="1"]'); li.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 20, clientY: 20 })); });
  ctxT = await ev(() => [...$('#ctx').children].map(d => d.textContent));
  ok(ctxT.includes('Remove from queue (2)Q') && ctxT.includes('Clear queue (2)'), `right-click on queued items: Remove from queue, Clear queue (${ctxT.slice(0, 3).join(' / ')})`);
  await ev(() => hideCtx());
  await pl.click('#pQueue');
  ok((await ev(() => QUEUE.length)) === 0, '✕ on the queue button clears the queue');

  // ---------------------------------------------------------------- 4. J: Jump to file
  await ev(() => stop()); await ev(() => playIndex(2)); await sleep(500);
  const popOpen = async () => { const pw = await docWin(app, 'host-popup'); return pw && pw.evaluate(() => !document.getElementById('popMenu').classList.contains('hidden')); };
  await pl.keyboard.press('j'); await sleep(500);
  const pw = await docWin(app, 'host-popup');
  const jf = await pw.evaluate(() => document.activeElement && document.activeElement.className);
  let J = await ev(() => ({ hits: WM.jump.hits(), on: WM.jump.on(), n: S.items.length }));
  ok((await popOpen()) && jf === 'pm-search' && J.hits.length === J.n && J.hits[J.on] === 2, `J opens the box, focused, on the playing item (${JSON.stringify(J)})`);
  await pw.keyboard.press('ArrowDown');
  ok((await ev(() => WM.jump.on())) === J.on + 1, '↓ moves down');
  // a word from one title; what should match is worked out the same way (title or file name, every word)
  const pick = await ev(() => { const it = S.items[4]; const w = it.title.split(/[^A-Za-z0-9]+/).filter(x => x.length > 3)[0]; return w; });
  await pw.keyboard.type(pick.toUpperCase());
  const want = await ev((w) => S.items.map((it, i) => [i, jumpNorm(`${it.title} ${it.path ? fileBase(it.path) : ''}`)]).filter(([, h]) => h.includes(w.toLowerCase())).map(([i]) => i), pick);
  J = await ev(() => ({ hits: WM.jump.hits(), on: WM.jump.on() }));
  ok(JSON.stringify(J.hits) === JSON.stringify(want) && want.includes(4), `typing "${pick.toUpperCase()}": the matching items (${JSON.stringify(J.hits)})`);
  const marks = await pw.evaluate(() => document.querySelectorAll('#popMenu .jump-row mark').length);
  ok(marks >= 1, `the typed word is marked in the rows (${marks})`);
  await pw.keyboard.press('Shift+Enter'); await sleep(300);
  ok((await ev(() => QUEUE.slice())).includes(ids[J.hits[0]]) && (await popOpen()), 'Shift+Enter queues it, the box stays');
  await pw.keyboard.press('Enter'); await sleep(600);
  ok(!(await popOpen()) && (await cur()) === ids[J.hits[0]], 'Enter plays it and closes the box');
  await ev(() => queueClear());
  // accents and file names
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slopamp-401-'));
  const acc = path.join(tmp, 'Café Ünicode Test.mp3'); fs.copyFileSync(files.find(f => /\.mp3$/i.test(f)), acc);
  await ev((p) => addPaths(p), [acc]);
  await until(() => ev((p) => S.items.some(i => i.path === p), acc), 5000);
  const before = await cur();
  await pl.keyboard.press('j'); await sleep(400);
  await pw.keyboard.type('cafe unic');
  J = await ev((p) => ({ hits: WM.jump.hits().map(i => S.items[i].path), p }), acc);
  ok(J.hits.length === 1 && J.hits[0] === acc, `"cafe unic" finds "Café Ünicode Test.mp3" by its file name (${JSON.stringify(J.hits)})`);
  await pw.keyboard.type(' zzzz');
  const none = await pw.evaluate(() => [...document.querySelectorAll('#popMenu .dm-note')].some(d => !d.classList.contains('hidden') && /Nothing in this tab matches/.test(d.textContent)));
  ok(none && (await ev(() => WM.jump.hits().length)) === 0, 'a word nothing has: "Nothing in this tab matches."');
  await pw.keyboard.press('Escape'); await sleep(300);
  ok(!(await popOpen()) && (await cur()) === before, 'Esc closes the box, nothing else changes');

  // ---------------------------------------------------------------- 4b. the Q tag and the J box in every built-in skin
  // Amber didn't read in half the skins, so the Q1 tags (plain and selected rows), the queue button and J's marked
  // words take the colour of their own row / button, which every skin already keeps readable (the tab and list checks)
  const O = process.env.SLOPAMP_TEST_OUT || path.join(os.tmpdir(), 'slopamp-test-401-shots'); fs.mkdirSync(O, { recursive: true });
  await ev(() => { stop(); S.sel = new Set([S.items[1].id]); QUEUE = [S.items[0].id, S.items[1].id]; renderList(); });
  const badQ = [];
  for (const id of await ev(() => WM.skins.list.map(s => s.id))) {
    await ev((id) => WM.skins.apply(id), id); await sleep(700); await pl.waitForFunction((id) => document.body.classList.contains('skin-' + id), id);
    const c = await pl.evaluate(() => [...[...document.querySelectorAll('#list li .tag.q')].map(el => ({ t: el.textContent, fg: getComputedStyle(el).color, want: getComputedStyle(el.closest('li').querySelector('.t')).color })),
      { t: 'Q n ✕', fg: getComputedStyle(document.getElementById('pQueue')).color, want: getComputedStyle(document.getElementById('pSave')).color }]);
    for (const x of c) if (x.fg !== x.want) badQ.push({ id, ...x });
    if (['classic', 'pocket', 'fourth-of-july', 'chrome', 'arctic-winter', 'spring'].includes(id)) {
      await pl.keyboard.press('j'); await sleep(400); await pw.keyboard.type('n'); await sleep(200);
      const m = await pw.evaluate(() => [...document.querySelectorAll('#popMenu .jump-row mark, #popMenu .jump-row .tag.q')].map(el => ({ t: 'J ' + el.textContent, fg: getComputedStyle(el).color, want: getComputedStyle(el.closest('.jump-row')).color })));
      for (const x of m) if (x.fg !== x.want) badQ.push({ id, ...x });
      await pl.screenshot({ path: `${O}/queue-${id}.png` }); await pw.screenshot({ path: `${O}/jump-${id}.png` });
      await pw.keyboard.press('Escape'); await sleep(200);
    }
  }
  ok(!badQ.length, `in every built-in skin the Q tags, the queue button and J's marked words have their row's / button's own colour (screenshots: ${O}) ${JSON.stringify(badQ.slice(0, 4))}`);
  await ev(() => { WM.skins.apply('classic'); queueClear(); }); await sleep(500);

  // ---------------------------------------------------------------- 5. the loops
  await ev(() => { S.showVideo = true; renderToggles(); syncWindows(); playIndex(0); }); await sleep(2000);
  const rate = async (ms = 2000) => { const a = await ev(() => ({ ...__phosphor.loops.n })); await sleep(ms); const b = await ev(() => ({ ...__phosphor.loops.n })); return { main: Math.round((b.main - a.main) * 1000 / ms), video: Math.round((b.video - a.video) * 1000 / ms), md: Math.round((b.md - a.md) * 1000 / ms) }; };
  let R = await rate();
  ok(R.main >= 25 && R.video >= 25, `playing, on screen: the player and the video window draw (${JSON.stringify(R)}/s)`);
  await app.evaluate(() => global.__slopamp.wm.wins.get('main').minimize()); await sleep(1000);
  R = await rate();
  ok(R.main === 0 && R.video === 0, `minimized: nothing draws (${JSON.stringify(R)}/s; before 4.0.1 here ~1/s each, on Windows / macOS possibly 60)`);
  await app.evaluate(() => global.__slopamp.wm.wins.get('main').restore()); await sleep(1200);
  R = await rate();
  ok(R.main >= 25 && R.video >= 25, `restored: both draw again (${JSON.stringify(R)}/s)`);
  await app.evaluate(() => global.__slopamp.sys.toTray()); await sleep(1000);
  R = await rate();
  ok(R.main === 0 && R.video === 0, `in the tray: nothing draws (${JSON.stringify(R)}/s)`);
  await app.evaluate(() => global.__slopamp.sys.fromTray()); await sleep(1500);
  R = await rate();
  ok(R.main >= 25 && R.video >= 25, `back from the tray: both draw again (${JSON.stringify(R)}/s)`);
  await ev(() => { S.showVideo = false; renderToggles(); syncWindows(); }); await sleep(1000);
  R = await rate();
  ok(R.main >= 25 && R.video === 0, `the video window closed: only the player draws (${JSON.stringify(R)}/s)`);
  await ev(() => pause()); await sleep(2500);
  R = await rate(3000);
  ok((await ev(() => status)) === 'paused' && R.main >= 2 && R.main <= 6, `paused, the spectrum flat: the player draws a few times a second (${JSON.stringify(R)}/s)`);
  await ev(() => pause()); await sleep(800);
  R = await rate();
  ok(R.main >= 25, `playing again: full speed (${JSON.stringify(R)}/s)`);
  await ev(() => { S.showVideo = true; renderToggles(); syncWindows(); }); await sleep(1000);
  await ev(() => { WM.onScreen.main = false; WM.onScreen.video = false; }); await sleep(3500);   // as if "back on screen" got lost
  R = await rate();
  ok(R.main >= 25 && R.video >= 25, `a lost "back on screen": drawing again within seconds (${JSON.stringify(R)}/s)`);
  allErrs.push(...errs);
  await app.close();

  // ---------------------------------------------------------------- 6. Butterchurn, paused and stopped
  ({ app, win, errs } = await launch(path.join(os.tmpdir(), 'slopamp-test-401-md'), { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }));
  ev = (fn, arg) => win.evaluate(fn, arg); trace(win); await sleep(800);
  const song = fs.readdirSync(MEDIA).filter(f => /\.mp3$/i.test(f)).sort().map(f => path.join(MEDIA, f));
  await ev((p) => addPaths(p), song.slice(0, 2)); await sleep(800);
  await ev(() => { S.showVideo = true; S.vis.cycle = false; renderToggles(); setVisMode('milkdrop'); playIndex(0); });
  const mdOn = await until(() => ev(() => MD.active && !!MD.viz && $('#artWrap').classList.contains('md')), 15000);
  ok(mdOn, `Butterchurn runs here (WebGL by SwiftShader) (${JSON.stringify(await ev(() => ({ ok: MD.ok, active: MD.active })))})`);
  if (mdOn) {
    await sleep(1500);
    const mdT = () => ev(() => MD.viz.renderer.time);
    R = await rate();
    ok(R.md >= 5 && (await ev(() => status)) === 'playing', `playing: Butterchurn draws (${R.md}/s)`);
    await ev(() => pause()); await sleep(300);
    let t1 = await mdT(); R = await rate(2500); let t2 = await mdT();
    ok(R.md === 0 && t1 === t2 && !(await ev(() => LOOP.md)), `paused: Butterchurn holds its frame, draws nothing, its clock stops (${R.md}/s, time ${t1} → ${t2})`);
    await ev(() => pause()); await sleep(250);
    const t3 = await mdT(); R = await rate();
    ok(R.md >= 5 && t3 > t2 && t3 - t2 < 1, `Play: Butterchurn goes on at once, from the same frame (${R.md}/s, time ${t2} → ${t3})`);
    await ev(() => pause()); await sleep(300);
    const before = await ev(() => S.vis.preset);
    await ev(() => mdLoad(mdRandomName(), 1.5));
    R = await rate(1500);
    const after = await ev(() => S.vis.preset);
    ok(after !== before && R.md >= 3, `a preset chosen while paused draws (its blend) (${R.md}/s, ${before} → ${after})`);
    await sleep(1500); R = await rate();
    ok(R.md === 0 && !(await ev(() => MD.viz.renderer.blending)), `…then holds again, the blend finished (${R.md}/s)`);
    const sz = () => ev(() => ({ w: MD.w, h: MD.h, cw: $('#mdCanvas').width }));
    const s1 = await sz(); const vb = await app.evaluate(() => global.__slopamp.wm.wins.get('video').getBounds());
    const n1 = await ev(() => __phosphor.loops.n.md), f1 = await ev(() => MD.viz.renderer.frameNum);
    await app.evaluate((_, b) => global.__slopamp.wm.wins.get('video').setBounds({ ...b, width: b.width + 120, height: b.height + 60 }), vb); await sleep(900);
    const s2 = await sz(), n2 = await ev(() => __phosphor.loops.n.md), f2 = await ev(() => MD.viz.renderer.frameNum);
    ok(s2.w > s1.w && s2.cw === s2.w && n2 === n1 && f2 === f1, `a resize while paused: the held frame is redrawn at the new size, no new frames (${JSON.stringify(s1)} → ${JSON.stringify(s2)}, frames ${f1} → ${f2})`);
    await app.evaluate((_, b) => global.__slopamp.wm.wins.get('video').setBounds(b), vb); await sleep(600);
    await app.evaluate(() => global.__slopamp.wm.wins.get('main').minimize()); await sleep(1000);
    await app.evaluate(() => global.__slopamp.wm.wins.get('main').restore()); await sleep(3000);   // and the 2 s check after it
    R = await rate();
    ok(R.md === 0 && R.main <= 6 && R.video <= 6 && !(await ev(() => LOOP.md)), `minimized and back while paused: still held; the player and the video window a few frames a second (${JSON.stringify(R)}/s)`);
    await ev(() => stop()); await sleep(300);
    t1 = await mdT(); R = await rate(); t2 = await mdT();
    ok((await ev(() => status)) === 'stopped' && R.md === 0 && t1 === t2, `stopped: held as well (${R.md}/s)`);
    await ev(() => setVisMode('bars')); await sleep(500);
    await ev(() => setVisMode('milkdrop')); await sleep(200);
    R = await rate(600);
    ok(R.md >= 3, `Butterchurn turned on while stopped draws a moment (${R.md}/s)…`);
    await sleep(1200); R = await rate();
    ok(R.md === 0, `…then holds (${R.md}/s)`);
    await ev(() => play()); await sleep(400); R = await rate();
    ok(R.md >= 5, `Play after Stop: Butterchurn draws again (${R.md}/s)`);
  }

  allErrs.push(...errs);
  ok(allErrs.length === 0, `no page errors (${allErrs.slice(0, 3).join(' | ')})`);
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fails.length ? `\n${fails.length} FAILED` : '\nALL OK');
  quit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
