// Dauertest: 50 Spieler, 8 Gruppen, 8 Tablets im Browser, 70 simulierte Handy-Zuschauer,
// Leitung + Beamer offen, ein harter Server-Abbruch nach ~60 Min. Misst jede Minute.
const { chromium } = require('playwright'); const { execSync } = require('child_process'); const fs = require('fs'); const path = require('path');
const OUT = path.resolve(process.argv[2] || 'out'); const MAXMIN = +(process.argv[3] || 170); const ROOT = path.resolve(process.argv[4] || '../Dart-Turnier');
fs.mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms)); const T0 = Date.now(); const min = () => (Date.now() - T0) / 60000;
const LOG = []; const log = (...a) => { const l = '[' + min().toFixed(1).padStart(6) + ' min] ' + a.join(' '); console.log(l); LOG.push(l) };
const BASE = h => 'http://' + h + ':8080';
const sh = c => { try { return execSync('powershell -NoProfile -Command "' + c + '"', { windowsHide: true, timeout: 20000 }).toString().trim() } catch (e) { return '' } };
const serverPid = () => (sh('(Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue).OwningProcess') || '').split(/\s+/)[0];
const fsize = f => { try { return fs.statSync(f).size } catch (e) { return 0 } };
const errs = []; let crashDone = false, done = false, stopReason = '';
const stats = { turns: 0, games: 0, spec: { req: 0, ok: 0, n304: 0, fail: 0, bytes: 0, ms: [] } };
const csv = ['minute,server_rss_mb,server_cpu_s,healthz_ms,snapshot_ms,snapshot_kb,state_kb,backups,serverlog_kb,results,live,heap_leitung_mb,heap_beamer_mb,heap_tablet1_mb,dom_leitung,spec_req,spec_fail,spec_p95_ms'];
function pushProgress(final) {
  try {
    fs.writeFileSync(OUT + '/dauertest.csv', csv.join('\n') + '\n');
    fs.writeFileSync(OUT + '/verlauf.txt', LOG.join('\n') + '\n');
    fs.writeFileSync(OUT + '/status.json', JSON.stringify({ minute: +min().toFixed(1), final: !!final, stopReason, turns: stats.turns, games: stats.games, errors: errs.slice(0, 50), spec: { req: stats.spec.req, ok: stats.spec.ok, n304: stats.spec.n304, fail: stats.spec.fail, mb: +(stats.spec.bytes / 1e6).toFixed(1) } }, null, 2));
    if (process.env.PUSH_URL) execSync('git add -A && git commit -q -m "Dauertest Minute ' + min().toFixed(0) + '" && git push -q -f "' + process.env.PUSH_URL + '" HEAD:dauertest-ergebnis', { cwd: OUT, stdio: 'ignore' });
  } catch (e) { console.log('Push-Fehler', e.message) }
}
(async () => {
  try { execSync('git init -q -b dauertest-ergebnis && git config user.name github-actions && git config user.email actions@github.com', { cwd: OUT }) } catch (e) {}
  const b = await chromium.launch({ args: ['--enable-precise-memory-info'] });
  const ca = await b.newContext({ viewport: { width: 1400, height: 1000 } }); await ca.addInitScript(() => { localStorage.setItem('dartpin', '111111') });
  const a = await ca.newPage(); a.on('pageerror', e => errs.push('Leitung: ' + e.message)); await a.goto(BASE('127.0.0.1') + '/admin'); await a.waitForTimeout(2000);
  const names = Array.from({ length: 50 }, (_, i) => 'Spieler ' + String(i + 1).padStart(2, '0'));
  await a.evaluate(n => { S.ttext = n.join('\n'); S.tmode = 'gk'; S.tgroups = '8'; S.tboards = 8; S.tadv = 4; S.tdraw = true; S.legs = 2; S.tname = 'Dauertest 50'; createTour() }, names); await a.waitForTimeout(1500);
  await a.evaluate(() => setOpt('third', true)); await a.waitForTimeout(500);
  const bm = await b.newPage(); bm.on('pageerror', e => errs.push('Beamer: ' + e.message)); await bm.setViewportSize({ width: 1920, height: 1080 }); await bm.goto(BASE('127.0.0.10') + '/beamer'); await bm.waitForTimeout(1500);
  // Live-Auslosung in normalem Tempo
  for (let i = 0; i < 50; i++) { await a.evaluate(() => drawStep(1)); await sleep(400) }
  await a.evaluate(() => drawFinish()); await sleep(2000); log('Auslosung fertig:', await a.evaluate(() => S.tour.groups.map(g => g.p.length).join('/')));
  await bm.screenshot({ path: OUT + '/beamer-start.png' });
  // 8 Tablets, jedes mit eigener Adresse (wie eigene Geraete)
  const cb = await b.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true }); await cb.addInitScript(() => { localStorage.setItem('dartpin', '222222') });
  const T = []; for (let i = 1; i <= 8; i++) { const p = await cb.newPage(); p.on('pageerror', e => errs.push('Tablet ' + i + ': ' + e.message)); await p.goto(BASE('127.0.0.' + (i + 1)) + '/board/' + i); T.push(p) }
  await sleep(3000);
  const bad = new Set([169, 168, 166, 165, 163, 162, 159]);
  async function tablet(p, idx) {
    while (!done) {
      try {
        const s = await p.evaluate(() => { const g = S.g; const btn = t => [...document.querySelectorAll('button')].some(b => b.offsetParent && b.innerText.trim() === t);
          return g ? { g: 1, pre: !!g.pre, done: !!g.done, pend: g.pend !== null && g.pend !== undefined, rem: g.rem[g.cur], next: btn('Nächstes Match') } : { g: 0, start: btn('Spiel starten') } });
        if (!s.g) { if (s.start) { await p.click('button:text-is("Spiel starten")'); await sleep(800) } else await sleep(5000); continue }
        if (s.done) { stats.games++; await sleep(3000); if (s.next) await p.click('button:text-is("Nächstes Match")'); else await p.evaluate(() => { S.g = null; tab('tour') }); await sleep(1500); continue }
        if (s.pre) { await p.click('button:has-text("beginnt") >> nth=0'); await sleep(800); continue }
        if (s.pend) { await p.click('text=Ja, Doppel'); await sleep(600); continue }
        const r = s.rem; let v;
        if (r <= 170 && !bad.has(r) && (r <= 40 ? Math.random() < 0.6 : Math.random() < 0.3)) v = r;
        else { v = 45 + Math.floor(Math.random() * 96); if (v >= r - 1) v = Math.max(0, r - 2 - Math.floor(Math.random() * 20)); if (r - v === 1) v = Math.max(0, v - 1) }
        for (const ch of String(v)) await p.click('.pad button:text-is("' + ch + '")');
        await p.click('.pad .ok'); stats.turns++;
        await sleep(3500 + Math.random() * 4000);
      } catch (e) { if (!/Target closed|has been closed/.test(e.message)) { log('Tablet', idx, 'Hinweis:', e.message.split('\n')[0].slice(0, 120)) } await sleep(3000) }
    }
  }
  // 70 Handy-Zuschauer ueber den oeffentlichen Port (wie aus dem Internet), alle 5 s
  async function viewer() { let tag = ''; await sleep(Math.random() * 5000);
    while (!done) { const t = Date.now(); stats.spec.req++;
      try { const r = await fetch('http://127.0.0.1:8081/api/snapshot', { headers: tag ? { 'if-none-match': tag } : {} });
        if (r.status === 200) { const buf = await r.arrayBuffer(); stats.spec.bytes += buf.byteLength; tag = r.headers.get('etag') || ''; stats.spec.ok++ } else if (r.status === 304) stats.spec.n304++; else stats.spec.fail++;
        stats.spec.ms.push(Date.now() - t) } catch (e) { stats.spec.fail++ }
      await sleep(5000) } }
  // Leitung: K.-o. starten, wenn die Gruppen fertig sind
  async function leitung() {
    while (!done) {
      await sleep(10000);
      try {
        const st = await a.evaluate(() => { const t = S.tour; if (!t) return {}; const gdone = t.groups.every(g => g.matches.every(m => m.done)); const fin = t.rounds ? t.rounds[t.rounds.length - 1][0] : null;
          return { gdone, ko: !!t.rounds, fin: !!(fin && fin.done && (!t.p3 || t.p3.done)), res: Object.keys(S.res).length } });
        if (st.gdone && !st.ko) { log('Gruppenphase fertig, starte K.-o. Ergebnisse:', st.res); await a.evaluate(() => { const N = koNR(S.tour); if (N >= 3) { for (const b of [1, 3, 5, 7]) setKoB(2, b, false); for (const b of [3, 4, 5, 6, 7, 8]) setKoB(1, b, false) } }); await sleep(1500); log('Boards pro Runde: VF', await a.evaluate(() => koList(S.tour, koNR(S.tour) - 3).join(',')), 'HF', await a.evaluate(() => koList(S.tour, koNR(S.tour) - 2).join(','))); await a.evaluate(() => startKO()); await sleep(1500);
          await a.evaluate(() => { setLvB(7, true); setLvB(8, true) }); log('Vollbild-Livestand auf Board 7 und 8 eingeschaltet');
          const wl = await a.evaluate(() => wkList(S.tour).slice(0, 6).map(x => x.i));
          for (const i of wl) { await a.evaluate(i => wkShow(i), i); await sleep(4000) }
          const wkOk = await bm.evaluate(() => !!document.getElementById('wk')).catch(() => false);
          await bm.screenshot({ path: OUT + '/beamer-walkon.png' }).catch(() => {});
          await a.evaluate(() => wkStop()); await sleep(2000);
          log('Walk-on: ' + wl.length + ' Spieler gezeigt, Beamer-Overlay sichtbar: ' + wkOk + ', nach Beenden weg: ' + await bm.evaluate(() => !document.getElementById('wk')).catch(() => false)) }
        if (st.fin) { done = true; stopReason = 'Turnier fertig'; log('Turnier fertig. Sieger:', await a.evaluate(() => { const t = S.tour, f = t.rounds[t.rounds.length - 1][0]; return t.players[f.w] })) }
      } catch (e) { log('Leitung Hinweis:', e.message.slice(0, 120)) }
      if (min() > MAXMIN) { done = true; stopReason = 'Zeitlimit ' + MAXMIN + ' Min erreicht' }
    }
  }
  // Messung jede Minute
  let cpuPrev = 0;
  async function messen() {
    let lastPush = 0;
    while (!done) {
      try {
        const pid = serverPid(); const pr = pid ? [sh('(Get-Process -Id ' + pid + ').WorkingSet64'), sh('[int](Get-Process -Id ' + pid + ').TotalProcessorTime.TotalSeconds')] : ['0', '0'];
        let t = Date.now(), hz = -1; try { const r = await fetch(BASE('127.0.0.1') + '/healthz'); if (r.ok) hz = Date.now() - t } catch (e) {}
        t = Date.now(); let sm = -1, skb = 0; try { const r = await fetch('http://127.0.0.1:8081/api/snapshot'); const bf = await r.arrayBuffer(); sm = Date.now() - t; skb = bf.byteLength / 1024 } catch (e) {}
        const heap = async pg => { try { return await pg.evaluate(() => performance.memory ? performance.memory.usedJSHeapSize / 1048576 : 0) } catch (e) { return -1 } };
        const ad = await a.evaluate(() => ({ res: Object.keys(S.res).length, live: Object.keys(S.live).length, dom: document.getElementsByTagName('*').length })).catch(() => ({}));
        const ms = stats.spec.ms.splice(0).sort((x, y) => x - y); const p95 = ms.length ? ms[Math.floor(ms.length * 0.95)] : 0;
        const bk = (() => { try { return fs.readdirSync(path.join(ROOT, 'data', 'backups')).length } catch (e) { return 0 } })();
        csv.push([min().toFixed(1), (+pr[0] / 1048576).toFixed(1), (+pr[1]).toFixed(1), hz, sm, skb.toFixed(1), (fsize(path.join(ROOT, 'data', 'state.json')) / 1024).toFixed(1), bk, (fsize(path.join(ROOT, 'logs', 'server.log')) / 1024).toFixed(1), ad.res, ad.live,
          (await heap(a)).toFixed(1), (await heap(bm)).toFixed(1), (await heap(T[0])).toFixed(1), ad.dom, stats.spec.req, stats.spec.fail, p95].join(','));
      } catch (e) { log('Messung Hinweis:', e.message.slice(0, 100)) }
      if (!crashDone && min() > 60) {
        crashDone = true; const pid = serverPid(); log('Harter Abbruch des Servers, PID', pid);
        try { execSync('taskkill /F /PID ' + pid) } catch (e) {}
        let back = false; const t = Date.now(); for (let i = 0; i < 40 && !back; i++) { await sleep(1000); try { back = (await fetch(BASE('127.0.0.1') + '/healthz')).ok } catch (e) {} }
        log('Server wieder da:', back, 'nach', ((Date.now() - t) / 1000).toFixed(0), 's');
      }
      if (Date.now() - lastPush > 15 * 60000) { lastPush = Date.now(); log('Zwischenstand: Spiele', stats.games, 'Aufnahmen', stats.turns, 'JS-Fehler', errs.length); await bm.screenshot({ path: OUT + '/beamer-aktuell.png' }).catch(() => {}); pushProgress(false) }
      await sleep(60000);
    }
  }
  await Promise.all([...T.map((p, i) => tablet(p, i + 1)), ...Array.from({ length: 70 }, viewer), leitung(), messen()]);
  log('Ende:', stopReason, '| Spiele', stats.games, '| Aufnahmen', stats.turns, '| JS-Fehler', errs.length);
  const fin = await a.evaluate(() => { const t = S.tour; const all = t.groups.reduce((s, g) => s + g.matches.length, 0); return { gruppenspiele: all, ergebnisse: Object.keys(S.res).length, ko: t.rounds ? t.rounds.map(r => r.filter(m => m.done).length + '/' + r.length).join(' ') : '-', p3: t.p3 ? !!t.p3.done : null } }).catch(e => ({ fehler: e.message }));
  log('Stand:', JSON.stringify(fin));
  await a.screenshot({ path: OUT + '/leitung-ende.png' }).catch(() => {}); await bm.screenshot({ path: OUT + '/beamer-ende.png' }).catch(() => {});
  await T[0].screenshot({ path: OUT + '/tablet1-ende.png' }).catch(() => {});
  try { fs.copyFileSync(path.join(ROOT, 'logs', 'server.log'), OUT + '/server.log') } catch (e) {}
  pushProgress(true); await b.close(); process.exit(0);
})().catch(e => { log('ABBRUCH', e.message); stopReason = 'Abbruch: ' + e.message; pushProgress(true); process.exit(1) });
