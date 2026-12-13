// 4.1.0: Sound output (which device SlopAMP plays to).
//   - this machine's real output device (when it has one): picked, the EQ's AudioContext and CLIP's previews play to
//     it (the player's <video> plays through that AudioContext); after a restart it's found again by its name (Chromium's device ids change every launch: checked)
//   - with the devices stubbed in the page (two devices that can be "unplugged"): a pick plays to that device and is
//     saved by name; unplugged → System default with a toast, the choice kept, "(not connected)" in Settings and the
//     tray; plugged back → that device again; a device that refuses (setSinkId throws) → System default
//   - right-click on the volume slider: the devices with ✓ on the one in use, "Sound settings…"; the Settings row;
//     the tray's Sound output submenu (radio items) picks too
// Run (Linux, xvfb): SLOPAMP_ELECTRON=… xvfb-run -a node tests/output-410.js
'use strict';
const path = require('path'), os = require('os'), fs = require('fs');
const { launch, docWin, sleep } = require('./lib');
const fails = []; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails.push(m); };
const MEDIA = process.env.SLOPAMP_TEST_MEDIA || path.join(__dirname, 'media');
const until = async (fn, ms = 4000) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await sleep(100); return v; };

(async () => {
  const H = path.join(os.tmpdir(), 'slopamp-test-410-output');
  let { app, win, errs } = await launch(H);
  let ev = (fn, arg) => win.evaluate(fn, arg);
  const allErrs = [];
  await sleep(1000);
  const song = fs.readdirSync(MEDIA).filter(f => /\.mp3$/i.test(f)).sort().map(f => path.join(MEDIA, f));
  await ev((p) => addPaths(p), song.slice(0, 1)); await sleep(800);
  await ev(() => { stop(); ensureAudioGraph(); });
  const sinks = () => ev(() => ({ ctx: actx ? actx.sinkId : null, clip: $('#clipVideo').sinkId, ns: $('#clipNsAudio').sinkId, saved: S.audioOut }));
  let s = await sinks();
  ok(s.saved === null && s.ctx === '', `at first: System default (${JSON.stringify(s)})`);

  // ---------------------------------------------------------------- 1. this machine's real device
  const real = await ev(async () => (await aoDevices()).map(d => ({ id: d.deviceId, label: d.label })));
  let realLabel = null;
  if (!real.length) console.log('note no real output device here (only Default): the real-device checks are skipped');
  else {
    realLabel = real[0].label;
    await ev((l) => aoPick(l), realLabel); await sleep(500);
    s = await sinks();
    ok(s.ctx === real[0].id && s.clip === real[0].id && s.ns === real[0].id && s.saved && s.saved.label === realLabel,
      `a real device ("${realLabel}"): the EQ's AudioContext and CLIP's previews play to it, saved by name (${JSON.stringify(s).slice(0, 160)})`);
    allErrs.push(...errs); await app.close();
    ({ app, win, errs } = await launch(H, { keep: true })); ev = (fn, arg) => win.evaluate(fn, arg); await sleep(1500);
    await ev(() => { ensureAudioGraph(); }); await sleep(500);
    const now = await ev(async () => (await aoDevices()).map(d => ({ id: d.deviceId, label: d.label })));
    const dev = now.find(d => d.label === realLabel);
    s = await sinks();
    ok(dev && s.ctx === dev.id && s.saved.label === realLabel, `after a restart: found again by its name, and played to (${JSON.stringify(s)})`);
    console.log(`note the device's id was ${real[0].id.slice(0, 10)}… and is now ${dev ? dev.id.slice(0, 10) : '?'}… (it changes every launch, so it's saved by name)`);
    await ev(() => aoPick(null)); await sleep(300);
    ok((await sinks()).ctx === '', 'System default again');
  }

  // ---------------------------------------------------------------- 2. stubbed devices
  await ev(() => {
    window.__dev = [{ deviceId: 'spk-1', label: 'Speakers (Test)' }, { deviceId: 'hp-2', label: 'Headphones (Test)' }];
    window.__refuse = new Set(); window.__calls = [];
    const list = () => [{ kind: 'audiooutput', deviceId: 'default', label: 'Default', groupId: 'g' }, { kind: 'audiooutput', deviceId: 'communications', label: 'Communications - Speakers (Test)', groupId: 'g' },
      ...__dev.map(d => ({ kind: 'audiooutput', deviceId: d.deviceId, label: d.label, groupId: 'g' })), { kind: 'audioinput', deviceId: 'mic', label: 'Mic', groupId: 'g' }];
    navigator.mediaDevices.enumerateDevices = async () => list();
    const fake = function (id) { __calls.push([this === actx ? 'ctx' : 'el', id]); if (id && (!__dev.some(d => d.deviceId === id) || __refuse.has(id))) return Promise.reject(new DOMException('no', 'NotFoundError')); Object.defineProperty(this, 'sinkId', { value: id, configurable: true }); return Promise.resolve(); };
    for (const o of [actx, $('#clipVideo'), $('#clipNsAudio')]) { o.setSinkId = fake; Object.defineProperty(o, 'sinkId', { value: '', configurable: true }); }
  });
  const toastText = async () => { for (const w of app.windows()) { const t = await w.evaluate(() => { const e = document.getElementById('toast'); return e && !e.classList.contains('hidden') ? e.textContent : ''; }).catch(() => ''); if (t) return t; } return ''; };
  const st = () => ev(() => ({ ctx: actx.sinkId, clip: $('#clipVideo').sinkId, saved: S.audioOut && S.audioOut.label, missing: AO.missing }));
  await ev(() => aoPick('Headphones (Test)')); await sleep(400);
  let x = await st();
  ok(x.ctx === 'hp-2' && x.clip === 'hp-2' && x.saved === 'Headphones (Test)', `a pick plays to that device (${JSON.stringify(x)})`);
  await ev(() => setOpen('playback')); await sleep(800);
  const sw = await docWin(app, 'win-settings');
  const row = () => sw.evaluate(() => { const s = document.getElementById('setAudioOut'); return { v: s.value, opts: [...s.options].map(o => o.textContent) }; });
  let r = await row();
  ok(r.v === 'Headphones (Test)' && r.opts.join('|') === 'System default|Speakers (Test)|Headphones (Test)', `Settings → Playback → Sound output lists the devices (no Default / Communications twins), the choice selected (${JSON.stringify(r)})`);
  let tray = await app.evaluate(() => global.__slopamp.sys.aoMenu());
  ok(tray && tray.map(i => `${i.checked ? '*' : ''}${i.label}`).join('|') === 'System default|Speakers (Test)|*Headphones (Test)', `the tray's Sound output submenu, the choice checked (${JSON.stringify(tray)})`);

  // unplugged
  await ev(() => { __dev = __dev.filter(d => d.deviceId !== 'hp-2'); navigator.mediaDevices.dispatchEvent(new Event('devicechange')); });
  await until(() => ev(() => AO.missing), 3000);
  x = await st(); let t = await toastText();
  ok(x.missing && x.ctx === '' && x.clip === '' && x.saved === 'Headphones (Test)' && /Headphones \(Test\) isn.t connected — playing on System default/.test(t), `unplugged: System default, with a toast; the choice kept (${JSON.stringify(x)} "${t}")`);
  r = await row(); tray = await app.evaluate(() => global.__slopamp.sys.aoMenu());
  ok(r.opts.includes('Headphones (Test) (not connected)') && r.v === 'Headphones (Test)' && tray.some(i => i.label === 'Headphones (Test) (not connected)' && i.checked && !i.enabled), `"(not connected)" in Settings and the tray (${JSON.stringify(r.opts)})`);
  // plugged back
  await ev(() => { __dev.push({ deviceId: 'hp-2b', label: 'Headphones (Test)' }); navigator.mediaDevices.dispatchEvent(new Event('devicechange')); });
  await until(() => ev(() => !AO.missing), 3000);
  x = await st(); t = await toastText();
  ok(!x.missing && x.ctx === 'hp-2b' && /Playing on Headphones \(Test\) again/.test(t), `plugged back (a new id): played to again, with a toast (${JSON.stringify(x)})`);
  // refuses
  await ev(() => { __refuse.add('spk-1'); aoPick('Speakers (Test)'); }); await sleep(600);
  x = await st(); t = await toastText();
  ok(x.ctx === '' && x.saved === 'Speakers (Test)' && /Couldn.t play to Speakers \(Test\)/.test(t), `a device that refuses: System default, with a toast (${JSON.stringify(x)} "${t}")`);
  await ev(() => { __refuse.clear(); });

  // right-click on the volume slider
  const menuAt = async (sel) => {
    const box = await ev((q) => { const e = $(q); const b = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 5, clientY: b.top + 3 })); return true; }, sel);
    await sleep(400);
    for (const w of app.windows()) {
      const rows = await w.evaluate(() => { const c = document.getElementById('ctx'); return c && !c.classList.contains('hidden') ? [...c.children].map(d => d.textContent) : null; }).catch(() => null);
      if (rows) return { w, rows };
    }
    return { rows: null, box };
  };
  let m = await menuAt('#vol');
  ok(m.rows && m.rows[0] === 'Sound output' && m.rows.some(x => x === '✓ Speakers (Test)') && m.rows.some(x => /System default$/.test(x)) && m.rows[m.rows.length - 1] === 'Sound settings…',
    `right-click on the volume slider: the devices, ✓ on the one in use, Sound settings… (${JSON.stringify(m.rows)})`);
  if (m.w) {
    await m.w.evaluate(() => { [...document.getElementById('ctx').children].find(d => /Headphones \(Test\)$/.test(d.textContent)).click(); });
    await sleep(500);
    x = await st();
    ok(x.ctx === 'hp-2b' && x.saved === 'Headphones (Test)', `a click in it plays to that device (${JSON.stringify(x)})`);
  }
  m = await menuAt('#wedge');
  ok(m.rows && m.rows.some(x => x === '✓ Headphones (Test)'), 'the video window\'s volume has it too');
  if (m.w) await m.w.evaluate(() => document.getElementById('ctx').classList.add('hidden'));
  // the tray picks
  ok(await app.evaluate(() => global.__slopamp.sys.aoPick('System default')), 'the tray\'s System default item');
  await sleep(500);
  x = await st();
  ok(x.ctx === '' && x.saved === null, `…plays to System default, and that's saved (${JSON.stringify(x)})`);
  // the Settings row picks
  await sw.evaluate(() => { const s = document.getElementById('setAudioOut'); s.value = 'Speakers (Test)'; s.dispatchEvent(new Event('change')); });
  await sleep(500);
  x = await st();
  ok(x.ctx === 'spk-1' && x.saved === 'Speakers (Test)', `the Settings row picks too (${JSON.stringify(x)})`);
  await sleep(500);
  const saved = JSON.parse(fs.readFileSync(path.join(H, require('./lib').PROFILE, 'slopamp-state.json'), 'utf8')).audioOut;
  ok(saved && saved.label === 'Speakers (Test)', `saved in the state file by name (${JSON.stringify(saved)})`);

  allErrs.push(...errs);
  ok(allErrs.length === 0, `no page errors (${allErrs.slice(0, 3).join(' | ')})`);
  await app.close();
  console.log(fails.length ? `\n${fails.length} FAILED` : '\nALL OK');
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
