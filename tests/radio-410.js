// 4.1.0: internet radio. Offline: a fake Icecast / Shoutcast server in this test (MP3 at real time with ICY titles,
// Shoutcast v1 "ICY 200 OK", Ogg Opus, a WMA station only FFmpeg can play, a plain MP3 file behind a link, .pls /
// .m3u / HLS / web-page links, 404); the sound made with the app's own FFmpeg.
//   - a station link added: named from icy-name, plays through the EQ (the analyser hears it: same-origin relay),
//     LIVE: no seeking, the LIVE tag, the clock counts the time listened; the song titles in the marquee, the tray and
//     the system's now playing, and they follow the station
//   - Pause hangs up (the station sees the connection close), Play goes back to live; Stop hangs up too
//   - a drop: reconnects (no next song); the station gone for good: Reconnecting… then the error box (Retry / Skip)
//   - Shoutcast v1, Ogg Opus, WMA (through FFmpeg), a plain file (its end plays the next item)
//   - .pls and .m3u links become their stations; HLS and a web page are declined; a 404 is kept with a toast;
//     a .pls file from disk; stations survive a restart and Save to Playlists writes them (#EXTINF:-1)
//   - J finds a station by name and host, Q queues one, Next moves on; no Download / CLIP for stations
// Run (Linux, xvfb): SLOPAMP_ELECTRON=… xvfb-run -a node tests/radio-410.js
'use strict';
const path = require('path'), os = require('os'), fs = require('fs'), http = require('http'), net = require('net');
const { execFileSync } = require('child_process');
const { launch, docWin, sleep, APP, PROFILE } = require('./lib');
const fails = []; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails.push(m); };
const until = async (fn, ms = 6000) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await sleep(150); return v; };

(async () => {
  // ---------------------------------------------------------------- the sound (the app's own FFmpeg)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slopamp-410-radio-'));
  const FF = path.join(APP, 'vendor', 'ffmpeg', process.platform === 'win32' ? 'win' : 'linux', 'bin', 'ffmpeg');
  const make = (name, args) => { const f = path.join(tmp, name); execFileSync(FF, ['-hide_banner', '-v', 'error', '-y', ...args, f]); return fs.readFileSync(f); };
  const MP3 = make('tone.mp3', ['-f', 'lavfi', '-i', 'sine=f=440:d=20', '-ac', '2', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', '128k', '-write_xing', '0', '-id3v2_version', '0']);
  const OPUS = make('tone.ogg', ['-f', 'lavfi', '-i', 'sine=f=660:d=120', '-ac', '2', '-c:a', 'libopus', '-b:a', '96k']);
  const WMA = make('tone.wma', ['-f', 'lavfi', '-i', 'sine=f=550:d=120', '-ac', '2', '-c:a', 'wmav2', '-b:a', '128k']);
  const SHORT = make('short.mp3', ['-f', 'lavfi', '-i', 'sine=f=330:d=3', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '128k']);

  // ---------------------------------------------------------------- the fake stations
  const st = { title: 'Artist One - Song One', conns: {}, open: new Set(), down: false };
  const metaBlock = () => { const t = Buffer.from(`StreamTitle='${st.title}';StreamUrl='';`, 'utf8'); const n = Math.ceil(t.length / 16); const b = Buffer.alloc(1 + n * 16); b[0] = n; t.copy(b, 1); return b; };
  // real-time sound (16 KB/s for 128 kbps), a 64 KB burst first, a metadata block every metaint bytes
  function pump(out, data, bps, metaint, loop = true) {
    let pos = 0, sinceMeta = 0, stop = false;
    const send = (n) => {
      while (n > 0 && !stop) {
        if (pos >= data.length) { if (!loop) { stop = true; out.end(); return; } pos = 0; }
        let k = Math.min(n, data.length - pos); if (metaint) k = Math.min(k, metaint - sinceMeta);
        out.write(data.subarray(pos, pos + k)); pos += k; n -= k; sinceMeta += k;
        if (metaint && sinceMeta === metaint) { out.write(metaBlock()); sinceMeta = 0; }
      }
    };
    send(65536);
    const t = setInterval(() => send(Math.round(bps / 10)), 100);
    const end = () => { stop = true; clearInterval(t); };
    out.on('close', end); out.on('error', end);
  }
  const count = (k) => { st.conns[k] = (st.conns[k] || 0) + 1; };
  const srv = http.createServer((req, res) => {
    const u = req.url.split('?')[0], meta = req.headers['icy-metadata'] === '1';
    const live = (k, type, data, bps, name) => {
      if (st.down) { res.writeHead(503); return res.end(); }
      count(k); res.kind = k; st.open.add(res); res.on('close', () => st.open.delete(res));
      res.writeHead(200, { 'Content-Type': type, 'icy-name': name, 'icy-br': String(Math.round(bps / 125)), 'ice-audio-info': 'ice-samplerate=44100;ice-channels=2', ...(meta && type === 'audio/mpeg' ? { 'icy-metaint': '8192' } : {}) });
      pump(res, data, bps, meta && type === 'audio/mpeg' ? 8192 : 0);
    };
    if (u === '/live.mp3') return live('mp3', 'audio/mpeg', MP3, 16000, 'Test FM');
    if (u === '/opus') return live('opus', 'audio/ogg', OPUS, 12000, 'Opus Radio');
    if (u === '/wma') return live('wma', 'audio/x-ms-wma', WMA, 16000, 'WMA Radio');
    if (u === '/file.mp3') { res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': SHORT.length }); return res.end(SHORT); }
    const port = srv.address().port, base = `http://127.0.0.1:${port}`;
    if (u === '/stations.pls') { res.writeHead(200, { 'Content-Type': 'audio/x-scpls' }); return res.end(`[playlist]\nNumberOfEntries=2\nFile1=${base}/live.mp3\nTitle1=Test FM (pls)\nLength1=-1\nFile2=/opus\nTitle2=Opus Radio (pls)\nLength2=-1\nVersion=2\n`); }
    if (u === '/station.m3u') { res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' }); return res.end(`#EXTM3U\n#EXTINF:-1,Test FM (m3u)\n${base}/live.mp3\n`); }
    if (u === '/hls.m3u8') { res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); return res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg1.ts\n'); }
    if (u === '/page') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html><body>hello</body></html>'); }
    res.writeHead(404); res.end();
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const B = `http://127.0.0.1:${srv.address().port}`;
  // Shoutcast v1: "ICY 200 OK" on a raw socket
  const v1 = net.createServer((s) => {
    s.once('data', (d) => {
      const want = (/^GET (\S+)/.exec(String(d)) || [])[1] || '/';
      s.on('error', () => {});
      if (want === '/slowhead') {      // a head that comes slowly (and never ends): the body is already flowing
        count('slow'); s.kind = 'slow'; st.open.add(s); s.on('close', () => st.open.delete(s));
        s.write('ICY 200 OK\r\nicy-name:Slow'); const t = setInterval(() => s.write('\r\nx-pad:' + 'y'.repeat(2000)), 100); s.on('close', () => clearInterval(t)); return;
      }
      if (want === '/drophead') { count('drop'); s.write('ICY 200 OK\r\nicy-name:Dro'); for (let i = 0; i < 4; i++) s.write('\r\nx-pad:' + 'y'.repeat(2000)); setTimeout(() => s.destroy(), 300); return; }
      if (want === '/neg') {           // icy-metaint below zero: ignored, the sound passes as it is
        count('neg'); st.open.add(s); s.on('close', () => st.open.delete(s));
        s.write('ICY 200 OK\r\nicy-name:Negative FM\r\ncontent-type:audio/mpeg\r\nicy-metaint:-8192\r\n\r\n'); pump(s, MP3, 16000, 0); return;
      }
      const meta = /icy-metadata:\s*1/i.test(String(d)); count('v1'); st.open.add(s); s.on('close', () => st.open.delete(s)); s.on('error', () => {});
      s.write(`ICY 200 OK\r\nicy-name:Old School FM\r\nicy-br:128\r\ncontent-type:audio/mpeg\r\n${meta ? 'icy-metaint:8192\r\n' : ''}\r\n`);
      pump(s, MP3, 16000, meta ? 8192 : 0);
    });
  });
  await new Promise(r => v1.listen(0, '127.0.0.1', r));
  const V1 = `http://127.0.0.1:${v1.address().port}/`;

  // ---------------------------------------------------------------- the app
  const H = path.join(os.tmpdir(), 'slopamp-test-410-radio');
  let { app, win, errs } = await launch(H);
  let ev = (fn, arg) => win.evaluate(fn, arg);
  const allErrs = [];
  const recUncaught = () => app.evaluate(() => { global.__unc = []; process.on('uncaughtException', (e) => global.__unc.push(String(e && (e.stack || e)).slice(0, 300))); });
  await recUncaught();
  await sleep(1000);
  const toastText = async () => { for (const w of app.windows()) { const t = await w.evaluate(() => { const e = document.getElementById('toast'); return e && !e.classList.contains('hidden') ? e.textContent : ''; }).catch(() => ''); if (t) return t; } return ''; };
  const S0 = () => ev(() => ({ status, engine, radio: !!L.radio, cur: curItem() && curItem().title, type: curItem() && curItem().type, song: L.radio && L.radio.song, marquee: $('#marqueeText').textContent, src: $('#indSrc').textContent, kbps: $('#kbps').textContent, pos: $('#pos').disabled, vdur: $('#vDur').textContent, t: currentTime() }));
  const heard = () => ev(() => { if (!analyser) return 0; const a = new Uint8Array(analyser.frequencyBinCount); analyser.getByteFrequencyData(a); return Math.max(...a); });

  // 1. a station link
  await ev((u) => addUrls([u]), `${B}/live.mp3`);
  let s = await until(async () => { const x = await S0(); return x.status === 'playing' && x.song ? x : null; }, 12000) || await S0();
  ok(s.type === 'radio' && s.cur === 'Test FM' && s.engine === 'local' && s.radio && s.status === 'playing', `a station link: added as a station named from its icy-name, and playing (${JSON.stringify(s).slice(0, 200)})`);
  await sleep(800);
  const lvl = await heard();
  ok(lvl > 50, `its sound goes through the EQ and the visualizer (the analyser hears it: ${lvl})`);
  ok(s.pos && s.vdur === 'LIVE' && s.src === 'LIVE' && s.kbps === '128', `live: the seek bars off, LIVE on the video window and the LCD, 128 kbps from icy-br (${JSON.stringify({ pos: s.pos, vdur: s.vdur, src: s.src, kbps: s.kbps })})`);
  ok(s.song === 'Artist One - Song One' && /Test FM — Artist One - Song One/.test(s.marquee), `the song title (StreamTitle) in the marquee (${s.marquee})`);
  const row = await (await docWin(app, 'win-playlist')).evaluate(() => { const li = document.querySelector('#list li.cur'); return li && { tag: [...li.querySelectorAll('.tag')].map(t => t.textContent).join(','), d: li.querySelector('.d').textContent }; });
  ok(row && row.tag === 'LIVE' && row.d === '', `the row: a LIVE tag, no length (${JSON.stringify(row)})`);
  const t1 = await ev(() => currentTime());
  await ev(() => seekBy(30)); await sleep(300);
  const t2 = await ev(() => currentTime());
  ok(t2 < t1 + 2, `→ doesn't seek a live station (${t1.toFixed(1)} → ${t2.toFixed(1)})`);
  st.title = 'Artist Two - Song Two';
  s = await until(async () => { const x = await S0(); return x.song === 'Artist Two - Song Two' ? x : null; }, 8000) || await S0();
  const ms = await ev(() => navigator.mediaSession.metadata && { title: navigator.mediaSession.metadata.title, artist: navigator.mediaSession.metadata.artist, album: navigator.mediaSession.metadata.album });
  const tray = await app.evaluate(() => global.__slopamp.sys.title);
  ok(/Artist Two - Song Two/.test(s.marquee) && ms && ms.title === 'Song Two' && ms.artist === 'Artist Two' && ms.album === 'Test FM' && /Test FM — Artist Two - Song Two/.test(tray),
    `a new song: the marquee, the system's now playing (${JSON.stringify(ms)}) and the tray (${tray}) follow`);

  // 2. Pause hangs up, Play goes back to live
  const listened = await ev(() => currentTime());
  await ev(() => pause());
  await until(async () => st.open.size === 0, 4000);
  s = await S0();
  ok(s.status === 'paused' && st.open.size === 0, `Pause hangs up (the station sees no listener: ${st.open.size})`);
  const c0 = st.conns.mp3;
  await ev(() => pause());
  s = await until(async () => { const x = await S0(); return x.status === 'playing' ? x : null; }, 8000) || await S0();
  ok(s.status === 'playing' && st.conns.mp3 === c0 + 1 && s.t >= listened - 0.5, `Pause again (or Play): back to live, a new connection; the clock goes on from ${listened.toFixed(1)} s (${s.t.toFixed(1)})`);
  await ev(() => stop()); await until(async () => st.open.size === 0, 4000);
  ok((await S0()).status === 'stopped' && st.open.size === 0, 'Stop hangs up too');
  await ev(() => play());
  ok(!!(await until(async () => (await S0()).status === 'playing', 8000)), 'Play after Stop: playing again');

  // 3. a drop: reconnect, not the next song
  const cur0 = await ev(() => S.current);
  await ev((u) => addUrls([u]), `${B}/file.mp3`); await sleep(1500);      // a next item, which a drop mustn't play
  const c1 = st.conns.mp3;
  for (const o of st.open) o.destroy();
  s = await until(async () => { const x = await S0(); return st.conns.mp3 > c1 && x.status === 'playing' ? x : null; }, 15000) || await S0();
  ok(s.status === 'playing' && st.conns.mp3 > c1 && (await ev(() => S.current)) === cur0 && s.cur === 'Test FM', `a drop: reconnected to the station (not the next item) (connections ${c1} → ${st.conns.mp3})`);
  // gone for good: Reconnecting… then the error box
  await ev(() => { RADIO_TRIES.splice(0, RADIO_TRIES.length, 0.3, 0.3, 0.3, 0.3, 0.3); });
  st.down = true; for (const o of st.open) o.destroy();
  const reconnecting = await until(async () => /Reconnecting to Test FM/.test(await toastText()), 5000);
  const box = await until(() => ev(() => $('#overlay').classList.contains('show') && [$('#ovTitle').textContent, ...[...$('#ovBtns').querySelectorAll('button')].map(b => b.textContent)].join(' / ')), 15000);
  s = await S0();
  ok(reconnecting && box && /Couldn’t play this station/.test(box) && /Retry/.test(box) && /Skip/.test(box) && s.status === 'stopped' && (await ev(() => S.current)) === cur0,
    `the station gone: "Reconnecting…", then the error box with Retry and Skip (${String(box).slice(0, 90)})`);
  st.down = false;
  await ev(() => { [...$('#ovBtns').querySelectorAll('button')].find(b => /Retry/.test(b.textContent)).click(); });
  ok(!!(await until(async () => (await S0()).status === 'playing', 10000)), 'Retry: playing again');

  // 4. other kinds of station
  const playUrl = async (u) => { await ev((x) => { const it = addUrls([x])[0]; return radioCheck(it).then(() => { const t = tabOf(it); if (t) playIndex(t.items.indexOf(it)); }); }, u); };
  await playUrl(V1);
  s = await until(async () => { const x = await S0(); return x.status === 'playing' && x.song ? x : null; }, 12000) || await S0();
  ok(s.cur === 'Old School FM' && s.song === 'Artist Two - Song Two' && (await heard()) > 50, `Shoutcast v1 ("ICY 200 OK"): named, titles, heard (${JSON.stringify({ cur: s.cur, song: s.song })})`);
  await playUrl(`${B}/opus`);
  s = await until(async () => { const x = await S0(); return x.status === 'playing' && x.cur === 'Opus Radio' ? x : null; }, 12000) || await S0();
  await sleep(800);
  ok(s.cur === 'Opus Radio' && s.status === 'playing' && (await heard()) > 50, 'an Ogg Opus station plays');
  await playUrl(`${B}/wma`);
  s = await until(async () => { const x = await S0(); return x.status === 'playing' && x.cur === 'WMA Radio' ? x : null; }, 20000) || await S0();
  await sleep(1000);
  const wtc = await ev(() => !!(L.radio && L.radio.tc)), wl = await heard();
  const wOpen = [...st.open].filter(o => o.kind === 'wma').length;
  ok(wOpen === 1, `the first answer (before FFmpeg) is closed: 1 connection open at the WMA station (${wOpen}, ${st.conns.wma} made)`);
  ok(s.status === 'playing' && wtc && wl > 50, `a station Chromium can't decode (WMA): played through FFmpeg (${JSON.stringify({ st: s.status, cur: s.cur, tc: wtc, heard: wl })})`);
  // a plain file behind a link: its end plays the next item
  const fileIdx = await ev(() => S.items.findIndex(i => /file\.mp3$/.test(i.url)));
  await ev((i) => { S.items.splice(i + 1, 0, radioItem(location.origin.replace(/:\d+$/, ':1') + '/none', 'After the file')); renderList(); playIndex(i); }, fileIdx);
  const moved = await until(() => ev((i) => S.current === i + 1, fileIdx), 15000);
  ok(moved, 'a plain MP3 file behind a link: at its end the next item plays (no reconnecting)');
  await ev(() => stop());

  // 5. playlists of stations, and links that aren't stations
  const n0 = await ev(() => S.items.length);
  await ev((u) => { const it = addUrls([u])[0]; return radioCheck(it); }, `${B}/stations.pls`); await sleep(500);
  let names = await ev(() => S.items.map(i => `${i.type}:${i.title}`));
  ok(names.length === n0 + 2 && names.includes('radio:Test FM (pls)') && names.includes('radio:Opus Radio (pls)'), `a .pls link becomes its 2 stations, named (${names.slice(-2).join(', ')})`);
  await ev((u) => { const it = addUrls([u])[0]; return radioCheck(it); }, `${B}/station.m3u`); await sleep(400);
  names = await ev(() => S.items.map(i => `${i.type}:${i.title}`));
  ok(names.length === n0 + 3 && names[names.length - 1] === 'radio:Test FM (m3u)', 'an .m3u link becomes its station');
  await ev((u) => { const it = addUrls([u])[0]; return radioCheck(it); }, `${B}/hls.m3u8`);
  const hls = await toastText();
  ok((await ev(() => S.items.length)) === n0 + 3 && /HLS/.test(hls), `an HLS stream is declined, with a toast ("${hls}")`);
  await ev((u) => { const it = addUrls([u])[0]; return radioCheck(it); }, `${B}/page`);
  const pg = await toastText();
  ok((await ev(() => S.items.length)) === n0 + 3 && /isn’t a radio station/.test(pg), `a web page is declined (“${pg}”)`);
  await ev((u) => { const it = addUrls([u])[0]; return radioCheck(it); }, `${B}/gone`);
  const gone = await toastText();
  ok((await ev(() => S.items.length)) === n0 + 4 && /answered 404/.test(gone), `a station that answers 404 is kept, with a toast (“${gone}”)`);
  const plsFile = path.join(tmp, 'My stations.pls');
  fs.writeFileSync(plsFile, `[playlist]\nFile1=${B}/live.mp3\nTitle1=From a file\nLength1=-1\nNumberOfEntries=1\n`);
  await ev((p) => addPaths([p]), plsFile); await sleep(800);
  names = await ev(() => S.items.map(i => `${i.type}:${i.title}`));
  ok(names[names.length - 1] === 'radio:From a file', 'a .pls file from disk: its station');

  // 6. J, Q, Next, the menus
  await ev(() => { const i = S.items.findIndex(x => x.title === 'Test FM'); playIndex(i); });
  await until(async () => (await S0()).status === 'playing', 8000);
  const pl = await docWin(app, 'win-playlist');
  await pl.keyboard.press('j'); await sleep(500);
  const pw = await docWin(app, 'host-popup');
  const jType = async (w) => { await pw.evaluate(() => { const q = document.querySelector('#popMenu .pm-search'); q.value = ''; q.dispatchEvent(new Event('input')); }); await pw.keyboard.type(w); await sleep(300); return ev(() => WM.jump.hits().map(i => S.items[i].title)); };
  const jh = await jType('old school'), jh2 = await jType('127.0.0.1');
  await pw.keyboard.press('Escape');
  ok(jh.includes('Old School FM') && jh2.length >= 3, `J finds a station by its name ("old school": ${JSON.stringify(jh)}) and by its host (127.0.0.1: ${jh2.length})`);
  const target = await ev(() => { const it = S.items.find(x => x.title === 'Opus Radio'); queueToggle([it]); return QUEUE.length; });
  await ev(() => next(false));
  s = await until(async () => { const x = await S0(); return x.cur === 'Opus Radio' && x.status === 'playing' ? x : null; }, 10000) || await S0();
  ok(target === 1 && s.cur === 'Opus Radio', `Q queues a station, Next plays it (${s.cur})`);
  const menu = await ev(() => { const i = S.items.findIndex(x => x.title === 'Opus Radio'); const li = $('#list').children[i]; const b = li.getBoundingClientRect(); li.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 4 })); return true; });
  await sleep(400);
  let rows = null;
  for (const w of app.windows()) { rows = await w.evaluate(() => { const c = document.getElementById('ctx'); return c && !c.classList.contains('hidden') ? [...c.children].map(d => d.textContent) : null; }).catch(() => null); if (rows) break; }
  ok(menu && rows && rows.some(r => /Copy station link/.test(r)) && !rows.some(r => /Download|CLIP|Clip|Show in folder/.test(r)), `a station's right-click menu: Copy station link, no Download / CLIP (${JSON.stringify(rows)})`);
  ok(await ev(() => $('#bDl').disabled), 'the Download button is off for a station');
  await ev(() => stop());

  // 6b. the relay's edge cases (review of 6cc29ed): the listener leaving while a slow head is read, the station dropping
  // in the middle of its head; neither may throw in the main process, and both connections close
  const relayOf = (u) => ev((x) => P.radioOpen(x), u);
  const get = (u, leaveMs) => new Promise((r) => { const q = http.get(u, (res) => { res.on('data', () => {}); res.on('end', () => r('ended ' + res.statusCode)); res.on('error', () => r('cut ' + res.statusCode)); res.on('close', () => r('closed ' + res.statusCode)); }); q.on('error', (e) => r('error ' + e.code)); if (leaveMs) setTimeout(() => { q.destroy(); r('left'); }, leaveMs); setTimeout(() => r('TIMEOUT'), 8000); });
  const slow = await relayOf(V1 + 'slowhead');
  const g1 = await get(slow.url, 800);
  const closed1 = await until(async () => !!st.conns.slow && ![...st.open].some(o => o.kind === 'slow'), 4000);
  const drop = await relayOf(V1 + 'drophead');
  const g2 = await get(drop.url);
  await sleep(500);
  const unc = await Promise.race([app.evaluate(() => global.__unc), sleep(3000).then(() => 'MAIN NOT ANSWERING')]);
  ok(g1 === 'left' && closed1 && /^(ended|closed|cut|error)/.test(g2) && Array.isArray(unc) && unc.length === 0,
    `a slow head, the listener leaving: the station's connection closes; a head cut off: the relay ends (${g2}); no error in the main process (${JSON.stringify(unc).slice(0, 200)})`);
  await playUrl(V1 + 'neg');
  s = await until(async () => { const x = await S0(); return x.status === 'playing' && x.cur === 'Negative FM' ? x : null; }, 12000) || await S0();
  await sleep(800);
  ok(s.cur === 'Negative FM' && s.status === 'playing' && (await heard()) > 50, 'icy-metaint below zero is ignored: the sound plays');
  st.title = 'Rock\';n\'Roll \u202Ereversed\u202C \u0007Band';
  await playUrl(`${B}/live.mp3`);
  s = await until(async () => { const x = await S0(); return x.status === 'playing' && x.song ? x : null; }, 12000) || await S0();
  const tray2 = await app.evaluate(() => global.__slopamp.sys.title);
  ok(s.song === "Rock';n'Roll reversed Band" && tray2.endsWith("Rock';n'Roll reversed Band"), `a title with '; in it stays whole, control and bidi characters taken out (${JSON.stringify(s.song)}, tray ${JSON.stringify(tray2)})`);
  st.title = 'Artist Two - Song Two';
  await ev(() => stop());

  // 6c. Rename a station (review of 6cc29ed: it did nothing): its name, the note, ↺ the station's own name
  const ren = await ev(async () => {
    const it = S.items.find(x => x.title === 'Test FM' && /live\.mp3$/.test(x.url));
    let box = null; const o = renameBox; renameBox = (x) => { box = x; return Promise.resolve({ name: 'My Morning FM', file: false }); };
    try { await renameItem(it); } finally { renameBox = o; }
    let box2 = null; renameBox = (x) => { box2 = x; return Promise.resolve(null); };
    try { await renameItem(it); } finally { renameBox = o; }
    return { title: it.title, name: S.names['r:' + it.url], note: box && box.note, reset: box2 && box2.reset && box2.reset.label, resume: Object.keys(S.resume).filter(k => k.startsWith('r:')).length, url: it.url };
  });
  ok(ren.title === 'My Morning FM' && ren.name && ren.name.t === 'My Morning FM' && ren.name.o === 'Test FM' && /A radio station/.test(ren.note || '') && /the station’s name \(Test FM\)/.test(ren.reset || '') && ren.resume === 0,
    `Rename on a station: renamed (every row with its address), "A radio station" in the box, ↺ goes back to the station's name, still no resume point (${JSON.stringify(ren).slice(0, 220)})`);

  // 7. saved: a restart, Save to Playlists
  await ev(() => saveNow()); await sleep(800);
  allErrs.push(...errs); await app.close();
  ({ app, win, errs } = await launch(H, { keep: true })); ev = (fn, arg) => win.evaluate(fn, arg); await recUncaught(); await sleep(1500);
  const after = await ev(() => S.items.filter(i => i.type === 'radio').map(i => i.title));
  ok(after.includes('My Morning FM') && !after.includes('Test FM') && after.includes('Old School FM') && after.includes('Negative FM'), `stations survive a restart (${after.length}: ${after.join(', ')})`);
  const m3u = path.join(tmp, 'saved.m3u8');
  await app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, m3u);
  const sv = await ev(() => P.savePlaylist(S.items.filter(i => i.type === 'radio').slice(0, 2), 'Stations'));
  const txt = fs.existsSync(m3u) ? fs.readFileSync(m3u, 'utf8') : '';
  ok(sv && sv.saved && /#EXTINF:-1,My Morning FM\r?\nhttp:\/\/127\.0\.0\.1:\d+\/live\.mp3/.test(txt), `Save playlist writes stations as #EXTINF:-1 lines (${JSON.stringify(txt.slice(0, 120))})`);
  const n1 = await ev(() => S.items.length);
  await ev((p) => addPaths([p]), m3u); await sleep(1000);
  const back = await ev((n) => S.items.slice(n).map(i => `${i.type}:${i.title}`), n1);
  ok(back.length === 2 && back.every(x => x.startsWith('radio:')), `and opening it again gives the stations back (${back.join(', ')})`);
  const unc2 = await app.evaluate(() => global.__unc);
  ok(unc2.length === 0, `no uncaught errors in the main process after the restart (${JSON.stringify(unc2).slice(0, 200)})`);
  allErrs.push(...errs);
  ok(allErrs.length === 0, `no page errors (${allErrs.slice(0, 3).join(' | ')})`);
  await app.close();
  srv.close(); v1.close(); fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fails.length ? `\n${fails.length} FAILED` : '\nALL OK');
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
