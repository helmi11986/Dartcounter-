'use strict';
/* Dart-Turnier-Server: keine Abhaengigkeiten, nur Node.js (ab Version 16). */
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const crypto = require('crypto'), zlib = require('zlib');
const QRCode = require('./qr/index.js'), ECL = require('./qr/QRErrorCorrectLevel.js');

const ROOT = __dirname, DATA = path.join(ROOT, 'data'), BK = path.join(DATA, 'backups'), LOGD = path.join(ROOT, 'logs');
[DATA, BK, LOGD].forEach(d => fs.mkdirSync(d, { recursive: true }));

/* ---------- Log ---------- */
const LOGF = path.join(LOGD, 'server.log');
try { if (fs.statSync(LOGF).size > 5e6) fs.renameSync(LOGF, LOGF + '.old'); } catch (e) {}
function log(...a) {
  const line = new Date().toLocaleString('de-DE') + '  ' + a.join(' ');
  console.log(line);
  try { fs.appendFileSync(LOGF, line + '\n'); } catch (e) {}
}
process.on('uncaughtException', e => log('FEHLER (laeuft weiter):', e && e.stack || e));
process.on('unhandledRejection', e => log('FEHLER (laeuft weiter):', e && e.stack || e));

/* ---------- Konfiguration ---------- */
const rnd = n => String(crypto.randomInt(0, 10 ** n)).padStart(n, '0');
const CF = path.join(ROOT, 'config.json');
let cfg = { port: 8080, adminPin: rnd(6), boardPin: rnd(6), publicPort: 8081, tunnel: true, publicUrl: '' };
try { Object.assign(cfg, JSON.parse(fs.readFileSync(CF, 'utf8'))); } catch (e) {}
cfg.port = +cfg.port || 8080; cfg.publicPort = +cfg.publicPort || 8081; cfg.publicUrl = String(cfg.publicUrl || '').replace(/\/+$/, ''); cfg.adminPin = String(cfg.adminPin); cfg.boardPin = String(cfg.boardPin);
try { fs.writeFileSync(CF, JSON.stringify(cfg, null, 2)); } catch (e) {}

/* ---------- Daten ---------- */
const COLS = ['cfg', 'res', 'live', 'dev'];
let DBS = { cfg: {}, res: {}, live: {}, dev: {} };
const SF = path.join(DATA, 'state.json');
let RECOVERED = null;
(function load() {
  let auto = [];
  try { auto = fs.readdirSync(BK).filter(f => /^state-.*\.json$/.test(f)).sort().reverse().slice(0, 20).map(f => path.join(BK, f)); } catch (e) {}
  const cand = [SF, SF + '.bak', ...auto];
  for (let i = 0; i < cand.length; i++) {
    const f = cand[i];
    try {
      const d = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (!d || typeof d !== 'object' || !d.cfg) throw new Error('kein Turnierstand');
      for (const c of COLS) DBS[c] = d[c] && typeof d[c] === 'object' ? d[c] : {};
      if (i === 0) log('Turnierstand geladen aus', path.basename(f));
      else log('ACHTUNG: state.json war nicht lesbar. Turnierstand wiederhergestellt aus', path.basename(f), '- bitte in der Leitung pruefen, ob die letzten Ergebnisse da sind.');
      if (i > 0) { RECOVERED = { file: path.basename(f), at: Date.now(), results: Object.keys(DBS.res || {}).length }; try { fs.copyFileSync(SF, SF + '.defekt-' + Date.now()); } catch (e) {} }
      return;
    } catch (e) { if (fs.existsSync(f)) log('Nicht lesbar:', path.basename(f), '-', e.message); }
  }
  log('Kein gespeicherter Stand gefunden - starte leer.');
})();
let dirty = false, saveT = null, snapCache = null, ver = Date.now();
function saveSoon() { dirty = true; snapCache = null; ver++; if (!saveT) saveT = setTimeout(saveNow, 400); }
function saveNow() {
  saveT = null; if (!dirty) return; dirty = false;
  try {
    const tmp = SF + '.tmp';
    const fd = fs.openSync(tmp, 'w'); try { fs.writeSync(fd, JSON.stringify(DBS)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { fs.copyFileSync(SF, SF + '.bak'); } catch (e) {}
    fs.renameSync(tmp, SF);
  } catch (e) { log('Speichern fehlgeschlagen:', e.message); dirty = true; saveT = setTimeout(saveNow, 3000); }
}
setInterval(() => {            // alle 5 Minuten eine Sicherungskopie, die letzten 144 (12 Stunden) bleiben
  try {
    if (!fs.existsSync(SF)) return;
    const n = 'state-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.json';
    fs.copyFileSync(SF, path.join(BK, n));
    const fl = fs.readdirSync(BK).filter(f => f.startsWith('state-')).sort();
    while (fl.length > 144) fs.unlinkSync(path.join(BK, fl.shift()));
  } catch (e) {}
}, 300000);

/* ---------- Live-Verteilung (Server-Sent Events) ---------- */
const clients = new Set(); let cid = 0, evq = [], evT = null; const pollSeen = new Map();
function emit(ev) { evq.push(ev); if (!evT) evT = setTimeout(flush, 120); }
function flush() {
  evT = null; if (!evq.length) return;
  const data = 'event: batch\ndata: ' + JSON.stringify(evq) + '\n\n'; evq = [];
  for (const c of clients) send(c, data);
}
function send(c, data) {
  if (c.dead) return;
  try {
    if (c.res.writableLength > 1.5e6) { log('Langsamer Client (#' + c.id + ') getrennt'); return kill(c); }
    c.res.write(data);
  } catch (e) { kill(c); }
}
function kill(c) { c.dead = true; clients.delete(c); try { c.res.destroy(); } catch (e) {} presenceSoon(); }
setInterval(() => { const d = 'event: ping\ndata: ' + Date.now() + '\n\n'; for (const c of clients) send(c, d); }, 15000);

function presence() {
  const p = { boards: {}, viewers: 0, admins: 0 }, dev = {};
  // pro Board die Zahl der GERAETE (Netzwerk-Adressen), nicht der Verbindungen:
  // Browser-Tab und App auf demselben Tablet zaehlen als ein Tablet
  for (const c of clients) { if (c.role === 'board') (dev[c.board] = dev[c.board] || new Set()).add(c.ip); else if (c.role === 'admin') p.admins++; else p.viewers++; }
  for (const b in dev) p.boards[b] = dev[b].size;
  const nw = Date.now(); for (const [k, t] of pollSeen) { if (nw - t > 12000) pollSeen.delete(k); else p.viewers++; }
  return p;
}
let presT = null, lastPres = '';
function presenceSoon() {
  if (presT) return;
  presT = setTimeout(() => {
    presT = null; const s = JSON.stringify(presence());
    if (s === lastPres) return; lastPres = s;
    const d = 'event: presence\ndata: ' + s + '\n\n';
    for (const c of clients) if (c.role === 'admin') send(c, d);
  }, 1500);
}

/* ---------- Schreiben ---------- */
function purge(c) { DBS[c] = {}; emit({ o: 'x', c }); }
function applySet(c, id, data) {
  if (c === 'cfg' && id === 'main') {          // neues Turnier -> alte Ergebnisse und Live-Spiele verwerfen
    let nid = null, oid = null;
    try { nid = JSON.parse(data.json).id; } catch (e) {}
    try { oid = JSON.parse(DBS.cfg.main.json).id; } catch (e) {}
    if (nid && oid && nid !== oid) { purge('res'); purge('live'); log('Neues Turnier angelegt, alte Ergebnisse verworfen.'); }
  }
  DBS[c][id] = data; emit({ o: 's', p: c + '/' + id, d: data }); saveSoon();
}
function applyDel(c, id) {
  if (!(id in DBS[c])) return;
  delete DBS[c][id]; emit({ o: 'd', p: c + '/' + id }); saveSoon();
}
const claims = new Map();
function acquire(p, holder, ttl) {
  const now = Date.now(), c = claims.get(p); ttl = Math.min(Math.max(+ttl || 5000, 1000), 600000);
  if (!c || c.exp < now || c.holder === holder) { claims.set(p, { holder: String(holder).slice(0, 40), exp: now + ttl }); return true; }
  return false;
}
setInterval(() => { const n = Date.now(); for (const [k, v] of claims) if (v.exp < n) claims.delete(k); }, 60000);

/* ---------- Zugriff ---------- */
const roleOf = pin => pin === cfg.adminPin ? 'admin' : pin === cfg.boardPin ? 'board' : null;
const bad = new Map(), bucket = new Map();
const ipOf = req => req.socket.remoteAddress || '';
function locked(ip) { const b = bad.get(ip); return !!b && b.n >= 10 && Date.now() - b.t < 60000; }
function authFail(ip) { let b = bad.get(ip); if (!b || Date.now() - b.t > 60000) b = { n: 0, t: Date.now() }; b.n++; bad.set(ip, b); }
function rateOk(ip) { const n = Date.now(); let b = bucket.get(ip); if (!b || n - b.t > 1000) b = { t: n, c: 0 }; b.c++; bucket.set(ip, b); return b.c <= 80; }
setInterval(() => { const n = Date.now(); for (const [k, v] of bad) if (n - v.t > 120000) bad.delete(k); for (const [k, v] of bucket) if (n - v.t > 5000) bucket.delete(k); }, 60000);
const PATH_RE = /^(cfg|res|live|dev|claims)\/([A-Za-z0-9_.~:@+-]{1,90})$/;
function permitted(role, op, c, id) {
  if (role === 'admin') return true;
  if (role === 'board') return c === 'res' || ((c === 'live' || c === 'dev') && /^b[1-8]$/.test(id)) || (c === 'claims' && op === 'acquire');
  return false;
}

/* ---------- Hilfsfunktionen ---------- */
function lanUrls() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces()))
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) out.push({ name, ip: i.address });
  const sc = x => /^192\.168\./.test(x.ip) ? 0 : /^10\./.test(x.ip) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(x.ip) ? 2 : 3;
  const vi = x => /vethernet|virtualbox|vmware|hyper-v|wsl|docker|loopback|bluetooth|tailscale|zerotier/i.test(x.name) ? 10 : 0;
  const et = x => /^(ethernet|eth|en|lan)/i.test(x.name) ? -0.5 : /wlan|wi-?fi|wireless/i.test(x.name) ? 0.3 : 0;
  out.sort((a, b) => sc(a) + vi(a) + et(a) - sc(b) - vi(b) - et(b));
  return out.map(x => ({ name: x.name, url: 'http://' + x.ip + ':' + cfg.port }));
}
const qrCache = new Map();
function qrSvg(text) {
  if (qrCache.has(text)) return qrCache.get(text);
  let q = null;
  for (let t = 3; t <= 12 && !q; t++) { try { const x = new QRCode(t, ECL.M); x.addData(text); x.make(); q = x; } catch (e) {} }
  if (!q) throw new Error('QR zu gross');
  const n = q.getModuleCount(), m = 4; let p = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) p += 'M' + (c + m) + ',' + (r + m) + 'h1v1h-1z';
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + (n + 2 * m) + ' ' + (n + 2 * m) + '" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="' + p + '" fill="#000"/></svg>';
  if (qrCache.size > 200) qrCache.clear();
  qrCache.set(text, svg); return svg;
}
let INDEX = null, INDEXGZ = null, INDEXP = null, INDEXPGZ = null, idxT = 0, idxM = 0;
function index() {
  const now = Date.now();
  if (!INDEX || now - idxT > 5000) {
    idxT = now;
    const f = path.join(ROOT, 'public', 'index.html'), m = fs.statSync(f).mtimeMs;
    if (!INDEX || m !== idxM) {
      idxM = m; INDEX = fs.readFileSync(f); INDEXGZ = zlib.gzipSync(INDEX, { level: 9 });
      INDEXP = Buffer.from(INDEX.toString('utf8').replace('<head>', '<head><script>window.POLL=5000</script>'));   // Online-Variante: Zuschauer fragen regelmaessig ab
      INDEXPGZ = zlib.gzipSync(INDEXP, { level: 9 });
    }
  }
  return [INDEX, INDEXGZ];
}
function readBody(req, max) {
  return new Promise((ok, no) => {
    let n = 0; const ch = [];
    req.on('data', d => { n += d.length; if (n > max) { no(new Error('zu gross')); req.destroy(); return; } ch.push(d); });
    req.on('end', () => ok(Buffer.concat(ch).toString('utf8')));
    req.on('error', no);
  });
}
function readRaw(req, max) {
  return new Promise((ok, no) => {
    let n = 0; const ch = [];
    req.on('data', d => { n += d.length; if (n > max) { no(new Error('zu gross')); req.destroy(); return; } ch.push(d); });
    req.on('end', () => ok(Buffer.concat(ch)));
    req.on('error', no);
  });
}
const WKD = path.join(ROOT, 'walkons'), WKT = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.wav': 'audio/wav' };
const wkSafe = n => String(n || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/^\.+/, '').trim().slice(0, 120);
function sendAudio(req, res, f) {   // mit Range-Unterstuetzung, damit die Startstelle angesprungen werden kann
  let st; try { st = fs.statSync(f); } catch (e) { res.writeHead(404); return res.end(); }
  const ty = WKT[path.extname(f).toLowerCase()] || 'application/octet-stream', size = st.size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (m) {
    let a = m[1] === '' ? size - (+m[2] || 0) : +m[1], b = m[1] !== '' && m[2] !== '' ? +m[2] : size - 1;
    if (a < 0) a = 0; if (b >= size) b = size - 1;
    if (a > b) { res.writeHead(416, { 'Content-Range': 'bytes */' + size }); return res.end(); }
    res.writeHead(206, { 'Content-Type': ty, 'Content-Range': 'bytes ' + a + '-' + b + '/' + size, 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1, 'Cache-Control': 'no-store' });
    return fs.createReadStream(f, { start: a, end: b }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': ty, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(res);
}
const LOGOF = path.join(DATA, 'logo.png');
function logoVer() { try { return Math.round(fs.statSync(LOGOF).mtimeMs); } catch (e) { return 0; } }
function sendLogo(res) {
  try { const b = fs.readFileSync(LOGOF); res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Length': b.length }); res.end(b); }
  catch (e) { res.writeHead(404); res.end(); }
}
const json = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(b); };

/* ---------- HTTP ---------- */
function events(req, res, q) {
  if (clients.size >= 600) { res.writeHead(503); return res.end(); }
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
  req.socket.setTimeout(0); req.socket.setNoDelay(true); req.socket.setKeepAlive(true, 20000);
  const r = roleOf(q.get('pin') || ''); let role = 'live', board = 0;
  if (r === 'admin' && q.get('role') === 'admin') role = 'admin';
  else if (r && q.get('role') === 'board') { role = 'board'; board = Math.max(1, Math.min(8, +q.get('board') || 1)); }
  const c = { res, role, board, id: ++cid, dead: false, ip: String(req.socket.remoteAddress || '').replace(/^::ffff:/, '') };
  if (!snapCache) snapCache = JSON.stringify(DBS);
  res.write('retry: 3000\n\nevent: snapshot\ndata: ' + snapCache + '\n\n');
  clients.add(c);
  if (role === 'admin') res.write('event: presence\ndata: ' + JSON.stringify(presence()) + '\n\n');
  presenceSoon();
  req.on('close', () => { clients.delete(c); presenceSoon(); });
}
async function writeDoc(req, res) {
  const ip = ipOf(req);
  if (locked(ip)) return json(res, 429, { error: 'zu viele Versuche' });
  if (!rateOk(ip)) return json(res, 429, { error: 'zu schnell' });
  const pin = String(req.headers['x-pin'] || ''), role = roleOf(pin);
  if (!role) { if (pin) authFail(ip); return json(res, 401, { error: 'PIN' }); }
  let b; try { b = JSON.parse(await readBody(req, 600000)); } catch (e) { return json(res, 400, { error: 'JSON' }); }
  const m = PATH_RE.exec(String(b && b.path)); if (!m) return json(res, 400, { error: 'Pfad' });
  const op = b.op, c = m[1], id = m[2];
  if (!['set', 'del', 'acquire'].includes(op)) return json(res, 400, { error: 'Operation' });
  if (!permitted(role, op, c, id)) return json(res, 403, { error: 'verboten' });
  if (op === 'acquire') { if (c !== 'claims') return json(res, 400, { error: 'Pfad' }); return json(res, 200, { acquired: acquire(b.path, b.holder || 'x', b.ttlMs) }); }
  if (c === 'claims') return json(res, 400, { error: 'Pfad' });
  if (op === 'set') {
    if (!b.data || typeof b.data !== 'object' || Array.isArray(b.data)) return json(res, 400, { error: 'Daten' });
    if (c === 'cfg' && typeof b.data.json !== 'string') return json(res, 400, { error: 'Daten' });
    applySet(c, id, b.data);
  } else applyDel(c, id);
  if (c === 'res' || c === 'cfg') saveNow();   // Ergebnisse und Turnierdaten sofort auf die Platte, bevor bestaetigt wird
  json(res, 200, { ok: true });
}
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x'), p = u.pathname;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method === 'GET' && (p === '/' || p === '/live' || p === '/beamer' || p === '/admin' || /^\/board\/\d{1,2}$/.test(p))) {
      const [raw, gz] = index(), h = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' };
      if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) { h['Content-Encoding'] = 'gzip'; res.writeHead(200, h); return res.end(gz); }
      res.writeHead(200, h); return res.end(raw);
    }
    if (req.method === 'GET' && p === '/api/events') return events(req, res, u.searchParams);
    if (req.method === 'POST' && p === '/api/doc') return await writeDoc(req, res);
    if (req.method === 'GET' && p === '/api/auth') {
      const ip = ipOf(req); if (locked(ip)) return json(res, 429, { error: 'zu viele Versuche' });
      const pin = String(req.headers['x-pin'] || ''), role = roleOf(pin);
      if (!role && pin) authFail(ip);
      return json(res, 200, { role });
    }
    if (req.method === 'GET' && p === '/logo') return sendLogo(res);
    if (req.method === 'GET' && p === '/api/walkons') {   // Liste der vorhandenen Einlauflieder (fuer die Druckliste)
      if (roleOf(String(req.headers['x-pin'] || '')) !== 'admin') return json(res, 401, { error: 'PIN' });
      let L = []; try { L = fs.readdirSync(path.join(ROOT, 'walkons')).filter(x => /\.(mp3|m4a|ogg|wav)$/i.test(x)); } catch (e) {}
      return json(res, 200, { files: L });
    }
    if (req.method === 'GET' && p.startsWith('/walkon/')) {   // Einlaufmusik nach Spielername (oder Standard)
      let n = ''; try { n = decodeURIComponent(p.slice(8)); } catch (e) {}
      n = wkSafe(n).toLowerCase(); let f = '';
      try { const all = fs.readdirSync(WKD).filter(x => WKT[path.extname(x).toLowerCase()]), base = x => path.basename(x, path.extname(x)).toLowerCase();
        const hit = all.find(x => base(x) === n) || (n !== 'standard' && all.find(x => base(x) === 'standard')); if (hit) f = path.join(WKD, hit); } catch (e) {}
      if (!n || !f) { res.writeHead(404); return res.end(); }
      return sendAudio(req, res, f);
    }
    if (req.method === 'GET' && p.startsWith('/walkonfile/')) {   // Einlaufmusik: genau diese Datei
      let n = ''; try { n = decodeURIComponent(p.slice(12)); } catch (e) {}
      n = wkSafe(n); if (!n || !WKT[path.extname(n).toLowerCase()]) { res.writeHead(404); return res.end(); }
      return sendAudio(req, res, path.join(WKD, n));
    }
    if (req.method === 'POST' && p === '/api/walkon-upload') {   // Lied aus der Leitung hochladen
      if (roleOf(String(req.headers['x-pin'] || '')) !== 'admin') return json(res, 401, { error: 'PIN' });
      let n = ''; try { n = decodeURIComponent(String(req.headers['x-name'] || '')); } catch (e) {}
      n = wkSafe(n); if (!n || !WKT[path.extname(n).toLowerCase()]) return json(res, 400, { error: 'Nur MP3, M4A, OGG oder WAV' });
      let buf; try { buf = await readRaw(req, 40 * 1024 * 1024); } catch (e) { return json(res, 413, { error: 'Datei zu gross (max. 40 MB)' }); }
      if (buf.length < 100) return json(res, 400, { error: 'Datei leer' });
      try { fs.mkdirSync(WKD, { recursive: true }); fs.writeFileSync(path.join(WKD, n), buf); } catch (e) { return json(res, 500, { error: 'Speichern fehlgeschlagen' }); }
      log('Walk-on-Lied hochgeladen: ' + n);
      return json(res, 200, { ok: true, name: n });
    }
    if (p === '/api/logo' && (req.method === 'POST' || req.method === 'DELETE')) {
      if (roleOf(String(req.headers['x-pin'] || '')) !== 'admin') return json(res, 401, { error: 'PIN' });
      if (req.method === 'DELETE') { try { fs.unlinkSync(LOGOF); } catch (e) {} return json(res, 200, { ok: true, logo: 0 }); }
      let b; try { b = JSON.parse(await readBody(req, 900000)); } catch (e) { return json(res, 400, { error: 'JSON' }); }
      const m = /^data:image\/png;base64,([A-Za-z0-9+\/=]+)$/.exec(String(b && b.data)); if (!m) return json(res, 400, { error: 'Nur PNG' });
      const buf = Buffer.from(m[1], 'base64');
      if (buf.length > 600000 || buf.length < 100 || buf.readUInt32BE(0) !== 0x89504e47) return json(res, 400, { error: 'Bild zu gross oder kein PNG' });
      try { fs.writeFileSync(LOGOF, buf); } catch (e) { return json(res, 500, { error: 'Schreiben fehlgeschlagen' }); }
      return json(res, 200, { ok: true, logo: logoVer() });
    }
    if (req.method === 'GET' && p === '/api/info') {
      const role = roleOf(String(req.headers['x-pin'] || ''));
      if (role !== 'admin') return json(res, 401, { error: 'PIN' });
      return json(res, 200, { urls: lanUrls(), boardPin: cfg.boardPin, port: cfg.port, publicUrl: pubUrl(), tunnelInfo: tunnelInfo(), logo: logoVer(), recovered: RECOVERED });
    }
    if (req.method === 'GET' && p === '/api/backup') {
      const role = roleOf(String(req.headers['x-pin'] || ''));
      if (role !== 'admin') return json(res, 401, { error: 'PIN' });
      const d = new Date(), z = n => String(n).padStart(2, '0');
      const fn = 'dart-sicherung-' + d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '-' + z(d.getHours()) + z(d.getMinutes()) + '.json';
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="' + fn + '"', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ format: 'dart-sicherung-1', at: Date.now(), cfg: DBS.cfg, res: DBS.res }));
    }
    if (req.method === 'GET' && (p === '/api/autobackups' || p.startsWith('/api/autobackup/'))) {
      if (roleOf(String(req.headers['x-pin'] || '')) !== 'admin') return json(res, 401, { error: 'PIN' });
      if (p === '/api/autobackups') {
        let fl = []; try { fl = fs.readdirSync(BK).filter(f => /^state-[\w-]+\.json$/.test(f)).sort().reverse().slice(0, 48); } catch (e) {}
        const out = fl.map(f => { try { const d = JSON.parse(fs.readFileSync(path.join(BK, f), 'utf8')); let name = ''; try { name = JSON.parse(d.cfg.main.json).name || ''; } catch (e) {} return { file: f, at: fs.statSync(path.join(BK, f)).mtimeMs, results: Object.keys(d.res || {}).length, name }; } catch (e) { return null; } }).filter(Boolean);
        return json(res, 200, out);
      }
      const f = decodeURIComponent(p.slice('/api/autobackup/'.length));
      if (!/^state-[\w-]+\.json$/.test(f)) return json(res, 400, { error: 'Datei' });
      try { const d = JSON.parse(fs.readFileSync(path.join(BK, f), 'utf8')); return json(res, 200, { format: 'dart-sicherung-1', at: fs.statSync(path.join(BK, f)).mtimeMs, cfg: d.cfg || {}, res: d.res || {} }); }
      catch (e) { return json(res, 404, { error: 'nicht lesbar' }); }
    }
    if (req.method === 'POST' && p === '/api/beamer') {
      if (roleOf(String(req.headers['x-pin'] || '')) !== 'admin') return json(res, 401, { error: 'PIN' });
      const ra = String(req.socket.remoteAddress || '');
      const local = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
      return json(res, 200, { started: local && openBeamer(true) });
    }
    if (req.method === 'POST' && p === '/api/pins') {
      const ip = ipOf(req); if (locked(ip)) return json(res, 429, { error: 'zu viele Versuche' });
      const role = roleOf(String(req.headers['x-pin'] || ''));
      if (role !== 'admin') return json(res, 401, { error: 'PIN' });
      let b; try { b = JSON.parse(await readBody(req, 2000)); } catch (e) { return json(res, 400, { error: 'JSON' }); }
      const ok = v => typeof v === 'string' && /^[A-Za-z0-9]{4,12}$/.test(v);
      const na = b.admin ? String(b.admin) : cfg.adminPin, nb = b.board ? String(b.board) : cfg.boardPin;
      if ((b.admin && !ok(na)) || (b.board && !ok(nb))) return json(res, 400, { error: 'PIN: 4 bis 12 Buchstaben oder Ziffern' });
      if (na === nb) return json(res, 400, { error: 'Admin- und Board-PIN muessen verschieden sein' });
      cfg.adminPin = na; cfg.boardPin = nb;
      try { fs.writeFileSync(CF, JSON.stringify(cfg, null, 2)); } catch (e) { log('config.json nicht schreibbar:', e.message); }
      log('PIN geaendert (Turnierleitung).');
      return json(res, 200, { ok: true });
    }
    if (p === '/api/archive' || p.startsWith('/api/archive/')) {
      const role = roleOf(String(req.headers['x-pin'] || ''));
      if (role !== 'admin') return json(res, 401, { error: 'PIN' });
      const AD = path.join(DATA, 'archiv'); try { fs.mkdirSync(AD, { recursive: true }); } catch (e) {}
      if (req.method === 'POST' && p === '/api/archive') {
        let tour = null; try { tour = JSON.parse(DBS.cfg.main.json); } catch (e) {}
        if (!tour) return json(res, 400, { error: 'Kein Turnier' });
        const n = Object.keys(DBS.res).filter(k => k.startsWith(tour.id + '_')).length;
        const d = new Date(), z = x => String(x).padStart(2, '0');
        const fn = 'turnier-' + d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '-' + z(d.getHours()) + z(d.getMinutes()) + '-' + tour.id.replace(/[^A-Za-z0-9]/g, '') + '.json';
        const resx = {}; for (const [k, v] of Object.entries(DBS.res)) if (k.startsWith(tour.id + '_')) resx[k] = v;
        try { fs.writeFileSync(path.join(AD, fn), JSON.stringify({ format: 'dart-sicherung-1', at: Date.now(), cfg: DBS.cfg, res: resx })); } catch (e) { return json(res, 500, { error: 'Schreiben fehlgeschlagen' }); }
        log('Turnier archiviert: ' + fn); return json(res, 200, { ok: true, file: fn, results: n });
      }
      if (req.method === 'GET' && p === '/api/archive') {
        let out = [];
        try {
          out = fs.readdirSync(AD).filter(f => /^turnier-[\w-]+\.json$/.test(f)).sort().reverse().slice(0, 100).map(f => {
            try { const d = JSON.parse(fs.readFileSync(path.join(AD, f), 'utf8')), t = JSON.parse(d.cfg.main.json);
              return { file: f, at: d.at, name: t.name || '', players: (t.players || []).length, results: Object.keys(d.res || {}).length }; } catch (e) { return null; }
          }).filter(Boolean);
        } catch (e) {}
        return json(res, 200, out);
      }
      const m = p.match(/^\/api\/archive\/(turnier-[\w-]+\.json)$/);
      if (req.method === 'GET' && m) {
        try { const b = fs.readFileSync(path.join(AD, m[1])); res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(b); }
        catch (e) { return json(res, 404, { error: 'nicht gefunden' }); }
      }
      return json(res, 404, { error: 'unbekannt' });
    }
    if (req.method === 'GET' && p === '/qr.svg') {
      const t = u.searchParams.get('u') || '';
      if (!/^https?:\/\/[^\s]{3,300}$/.test(t)) { res.writeHead(400); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600' }); return res.end(qrSvg(t));
    }
    if (req.method === 'GET' && p === '/api/viewer-url') {
      const L = lanUrls(), pu = pubUrl();
      return json(res, 200, { url: pu ? pu + '/live' : (L[0] ? L[0].url + '/live' : ''), online: !!pu });
    }
    if (p === '/app-geoeffnet') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end('<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>App eingerichtet</title><body style="font:20px system-ui,sans-serif;background:#e8ece7;color:#1c2a22;text-align:center;padding:18vh 20px"><div style="font-size:48px;color:#1f6e4a">&#10003;</div><h2>Die App ist eingerichtet</h2><p>Dieser Browser-Tab wird nicht mehr gebraucht und kann geschlossen werden.</p></body>'); }
    if (p === '/healthz') { res.writeHead(200); return res.end('ok'); }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Nicht gefunden');
  } catch (e) {
    log('Anfragefehler:', req.method, req.url, e && e.message);
    try { if (!res.headersSent) res.writeHead(500); res.end(); } catch (x) {}
  }
});
server.keepAliveTimeout = 30000; server.headersTimeout = 20000; server.requestTimeout = 30000;
server.on('clientError', (e, s) => { try { s.destroy(); } catch (x) {} });
server.on('error', e => {
  if (e.code === 'EADDRINUSE') { log('Port ' + cfg.port + ' ist schon belegt. Laeuft der Server schon, oder in config.json einen anderen Port eintragen.'); process.exit(2); }
  log('Serverfehler:', e.message);
});
server.listen(cfg.port, '0.0.0.0', () => {
  log('======================================================');
  log(' Dart-Turnier-Server laeuft auf Port ' + cfg.port);
  const L = lanUrls();
  (L.length ? L : [{ name: 'lokal', url: 'http://localhost:' + cfg.port }]).forEach(x => log('  Adresse (' + x.name + '):  ' + x.url));
  log(' Turnierleitung:  ' + (L[0] ? L[0].url : 'http://localhost:' + cfg.port) + '/admin   PIN ' + cfg.adminPin);
  log(' Board-PIN fuer Tablets: ' + cfg.boardPin);
  log('======================================================');
  // Beim ersten Start (von start.bat) die Turnierleitung im Browser oeffnen, PIN gleich mitgeben
  if (process.platform === 'win32' && process.env.DART_OPEN === '1') {
    try { require('child_process').exec('start "" "http://127.0.0.1:' + cfg.port + '/admin?pin=' + encodeURIComponent(cfg.adminPin) + '"'); log(' Turnierleitung wird im Browser geoeffnet ...'); } catch (e) {}
    if (cfg.beamerAuto !== false) setTimeout(() => openBeamer(false), 2500);
  }
});
/* ---------- Oeffentlicher Livestand (nur lesen, nur Loopback; ein Tunnel legt ihn ins Internet) ---------- */
let viewJson = '', viewGz = null, viewEtag = '', viewV = -1;
function viewSnap() {
  if (viewV === ver) return;
  const live = {}; for (const [k, v] of Object.entries(DBS.live)) { const { state, ...rest } = v; live[k] = rest; }
  viewJson = JSON.stringify({ cfg: DBS.cfg, res: DBS.res, live });
  viewGz = zlib.gzipSync(viewJson, { level: 1 }); viewEtag = '"v' + ver + '"'; viewV = ver;
}
const pub = http.createServer((req, res) => {
  try {
    const p = new URL(req.url, 'http://x').pathname, ae = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
    if (p === '/') { res.writeHead(302, { Location: '/live' }); return res.end(); }
    if (p === '/live') {
      index(); const h = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' };
      if (ae) { h['Content-Encoding'] = 'gzip'; res.writeHead(200, h); return res.end(INDEXPGZ); }
      res.writeHead(200, h); return res.end(INDEXP);
    }
    if (p === '/api/snapshot') {
      pollSeen.set(String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress) + '|' + String(req.headers['user-agent'] || '').slice(0, 60), Date.now()); presenceSoon();
      viewSnap();
      if (req.headers['if-none-match'] === viewEtag) { res.writeHead(304, { ETag: viewEtag, 'Cache-Control': 'no-cache' }); return res.end(); }
      const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', ETag: viewEtag };
      if (ae) { h['Content-Encoding'] = 'gzip'; res.writeHead(200, h); return res.end(viewGz); }
      res.writeHead(200, h); return res.end(viewJson);
    }
    if (p === '/qr.svg') {
      const t = new URL(req.url, 'http://x').searchParams.get('u') || '';
      if (!/^https?:\/\/[^\s]{3,300}$/.test(t)) { res.writeHead(400); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600' }); return res.end(qrSvg(t));
    }
    if (p === '/healthz') { res.writeHead(200); return res.end('ok'); }
    if (p === '/logo') return sendLogo(res);
    res.writeHead(404); res.end();
  } catch (e) { try { if (!res.headersSent) res.writeHead(500); res.end(); } catch (x) {} }
});
pub.keepAliveTimeout = 30000; pub.headersTimeout = 20000; pub.requestTimeout = 20000;
pub.on('clientError', (e, s) => { try { s.destroy(); } catch (x) {} });
pub.on('error', e => log('Online-Livestand: Port ' + cfg.publicPort + ' nicht nutzbar (' + e.code + '). In config.json "publicPort" aendern.'));
pub.listen(cfg.publicPort, '127.0.0.1');
setInterval(presenceSoon, 5000);

/* ---------- Beamer-Fenster auf dem zweiten Bildschirm (nur Windows) ---------- */
function openBeamer(immer) {
  const ps1 = path.join(ROOT, 'beamer-oeffnen.ps1');
  if (process.platform !== 'win32' || !fs.existsSync(ps1)) return false;
  try {
    require('child_process').exec('powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + ps1 + '" -Url "http://127.0.0.1:' + cfg.port + '/beamer"' + (immer ? ' -Immer' : ''), { windowsHide: true },
      e => { if (e) log('Beamer-Fenster konnte nicht geoeffnet werden:', e.message); });
    if (!immer) log(' Beamer-Ansicht: wird auf dem zweiten Bildschirm geoeffnet (falls angeschlossen).');
    return true;
  } catch (e) { return false; }
}
/* ---------- Tunnel (cloudflared, optional) ---------- */
const { spawn } = require('child_process');
let tunnelUrl = '', tState = cfg.tunnel === false || cfg.publicUrl ? 'off' : 'starting', tTry = 0;
const pubUrl = () => cfg.publicUrl || tunnelUrl;
function tunnelInfo() {
  if (cfg.publicUrl || tunnelUrl) return '';
  return tState === 'missing' ? 'Online-Livestand aus: cloudflared fehlt (siehe LIESMICH, Abschnitt Online-Livestand).'
    : tState === 'starting' ? 'Online-Tunnel startet ... (die Seite aktualisiert sich selbst).' : '';
}
// Der Tunnel laeuft als eigenstaendiger Prozess weiter, wenn der Server abstuerzt und
// von start.bat neu gestartet wird. So bleibt die Online-Adresse (QR-Codes!) gleich.
const TF = path.join(DATA, 'tunnel.json'), TLOG = path.join(LOGD, 'cloudflared.log');
let tPid = 0, tWatch = null;
function pidAlive(pid) { if (!(pid > 0) || pid === process.pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
function isCloudflared(pid) {
  try {
    if (process.platform === 'win32') return /cloudflared/i.test(require('child_process').execSync('tasklist /FI "PID eq ' + pid + '" /NH', { windowsHide: true }).toString());
    return /cloudflared/.test(fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8'));
  } catch (e) { return false; }
}
function tunnelWatch() {
  clearInterval(tWatch);
  tWatch = setInterval(() => {
    if (tPid && pidAlive(tPid)) return;
    clearInterval(tWatch); tPid = 0;
    if (tunnelUrl) log('Online-Tunnel beendet, starte neu (neue Adresse) ...');
    tunnelUrl = ''; tState = 'starting'; try { fs.unlinkSync(TF); } catch (e) {}
    setTimeout(startTunnel, Math.min(60000, 5000 * (++tTry)));
  }, 15000);
}
function startTunnel() {
  if (cfg.tunnel === false || cfg.publicUrl) return;
  // 1) Laeuft noch ein Tunnel vom letzten Serverstart? Dann weiterbenutzen.
  try {
    const t = JSON.parse(fs.readFileSync(TF, 'utf8'));
    if (t && t.pid && t.url && t.port === cfg.publicPort && pidAlive(t.pid) && isCloudflared(t.pid)) {
      tPid = t.pid; tunnelUrl = t.url; tState = 'ok'; tTry = 0;
      log('Online-Livestand bereit (Tunnel laeuft weiter, gleiche Adresse): ' + tunnelUrl + '/live');
      tunnelWatch(); return;
    }
  } catch (e) {}
  // 2) Neuen Tunnel starten, unabhaengig vom Server-Prozess
  const exe = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared', loc = path.join(ROOT, exe);
  const bin = fs.existsSync(loc) ? loc : exe;
  let p, out; tState = 'starting';
  try {
    out = fs.openSync(TLOG, 'w');
    p = spawn(bin, ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:' + cfg.publicPort], { windowsHide: true, detached: true, stdio: ['ignore', out, out] });
  } catch (e) { tState = 'missing'; log('Online-Livestand: cloudflared konnte nicht gestartet werden:', e.message); return; }
  try { fs.closeSync(out); } catch (e) {}
  p.on('error', e => {
    tPid = 0; clearInterval(tWatch);
    if (e.code === 'ENOENT') { tState = 'missing'; log('Online-Livestand: cloudflared nicht gefunden. Optional, siehe LIESMICH. Der Livestand laeuft weiter im WLAN.'); }
    else log('Online-Livestand-Fehler:', e.message);
  });
  p.unref(); tPid = p.pid;
  const myPid = p.pid;
  let n = 0;
  const poll = setInterval(() => {
    // Nur fuer den eigenen cloudflared-Prozess zustaendig; wurde inzwischen neu gestartet, aufhoeren
    if (tState === 'missing' || !myPid || tPid !== myPid) return clearInterval(poll);
    let txt = ''; try { txt = fs.readFileSync(TLOG, 'utf8'); } catch (e) {}
    const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(txt);
    if (m) {
      clearInterval(poll); tunnelUrl = m[0]; tState = 'ok'; tTry = 0;
      try { fs.writeFileSync(TF, JSON.stringify({ pid: tPid, url: tunnelUrl, port: cfg.publicPort, at: Date.now() })); } catch (e) {}
      log('Online-Livestand bereit: ' + tunnelUrl + '/live');
    } else if (++n > 120) { clearInterval(poll); log('Online-Tunnel: keine Adresse erhalten (Internet?). Neuer Versuch ...'); if (myPid > 0 && myPid !== process.pid) { try { process.kill(myPid); } catch (e) {} } }
  }, 1000);
  tunnelWatch();
}
setTimeout(startTunnel, 1500);

// Energiesparmodus verhindern, solange der Server laeuft (nur Windows, ohne Administratorrechte).
// Ein kleines PowerShell-Hilfsprogramm (data\wach.ps1) meldet alle 30 s "System und Bildschirm
// werden gebraucht" und endet von selbst, sobald dieser Server-Prozess nicht mehr laeuft.
// Faellt es aus, startet der Server es nach einer Minute neu.
let wachOk = false, wachFehl = 0;
function wachStart() {
  try {
    const f = path.join(DATA, 'wach.ps1');
    fs.writeFileSync(f, [
      'param([int]$P)',
      '$s = Add-Type -PassThru -Name W -Namespace D -MemberDefinition \'[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);\'',
      'while (Get-Process -Id $P -ErrorAction SilentlyContinue) {',
      '  $null = $s::SetThreadExecutionState([uint32]2147483651)',
      '  [Console]::Out.WriteLine("WACH"); [Console]::Out.Flush()',
      '  Start-Sleep -Seconds 30',
      '}',
      '$null = $s::SetThreadExecutionState([uint32]2147483648)'
    ].join('\r\n'));
    const w = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', f, '-P', String(process.pid)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    w.stdout.on('data', d => { if (!wachOk && String(d).includes('WACH')) { wachOk = true; log(' Energiesparmodus und Bildschirmschoner sind aus, solange der Server laeuft.'); } });
    const neu = () => { if (wachOk) log('Energiesparmodus-Sperre unterbrochen, starte sie neu ...'); wachOk = false; if (++wachFehl === 3) log('ACHTUNG: Energiesparmodus-Sperre klappt nicht. Bitte in Windows den Energiesparmodus fuer den Turniertag ausschalten.'); setTimeout(wachStart, 60000); };
    w.on('error', neu); w.on('exit', neu);
  } catch (e) { }
}
if (process.platform === 'win32' && cfg.wachHalten !== false) wachStart();

function bye() { log('Server wird beendet, speichere ...'); dirty = true; saveNow(); process.exit(0); }
process.on('SIGINT', bye); process.on('SIGTERM', bye);
