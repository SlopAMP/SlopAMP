// SlopAMP 2.7.1 test: double-clicking a skin (Classic row or Preview tile) puts it on, like Apply; playlist tab
// menu Move to front / Move to end (greyed when the tab is already first / last; History tabs stay first).
// 4.0.0: every built-in skin loads on top of Classic, the hand-made ones' headers match the list, the picker's groups.
// Run: xvfb-run -a node tests/skins-and-tabs.js
const { launch, sleep, docWin } = require('./lib');
const path = require('path'), os = require('os');
const fails = []; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails.push(m); };
const H = path.join(os.tmpdir(), 'slopamp-test-271');
(async () => {
  const { app, win, errs } = await launch(H);
  const ev = (f, a) => win.evaluate(f, a);
  const dw = () => docWin(app, 'host-dialog');
  const cur = () => ev(() => WM.skins.current);
  // ================= 1. double-click a skin
  await ev(() => openDownloadsManager('skins')); await sleep(800);
  let w = await dw();
  const at = (sel) => ev((sel) => { const r = WM.$(sel).getBoundingClientRect(); return { x: r.left + 30, y: r.top + r.height / 2 }; }, sel);
  let p = await at('#sklList .skl-row[data-id="red"] .skl-n');
  await w.mouse.dblclick(p.x, p.y); await sleep(900);
  ok((await cur()) === 'red', 'Classic list: double-clicking Red Alert puts it on (a real double-click: the first click re-renders the list)');
  ok(await ev(() => WM.$('#sklList .skl-row[data-id="red"] .skl-on') !== null), 'its row shows ✓ ON');
  p = await at('#sklList .skl-row[data-id="ice"] button[data-a=edit]');
  await w.mouse.dblclick(p.x, p.y); await sleep(900);
  const ed = await ev(() => ({ open: WM.skins.editorOpen, saved: WM.skins.saved }));
  ok(ed.open && ed.saved === 'red', 'double-clicking a row’s ✎ Edit opens the Skin Editor; the skin you have on stays Red Alert ' + JSON.stringify(ed));
  await ev(() => { if (WM.skins.editorOpen) WM.skins.closeEditor(); }); await sleep(500);
  if (!(await ev(() => WM.$('#dlmDlg').open))) { await ev(() => openDownloadsManager('skins')); await sleep(800); }
  w = await dw();
  await ev(() => WM.$('#dlmView [data-v=preview]').click()); await sleep(500);
  p = await at('#sklList .skl-tile[data-id="purple"] .skt-pv');
  await w.mouse.dblclick(p.x - 18, p.y - 20); await sleep(900);
  ok((await cur()) === 'purple', 'Preview tiles: double-clicking Purple Haze puts it on');
  ok(await ev(() => WM.$('#sklList .skl-tile[data-id="purple"] .skt-on') !== null), 'its tile shows ✓ ON');
  p = await at('#sklList .skl-tile[data-id="classic"] .skl-n');
  await w.mouse.dblclick(p.x, p.y); await sleep(900);
  ok((await cur()) === 'classic', 'double-clicking a tile’s name works too (SlopAMP Classic)');
  await ev(() => WM.$('#dlmDlg').close()); await sleep(300);
  // ================= 2. Move to front / Move to end
  await ev(() => { histEnsureTab('yt'); histEnsureTab('x'); for (const n of ['A', 'B', 'C']) newTab(n); S.tabs.find(t => t.name === 'B').items = [{ id: nid(), type: 'file', path: '/tmp/x.mp3', title: 'x', duration: 9 }]; switchTab(S.tabs.findIndex(t => t.name === 'B')); S.playTab = S.tabs.findIndex(t => t.name === 'B'); renderTabs(); });
  await sleep(300);
  const names = () => ev(() => S.tabs.map(t => t.name));
  ok(JSON.stringify(await names()) === JSON.stringify(['YT History', 'X History', 'Main', 'A', 'B', 'C']), 'tabs: ' + JSON.stringify(await names()));
  const menuFor = async (name) => {
    await ev((name) => { const i = S.tabs.findIndex(t => t.name === name); const el = WM.$(`#tabStrip .ptab[data-t="${i}"]`); const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 5, clientY: r.top + 5 })); }, name);
    await sleep(300);
    return ev(() => [...WM.$('#ctx').children].map(d => (d.tagName === 'HR' ? '—' : d.textContent + (d.classList.contains('off') ? ' (off)' : ''))));
  };
  const pick = async (label) => { await ev((label) => [...WM.$('#ctx').children].find(d => d.textContent === label).click(), label); await sleep(300); };
  let m = await menuFor('Main');
  ok(m.includes('Move to front (off)') && m.includes('Move to end') && !m.includes('Move left'), 'first tab (Main): Move to front greyed, Move to end on ' + JSON.stringify(m));
  ok(m.indexOf('Move to front (off)') === m.indexOf('Move right') + 1 && m.indexOf('Move to end') === m.indexOf('Move right') + 2, 'they sit right after Move left / Move right');
  await pick('Move to front (off)'.replace(' (off)', ''));
  ok(JSON.stringify(await names()) === JSON.stringify(['YT History', 'X History', 'Main', 'A', 'B', 'C']), 'greyed Move to front does nothing');
  await ev(() => hideCtx());
  m = await menuFor('Main'); await pick('Move to end');
  ok(JSON.stringify(await names()) === JSON.stringify(['YT History', 'X History', 'A', 'B', 'C', 'Main']), 'Main → Move to end ' + JSON.stringify(await names()));
  ok(await ev(() => S.tabs[S.tab].name === 'B' && S.tabs[S.playTab].name === 'B'), 'the tab on screen and the playing tab are still B');
  m = await menuFor('Main');
  ok(m.includes('Move to end (off)') && m.includes('Move to front') && !m.includes('Move right'), 'last tab: Move to end greyed ' + JSON.stringify(m));
  await pick('Move to front');
  ok(JSON.stringify(await names()) === JSON.stringify(['YT History', 'X History', 'Main', 'A', 'B', 'C']), 'Main → Move to front: right after the History tabs ' + JSON.stringify(await names()));
  m = await menuFor('B'); await pick('Move to front');
  ok(JSON.stringify(await names()) === JSON.stringify(['YT History', 'X History', 'B', 'Main', 'A', 'C']) && (await ev(() => S.tabs[S.tab].name)) === 'B', 'B (on screen) → Move to front, still on screen');
  m = await menuFor('A');
  ok(!m.some(x => / \(off\)$/.test(x) && /Move to/.test(x)), 'a middle tab: both on ' + JSON.stringify(m));
  await ev(() => hideCtx());
  const saved = await ev(() => stateSnapshot().tabs.map(t => t.name));
  ok(JSON.stringify(saved) === JSON.stringify(['YT History', 'X History', 'B', 'Main', 'A', 'C']), 'the new order is what gets saved');
  // ================= 3. (4.0.0) every built-in skin: its file loads on top of Classic, its header matches SKINS,
  // the picker and Settings show the groups in order
  const fs = require('fs');
  const list = await ev(() => WM.skins.list.map(s => ({ ...s })));
  const groups = [...new Set(list.map(s => s.group))];
  ok(JSON.stringify(groups) === '["Colors","Styles","Seasonal"]' && list.filter(s => s.group === 'Seasonal').length === 15, 'built-in groups Colors, Styles, Seasonal (15) ' + JSON.stringify(groups));
  const dir = path.join(__dirname, '..', 'src', 'renderer', 'skins');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.css')).map(f => f.slice(0, -4)).sort();
  ok(JSON.stringify(files) === JSON.stringify(list.map(s => s.id).sort()), 'one skins/<id>.css for every SKINS entry and none extra');
  const head = [];
  for (const s of list) {
    if (s.id === 'classic') continue;
    const t = fs.readFileSync(path.join(dir, s.id + '.css'), 'utf8'), m = /slopamp:\s*(\{.*\})/.exec(t);
    if (!m) continue;              // the generated ones have no slopamp: line
    const h = JSON.parse(m[1]);
    if (h.name !== s.name || h.base !== 'classic' || JSON.stringify(h.sw) !== JSON.stringify(s.sw)) head.push(s.id);
    if (/url\(\s*(?!['"]?data:)/i.test(t) || /@import/i.test(t)) head.push(s.id + ': outside url or @import');
  }
  ok(!head.length, 'the hand-made skins\' headers match SKINS (name, base classic, swatches), and only data: pictures ' + JSON.stringify(head));
  const look = () => ev(() => { const c = getComputedStyle(document.body); return { green: c.getPropertyValue('--green').trim(), frame: c.getPropertyValue('--frame-outer').trim(), font: c.getPropertyValue('--font-ui').trim(), link: (document.getElementById('skinCss') || {}).href || '' }; });
  await ev(() => WM.skins.apply('classic')); await sleep(500);
  const classic = await look(), bad = [];
  for (const s of list.filter(x => x.group === 'Seasonal')) {
    await ev((id) => WM.skins.apply(id), s.id); await sleep(500);
    const l = await look();
    const loaded = await ev(() => { const l = document.getElementById('skinCss'); return !!(l && l.sheet && l.sheet.cssRules.length); });
    if (!loaded || !l.link.endsWith(`skins/${s.id}.css`) || (l.green === classic.green && l.frame === classic.frame) || !l.font) bad.push({ id: s.id, loaded, ...l });
  }
  ok(!bad.length, 'each Seasonal skin loads as the one skin stylesheet, changes Classic\'s colours and keeps what it doesn\'t set (fonts) ' + JSON.stringify(bad));
  await ev(() => WM.skins.apply('halloween')); await sleep(400);
  await ev(() => WM.skins.openPicker({ doc: document, x: 20, y: 20 })); await sleep(600);
  const pk = await ev(() => ({ secs: [...WM.$('#skinMenu').querySelectorAll('.sk-sec')].map(e => e.textContent), cards: [...WM.$('#skinMenu').querySelectorAll('.sk-grid')].map(g => g.querySelectorAll('.sk-card').length), cur: (WM.$('#skinMenu .sk-card.cur') || {}).dataset?.skin }));
  ok(JSON.stringify(pk.secs) === '["Colors","Styles","Seasonal","Mine"]' && pk.cards.slice(0, 3).join() === '5,5,15' && pk.cur === 'halloween', 'the picker: Colors 5, Styles 5, Seasonal 15, then Mine; Halloween ticked ' + JSON.stringify(pk));
  await ev(() => WM.$('#skinMenu').classList.add('hidden'));
  await ev(() => WM.skins.apply('classic')); await sleep(400);
  // ================= 4. (4.1.1) Library → SKINS: every button inside its card / row, in every skin, 640 and 880 px wide
  const skDir = path.join(await app.evaluate(({ app }) => app.getPath('downloads')), 'SlopAMP', 'skins');
  fs.mkdirSync(skDir, { recursive: true });
  for (const n of ['One', 'Two', 'A skin with a really long name that never fits on a card']) fs.writeFileSync(path.join(skDir, n.toLowerCase().replace(/ /g, '-') + '.css'), `/* slopamp: ${JSON.stringify({ v: 1, name: n, base: 'red', baseName: 'Red Alert' })} */\n:root { --green: #ff505f; }\n`);
  const lib = async (w0, view) => { await ev(async ([w0, view]) => { if (WM.$('#dlmDlg').open) WM.$('#dlmDlg').close(); S.lib.w = w0; S.lib.h = 620; await openDownloadsManager('skins'); await sklRefresh(); SKL.sel.clear(); sklRender(); WM.$(`#dlmView [data-v=${view}]`).click(); }, [w0, view]); await sleep(400); };
  const fit = () => ev(() => {
    const L = WM.$('#sklList'), sc = WM.$('#dlmSkins'), out = []; let n = 0;
    for (const r of L.querySelectorAll('.skl-row')) {
      const a = (r.querySelector('.skt-pic') || r).getBoundingClientRect(); let last = null;
      for (const b of r.querySelectorAll('.skl-btns button')) {
        const q = b.getBoundingClientRect(); n++;
        if (!q.width || q.left < a.left || q.right > a.right + 0.5 || q.top < a.top || q.bottom > a.bottom + 0.5 || b.scrollWidth > b.clientWidth + 1) out.push(`${r.dataset.id} ${b.textContent}`);
        if (last && last.right > q.left + 0.5 && last.bottom > q.top + 0.5) out.push(`${r.dataset.id} ${b.textContent} overlaps`);
        last = q;
      }
    }
    if (sc.scrollWidth > sc.clientWidth) out.push(`scrolls sideways ${sc.scrollWidth} > ${sc.clientWidth}`);
    return { n, out };
  });
  // 1 = same colour; what the text really sits on (gradients: skipped)
  const contrast = (sel) => ev((sel) => {
    const e = WM.$(sel); if (!e) return 0; const V = e.ownerDocument.defaultView, rgb = (c) => (c.match(/[\d.]+/g) || []).map(Number);
    let p = e, bg = null; while (p && !bg) { const c = rgb(V.getComputedStyle(p).backgroundColor); if (c.length === 3 || c[3] > 0.9) bg = c; p = p.parentElement; }
    const lum = (c) => { const f = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
    const a = lum(rgb(V.getComputedStyle(e).color)), b = lum(bg || [0, 0, 0]); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }, sel);
  const cut = [], dim = [];
  for (const view of ['preview', 'classic']) for (const w0 of [640, 667, 880]) {
    await lib(w0, view);
    for (const s of list) {
      await ev(async (id) => { await WM.skins.apply(id); SKL.sel.clear(); sklRender(); }, s.id); await sleep(60);
      const r = await fit(); if (r.out.length || r.n < 60) cut.push([s.id, view, w0, r.n, r.out.slice(0, 3)]);
      if (w0 !== 880) continue;
      const c0 = await contrast('#sklDel'), c1 = await contrast('#sklList .skl-btns .red');
      await ev(() => { SKL.sel.add('user:one'); sklRender(); });
      const c2 = await contrast('#sklDel');
      if (Math.min(c0, c1, c2) < 3) dim.push([s.id, view, [c0, c1, c2].map(x => +x.toFixed(1))]);
    }
  }
  ok(!cut.length, 'SKINS: every button fits its card / row and nothing scrolls sideways (25 skins, Preview + Classic, 640 / 667 / 880 px) ' + JSON.stringify(cut.slice(0, 5)));
  ok(!dim.length, 'Delete selected (off and on) and the rows\' Delete are readable in every skin (3:1 or better) ' + JSON.stringify(dim));
  await ev(() => WM.skins.apply('classic')); await lib(880, 'preview');
  w = await dw();
  const mid = (id, sel) => ev(([id, sel]) => { const r = WM.$(`#sklList [data-id="${id}"] ${sel}`).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top }; }, [id, sel]);
  const vis = (id) => ev((id) => { const e = WM.$(`#sklList [data-id="${id}"] .skl-btns`); return e.ownerDocument.defaultView.getComputedStyle(e).visibility === 'visible'; }, id);
  const labels = (id) => ev((id) => [...WM.$(`#sklList [data-id="${id}"]`).querySelectorAll('.skl-btns button')].map(b => b.textContent).join('|'), id);
  ok(await labels('user:one') === 'Apply|Edit|Delete|⋯' && await labels('red') === 'Apply|Edit a copy|⋯' && await labels('classic') === 'Edit a copy|⋯', 'tile buttons: yours, a built-in, the one on');
  ok(await ev(() => /🔒 built-in/.test(WM.$('#sklList [data-id="red"] .skl-n').textContent)), 'a built-in tile has its lock in the caption');
  p = await mid('user:one', '.skt-pv'); await w.mouse.move(p.x, p.top + 12); await sleep(150);
  ok(await vis('user:one') && !(await vis('user:two')), 'hover shows that tile\'s buttons only');
  const hit = await ev(() => { const b = WM.$('#sklList [data-id="user:one"] .skl-more').getBoundingClientRect(), d = WM.$('#sklList').ownerDocument; return d.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2).className; });
  ok(/skl-more/.test(hit), '⋯ can be clicked (nothing covers it)');
  p = await mid('user:one', '.skl-n'); await w.mouse.click(p.x, p.y); await sleep(150);
  ok(await ev(() => WM.$('#sklDel').textContent.includes('Delete 1 skin…') && !WM.$('#sklDel').disabled && WM.$('#sklSelN').textContent === '1 selected'), 'a click selects: Delete 1 skin…, 1 selected');
  p = await mid('user:two', '.dlm-cb'); await w.mouse.click(p.x, p.y); await w.mouse.move(2, 2); await sleep(150);
  ok(await ev(() => SKL.sel.size === 2 && /Delete 2 skins…/.test(WM.$('#sklDel').textContent)) && !(await vis('user:one')), 'its tick box adds the second; several selected: no buttons over the pictures');
  p = await mid('red', '.skl-n'); await w.mouse.click(p.x, p.y, { modifiers: ['Control'] }); await sleep(150);
  await ev(() => WM.$('#sklSelX').click());
  ok(await ev(() => SKL.sel.size === 0 && WM.$('#sklDel').disabled && WM.$('#sklSelX').classList.contains('hidden')), 'Clear selects none');
  // ⋯ on a skin that isn't the selected one opens its menu at that ⋯ (the click redraws the list first), not in the window's corner
  for (const view of ['preview', 'classic']) for (const w0 of [640, 880]) {
    await lib(w0, view); w = await dw();
    const off = [];
    // [clicked, selected before]: yours and built-ins, from one to the other, the last one (scrolled down), and one already selected
    const last = list[list.length - 1].id;
    for (const [id, was] of [['user:two', 'user:one'], ['red', 'user:two'], ['user:one', 'red'], ['ice', 'red'], [last, 'user:one'], ['user:two', null], ['red', 'red']]) {
      await ev(([id, was]) => { hideCtx(); SKL.sel.clear(); if (was) SKL.sel.add(was); sklRender(); WM.$(`#sklList [data-id="${id}"]`).scrollIntoView({ block: 'center' }); }, [id, was]);
      p = await mid(id, '.skl-n'); await w.mouse.move(p.x, p.y); await sleep(80);
      p = await mid(id, '.skl-more'); await w.mouse.click(p.x, p.y); await sleep(120);
      // the menu is a window of its own: where that window really is on the screen, against the button's place on the screen
      const b = await ev((id) => { const q = WM.$(`#sklList [data-id="${id}"] .skl-more`).getBoundingClientRect(); return { right: q.right, top: q.top, bottom: q.bottom, sel: [...SKL.sel].join() }; }, id);
      const g = await app.evaluate(({ screen }) => { const W = global.__slopamp.wm.wins, m = W.get('popup'), d = W.get('dialog').getContentBounds(); return { open: m.isVisible(), m: m.getBounds(), d, area: screen.getDisplayMatching(d).workArea }; });
      const x = g.d.x + b.right - 4, y = g.d.y + b.bottom, top = g.d.y + b.top;
      const okX = Math.abs(g.m.x - x) <= 3 || (x + g.m.width > g.area.x + g.area.width - 6 && Math.abs(g.m.x + g.m.width - g.area.x - g.area.width) <= 6);
      const okY = Math.abs(g.m.y - y) <= 3 || (y + g.m.height > g.area.y + g.area.height - 6 && Math.abs(g.m.y + g.m.height - top) <= 6);   // no room below: above the button
      const r = { open: g.open, ok: okX && okY, sel: b.sel, menu: [g.m.x, g.m.y, g.m.width, g.m.height], want: [x, y].map(Math.round), lib: [g.d.x, g.d.y] };
      if (!r.open || !r.ok || r.sel !== id) off.push([id, was, r]);
    }
    ok(!off.length, `${view} ${w0}: ⋯ opens its menu at the button, yours and built-in, selected or not ` + JSON.stringify(off));
    await ev(() => hideCtx());
  }
  // no room below the button: the menu opens above it instead of on top of it
  await lib(880, 'classic'); w = await dw();
  const d0 = await app.evaluate(({ screen }) => { const d = global.__slopamp.wm.wins.get('dialog'), b = d.getBounds(), a = screen.getDisplayMatching(b).workArea; d.setPosition(b.x, a.y + a.height - b.height); return b; });
  await sleep(300);
  const low = await ev(() => { SKL.sel.clear(); SKL.sel.add('red'); sklRender(); const L = [...WM.$('#sklList').querySelectorAll('.skl-row')]; L[L.length - 1].scrollIntoView({ block: 'end' }); return L[L.length - 1].dataset.id; });
  p = await mid(low, '.skl-more'); await w.mouse.click(p.x, p.y); await sleep(200);
  const up = await app.evaluate(() => { const W = global.__slopamp.wm.wins, m = W.get('popup'); return { open: m.isVisible(), bottom: m.getBounds().y + m.getBounds().height, y: W.get('dialog').getContentBounds().y }; });
  const lowTop = up.y + (await mid(low, '.skl-more')).top;
  ok(up.open && up.bottom <= lowTop + 1 && up.bottom >= lowTop - 8, `⋯ near the bottom of the screen: the menu opens above it (menu ends at ${up.bottom}, button starts at ${Math.round(lowTop)})`);
  await ev(() => { hideCtx(); WM.$('#sklList .skl-row').scrollIntoView({ block: 'center' }); }); await app.evaluate((_e, b) => global.__slopamp.wm.wins.get('dialog').setPosition(b.x, b.y), d0);
  // the keys, in both views; a delete asks, and built-ins are never deleted
  for (const view of ['preview', 'classic']) {
    await lib(640, view); w = await dw();
    p = await mid('ice', '.skl-n'); await w.mouse.click(p.x, p.y); await w.keyboard.press('Enter'); await sleep(500);
    ok((await cur()) === 'ice', `${view}: Enter puts the selected skin on`);
    await w.keyboard.press('Delete'); await w.keyboard.press('F2'); await sleep(200);
    ok(await ev(() => !WM.$('#confirmDlg').open && !WM.$('#sklRenIn')), `${view}: Del and F2 do nothing on a built-in`);
    p = await mid('user:one', '.skl-n'); await w.mouse.click(p.x, p.y); await w.keyboard.press('F2'); await sleep(250);
    ok(await ev(() => !!WM.$('#sklRenIn')), `${view}: F2 renames yours`);
    await w.keyboard.press('Escape'); await sleep(200);
    if (!(await ev(() => WM.$('#dlmDlg').open))) await lib(640, view);
    p = await mid('user:one', '.skl-n'); await w.mouse.click(p.x, p.y); await w.keyboard.press('Delete'); await sleep(300);
    ok(await ev(() => WM.$('#confirmDlg').open && /Delete "One"\?/.test(WM.$('#confirmTitle').textContent)), `${view}: Del asks before deleting yours`);
    await ev(() => WM.$('#confirmDlg').close('cancel')); await sleep(200);
    p = await mid('user:one', '.skl-n'); await w.mouse.click(p.x, p.y, { button: 'right' }); await sleep(250);
    const m = await ev(() => WM.$('#ctx').textContent);
    ok(/Rename….*Export….*Show in folder.*Apply.*Edit.*Delete…/.test(m), `${view}: right-click menu ${m}`);
    await ev(() => hideCtx());
  }
  await ev(() => { WM.$('#dlmDlg').close(); return WM.skins.apply('classic'); });
  ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
  await app.close();
  console.log(fails.length ? `\n${fails.length} FAILED` : '\nALL OK'); process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
