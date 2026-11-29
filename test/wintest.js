// Windows-Test: komplettes Turnier gegen den mit start.bat gestarteten Server,
// inklusive hartem Abbruch des Servers (start.bat muss ihn selbst neu starten).
const { chromium } = require('playwright'); const { execSync } = require('child_process'); const fs = require('fs');
const OUT = process.argv[2] || 'out'; fs.mkdirSync(OUT, { recursive: true });
const R = []; const ok = (name, pass, info) => { R.push({ name, pass: !!pass, info: info === undefined ? '' : String(info) }); console.log((pass ? 'OK   ' : 'FEHL ') + name + (info !== undefined ? ' -> ' + info : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const BASE = h => 'http://' + h + ':8080';
(async () => {
  const b = await chromium.launch(); const errs = [];
  try {
    const ca = await b.newContext({ viewport: { width: 1400, height: 1000 } }); await ca.addInitScript(() => { localStorage.setItem('dartpin', '111111') });
    const a = await ca.newPage(); a.on('pageerror', e => errs.push('Leitung: ' + e.message)); await a.goto(BASE('127.0.0.1') + '/admin'); await a.waitForTimeout(2000);
    ok('Leitung angemeldet', await a.evaluate(() => ROLE) === 'admin');
    const bm = await b.newPage(); bm.on('pageerror', e => errs.push('Beamer: ' + e.message)); await bm.setViewportSize({ width: 1920, height: 1080 }); await bm.goto(BASE('127.0.0.10') + '/beamer'); await bm.waitForTimeout(1500); await bm.evaluate(() => { BHOLD = true });
    const names = Array.from({ length: 24 }, (_, i) => 'Spieler ' + String(i + 1).padStart(2, '0'));
    await a.evaluate(n => { S.ttext = n.join('\n'); S.tmode = 'gk'; S.tgroups = '4'; S.tboards = 4; S.tadv = 2; S.tdraw = false; S.legs = 2; S.tname = 'Windows-Test'; createTour() }, names); await a.waitForTimeout(1500);
    await a.evaluate(() => setOpt('third', true)); await a.waitForTimeout(500);
    ok('Turnier angelegt', await a.evaluate(() => S.tour && S.tour.players.length), 24);
    await bm.waitForTimeout(2500); await bm.screenshot({ path: OUT + '/beamer-aufruf.png' });
    const cb = await b.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true }); await cb.addInitScript(() => { localStorage.setItem('dartpin', '222222') });
    const T = []; for (let i = 1; i <= 4; i++) { const p = await cb.newPage(); p.on('pageerror', e => errs.push('Tablet ' + i + ': ' + e.message)); await p.goto(BASE('127.0.0.' + (i + 1)) + '/board/' + i); T.push(p) } await sleep(3000);
    const turn = async (p, v) => { for (const ch of String(v)) await p.click('.pad button:text-is("' + ch + '")'); await p.click('.pad .ok'); await p.waitForTimeout(120) };
    const play = async p => { for (let g = 0; g < 80; g++) { const s = await p.evaluate(() => S.g ? ({ done: S.g.done, cur: S.g.cur, rem: S.g.rem.slice(), pend: S.g.pend }) : { done: true }); if (s.done) return;
      if (s.pend !== null && s.pend !== undefined) { await p.click('text=Ja, Doppel'); await p.waitForTimeout(100); continue }
      if (s.cur === 0) { const v = s.rem[0] > 180 ? 180 : s.rem[0]; await turn(p, v) } else await turn(p, 26) } };
    for (const p of T) { await p.click('text=Spiel starten'); await p.waitForTimeout(300); await p.click('button:has-text("beginnt") >> nth=0'); await p.waitForTimeout(300) }
    await sleep(1500); await bm.evaluate(() => { BCUR = null; BP = bmPages(S.tour).findIndex(p => p.k === 'a'); render() }); await bm.waitForTimeout(800); await bm.screenshot({ path: OUT + '/beamer-alle-boards.png' });
    ok('4 Spiele live', await a.evaluate(() => Object.keys(S.live).length), 4);
    for (const p of T) await play(p); await sleep(2500);
    ok('4 Tablet-Ergebnisse angekommen', await a.evaluate(() => Object.keys(S.res).length) === 4, await a.evaluate(() => Object.keys(S.res).length));
    await T[0].screenshot({ path: OUT + '/tablet-nach-spiel.png' });
    await a.evaluate(async () => { const t = S.tour, ps = []; t.groups.forEach((g, gi) => g.matches.forEach((m, i) => { const k = t.id + '_g' + gi + '-' + i; if (!S.res[k]) ps.push(setRes(k, 2, i % 3 ? 0 : 1)) })); await Promise.all(ps) }); await sleep(2500);
    await a.evaluate(() => startKO()); await sleep(2000);
    ok('K.-o. gestartet', await a.evaluate(() => S.tour.rounds && S.tour.rounds.map(r => r.length).join('-')));
    await a.evaluate(async () => { const t = S.tour; for (const [i, m] of t.rounds[0].entries()) if (!m.done) await setRes(t.id + '_k' + t.ke + '_0-' + i, 2, i % 2) }); await sleep(2000);
    for (const p of T) await p.reload(); await sleep(3500);
    await T[0].click('text=Spiel starten'); await T[0].waitForTimeout(300); await T[0].click('button:has-text("beginnt") >> nth=0'); await T[0].waitForTimeout(300);
    for (const v of [100, 85, 140]) await turn(T[0], v);
    await sleep(1500); await bm.evaluate(() => { BP = bmPages(S.tour).findIndex(p => p.k === 'L'); render() }); await bm.waitForTimeout(800); await bm.screenshot({ path: OUT + '/beamer-halbfinale.png' });
    const before = await a.evaluate(() => Object.keys(S.res).length);
    const info = async () => { try { const r = await fetch(BASE('127.0.0.1') + '/api/info', { headers: { 'x-pin': '111111' } }); return (await r.json()).publicUrl || '' } catch (e) { return '' } };
    let url1 = ''; for (let i = 0; i < 60 && !url1; i++) { url1 = await info(); if (!url1) await sleep(2000) }
    ok('Online-Adresse vor dem Absturz', !!url1, url1);
    // --- harter Abbruch: nur den Server-Prozess (Port 8080) beenden; start.bat startet ihn neu
    const pid = execSync('powershell -NoProfile -Command "(Get-NetTCPConnection -LocalPort 8080 -State Listen).OwningProcess"').toString().trim().split(/\s+/)[0];
    execSync('taskkill /F /PID ' + pid); ok('Server hart beendet (PID ' + pid + ')', true);
    await sleep(1500); await turn(T[0], 60);
    ok('Tablet zeigt Verbindungsabbruch', /KEINE VERBINDUNG/i.test(await T[0].evaluate(() => document.body.innerText)));
    await T[0].screenshot({ path: OUT + '/tablet-offline.png' });
    let back = false; for (let i = 0; i < 30 && !back; i++) { await sleep(1000); try { const r = await fetch(BASE('127.0.0.1') + '/healthz'); back = r.ok } catch (e) {} }
    ok('start.bat hat den Server neu gestartet', back);
    await sleep(8000);
    let url2 = ''; for (let i = 0; i < 30 && !url2; i++) { url2 = await info(); if (!url2) await sleep(2000) }
    ok('Online-Adresse nach dem Neustart gleich', url1 && url1 === url2, url2);
    let reach = false; for (let i = 0; i < 20 && !reach && url2; i++) { try { const r = await fetch(url2 + '/api/snapshot'); reach = r.ok } catch (e) {} if (!reach) await sleep(3000) }
    ok('Online-Livestand nach dem Neustart aus dem Internet erreichbar', reach);
    ok('Ergebnisse nach Neustart vollständig', await a.evaluate(() => Object.keys(S.res).length) === before, before + ' -> ' + await a.evaluate(() => Object.keys(S.res).length));
    ok('Tablet wieder verbunden, Postausgang leer', await T[0].evaluate(() => NET.pend === 0 && NET.conn), JSON.stringify(await T[0].evaluate(() => ({ pend: NET.pend, conn: NET.conn }))));
    const lv = await a.evaluate(() => { const x = S.live[1]; return x && x.rem }); ok('Halbfinale-Stand auf dem Server inkl. Wurf während Ausfall', lv && lv.join('/'), lv && lv.join('/'));
    await T[0].reload(); await sleep(3500); ok('Tablet nach Neu-Laden wieder im Spiel', await T[0].evaluate(() => !!S.g && !S.g.done));
    await play(T[0]); await sleep(2000);
    for (let k = 0; k < 2; k++) { await a.evaluate(async () => { const t = S.tour, ps = []; t.rounds.forEach((rd, r) => rd.forEach((m, i) => { if (!m.done && typeof m.a === 'number' && typeof m.b === 'number') ps.push(setRes(t.id + '_k' + t.ke + '_' + r + '-' + i, 2, 1)) })); if (t.p3 && !t.p3.done && typeof t.p3.a === 'number') ps.push(setRes(t.id + '_k' + t.ke + '_-1-0', 2, 0)); await Promise.all(ps) }); await sleep(2000) }
    const fin = await a.evaluate(() => { const t = S.tour, f = t.rounds[t.rounds.length - 1][0]; return f.done ? t.players[f.w] : '' });
    ok('Turnier bis zum Sieger durchgespielt', !!fin, fin);
    await bm.evaluate(() => { BP = bmPages(S.tour).findIndex(p => p.k === 'p'); render() }); await bm.waitForTimeout(800); await bm.screenshot({ path: OUT + '/beamer-siegerehrung.png' });
    await a.screenshot({ path: OUT + '/leitung.png' });
  } catch (e) { ok('Testablauf', false, e.message) }
  ok('Keine JavaScript-Fehler', errs.length === 0, errs.join(' | '));
  fs.writeFileSync(OUT + '/ergebnis.json', JSON.stringify(R, null, 2));
  await b.close();
})();
