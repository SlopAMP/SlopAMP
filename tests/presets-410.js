// 4.1.0: the Butterchurn presets in chunks (src/renderer/vendor/presets/: index.js with every name, cNN.js of about
// 200 KB each, made by build/butterchurn/convert_presets.py). Butterchurn runs on SwiftShader WebGL here.
//   - the files: the index and the chunks hold the 1,731 presets once each, in a chunk the index names; the old
//     single file is gone
//   - starting: only the index and the first preset's chunk are loaded (no whole-file window.butterchurnPresets)
//   - N, P, H, Next / Previous, the 30 s cycle, Favorites only, the preset menu's search and a click in it all work,
//     loading chunks as needed
//   - presets picked fast (N held down): the last one wins; at most 3 chunks stay, and a dropped chunk's presets are
//     released (WeakRef + gc)
//   - a chunk that won't load: another preset plays, Butterchurn keeps going
// Run (Linux, xvfb): SLOPAMP_ELECTRON=… xvfb-run -a node tests/presets-410.js
'use strict';
const path = require('path'), os = require('os'), fs = require('fs'), vm = require('vm');
const { launch, docWin, sleep } = require('./lib');
const fails = []; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails.push(m); };
const MEDIA = process.env.SLOPAMP_TEST_MEDIA || path.join(__dirname, 'media');
const until = async (fn, ms = 4000) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await sleep(100); return v; };
const DIR = path.join(__dirname, '..', 'src', 'renderer', 'vendor', 'presets');

(async () => {
  // ---------------------------------------------------------------- 1. the files
  const ctx = { window: {} }; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(DIR, 'index.js'), 'utf8'), ctx);
  const I = ctx.window.butterchurnIndex;
  const files = fs.readdirSync(DIR).filter(f => /^c\d+\.js$/.test(f));
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(DIR, f), 'utf8'), ctx);
  const C = ctx.window.butterchurnChunks || {};
  const inChunks = Object.values(C).reduce((n, c) => n + Object.keys(c).length, 0);
  const placed = I.names.every((n, i) => C[I.chunk[i]] && C[I.chunk[i]][n] && typeof C[I.chunk[i]][n].frame_eqs === 'function');
  const sizes = files.map(f => fs.statSync(path.join(DIR, f)).size);
  ok(I.names.length === 1731 && new Set(I.names).size === 1731 && inChunks === 1731 && placed && files.length === I.chunks,
    `the index has the 1,731 presets once each, every one in the chunk it names (${files.length} chunks, ${inChunks} presets)`);
  ok(Math.max(...sizes) < 260000 && fs.statSync(path.join(DIR, 'index.js')).size < 120000 && !fs.existsSync(path.join(DIR, '..', 'butterchurn-presets.js')),
    `chunks up to ${Math.round(Math.max(...sizes) / 1000)} KB, the index ${Math.round(fs.statSync(path.join(DIR, 'index.js')).size / 1000)} KB; the 8.8 MB file is gone`);

  // ---------------------------------------------------------------- 2. in the app
  const { app, win, errs } = await launch(path.join(os.tmpdir(), 'slopamp-test-410-presets'), { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc', '--enable-precise-memory-info'] });
  const ev = (fn, arg) => win.evaluate(fn, arg);
  const warns = []; win.on('console', (m) => { if (m.type() === 'warning') warns.push(m.text()); });
  await sleep(800);
  const song = fs.readdirSync(MEDIA).filter(f => /\.mp3$/i.test(f)).sort().map(f => path.join(MEDIA, f));
  await ev((p) => addPaths(p), song.slice(0, 2)); await sleep(600);
  const heap0 = await ev(() => { gc(); return performance.memory.usedJSHeapSize; });
  await ev(() => { S.showVideo = true; S.vis.cycle = false; renderToggles(); setVisMode('milkdrop'); playIndex(0); });
  const on = await until(() => ev(() => MD.active && !!MD.viz && !!S.vis.preset), 15000);
  ok(on, 'Butterchurn starts (SwiftShader WebGL)');
  if (!on) { await app.close(); console.log(`\n${fails.length + 1} FAILED`); process.exit(1); }
  await sleep(1000);
  const st = () => ev(() => ({ preset: S.vis.preset, chunks: [...MD.chunks.keys()], scripts: [...document.head.querySelectorAll('script')].filter(s => /presets\/c\d+\.js$/.test(s.src)).length, keys: MD.keys.length, whole: !!window.butterchurnPresets, left: Object.keys(window.butterchurnChunks || {}).length }));
  let s = await st();
  ok(s.keys === 1731 && s.chunks.length === 1 && s.scripts === 1 && !s.whole && s.left === 0 && s.chunks[0] === I.chunk[I.names.indexOf(s.preset)],
    `starting: the index and only the first preset's chunk are loaded (${JSON.stringify(s)})`);
  const heap1 = await ev(() => { gc(); return performance.memory.usedJSHeapSize; });
  console.log(`note JS heap with Butterchurn on: +${((heap1 - heap0) / 1e6).toFixed(1)} MB (4.0.1, the whole file: about +19 MB for the presets alone)`);
  ok(heap1 - heap0 < 12e6, `memory: Butterchurn on adds ${((heap1 - heap0) / 1e6).toFixed(1)} MB of JS heap, engine included (the presets alone were about 19 MB)`);

  // N, P, H, Next / Previous
  const p0 = s.preset;
  await ev(() => mdKey('n')); await until(async () => (await st()).preset !== p0);
  const p1 = (await st()).preset;
  ok(p1 !== p0, `N: another preset (${p0} → ${p1})`);
  await ev(() => mdKey('p')); await until(async () => (await st()).preset === p0);
  ok((await st()).preset === p0, 'P: back to the one before');
  await ev(() => mdKey('h'));
  ok(await ev((n) => S.vis.favs.includes(n), p0), 'H: a favorite');
  const i0 = await ev(() => MD.keys.indexOf(S.vis.preset));
  await ev(() => mdStep(1)); await sleep(400);
  const i1 = await ev(() => MD.keys.indexOf(S.vis.preset));
  await ev(() => mdStep(-1)); await sleep(400);
  ok(i1 === (i0 + 1) % 1731 && (await ev(() => MD.keys.indexOf(S.vis.preset))) === i0, `Next / Previous step through the list in order (${i0} → ${i1} → back)`);

  // Favorites only: random picks come from the favorites, wherever their chunks are
  const far = await ev(() => { const a = MD.keys[5], b = MD.keys[1700], c = MD.keys[900]; S.vis.favs = [S.vis.preset, a, b, c]; S.vis.favOnly = true; return S.vis.favs; });
  const picks = [];
  for (let k = 0; k < 8; k++) { await ev(() => mdLoad(mdRandomName(), 0)); picks.push(await ev(() => S.vis.preset)); }
  ok(picks.every(p => far.includes(p)) && new Set(picks).size >= 2, `Favorites only: every random pick is a favorite (${new Set(picks).size} different)`);
  await ev(() => { S.vis.favOnly = false; S.vis.favs = []; });

  // the 30 s cycle: one new preset, not one per frame while its chunk loads
  const n0 = await ev(() => { window.__lp = 0; const o = MD.viz.loadPreset.bind(MD.viz); MD.viz.loadPreset = (...a) => { __lp++; return o(...a); }; S.vis.cycle = true; MD.lastSwitch = performance.now() - 31000; return S.vis.preset; });
  await sleep(1500);
  const cyc = await ev(() => ({ n: __lp, p: S.vis.preset }));
  ok(cyc.n === 1 && cyc.p !== n0, `the 30 s cycle: one new preset (${cyc.n} loaded)`);
  await ev(() => { S.vis.cycle = false; });

  // fast picks: the last one wins; 3 chunks at most; a dropped chunk is released
  const ref = await ev(() => { const k = [...MD.chunks.keys()][0]; window.__wr = new WeakRef(MD.chunks.get(k).presets); return k; });
  const want = await ev(async () => {
    const names = []; for (let k = 0; k < 40; k++) names.push(MD.keys[(k * 97 + 13) % MD.keys.length]);
    const all = names.map(n => mdLoad(n, 0)); await Promise.all(all); return names[names.length - 1];
  });
  s = await st();
  ok(s.preset === want && s.chunks.length <= 3 && s.scripts <= 3 && s.left === 0, `40 presets picked at once: the last one plays, ${s.chunks.length} chunks kept (${JSON.stringify(s)})`);
  await ev(async () => { for (let k = 0; k < 6; k++) await mdLoad(MD.keys[(k * 300 + 7) % MD.keys.length], 0); });   // push the first chunk out
  await sleep(300);
  const gone = await ev(async () => { for (let k = 0; k < 5; k++) { gc(); await new Promise(r => setTimeout(r, 100)); } return !__wr.deref(); });
  ok(gone && !(await ev((k) => MD.chunks.has(k), ref)), `a dropped chunk's presets are released (chunk ${ref})`);

  // the preset menu: search, then a click loads it
  await ev(() => openMdPresets()); await sleep(500);
  const pw = await docWin(app, 'host-popup');
  const target = I.names.find(n => /geiss/i.test(n) && I.chunk[I.names.indexOf(n)] !== undefined);
  const shown = await pw.evaluate(async (t) => {
    const q = document.querySelector('#popMenu .pm-search'); q.value = t; q.dispatchEvent(new Event('input'));
    await new Promise(r => setTimeout(r, 200));
    const rows = [...document.querySelectorAll('#popMenu .pm-row')].filter(r => !r.classList.contains('hidden'));
    const row = rows.find(r => r.dataset.k === t); if (row) row.click();
    return { all: document.querySelectorAll('#popMenu .pm-row').length, visible: rows.length, found: !!row };
  }, target);
  await until(async () => (await st()).preset === target);
  ok(shown.all >= 1731 && shown.found && shown.visible < 50 && (await st()).preset === target, `the preset menu lists all 1,731, its search finds "${target}", a click plays it (${JSON.stringify(shown)})`);

  // a chunk that won't load
  const before = await ev(() => S.vis.preset);
  const miss = await ev(async () => { MD.idx.set('__missing__', 99); MD.keys.push('__missing__'); await mdLoad('__missing__', 0); MD.idx.delete('__missing__'); MD.keys.pop(); return { p: S.vis.preset, active: MD.active }; });
  await sleep(500);
  const R = await ev(async () => { const a = __phosphor.loops.n.md; await new Promise(r => setTimeout(r, 1000)); return __phosphor.loops.n.md - a; });
  ok(miss.p !== '__missing__' && miss.p !== before && miss.active && R > 5 && warns.some(w => /preset chunk missing/.test(w)), `a chunk that won't load: another preset plays and Butterchurn keeps going (${miss.p}, ${R} frames/s)`);

  const real = errs.filter(e => !/404 \(Not Found\)/.test(e));      // the missing chunk above (on purpose)
  ok(real.length === 0 && errs.length - real.length <= 4, `no page errors (${real.slice(0, 3).join(' | ')})`);
  await app.close();
  console.log(fails.length ? `\n${fails.length} FAILED` : '\nALL OK');
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
