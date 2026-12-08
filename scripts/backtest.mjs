// Backtest: predice cada partido ya jugado del caché usando solo partidos anteriores
// y mide el acierto. Uso: node scripts/backtest.mjs [--grid]
import fs from 'node:fs/promises';
import path from 'node:path';
import { predict, PARAMS, dist } from './engine.mjs';
import { teamProfile, pick } from './perfil.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CACHE = path.join(ROOT, 'data', 'cache');
const N_HIST = 16, MIN_PREV = 5;
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');

export async function loadCases() {
  const files = (await fs.readdir(CACHE)).filter(f => f.endsWith('.json'));
  const byLg = {};
  for (const f of files) {
    const g = JSON.parse(await fs.readFile(path.join(CACHE, f), 'utf8'));
    if (!g.completo || g.stats?.length !== 2 || !g.fecha) continue;
    (byLg[f.split('-')[0]] ||= []).push(g);
  }
  const cases = [];
  for (const [lg, games] of Object.entries(byLg)) {
    games.sort((a, b) => new Date(a.fecha) - new Date(b.fecha));
    games.forEach((g, i) => {
      const prev = games.slice(0, i).filter(x => new Date(x.fecha) < new Date(g.fecha));
      const loc = g.equipos.find(e => e.local), vis = g.equipos.find(e => !e.local);
      if (!loc || !vis) return;
      const hist = id => prev.filter(x => x.equipos.some(e => e.id == id)).reverse().slice(0, N_HIST);
      const gh = hist(loc.id), ga = hist(vis.id);
      if (gh.length < MIN_PREV || ga.length < MIN_PREV) return;
      const ph = teamProfile(loc.id, gh), pa = teamProfile(vis.id, ga);
      if (!ph || !pa) return;
      // Promedios de la liga con los partidos anteriores
      const sums = { g: 0, c: 0, s: 0, t: 0, f: 0, k: 0 }; let n = 0;
      for (const x of prev.slice(-120)) for (const t of x.stats) {
        const e = x.equipos.find(q => q.id == t.id); if (!e) continue; n++;
        sums.g += e.goles; sums.c += pick(t.s, 'wonCorners') ?? 0; sums.s += pick(t.s, 'shotsOnTarget') ?? 0;
        sums.t += pick(t.s, 'totalShots') ?? 0; sums.f += pick(t.s, 'foulsCommitted') ?? 0; sums.k += (pick(t.s, 'yellowCards') ?? 0) + (pick(t.s, 'redCards') ?? 0);
      }
      const liga = Object.fromEntries(Object.entries(sums).map(([k, v]) => [k, v / n]));
      const st = id => g.stats.find(t => t.id == id)?.s || {};
      const sl = st(loc.id), sv = st(vis.id);
      const both = k => (pick(sl, k) ?? 0) + (pick(sv, k) ?? 0);
      const real = { gl: loc.goles, gv: vis.goles, corners: both('wonCorners'), arco: both('shotsOnTarget'), tiros: both('totalShots'),
        faltas: both('foulsCommitted'), tarjetas: both('yellowCards') + both('redCards'),
        lado: { local: { goles: loc.goles, corners: pick(sl, 'wonCorners'), arco: pick(sl, 'shotsOnTarget'), tarjetas: (pick(sl, 'yellowCards') ?? 0) + (pick(sl, 'redCards') ?? 0) },
                visita: { goles: vis.goles, corners: pick(sv, 'wonCorners'), arco: pick(sv, 'shotsOnTarget'), tarjetas: (pick(sv, 'yellowCards') ?? 0) + (pick(sv, 'redCards') ?? 0) } } };
      const arcoJug = {};
      for (const r of g.jugadores) for (const p of r.lista) if (p.titular || p.entro) arcoJug[norm(p.nombre)] = pick(p.s, 'shotsOnTarget') ?? 0;
      const h = { ...ph, ...ph.casa, ataque: 1, defensa: 1 }, a = { ...pa, ...pa.fuera, ataque: 1, defensa: 1 };
      h.n = ph.casa.n; a.n = pa.fuera.n;
      cases.push({ lg, fecha: g.fecha, h, a, liga, real, arcoJug });
    });
  }
  return cases;
}

// Comprueba un pick contra lo que pasó. Devuelve true/false, o null si no se puede comprobar.
export function checkPick(k, r, arcoJug) {
  const res = r.gl > r.gv ? 'local' : r.gl < r.gv ? 'visita' : 'empate';
  if (k.stat === 'resultado') return k.op === 'gana' ? res === k.lado : res === k.lado || res === 'empate';
  if (k.stat === 'btts') return (k.op === 'si') === (r.gl > 0 && r.gv > 0);
  if (k.stat === 'jugador') { const v = arcoJug?.[norm(k.jugador)]; return v == null ? null : v >= 1; }
  const v = k.lado === 'partido' ? (k.stat === 'goles' ? r.gl + r.gv : r[k.stat]) : r.lado?.[k.lado]?.[k.stat];
  if (v == null) return null;
  return k.op === 'over' ? v > k.linea : v < k.linea;
}
export function evaluate(cases, P = PARAMS) {
  const M = { n: 0, acc: 0, brier: 0, ll: 0, o25: 0, btts: 0, cnt: {}, picks: {}, pk: {}, tirador: { n: 0, ok: 0, p: 0 } };
  const addPick = (tipo, p, ok) => { const t = M.picks[tipo] ||= { n: 0, ok: 0, p: 0 }; t.n++; t.ok += ok ? 1 : 0; t.p += p; };
  for (const c of cases) {
    const x = predict(c.h, c.a, c.liga, {}, P), r = c.real, R = x.resumen;
    const res = r.gl > r.gv ? 'local' : r.gl < r.gv ? 'visita' : 'empate';
    const pr = x.resultado; M.n++;
    const best = Object.entries(pr).sort((u, w) => w[1] - u[1])[0][0];
    M.acc += best === res ? 1 : 0;
    M.brier += ['local', 'empate', 'visita'].reduce((s, k) => s + (pr[k] - (k === res ? 1 : 0)) ** 2, 0);
    M.ll += -Math.log(Math.max(1e-6, pr[res]));
    const o25 = x.mercados.goles.find(o => o.linea === 2.5).mas; M.o25 += (o25 - (r.gl + r.gv > 2.5 ? 1 : 0)) ** 2;
    M.btts += (x.ambos - (r.gl > 0 && r.gv > 0 ? 1 : 0)) ** 2;
    const E = x.esperado, sum = a => a[0] + a[1];
    const counts = { corners: [sum(E.corners), P.disp.corners], arco: [sum(E.arco), P.disp.tiros], tiros: [sum(E.tiros), P.disp.tirosTot], faltas: [sum(E.faltas), P.disp.faltas], tarjetas: [sum(E.tarjetas), P.disp.tarjetas] };
    for (const [k, [mu, d]] of Object.entries(counts)) {
      if (!mu || r[k] == null) continue;
      const q = M.cnt[k] ||= { n: 0, ll: 0, mae: 0, bias: 0 }; const pd = dist(mu, d, 80);
      q.n++; q.ll += -Math.log(Math.max(1e-9, pd[Math.min(79, r[k])])); q.mae += Math.abs(mu - r[k]); q.bias += mu - r[k];
    }
    // Picks del resumen
    const dc = { 'local o empate': ['local', 'empate'], 'visita o empate': ['visita', 'empate'], 'local o visita (no hay empate)': ['local', 'visita'] }[R.doble.texto];
    addPick('Doble oportunidad', R.doble.p, dc.includes(res));
    addPick('Ganador', R.ganador.p, R.ganador.texto === res);
    addPick('Ambos marcan', R.ambos.p, (R.ambos.texto === 'sí') === (r.gl > 0 && r.gv > 0));
    const line = (tipo, o, v) => { if (o && v != null) addPick(tipo, o.p, v > o.linea); };
    line('+Goles', R.goles.seguro, r.gl + r.gv); line('+Tarjetas', R.tarjetas.seguro, r.tarjetas); line('+Córners', R.corners.seguro, r.corners);
    line('+Tiros al arco', R.arco.seguro, r.arco); line('+Tiros totales', R.tiros?.seguro, r.tiros); line('+Faltas', R.faltas.seguro, r.faltas);
    for (const k of x.picks) {
      const ok = checkPick(k, r, c.arcoJug); if (ok == null) continue;
      for (const key of [k.tipo, 'Nivel ' + k.nivel, ...(k.destacado ? ['Destacados'] : [])]) { const t = M.pk[key] ||= { n: 0, ok: 0, p: 0 }; t.n++; t.ok += ok ? 1 : 0; t.p += k.p; }
    }
    const sh = [...x.jugadores.local, ...x.jugadores.visita].sort((u, w) => w.arco - u.arco).slice(0, 2);
    for (const j of sh) { const v = c.arcoJug[norm(j.nombre)]; if (v == null) continue; M.tirador.n++; M.tirador.ok += v >= 1 ? 1 : 0; M.tirador.p += j.arco; }
  }
  const n = M.n;
  return { n, acierto1x2: M.acc / n, brier1x2: M.brier / n, logloss1x2: M.ll / n, brierO25: M.o25 / n, brierBTTS: M.btts / n,
    conteos: Object.fromEntries(Object.entries(M.cnt).map(([k, q]) => [k, { ll: q.ll / q.n, mae: q.mae / q.n, sesgo: q.bias / q.n }])),
    picks: Object.fromEntries(Object.entries(M.picks).map(([k, q]) => [k, { n: q.n, acierto: q.ok / q.n, probMedia: q.p / q.n }])),
    picksNuevos: Object.fromEntries(Object.entries(M.pk).map(([k, q]) => [k, { n: q.n, acierto: q.ok / q.n, probMedia: q.p / q.n }])),
    tirador: { n: M.tirador.n, acierto: M.tirador.ok / M.tirador.n, probMedia: M.tirador.p / M.tirador.n } };
}

if (process.argv[1]?.endsWith('backtest.mjs')) {
  const cases = await loadCases();
  console.log(JSON.stringify({ fecha: new Date().toISOString(), ...evaluate(cases) }, null, 1));
}
