// Perfil de un equipo a partir de sus partidos recientes (ordenados del más reciente al más antiguo).
export const pick = (m, ...keys) => { for (const k of keys) if (m?.[k.toLowerCase()] != null) return m[k.toLowerCase()]; return null; };

export function teamProfile(teamId, games) {
  // Promedios por partido: a favor y en contra. Peso mayor a los partidos recientes.
  const mk = () => ({ n: 0, c: 0, gf: 0, ga: 0, cf: 0, ca: 0, sf: 0, sa: 0, tf: 0, ta: 0, fc: 0, k: 0 });
  const all = mk(), casa = mk(), fuera = mk(); const pl = {};
  games.forEach((g, idx) => {
    const me = g.equipos.find(e => e.id == teamId), op = g.equipos.find(e => e.id != teamId);
    const sm = g.stats.find(t => t.id == teamId)?.s, so = g.stats.find(t => t.id != teamId)?.s;
    if (!me || !op || !sm || !so) return;
    const w = 1 + 0.08 * (games.length - idx); // más reciente = más peso (games ordenados del más reciente)
    const shots = m => pick(m, 'shotsOnTarget', 'shotsongoal', 'ontargetscoringatt');
    const corners = m => pick(m, 'wonCorners', 'cornerKicks', 'corners');
    for (const acc of [all, me.local ? casa : fuera]) {
      acc.n += w; acc.c++; acc.gf += w * me.goles; acc.ga += w * op.goles;
      acc.cf += w * (corners(sm) ?? 0); acc.ca += w * (corners(so) ?? 0);
      acc.sf += w * (shots(sm) ?? 0); acc.sa += w * (shots(so) ?? 0);
      acc.tf += w * (pick(sm, 'totalShots') ?? 0); acc.ta += w * (pick(so, 'totalShots') ?? 0);
      acc.fc += w * (pick(sm, 'foulsCommitted', 'fouls') ?? 0);
      acc.k += w * ((pick(sm, 'yellowCards') ?? 0) + (pick(sm, 'redCards') ?? 0));
    }
    const ros = g.jugadores.find(r => r.id == teamId)?.lista || [];
    ros.forEach(p => {
      if (!p.titular && !p.entro) return;
      const min = p.titular ? (p.salio ? 68 : 90) : 22;
      const q = pl[p.id] ||= { nombre: p.nombre, min: 0, tiros: 0, arco: 0, goles: 0, partidos: 0, recientes: 0 };
      q.min += min; q.partidos++; if (idx < 3) q.recientes += min;
      q.tiros += pick(p.s, 'totalShots', 'shots') ?? 0; q.arco += pick(p.s, 'shotsOnTarget') ?? 0; q.goles += pick(p.s, 'totalGoals', 'goals') ?? 0;
    });
  });
  if (!all.n) return null;
  const t = {}; for (const k of ['gf', 'ga', 'cf', 'ca', 'sf', 'sa', 'tf', 'ta', 'fc', 'k']) t[k] = all[k] / all.n;
  // Local y visita: promedio de esa condición, mezclado con el total según cuántos partidos haya (pocos partidos = más peso al total).
  const blend = v => { const o = {}, w = v.c / (v.c + 4); for (const k of ['gf', 'ga', 'cf', 'ca', 'sf', 'sa', 'tf', 'ta', 'fc', 'k']) o[k] = v.n ? w * v[k] / v.n + (1 - w) * t[k] : t[k]; o.n = v.c; return o; };
  t.casa = blend(casa); t.fuera = blend(fuera);
  t.partidos = games.length;
  t.jugadores = Object.entries(pl).filter(([, q]) => q.min >= 120).map(([id, q]) => ({
    id, nombre: q.nombre, partidos: q.partidos,
    min: Math.min(90, q.recientes ? q.recientes / Math.min(3, q.partidos) : q.min / q.partidos),
    tiros90: q.tiros / q.min * 90, arco90: q.arco / q.min * 90, goles90: q.goles / q.min * 90,
  })).filter(p => p.tiros90 > 0 || p.goles90 > 0).sort((u, w) => w.arco90 * w.min - u.arco90 * u.min).slice(0, 6);
  return t;
}

