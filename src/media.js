'use strict';
// Local media server: serves the UI, local files (with HTTP Range) and
// on-the-fly FFmpeg remux/transcode streams for formats Chromium can't play.
// Bound to 127.0.0.1 only; every media URL needs an unguessable per-file key.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const AUDIO_EXT = ['mp3', 'flac', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'wma', 'ape', 'alac', 'aiff', 'aif', 'mka', 'ac3', 'dts', 'amr', 'mpc', 'wv', 'tta', 'mid', 'mod', 'xm', 'it', 's3m'];
const VIDEO_EXT = ['mp4', 'm4v', 'mkv', 'avi', 'mov', 'wmv', 'webm', 'flv', 'mpg', 'mpeg', 'ts', 'm2ts', 'mts', 'vob', '3gp', '3g2', 'ogv', 'divx', 'xvid', 'asf', 'rm', 'rmvb', 'f4v', 'mxf', 'dv'];
const MEDIA_EXT = new Set([...AUDIO_EXT, ...VIDEO_EXT]);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.m4a': 'audio/mp4', '.mov': 'video/mp4', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg',
  '.opus': 'audio/ogg', '.ogv': 'video/ogg', '.aac': 'audio/aac'
};

// ---------- 4.1.0: internet radio helpers ----------
const { Transform } = require('stream');
// "ICY 200 OK" + header lines + blank line, read from the start of the body (up to 16 KB); null if it isn't one
function readIcyHead(body) {
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0), done = false;
    const finish = (v) => { if (done) return; done = true; body.off('data', onData); body.off('end', onEnd); body.off('error', onEnd); body.off('close', onEnd); body.pause(); resolve(v); };
    const onEnd = () => finish(null);          // ended, failed or closed before a whole head: not one (serveRadio checks)
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length >= 4 && buf.subarray(0, 4).toString('latin1') !== 'ICY ' && !/^HTTP\//.test(buf.subarray(0, 5).toString('latin1'))) { body.unshift(buf); return finish(null); }
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) { if (buf.length > 16384) { body.unshift(buf); finish(null); } return; }
      const head = new Map();
      for (const line of buf.subarray(0, end).toString('latin1').split('\r\n').slice(1)) {
        const i = line.indexOf(':'); if (i > 0) head.set(line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim());
      }
      finish({ head, rest: buf.subarray(end + 4) });
    };
    body.on('data', onData); body.on('end', onEnd); body.on('error', onEnd); body.on('close', onEnd);
  });
}
// the stream's own type, or one Chromium knows for it (aacp is HE-AAC in ADTS; Ogg Vorbis / Opus)
// what Chromium plays itself (the rest goes through FFmpeg: /rt/)
const RADIO_NATIVE = /^(audio\/(mpeg|aac|ogg|opus|flac|x-flac|wav|x-wav|wave|mp4|x-m4a|webm)|video\/(mp4|webm|ogg|mp2t))$/;
function radioMime(ct, url) {
  const t = String(ct || '').split(';')[0].trim().toLowerCase();
  if (/^audio\/(mpeg|mp3|x-mpeg|mpeg3|x-mp3)$/.test(t)) return 'audio/mpeg';
  if (/^audio\/(aac|aacp|x-aac|x-aacp)$/.test(t)) return 'audio/aac';
  if (/^(audio\/(ogg|opus|vorbis|x-ogg)|application\/ogg)$/.test(t)) return 'audio/ogg';
  if (/^(audio|video)\//.test(t)) return t;
  const ext = (/\.([a-z0-9]{2,4})(?:[?#]|$)/i.exec(String(url || '')) || [])[1];
  return MIME['.' + String(ext || '').toLowerCase()] || 'audio/mpeg';
}
// cuts the metadata blocks out of an ICY stream: metaint bytes of sound, one length byte (x16), the block, and so on;
// StreamTitle='…' goes to onSong (UTF-8, or Latin-1 when it isn't valid UTF-8)
// text from a station for the screen and the tray: no control characters, no bidi overrides / isolates / marks
const cleanIcy = (s) => String(s || '').replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
class IcyStrip extends Transform {
  constructor(metaint, onSong) { super(); this.metaint = metaint; this.left = metaint; this.need = -1; this.meta = []; this.got = 0; this.onSong = onSong; this.last = null; }
  _transform(chunk, _enc, cb) {
    let i = 0;
    while (i < chunk.length) {
      if (this.left > 0) {
        const n = Math.min(this.left, chunk.length - i);
        this.push(chunk.subarray(i, i + n)); i += n; this.left -= n;
      } else if (this.need < 0) {
        this.need = chunk[i++] * 16; this.meta = []; this.got = 0;
        if (!this.need) { this.need = -1; this.left = this.metaint; }
      } else {
        const n = Math.min(this.need - this.got, chunk.length - i);
        this.meta.push(chunk.subarray(i, i + n)); this.got += n; i += n;
        if (this.got >= this.need) { this.song(Buffer.concat(this.meta)); this.need = -1; this.left = this.metaint; }
      }
    }
    cb();
  }
  song(b) {
    const raw = b.subarray(0, b.indexOf(0) >= 0 ? b.indexOf(0) : b.length);
    let s; try { s = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch (_) { s = raw.toString('latin1'); }
    // up to the '; that ends the field (another field or the end follows), so a title with '; in it stays whole
    const m = /StreamTitle='([\s\S]*?)';(?=\s*(?:[A-Za-z]\w*=|$))/.exec(s) || /StreamTitle='([\s\S]*?)';/.exec(s);
    if (!m) return;
    const t = cleanIcy(m[1]).slice(0, 300);
    if (t !== this.last) { this.last = t; this.onSong(t); }
  }
}

class MediaServer {
  constructor({ uiDir, ffmpegDir, log }) {
    this.uiDir = uiDir;
    this.ffmpeg = path.join(ffmpegDir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    this.ffprobe = path.join(ffmpegDir, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
    this.log = log || (() => {});
    this.keys = new Map();      // key -> absolute path
    this.byPath = new Map();    // path -> key
    this.probes = new Map();    // path -> probe result
    this.procs = new Set();
    this.encoder = null;        // chosen video encoder
    this.port = 0;
    this.remote = new Map();    // 2.8: key -> { url, headers } (an X post's video, passed through by /x/<key>)
    this.fetch = null;          // set by main.js: Electron's net.fetch (Chromium's network stack and proxy settings)
    this.radio = new Map();     // 4.1.0: key -> { url } (an internet radio station, relayed by /r/<key>)
    this.onRadio = null;        // set by main.js: (key, { name, br, sr, ch, genre } | { song }) -> the player
  }

  start() {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.handle(req, res).catch(err => {
        this.log('server error', err);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }));
      this.server.on('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.port = this.server.address().port;
        resolve(this.port);
      });
    });
  }

  get base() { return `http://127.0.0.1:${this.port}`; }

  // Keep a helper process in this.procs until it exits, so stop() can end it.
  track(proc) {
    this.procs.add(proc);
    proc.on('close', () => this.procs.delete(proc));
    return proc;
  }

  stop() {
    for (const p of this.procs) { try { p.kill('SIGKILL'); } catch (_) {} }
    this.procs.clear();
    if (this.server) this.server.close();
  }

  hasFfmpeg() { return fs.existsSync(this.ffmpeg); }

  keyFor(file) {
    let k = this.byPath.get(file);
    if (!k) {
      k = crypto.randomBytes(16).toString('hex');
      this.keys.set(k, file);
      this.byPath.set(file, k);
    }
    return k;
  }

  // ---------- 2.8: X videos, passed through (xstream.js) ----------
  registerRemote(url, headers) {
    const k = crypto.randomBytes(16).toString('hex');
    this.remote.set(k, { url, headers: headers || {} });
    return k;
  }
  unregisterRemote(k) { this.remote.delete(k); }
  // The player asks 127.0.0.1 for the video; this asks X with the same Range and hands the answer back
  // (status, length, range), so seeking works and X's own refusals (403 / 404 once a link expires) reach the player.
  async serveRemote(req, res, k) {
    const r = this.remote.get(k);
    const fetcher = this.fetch || (typeof fetch === 'function' ? fetch : null);
    if (!r || !fetcher) { res.writeHead(404); return res.end(); }
    const ac = new AbortController();
    res.on('close', () => ac.abort());
    const headers = { ...r.headers };
    if (req.headers.range) headers.Range = String(req.headers.range);
    let up;
    try { up = await fetcher(r.url, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers, signal: ac.signal, redirect: 'follow', cache: 'no-store' }); } catch (e) {
      if (!ac.signal.aborted) this.log('X video: no answer', e && e.message);
      if (!res.headersSent) res.writeHead(502);
      return res.end();
    }
    const out = { 'Cache-Control': 'no-store' };
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) { const v = up.headers.get(h); if (v) out[h] = v; }
    if (up.headers.get('content-encoding')) delete out['content-length'];
    if (up.status === 206 && !out['accept-ranges']) out['accept-ranges'] = 'bytes';
    if (up.status >= 400) {
      this.log('X video: X answered', up.status);
      try { await up.body?.cancel(); } catch (_) {}
      res.writeHead(up.status, { 'Cache-Control': 'no-store' }); return res.end();
    }
    res.writeHead(up.status, out);
    if (req.method === 'HEAD' || !up.body) return res.end();
    const { Readable } = require('stream');
    const body = Readable.fromWeb(up.body);
    body.on('error', () => res.destroy());
    body.pipe(res);
  }

  // ---------- 4.1.0: internet radio ----------
  // The player can't take a station's URL itself (the page only plays media from this server, and a stream from
  // another site would come out of the EQ / visualizer silent), so /r/<key> relays it: asked with Icy-MetaData: 1,
  // the station's name / bitrate come from its icy-* headers, and its song titles (StreamTitle, every icy-metaint
  // bytes) are cut out of the sound and sent to the player (onRadio). Shoutcast v1 answers "ICY 200 OK", which
  // Chromium reads as HTTP/0.9 (no headers, the header lines at the start of the body): parsed here.
  registerRadio(url) {
    const k = crypto.randomBytes(16).toString('hex');
    this.radio.set(k, { url });
    if (this.radio.size > 64) this.radio.delete(this.radio.keys().next().value);
    return k;
  }
  async serveRadio(req, res, k, raw) {
    const r = this.radio.get(k);
    const fetcher = this.fetch || (typeof fetch === 'function' ? fetch : null);
    if (!r || !fetcher) { res.writeHead(404); return res.end(); }
    const ac = new AbortController();
    // Hanging up (the listener left, a redirect, HEAD) is ac.abort(), which closes the station's connection. Two Electron
    // traps, both found with tests/radio-410.js: aborting while net.fetch's body is wrapped (Readable.fromWeb) but was
    // never read can hang the main process, so a body we won't stream is cancelled before it's wrapped (up.body.cancel());
    // and once it is wrapped, abort() makes the stream emit an AbortError, so it gets an 'error' listener at once.
    // (body.destroy() and up.body.cancel() alone don't close the connection.)
    let body = null, done = false;
    const hangUp = () => { if (done) return; done = true; ac.abort(); };
    res.on('close', hangUp);
    let up;
    try { up = await fetcher(r.url, { headers: { 'Icy-MetaData': '1' }, signal: ac.signal, redirect: 'follow', cache: 'no-store' }); } catch (e) {
      if (!ac.signal.aborted) this.log('radio: no answer', e && e.message);
      if (!res.headersSent) res.writeHead(502);
      return res.end();
    }
    const dropBody = async () => { done = true; try { await up.body?.cancel(); } catch (_) {} ac.abort(); };   // cancel, then close the connection
    if (up.status >= 400) {
      this.log('radio: the station answered', up.status);
      await dropBody();
      res.writeHead(up.status, { 'Cache-Control': 'no-store' }); return res.end();
    }
    if (!up.body) { res.writeHead(502); return res.end(); }
    if (done) { await dropBody(); return; }       // the listener left while it connected
    let head = new Map([...up.headers].map(([a, b]) => [a.toLowerCase(), b]));
    let first = null;
    const wrap = () => {
      const { Readable } = require('stream');
      body = Readable.fromWeb(up.body);
      body.on('error', () => res.destroy());     // the station dropping, a hang-up: the relay ends
    };
    if (!head.get('content-type')) {          // maybe "ICY 200 OK" (HTTP/0.9 to Chromium): the headers are in the body
      wrap();
      const got = await readIcyHead(body);      // settles on the head, on not-a-head, and on an error / end / close
      if (got) { head = got.head; first = got.rest; }
      if (done) return;                         // the listener left while the head was read
    }
    const metaint = Math.max(0, parseInt(head.get('icy-metaint') || '', 10) || 0);     // only a positive one is real
    const info = { name: cleanIcy(head.get('icy-name')).slice(0, 200), genre: cleanIcy(head.get('icy-genre')).slice(0, 100), br: parseInt(head.get('icy-br') || '', 10) || 0 };
    const ai = Object.fromEntries(String(head.get('ice-audio-info') || '').split(';').map(x => x.split('=')).filter(x => x.length === 2).map(([a, b]) => [a.trim().toLowerCase(), b.trim()]));
    info.br = info.br || parseInt(ai['ice-bitrate'] || ai.bitrate || '', 10) || 0;
    info.sr = parseInt(ai['ice-samplerate'] || ai.samplerate || '', 10) || 0;
    info.ch = parseInt(ai['ice-channels'] || ai.channels || '', 10) || 0;
    const type = radioMime(head.get('content-type'), r.url);
    if (this.onRadio && !raw) this.onRadio(k, info);
    const redirect = !raw && !RADIO_NATIVE.test(type);   // WMA, AMR…: Chromium may even "play" them, silently: FFmpeg
    if (redirect || req.method === 'HEAD') {
      if (body) { body.resume(); hangUp(); } else await dropBody();     // a body that was read may be aborted
      if (redirect) res.writeHead(307, { Location: `/rt/${k}`, 'Cache-Control': 'no-store' });
      else res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (!body) wrap();
    const out = { 'Content-Type': type, 'Cache-Control': 'no-store' };
    if (!metaint && head.get('content-length')) out['Content-Length'] = head.get('content-length');   // a plain file behind a link
    res.writeHead(200, out);
    const strip = metaint ? new IcyStrip(metaint, (song) => { if (this.onRadio) this.onRadio(k, { song }); }) : null;   // titles: from FFmpeg's read too
    const sink = strip ? strip : res;
    if (strip) { strip.pipe(res); strip.on('error', () => res.destroy()); }
    if (first && first.length) sink.write(first);
    body.pipe(sink);
  }
  // a station Chromium can't decode (an unusual codec): FFmpeg reads our own /r/ relay (so it needs no TLS of its own)
  // and makes AAC in fragmented MP4, as /s/ does for files
  serveRadioTranscoded(req, res, k) {
    if (!this.radio.has(k)) { res.writeHead(404); return res.end(); }
    if (this.onRadio) this.onRadio(k, { tc: true });
    const args = ['-hide_banner', '-v', 'error', '-nostdin', '-i', `${this.base}/r/${k}?raw=1`, '-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '192k', '-ac', '2',
      '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '500000', 'pipe:1'];
    const p = this.track(spawn(this.ffmpeg, args, { windowsHide: true }));
    res.writeHead(200, { 'Content-Type': 'audio/mp4', 'Cache-Control': 'no-store' });
    p.stdout.pipe(res);
    p.on('error', () => res.destroy());
    res.on('close', () => { try { p.kill('SIGKILL'); } catch (_) {} });
  }

  // ---------- probing ----------
  forget(file) { this.probes.delete(file); }   // the file changed (2.5: Fix for X's audio fix rewrites it)
  // Cached per file *and* its size + modified time (2.5.1): a file deleted and downloaded again under the same
  // name (X-ready, then Best quality) or replaced in Explorer is read again, never answered from the old copy.
  probe(file) {
    let stamp = '';
    try { const st = fs.statSync(file); stamp = `${st.size}|${st.mtimeMs}`; } catch (_) { this.probes.delete(file); }
    const hit = this.probes.get(file);
    if (hit && stamp && hit.stamp === stamp) return Promise.resolve(hit.info);
    return new Promise((resolve) => {
      this.track(execFile(this.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
        { maxBuffer: 16 * 1024 * 1024, windowsHide: true, timeout: 20000 }, (err, stdout) => {
          let info = null;
          if (!err) { try { info = summarize(JSON.parse(stdout)); } catch (_) {} }
          if (info && stamp) this.probes.set(file, { info, stamp }); else this.probes.delete(file);
          resolve(info);
        }));
    });
  }

  // Decide how to play a file. Returns URLs the renderer can use.
  async prepare(file, opts = {}) {
    if (!fs.existsSync(file)) return { ok: false, error: 'missing' };
    const info = await this.probe(file);
    const key = this.keyFor(file);
    const ext = path.extname(file).toLowerCase();
    const direct = !opts.forceStream && info && canPlayNatively(info, ext);
    const transcode = opts.forceTranscode || !info || !canCopyVideo(info);
    return {
      ok: true,
      key,
      info,
      mode: direct ? 'direct' : 'stream',
      directUrl: `${this.base}/f/${key}${ext}`,
      streamUrl: `${this.base}/s/${key}?tc=${transcode ? 1 : 0}`,
      coverUrl: info && info.hasCover ? `${this.base}/c/${key}` : null
    };
  }

  // ---------- encoder detection ----------
  async detectEncoder() {
    if (!this.hasFfmpeg()) return null;
    // Linux (3.2.0): NVENC stays first for NVIDIA; then VA-API (AMD and Intel, with the system's VA-API driver) where
    // the system's libva is new enough for this FFmpeg (vaapiUsable); then Vulkan Video (Mesa's RADV / ANV, NVIDIA)
    const linux = process.platform === 'linux';
    const va = linux ? vaapiUsable(this.ffmpeg) : null;
    if (va && !va.ok) this.log('video encoder: VA-API skipped:', va.why);
    const candidates = process.platform === 'win32'
      ? ['h264_nvenc', 'h264_amf', 'h264_qsv', 'h264_mf', 'libopenh264']
      : linux ? ['h264_nvenc', ...(va.ok ? ['h264_vaapi'] : []), 'h264_vulkan', 'libopenh264']
        // macOS: VideoToolbox (the Mac's own hardware encoder, Apple silicon and Intel), then OpenH264
        : process.platform === 'darwin' ? ['h264_videotoolbox', 'libopenh264'] : ['h264_nvenc', 'libopenh264'];
    for (const enc of candidates) {
      // VAAPI: each GPU (render node) in turn, the first that encodes is used; Vulkan: the first two GPUs
      const devices = enc === 'h264_vaapi' ? renderNodes() : enc === 'h264_vulkan' ? ['0', '1'] : [null];
      for (const dev of devices) {
        if (enc === 'h264_vaapi') this.vaapiDevice = dev; else if (enc === 'h264_vulkan') this.vulkanDevice = dev;
        // eslint-disable-next-line no-await-in-loop
        const ok = await new Promise((resolve) => {
          const args = this.hwArgs(['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:d=0.3', ...encoderArgs(enc), '-f', 'null', '-']);
          this.track(execFile(this.ffmpeg, args, { windowsHide: true, timeout: 15000 }, (err) => resolve(!err)));
        });
        if (ok) { this.encoder = enc; this.log('video encoder:', enc, ...(dev ? [dev] : [])); return enc; }
      }
    }
    this.encoder = 'libvpx';
    this.log('video encoder: libvpx (fallback)');
    return this.encoder;
  }

  // An ffmpeg argument list as it must run with the chosen encoder (see hwUploadArgs); unchanged for every other encoder.
  hwArgs(args) { return hwUploadArgs(args, { h264_vaapi: this.vaapiDevice, h264_vulkan: this.vulkanDevice }); }

  // ---------- HTTP ----------
  async handle(req, res) {
    // Only answer requests addressed to this server itself (blocks DNS-rebinding tricks from web pages).
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) { res.writeHead(403); return res.end(); }
    const url = new URL(req.url, this.base);
    const parts = url.pathname.split('/').filter(Boolean);
    const route = parts[0];
    if (route === 'app') return this.serveStatic(res, parts.slice(1));
    if (route === 'x') return this.serveRemote(req, res, parts[1] || '');
    if (route === 'r') return this.serveRadio(req, res, (parts[1] || '').split('.')[0], url.searchParams.has('raw'));          // 4.1.0
    if (route === 'rt') return this.serveRadioTranscoded(req, res, (parts[1] || '').split('.')[0]);
    const key = (parts[1] || '').split('.')[0];
    const file = this.keys.get(key);
    if (!file) { res.writeHead(404); return res.end(); }
    if (route === 'f') return serveFile(req, res, file);
    if (route === 's') return this.serveStream(req, res, file, url.searchParams);
    if (route === 'c') return this.serveCover(res, file);
    if (route === 'v') return this.serveSubs(res, file, url.searchParams);
    res.writeHead(404); res.end();
  }

  serveStatic(res, parts) {
    const rel = parts.join('/') || 'index.html';
    const full = path.resolve(this.uiDir, rel);
    const inside = path.relative(this.uiDir, full);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404); return res.end();
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(full).pipe(res);
  }

  async serveStream(req, res, file, params) {
    const info = await this.probe(file);
    const t = Math.max(0, parseFloat(params.get('t') || '0') || 0);
    const transcode = params.get('tc') === '1';
    const audioOnly = info && !info.hasVideo;
    const args = ['-hide_banner', '-v', 'error', '-nostdin'];
    if (t > 0) args.push('-ss', t.toFixed(3));
    args.push('-i', file);
    let mime = 'video/mp4';
    if (audioOnly) {
      args.push('-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '256k', '-ac', '2');
      args.push('-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '500000');
      mime = 'audio/mp4';
    } else {
      args.push('-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn');
      const enc = transcode ? (this.encoder || 'libvpx') : 'copy';
      if (enc === 'libvpx') {
        args.push('-vf', scaleFilter(1280), '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '3M', '-threads', '8');
        args.push('-c:a', 'libopus', '-b:a', '160k', '-ac', '2', '-f', 'webm');
        mime = 'video/webm';
      } else {
        if (enc === 'copy') {
          args.push('-c:v', 'copy');
        } else {
          const soft = enc === 'libopenh264' || enc === 'h264_mf';
          args.push('-vf', scaleFilter(soft ? 1920 : 3840), ...encoderArgs(enc), '-g', '60');
        }
        const aCopy = info && info.audio && info.audio.codec === 'aac' && (info.audio.channels || 2) <= 2;
        if (aCopy) args.push('-c:a', 'copy');
        else args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2');
        args.push('-avoid_negative_ts', 'make_zero', '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '1000000');
      }
    }
    args.push('pipe:1');
    const run = this.hwArgs(args);
    this.log('ffmpeg', run.join(' '));
    const proc = spawn(this.ffmpeg, run, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.procs.add(proc);
    let stderr = '';
    proc.stderr.on('data', d => { stderr += d; if (stderr.length > 8000) stderr = stderr.slice(-8000); });
    proc.on('close', (code) => {
      this.procs.delete(proc);
      if (code && code !== 255) this.log('ffmpeg exit', code, stderr.trim());
    });
    proc.on('error', (e) => { this.log('ffmpeg spawn error', e); if (!res.headersSent) { res.writeHead(500); res.end(); } });
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
    proc.stdout.pipe(res);
    const kill = () => { try { proc.kill('SIGKILL'); } catch (_) {} };
    req.on('close', kill);
    res.on('close', kill);
  }

  // Subtitles as WebVTT: an embedded text track (?s=<stream index>) or a subtitle file (.srt/.ass/.vtt...).
  serveSubs(res, file, params) {
    const s = params.get('s');
    const args = ['-hide_banner', '-v', 'error', '-nostdin'];
    if (s == null) {
      // Most .srt files are UTF-8; older ones are often Windows-1252.
      try { new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file).subarray(0, 4 * 1024 * 1024)); } catch (_) { args.push('-sub_charenc', 'CP1252'); }
      args.push('-i', file, '-map', '0:s:0');
    } else {
      if (!/^\d+$/.test(s)) { res.writeHead(400); return res.end(); }
      args.push('-i', file, '-map', `0:${s}`);
    }
    args.push('-c:s', 'webvtt', '-f', 'webvtt', 'pipe:1');
    const proc = spawn(this.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.procs.add(proc);
    let err = '';
    proc.stderr.on('data', d => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    proc.on('close', (code) => { this.procs.delete(proc); if (code) this.log('subtitle ffmpeg exit', code, err.trim()); });
    proc.on('error', () => { if (!res.headersSent) res.writeHead(500); res.end(); });
    res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store' });
    proc.stdout.pipe(res);
    res.on('close', () => { try { proc.kill('SIGKILL'); } catch (_) {} });
  }

  // Subtitle choices for a media file: embedded text tracks + subtitle files next to it.
  // opts.lrc (3.0.0, CLIP's Captions): synced lyrics (.lrc) next to a song count too
  async listSubs(file, opts) {
    const out = { embedded: [], external: [] };
    const ext = opts && opts.lrc ? /\.(srt|vtt|ass|ssa|lrc)$/i : SUB_EXT;
    if (!file || !fs.existsSync(file)) return out;
    const info = await this.probe(file);
    const key = this.keyFor(file);
    for (const t of (info && info.subs) || []) {
      out.embedded.push({ id: `e${t.index}`, label: t.label, text: t.text, url: t.text ? `${this.base}/v/${key}?s=${t.index}` : null, def: t.def, forced: t.forced, lang: t.lang });
    }
    const dir = path.dirname(file);
    const base = path.basename(file, path.extname(file)).toLowerCase();
    const dirs = [dir];
    for (const sub of ['Subs', 'Subtitles', 'subs', 'subtitles']) { const d = path.join(dir, sub); if (fs.existsSync(d) && !dirs.includes(d)) dirs.push(d); }
    const seen = new Set();
    for (const d of dirs) {
      let names = []; try { names = fs.readdirSync(d); } catch (_) { continue; }
      for (const n of names.sort()) {
        if (!ext.test(n)) continue;
        const low = n.toLowerCase();
        if (d === dir && !low.startsWith(base)) continue;
        if (d !== dir && !low.startsWith(base) && names.filter(x => ext.test(x)).length > 8) continue;
        const full = path.join(d, n);
        if (seen.has(full.toLowerCase())) continue;
        seen.add(full.toLowerCase());
        out.external.push(this.subFile(full, d === dir ? n : `${path.basename(d)}/${n}`));
      }
    }
    return out;
  }

  subFile(full, label) {
    return { id: `x${full}`, label: label || path.basename(full), path: full, text: true, url: `${this.base}/v/${this.keyFor(full)}` };
  }

  async serveCover(res, file) {
    const info = await this.probe(file);
    if (!info || !info.hasCover) { res.writeHead(404); return res.end(); }
    const proc = this.track(spawn(this.ffmpeg, ['-hide_banner', '-v', 'error', '-i', file, '-map', `0:${info.coverIndex}`, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }));
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=3600' });
    proc.stdout.pipe(res);
    proc.on('error', () => res.end());
  }
}

function scaleFilter(maxW) {
  return `scale='min(${maxW},iw)':-2:flags=bicubic,format=yuv420p`;
}

function encoderArgs(enc) {
  switch (enc) {
    case 'h264_vaapi': return ['-c:v', 'h264_vaapi', '-rc_mode', 'CQP', '-qp', '23'];   // Linux (3.2.0); see hwUploadArgs
    case 'h264_vulkan': return ['-c:v', 'h264_vulkan', '-rc_mode', 'cqp', '-qp', '23'];
    case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p3', '-rc', 'vbr', '-cq', '23', '-b:v', '0', '-pix_fmt', 'yuv420p'];
    case 'h264_amf': return ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '22', '-qp_p', '24', '-pix_fmt', 'yuv420p'];
    case 'h264_qsv': return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '24', '-pix_fmt', 'nv12'];
    case 'h264_mf': return ['-c:v', 'h264_mf', '-rate_control', 'quality', '-quality', '60', '-pix_fmt', 'nv12'];
    // macOS: constant quality (Apple silicon; an Intel Mac's VideoToolbox refuses -q:v, fails the startup test and
    // OpenH264 is used instead)
    case 'h264_videotoolbox': return ['-c:v', 'h264_videotoolbox', '-q:v', '62', '-pix_fmt', 'yuv420p'];
    case 'libopenh264': return ['-c:v', 'libopenh264', '-b:v', '5M', '-pix_fmt', 'yuv420p'];
    default: return ['-c:v', enc];
  }
}

// GPU encoders on Linux (3.2.0), VA-API and Vulkan: they take frames in video memory, so FFmpeg is told which GPU to
// use and the picture is converted to NV12 and uploaded at the very end of its filters. Works on a finished argument
// list; any other encoder passes through unchanged. The picture's filters are its -vf; else, in a -filter_complex, the
// graph's output that the first "-map [label]" takes (SlopAMP's commands map the picture first); with neither, a -vf
// is added. With -maxrate (X's limits) the constant quality becomes a variable bitrate under that cap.
const HW_UPLOAD = {
  h264_vaapi: { dev: (d) => ['-vaapi_device', d || '/dev/dri/renderD128'], cqp: 'CQP', vbr: 'VBR' },
  h264_vulkan: { dev: (d) => ['-init_hw_device', `vulkan=vk:${d || 0}`, '-filter_hw_device', 'vk'], cqp: 'cqp', vbr: 'vbr' }
};
function hwUploadArgs(args, devices = {}) {
  const c = args.findIndex((x, i) => i > 0 && args[i - 1] === '-c:v' && Object.prototype.hasOwnProperty.call(HW_UPLOAD, x));
  if (c < 0) return args;
  const hw = HW_UPLOAD[args[c]], a = args.slice(), up = 'format=nv12,hwupload';
  const vf = a.indexOf('-vf'), fc = a.indexOf('-filter_complex');
  const mi = a.findIndex((x, i) => i > 0 && a[i - 1] === '-map' && /^\[[\w.-]+\]$/.test(x));
  if (vf >= 0) a[vf + 1] = `${a[vf + 1]},${up}`;
  else if (fc >= 0 && mi >= 0) { const l = `${a[mi].slice(0, -1)}hw]`; a[fc + 1] = `${a[fc + 1]};${a[mi]}${up}${l}`; a[mi] = l; }
  else a.splice(c - 1, 0, '-vf', up);
  const mr = a.indexOf('-maxrate'), rc = a.indexOf('-rc_mode');
  const cap = mr >= 0 ? parseFloat(a[mr + 1]) : 0;
  if (cap > 0 && rc >= 0 && a[rc + 1] === hw.cqp && a[rc + 2] === '-qp') a.splice(rc, 4, '-rc_mode', hw.vbr, '-b:v', `${Math.round(cap * 5) / 10}M`);
  return [...hw.dev(devices[args[c]]), ...a];
}
// This FFmpeg build loads libva, libva-drm and libdrm itself on first use, and stops dead (abort: a crash report on
// Ubuntu) if one is missing or lacks a function it calls. It needs libva 2.21 or later (vaMapBuffer2); Ubuntu 24.04
// has 2.20. So VA-API is only tried when they're there, looked for where the loader looks: FFmpeg's own lib/ (its
// RPATH), LD_LIBRARY_PATH, then the system's library folders. Returns { ok, why }.
function vaapiUsable(ffmpeg) {
  const dirs = [path.join(path.dirname(ffmpeg), '..', 'lib'), ...String(process.env.LD_LIBRARY_PATH || '').split(':').filter(Boolean),
    '/usr/lib/x86_64-linux-gnu', '/lib/x86_64-linux-gnu', '/usr/lib64', '/lib64', '/usr/lib', '/lib'];
  const find = (n) => dirs.map(d => path.join(d, n)).find((f) => { try { return fs.statSync(f).isFile(); } catch (_) { return false; } });
  const lib = find('libva.so.2');
  const missing = ['libva.so.2', 'libva-drm.so.2', 'libdrm.so.2'].filter(n => !find(n));
  if (missing.length) return { ok: false, why: `no ${missing.join(', ')}` };
  let has = false;
  try { has = fs.readFileSync(lib).includes('vaMapBuffer2'); } catch (_) {}
  return has ? { ok: true, why: '' } : { ok: false, why: `${fs.realpathSync(lib)} is older than libva 2.21 (no vaMapBuffer2)` };
}
// The GPUs' render nodes (/dev/dri/renderD128, ...), in order
function renderNodes() {
  try { return fs.readdirSync('/dev/dri').filter(n => /^renderD\d+$/.test(n)).sort().map(n => `/dev/dri/${n}`); } catch (_) { return []; }
}

function summarize(j) {
  const streams = j.streams || [];
  const fmt = j.format || {};
  const v = streams.find(s => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const cover = streams.find(s => s.codec_type === 'video' && s.disposition && s.disposition.attached_pic);
  const a = streams.find(s => s.codec_type === 'audio');
  const tags = lowerKeys(fmt.tags || {});
  const atags = a ? lowerKeys(a.tags || {}) : {};
  const subs = streams.filter(s => s.codec_type === 'subtitle').map((s, n) => {
    const t = lowerKeys(s.tags || {});
    const lang = (t.language || '').toLowerCase();
    const name = LANGS[lang] || (lang && lang !== 'und' ? lang.toUpperCase() : '');
    const title = t.title && t.title.toLowerCase() !== name.toLowerCase() ? t.title : '';
    const d = s.disposition || {};
    const label = [name || `Track ${n + 1}`, title, d.forced ? 'forced' : '', d.hearing_impaired ? 'SDH' : ''].filter(Boolean).join(' · ');
    return { index: s.index, lang, label, text: !IMAGE_SUBS.has(s.codec_name), def: !!d.default, forced: !!d.forced };
  });
  const artist = tags.artist || tags.album_artist || atags.artist || '';
  const title = tags.title || atags.title || '';
  return {
    format: fmt.format_name || '',
    duration: parseFloat(fmt.duration) || (v && parseFloat(v.duration)) || (a && parseFloat(a.duration)) || 0,
    bitrate: parseInt(fmt.bit_rate, 10) || 0,
    title: title ? (artist ? `${artist} - ${title}` : title) : '',
    artist,
    hasVideo: !!v,
    hasCover: !!cover,
    subs,
    coverIndex: cover ? cover.index : -1,
    video: v ? { codec: v.codec_name, pixFmt: v.pix_fmt || '', width: v.width, height: v.height, profile: v.profile || '', fps: rate(v.avg_frame_rate) || rate(v.r_frame_rate),
      // 2.9.9 (Join other files): a phone's rotation flag, the colour tags (HDR) and the nominal frame rate (variable-rate video)
      rot: rotOf(v), trc: v.color_transfer || '', prim: v.color_primaries || '', csp: v.color_space || '', range: v.color_range || '', rfps: rate(v.r_frame_rate) } : null,
    audio: a ? { codec: a.codec_name, sampleRate: parseInt(a.sample_rate, 10) || 0, channels: a.channels || 0, bitrate: parseInt(a.bit_rate, 10) || 0 } : null
  };
}

function rate(r) { const m = /^(\d+)\/(\d+)$/.exec(String(r || '')); const f = m && +m[2] ? +m[1] / +m[2] : 0; return f > 0 && f < 1000 ? Math.round(f * 100) / 100 : 0; }   // "30000/1001" -> 29.97
function lowerKeys(o) { const r = {}; for (const k of Object.keys(o)) r[k.toLowerCase()] = o[k]; return r; }
// 2.9.9: the display rotation (0 / 90 / 180 / 270) from the display matrix or an old "rotate" tag
function rotOf(v) {
  const sd = (v.side_data_list || []).find(s => s && Number.isFinite(+s.rotation) && /display matrix/i.test(String(s.side_data_type || '')));
  const r = sd ? +sd.rotation : +((v.tags && (v.tags.rotate || v.tags.ROTATE)) || 0);
  return Number.isFinite(r) ? ((Math.round(r / 90) * 90) % 360 + 360) % 360 : 0;
}

const SUB_EXT = /\.(srt|vtt|ass|ssa)$/i;
const IMAGE_SUBS = new Set(['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub', 'dvb_teletext']);
const LANGS = { eng: 'English', en: 'English', spa: 'Spanish', es: 'Spanish', fre: 'French', fra: 'French', fr: 'French', ger: 'German', deu: 'German', de: 'German', ita: 'Italian', it: 'Italian', por: 'Portuguese', pt: 'Portuguese', rus: 'Russian', ru: 'Russian', jpn: 'Japanese', ja: 'Japanese', chi: 'Chinese', zho: 'Chinese', zh: 'Chinese', kor: 'Korean', ko: 'Korean', dut: 'Dutch', nld: 'Dutch', nl: 'Dutch', pol: 'Polish', pl: 'Polish', swe: 'Swedish', sv: 'Swedish', nor: 'Norwegian', dan: 'Danish', fin: 'Finnish', ara: 'Arabic', hin: 'Hindi', tur: 'Turkish', gre: 'Greek', ell: 'Greek', heb: 'Hebrew', cze: 'Czech', ces: 'Czech', hun: 'Hungarian', rum: 'Romanian', ron: 'Romanian', ukr: 'Ukrainian', vie: 'Vietnamese', tha: 'Thai', ind: 'Indonesian' };
const NATIVE_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1']);
const NATIVE_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_s24le', 'pcm_f32le', 'pcm_u8', 'pcm_mulaw', 'pcm_alaw']);

function canPlayNatively(info, ext) {
  const f = info.format;
  const audioOk = !info.audio || NATIVE_AUDIO.has(info.audio.codec);
  if (info.hasVideo) {
    const v = info.video;
    const eightBit420 = /^(yuv420p|yuvj420p|nv12)$/.test(v.pixFmt) || v.codec === 'vp9' || v.codec === 'av1';
    if (!NATIVE_VIDEO.has(v.codec) || !eightBit420 || !audioOk) return false;
    if (/mp4|mov/.test(f)) return ['.mp4', '.m4v', '.mov'].includes(ext);
    if (/webm/.test(f) && ext === '.webm') return true;
    return false;
  }
  if (!audioOk) return false;
  return /^(mp3|flac|wav|ogg|aac)$/.test(f) || /mp4|mov/.test(f) || (/webm/.test(f) && ['.webm', '.opus'].includes(ext));
}

function canCopyVideo(info) {
  if (!info.hasVideo) return true;
  const v = info.video;
  return v.codec === 'h264' && /^(yuv420p|yuvj420p)$/.test(v.pixFmt);
}

function serveFile(req, res, file) {
  let stat;
  try { stat = fs.statSync(file); } catch (_) { res.writeHead(404); return res.end(); }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
    if (!m || start >= stat.size) { res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }); return res.end(); }
    end = Math.min(end, stat.size - 1);
    res.writeHead(206, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 });
    const s = fs.createReadStream(file, { start, end });
    s.pipe(res); res.on('close', () => s.destroy());
  } else {
    res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': stat.size });
    const s = fs.createReadStream(file);
    s.pipe(res); res.on('close', () => s.destroy());
  }
}

function isMediaFile(p) {
  return MEDIA_EXT.has(path.extname(p).slice(1).toLowerCase());
}

module.exports = { hwUploadArgs, vaapiUsable, MediaServer, isMediaFile, MEDIA_EXT, SUB_EXT, encoderArgs };
