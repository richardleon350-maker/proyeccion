// Motor de proyección: convierte promedios de equipos y jugadores en probabilidades.
// Goles: Poisson. Córners, tiros al arco, faltas y tarjetas: binomial negativa.

const G = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
export function lgamma(x) {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1; let a = 0.99999999999980993; const t = x + 7.5;
  G.forEach((c, i) => { a += c / (x + i + 1); });
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
const pois = (k, l) => Math.exp(-l + k * Math.log(Math.max(l, 1e-9)) - lgamma(k + 1));
const nb = (k, mu, r) => Math.exp(lgamma(k + r) - lgamma(r) - lgamma(k + 1) + r * Math.log(r / (r + mu)) + k * Math.log(Math.max(mu, 1e-9) / (r + mu)));
export const dist = (mu, r = 0, n = 60) => Array.from({ length: n }, (_, k) => (r ? nb(k, mu, r) : pois(k, mu)));
export const over = (d, line) => 1 - d.slice(0, Math.floor(line) + 1).reduce((a, b) => a + b, 0);

// Rango más corto alrededor de la moda que cubre al menos `c` de probabilidad.
export function range(d, c = 0.7) {
  const m = d.indexOf(Math.max(...d)); let lo = m, hi = m, acc = d[m];
  while (acc < c) {
    const l = lo > 0 ? d[lo - 1] : -1, r = hi < d.length - 1 ? d[hi + 1] : -1;
    if (l >= r) { lo--; acc += l; } else { hi++; acc += r; }
  }
  return { min: lo, max: hi, prob: acc, media: d.reduce((s, p, k) => s + p * k, 0) };
}

// Parámetros del modelo (ajustados con scripts/backtest.mjs).
// Ajustados el 2026-12-08 con 427 partidos (scripts/backtest.mjs; 70% para ajustar, 30% para comprobar).
export const PARAMS = { reg: 4, rho: 0, spread: 0.8, home: 1.1, damp: 0.6, shot: 0.65, disp: { corners: 40, tiros: 40, tirosTot: 40, faltas: 40, tarjetas: 80 } };
const r3 = x => Math.round(x * 1000) / 1000;

/**
 * h, a: { nombre, gf, ga, cf, ca, sf, sa, fc, k, ataque (multiplicador), defensa (multiplicador), jugadores: [{nombre, min, tiros90, arco90, goles90}] }
 * liga: { g, c, s, f, k } promedios por equipo y partido.
 */
export function predict(h0, a0, liga, extra = {}, P = PARAMS) {
  const DISP = P.disp;
  const riv = 1 + (extra.rival || 0) / 100;
  // Regresión a la media de la liga: con pocos partidos, los promedios extremos se acercan al promedio general.
  const shrink = t => { const n = t.n ?? t.partidos ?? 10, k = P.reg, f = (v, b) => (v * n + b * k) / (n + k);
    return { ...t, gf: f(t.gf, liga.g), ga: f(t.ga, liga.g), cf: f(t.cf, liga.c), ca: f(t.ca, liga.c), sf: f(t.sf, liga.s), sa: f(t.sa, liga.s),
      tf: t.tf ? f(t.tf, liga.t || t.tf) : t.tf, ta: t.ta ? f(t.ta, liga.t || t.ta) : t.ta, fc: f(t.fc, liga.f), k: f(t.k, liga.k) }; };
  const h = P.reg ? shrink(h0) : h0, a = P.reg ? shrink(a0) : a0;
  // spread < 1 acerca la fuerza de los equipos al promedio (el fútbol es más parejo de lo que dicen los promedios).
  const xg = (t, o) => liga.g * (t.gf / liga.g) ** P.spread * (o.ga / liga.g) ** P.spread * t.ataque * o.defensa;
  const x = (t, o, f, c, base) => t[f] * o[c] / base * (0.5 + 0.5 * t.ataque) * (0.7 + 0.3 * o.defensa);
  const m = {
    gh: xg(h, a) * P.home, ga: xg(a, h) / P.home,
    ch: x(h, a, 'cf', 'ca', liga.c), ca: x(a, h, 'cf', 'ca', liga.c),
    sh: x(h, a, 'sf', 'sa', liga.s), sa: x(a, h, 'sf', 'sa', liga.s),
    th: h.tf ? x(h, a, 'tf', 'ta', liga.t || 11) : 0, ta: a.tf ? x(a, h, 'tf', 'ta', liga.t || 11) : 0,
    fh: h.fc * riv, fa: a.fc * riv, kh: h.k * riv, ka: a.k * riv,
  };
  const dh = dist(m.gh, 0, 11), da = dist(m.ga, 0, 11);
  // Matriz de marcadores con corrección Dixon-Coles para resultados cortos (0-0, 1-0, 0-1, 1-1).
  const tau = (i, j) => i === 0 && j === 0 ? 1 - m.gh * m.ga * P.rho : i === 0 && j === 1 ? 1 + m.gh * P.rho : i === 1 && j === 0 ? 1 + m.ga * P.rho : i === 1 && j === 1 ? 1 - P.rho : 1;
  let H = 0, D = 0, A = 0, T = 0, btts = 0; const scores = [], tg = new Array(22).fill(0);
  dh.forEach((p, i) => da.forEach((q, j) => { const v = Math.max(0, p * q * tau(i, j)); T += v; }));
  dh.forEach((p, i) => da.forEach((q, j) => {
    const v = Math.max(0, p * q * tau(i, j)) / T; if (i > j) H += v; else if (i === j) D += v; else A += v;
    tg[i + j] += v; if (i > 0 && j > 0) btts += v;
    if (i < 7 && j < 7) scores.push({ l: i, v: j, p: v });
  }));
  scores.sort((u, w) => w.p - u.p);
  const dhA = dh.map((_, i) => da.reduce((s, q, j) => s + Math.max(0, dh[i] * q * tau(i, j)), 0) / T);
  const daA = da.map((_, j) => dh.reduce((s, p, i) => s + Math.max(0, p * da[j] * tau(i, j)), 0) / T);
  const tc = dist(m.ch + m.ca, DISP.corners), ts = dist(m.sh + m.sa, DISP.tiros);
  const tt = dist(m.th + m.ta, DISP.tirosTot);
  const tf = dist(m.fh + m.fa, DISP.faltas), tk = dist(m.kh + m.ka, DISP.tarjetas);
  const ou = (d, lines) => lines.map(l => ({ linea: l, mas: r3(over(d, l)) }));
  const team = (mu, disp, lines) => lines.map(l => ({ linea: l, mas: r3(over(dist(mu, disp), l)) }));

  const players = (t, muS, baseS, muG) => (t.jugadores || []).map(p => {
    const f = (p.min / 90) * (baseS > 0 ? 1 + P.damp * (muS / baseS - 1) : 1); // el contexto del partido mueve al jugador menos que al equipo
    const ls = p.tiros90 * f * P.shot, lt = p.arco90 * f * P.shot;
    const lgx = p.goles90 * (p.min / 90) * (t.gf > 0 ? 1 + P.damp * (muG / t.gf - 1) : 1);
    return { nombre: p.nombre, partidos: p.partidos, min: Math.round(p.min),
      tiro: r3(1 - Math.exp(-ls)), arco: r3(1 - Math.exp(-lt)), arco2: r3(1 - Math.exp(-lt) * (1 + lt)), gol: r3(1 - Math.exp(-lgx)) };
  }).sort((u, w) => w.arco - u.arco);

  // Resumen: la línea más alta que el modelo da como probable (>= 70%) y el valor exacto más probable.
  const TH = 0.7;
  const mode = d => { const k = d.indexOf(Math.max(...d)); return { valor: k, p: r3(d[k]) }; };
  const safe = (d, lines) => { let best = null; for (const l of lines) { const p = over(d, l); if (p >= TH) best = { linea: l, p: r3(p) }; } return best; };
  const half = n => Array.from({ length: n }, (_, i) => i + 0.5);
  const dc = [['local o empate', H + D], ['visita o empate', A + D], ['local o visita (no hay empate)', H + A]].sort((u, w) => w[1] - u[1]);
  const pls = (team, side) => (side || []).map(p => ({ ...p, equipo: team }));
  const resumen = {
    ganador: H >= A ? (H >= D ? { texto: 'local', p: r3(H) } : { texto: 'empate', p: r3(D) }) : (A >= D ? { texto: 'visita', p: r3(A) } : { texto: 'empate', p: r3(D) }),
    doble: { texto: dc[0][0], p: r3(dc[0][1]) },
    marcador: { l: scores[0].l, v: scores[0].v, p: r3(scores[0].p) },
    goles: { seguro: safe(tg, half(8)), exacto: mode(tg) },
    golesLocal: { seguro: safe(dhA, half(5)) }, golesVisita: { seguro: safe(daA, half(5)) },
    ambos: { texto: btts >= 0.5 ? 'sí' : 'no', p: r3(Math.max(btts, 1 - btts)) },
    tarjetas: { seguro: safe(tk, half(12)), exacto: mode(tk) },
    corners: { seguro: safe(tc, half(20)), exacto: mode(tc) },
    arco: { seguro: safe(ts, half(20)), exacto: mode(ts) },
    tiros: m.th + m.ta > 0 ? { seguro: safe(tt, half(40)), exacto: mode(tt) } : null,
    faltas: { seguro: safe(tf, half(45)), exacto: mode(tf) },
  };
  // Picks: apuestas concretas con su probabilidad. Cada pick lleva lo necesario para comprobarlo después.
  const jug = { local: players(h, m.sh, h.sf, m.gh), visita: players(a, m.sa, a.sf, m.ga) };
  const picks = [];
  const P_ = (tipo, lado, stat, op, linea, p) => { if (p != null) picks.push({ tipo, lado, stat, op, linea, p: r3(p) }); };
  const overL = (d, lines) => { const o = safe(d, lines); return o ? [o.linea, o.p] : null; };
  const underL = (d, lines) => { for (const l of lines) { const p = 1 - over(d, l); if (p >= TH) return [l, p]; } return null; };
  if (Math.max(H, A) >= 0.6) P_('Ganador', H > A ? 'local' : 'visita', 'resultado', 'gana', null, Math.max(H, A));
  else { const b = [['local', H + D], ['visita', A + D]].sort((u, w) => w[1] - u[1])[0]; P_('Doble oportunidad', b[0], 'resultado', 'gana_o_empata', null, b[1]); }
  const o25 = over(tg, 2.5); P_(o25 >= 0.5 ? 'Más de 2.5 goles' : 'Menos de 2.5 goles', 'partido', 'goles', o25 >= 0.5 ? 'over' : 'under', 2.5, Math.max(o25, 1 - o25));
  const og = overL(tg, half(8)); if (og && og[0] !== 2.5) P_('+Goles', 'partido', 'goles', 'over', ...og);
  const ug = underL(tg, [2.5, 3.5, 4.5]); if (ug && ug[0] !== 2.5) P_('-Goles', 'partido', 'goles', 'under', ...ug);
  P_('Ambos marcan', 'partido', 'btts', btts >= 0.5 ? 'si' : 'no', null, Math.max(btts, 1 - btts));
  for (const [tipo, stat, d] of [['+Tarjetas', 'tarjetas', tk], ['+Córners', 'corners', tc], ['+Tiros al arco', 'arco', ts], ['+Tiros totales', 'tiros', m.th + m.ta > 0 ? tt : null]]) {
    if (!d) continue; const o = overL(d, half(45)); if (o) P_(tipo, 'partido', stat, 'over', ...o);
  }
  for (const [lado, mg, mc, ms, mk] of [['local', dhA, m.ch, m.sh, m.kh], ['visita', daA, m.ca, m.sa, m.ka]]) {
    const g = overL(mg, half(4)); if (g) P_('Equipo +goles', lado, 'goles', 'over', ...g);
    const c = overL(dist(mc, DISP.corners), half(15)); if (c) P_('Equipo +córners', lado, 'corners', 'over', ...c);
    const sa = overL(dist(ms, DISP.tiros), half(15)); if (sa) P_('Equipo +tiros al arco', lado, 'arco', 'over', ...sa);
    const k = overL(dist(mk, DISP.tarjetas), half(8)); if (k) P_('Equipo +tarjetas', lado, 'tarjetas', 'over', ...k);
  }
  [...jug.local.map(j => ['local', j]), ...jug.visita.map(j => ['visita', j])].sort((u, w) => w[1].arco - u[1].arco).slice(0, 2)
    .forEach(([lado, j]) => picks.push({ tipo: 'Jugador tira al arco', lado, stat: 'jugador', op: 'arco', jugador: j.nombre, linea: 0.5, p: j.arco }));
  // Fuerza: probabilidad, con un pequeño castigo a las líneas triviales (+0.5).
  picks.forEach(k => { k.nivel = k.p >= 0.78 ? 'alta' : k.p >= 0.65 ? 'media' : 'baja'; });
  const fuerza = k => k.p - (k.linea === 0.5 && k.stat !== 'jugador' ? 0.08 : 0);
  [...picks].filter(k => k.nivel !== 'baja').sort((u, w) => fuerza(w) - fuerza(u)).slice(0, 3).forEach(k => { k.destacado = true; });
  return {
    esperado: { goles: [r3(m.gh), r3(m.ga)], tiros: [r3(m.th), r3(m.ta)], corners: [r3(m.ch), r3(m.ca)], arco: [r3(m.sh), r3(m.sa)], faltas: [r3(m.fh), r3(m.fa)], tarjetas: [r3(m.kh), r3(m.ka)] },
    resultado: { local: r3(H), empate: r3(D), visita: r3(A) },
    marcadores: scores.slice(0, 8).map(s => ({ ...s, p: r3(s.p) })),
    ambos: r3(btts),
    rangos: { goles: range(tg), corners: range(tc), arco: range(ts), tiros: m.th + m.ta > 0 ? range(tt) : null, faltas: range(tf), tarjetas: range(tk) },
    mercados: {
      goles: ou(tg, [0.5, 1.5, 2.5, 3.5, 4.5]), golesLocal: ou(dhA, [0.5, 1.5, 2.5]), golesVisita: ou(daA, [0.5, 1.5, 2.5]),
      corners: ou(tc, [7.5, 8.5, 9.5, 10.5, 11.5]), cornersLocal: team(m.ch, DISP.corners, [3.5, 4.5, 5.5]), cornersVisita: team(m.ca, DISP.corners, [3.5, 4.5, 5.5]),
      arco: ou(ts, [6.5, 7.5, 8.5, 9.5, 10.5]), arcoLocal: team(m.sh, DISP.tiros, [2.5, 3.5, 4.5, 5.5]), arcoVisita: team(m.sa, DISP.tiros, [2.5, 3.5, 4.5, 5.5]),
      tiros: ou(tt, [16.5, 18.5, 20.5, 22.5, 24.5, 26.5]),
      faltas: ou(tf, [20.5, 22.5, 24.5, 26.5, 28.5]),
      tarjetas: ou(tk, [2.5, 3.5, 4.5, 5.5, 6.5]), tarjetasLocal: team(m.kh, DISP.tarjetas, [0.5, 1.5, 2.5]), tarjetasVisita: team(m.ka, DISP.tarjetas, [0.5, 1.5, 2.5]),
    },
    jugadores: jug,
    resumen,
    picks,
  };
}
