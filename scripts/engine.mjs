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
const conv = (a, b) => { const o = new Array(a.length + b.length).fill(0); a.forEach((x, i) => b.forEach((y, j) => { o[i + j] += x * y; })); return o; };

// Rango más corto alrededor de la moda que cubre al menos `c` de probabilidad.
export function range(d, c = 0.7) {
  const m = d.indexOf(Math.max(...d)); let lo = m, hi = m, acc = d[m];
  while (acc < c) {
    const l = lo > 0 ? d[lo - 1] : -1, r = hi < d.length - 1 ? d[hi + 1] : -1;
    if (l >= r) { lo--; acc += l; } else { hi++; acc += r; }
  }
  return { min: lo, max: hi, prob: acc, media: d.reduce((s, p, k) => s + p * k, 0) };
}

const DISP = { corners: 9, tiros: 14, faltas: 25, tarjetas: 6 };
const r3 = x => Math.round(x * 1000) / 1000;

/**
 * h, a: { nombre, gf, ga, cf, ca, sf, sa, fc, k, ataque (multiplicador), defensa (multiplicador), jugadores: [{nombre, min, tiros90, arco90, goles90}] }
 * liga: { g, c, s, f, k } promedios por equipo y partido.
 */
export function predict(h, a, liga, extra = {}) {
  const riv = 1 + (extra.rival || 0) / 100;
  const xg = (t, o) => t.gf * o.ga / liga.g * t.ataque * o.defensa;
  const x = (t, o, f, c, base) => t[f] * o[c] / base * (0.5 + 0.5 * t.ataque) * (0.7 + 0.3 * o.defensa);
  const m = {
    gh: xg(h, a), ga: xg(a, h),
    ch: x(h, a, 'cf', 'ca', liga.c), ca: x(a, h, 'cf', 'ca', liga.c),
    sh: x(h, a, 'sf', 'sa', liga.s), sa: x(a, h, 'sf', 'sa', liga.s),
    fh: h.fc * riv, fa: a.fc * riv, kh: h.k * riv, ka: a.k * riv,
  };
  const dh = dist(m.gh, 0, 11), da = dist(m.ga, 0, 11);
  let H = 0, D = 0, A = 0; const scores = [];
  dh.forEach((p, i) => da.forEach((q, j) => {
    const v = p * q; if (i > j) H += v; else if (i === j) D += v; else A += v;
    if (i < 7 && j < 7) scores.push({ l: i, v: j, p: v });
  }));
  const T = H + D + A; H /= T; D /= T; A /= T;
  scores.sort((u, w) => w.p - u.p);
  const tg = conv(dh, da), btts = (1 - dh[0]) * (1 - da[0]);
  const tc = dist(m.ch + m.ca, DISP.corners), ts = dist(m.sh + m.sa, DISP.tiros);
  const tf = dist(m.fh + m.fa, DISP.faltas), tk = dist(m.kh + m.ka, DISP.tarjetas);
  const ou = (d, lines) => lines.map(l => ({ linea: l, mas: r3(over(d, l)) }));
  const team = (mu, disp, lines) => lines.map(l => ({ linea: l, mas: r3(over(dist(mu, disp), l)) }));

  const players = (t, muS, baseS, muG) => (t.jugadores || []).map(p => {
    const f = (p.min / 90) * (baseS > 0 ? 1 + 0.6 * (muS / baseS - 1) : 1); // el contexto del partido mueve al jugador menos que al equipo
    const ls = p.tiros90 * f, lt = p.arco90 * f;
    const lgx = p.goles90 * (p.min / 90) * (t.gf > 0 ? 1 + 0.6 * (muG / t.gf - 1) : 1);
    return { nombre: p.nombre, partidos: p.partidos, min: Math.round(p.min),
      tiro: r3(1 - Math.exp(-ls)), arco: r3(1 - Math.exp(-lt)), arco2: r3(1 - Math.exp(-lt) * (1 + lt)), gol: r3(1 - Math.exp(-lgx)) };
  }).sort((u, w) => w.arco - u.arco);

  return {
    esperado: { goles: [r3(m.gh), r3(m.ga)], corners: [r3(m.ch), r3(m.ca)], arco: [r3(m.sh), r3(m.sa)], faltas: [r3(m.fh), r3(m.fa)], tarjetas: [r3(m.kh), r3(m.ka)] },
    resultado: { local: r3(H), empate: r3(D), visita: r3(A) },
    marcadores: scores.slice(0, 8).map(s => ({ ...s, p: r3(s.p) })),
    ambos: r3(btts),
    rangos: { goles: range(tg), corners: range(tc), arco: range(ts), faltas: range(tf), tarjetas: range(tk) },
    mercados: {
      goles: ou(tg, [0.5, 1.5, 2.5, 3.5, 4.5]), golesLocal: team(m.gh, 0, [0.5, 1.5, 2.5]), golesVisita: team(m.ga, 0, [0.5, 1.5, 2.5]),
      corners: ou(tc, [7.5, 8.5, 9.5, 10.5, 11.5]), cornersLocal: team(m.ch, DISP.corners, [3.5, 4.5, 5.5]), cornersVisita: team(m.ca, DISP.corners, [3.5, 4.5, 5.5]),
      arco: ou(ts, [6.5, 7.5, 8.5, 9.5, 10.5]), arcoLocal: team(m.sh, DISP.tiros, [2.5, 3.5, 4.5, 5.5]), arcoVisita: team(m.sa, DISP.tiros, [2.5, 3.5, 4.5, 5.5]),
      faltas: ou(tf, [20.5, 22.5, 24.5, 26.5, 28.5]),
      tarjetas: ou(tk, [2.5, 3.5, 4.5, 5.5, 6.5]), tarjetasLocal: team(m.kh, DISP.tarjetas, [0.5, 1.5, 2.5]), tarjetasVisita: team(m.ka, DISP.tarjetas, [0.5, 1.5, 2.5]),
    },
    jugadores: { local: players(h, m.sh, h.sf, m.gh), visita: players(a, m.sa, a.sf, m.ga) },
  };
}
