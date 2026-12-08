// Historial de aciertos: guarda la última predicción antes de cada partido y,
// cuando el partido termina, la compara con lo que pasó de verdad.
import fs from 'node:fs/promises';
import { checkPick } from './backtest.mjs';

const pick = (m, ...keys) => { for (const k of keys) if (m?.[k.toLowerCase()] != null) return m[k.toLowerCase()]; return null; };
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');

function snapshot(p) {
  const x = p.prediccion, R = x.resumen;
  const shooters = [...x.jugadores.local.map(j => ({ ...j, lado: 'local' })), ...x.jugadores.visita.map(j => ({ ...j, lado: 'visita' }))]
    .sort((a, b) => b.arco - a.arco).slice(0, 3).map(j => ({ nombre: j.nombre, lado: j.lado, p: j.arco }));
  return { id: p.id, lg: p.lg, liga: p.liga, fecha: p.fecha, local: p.local.nombre, visita: p.visita.nombre,
    resultado: x.resultado, resumen: R, rematadores: shooters, picks: x.picks || [], guardado: new Date().toISOString() };
}

function evaluate(s, g) {
  const loc = g.equipos.find(e => e.local), vis = g.equipos.find(e => !e.local);
  const st = id => g.stats.find(t => t.id == id)?.s || {};
  const sl = st(loc.id), sv = st(vis.id);
  const sum = (...ks) => { const a = pick(sl, ...ks), b = pick(sv, ...ks); return a == null || b == null ? null : a + b; };
  const real = {
    gl: loc.goles, gv: vis.goles, goles: loc.goles + vis.goles,
    corners: sum('wonCorners'), arco: sum('shotsOnTarget'), tiros: sum('totalShots'), faltas: sum('foulsCommitted'),
    tarjetas: (sum('yellowCards') ?? 0) + (sum('redCards') ?? 0),
  };
  const res = real.gl > real.gv ? 'local' : real.gl < real.gv ? 'visita' : 'empate';
  const R = s.resumen, out = [];
  const add = (tipo, texto, p, ok) => { if (ok != null) out.push({ tipo, texto, p, ok: !!ok }); };
  add('Ganador', R.ganador.texto, R.ganador.p, R.ganador.texto === res);
  const dc = { 'local o empate': ['local', 'empate'], 'visita o empate': ['visita', 'empate'], 'local o visita (no hay empate)': ['local', 'visita'] }[R.doble.texto];
  add('Doble oportunidad', R.doble.texto, R.doble.p, dc?.includes(res));
  add('Marcador exacto', `${R.marcador.l}-${R.marcador.v}`, R.marcador.p, R.marcador.l === real.gl && R.marcador.v === real.gv);
  add('Ambos marcan', R.ambos.texto, R.ambos.p, (R.ambos.texto === 'sí') === (real.gl > 0 && real.gv > 0));
  const line = (tipo, k, v) => { const o = R[k]?.seguro; if (o && v != null) add(tipo, `+${o.linea}`, o.p, v > o.linea); };
  line('Goles (línea)', 'goles', real.goles); line('Goles local (línea)', 'golesLocal', real.gl); line('Goles visita (línea)', 'golesVisita', real.gv);
  line('Tarjetas (línea)', 'tarjetas', real.tarjetas); line('Córners (línea)', 'corners', real.corners);
  line('Tiros al arco (línea)', 'arco', real.arco); line('Tiros totales (línea)', 'tiros', real.tiros); line('Faltas (línea)', 'faltas', real.faltas);
  const exact = (tipo, k, v) => { const o = R[k]?.exacto; if (o && v != null) add(tipo, String(o.valor), o.p, o.valor === v); };
  exact('Goles exactos', 'goles', real.goles); exact('Tiros al arco exactos', 'arco', real.arco);
  const roster = side => g.jugadores.find(r => r.id == (side === 'local' ? loc.id : vis.id))?.lista || [];
  for (const j of s.rematadores) {
    const p = roster(j.lado).find(q => norm(q.nombre) === norm(j.nombre));
    if (!p || (!p.titular && !p.entro)) continue; // no jugó: no cuenta
    add('Jugador tira al arco', j.nombre, j.p, (pick(p.s, 'shotsOnTarget') ?? 0) >= 1);
  }
  const lado = s => ({ goles: s === sl ? loc.goles : vis.goles, corners: pick(s, 'wonCorners'), arco: pick(s, 'shotsOnTarget'), tarjetas: (pick(s, 'yellowCards') ?? 0) + (pick(s, 'redCards') ?? 0) });
  const rr = { ...real, lado: { local: lado(sl), visita: lado(sv) } };
  const arcoJug = {}; for (const r of g.jugadores) for (const p of r.lista) if (p.titular || p.entro) arcoJug[norm(p.nombre)] = pick(p.s, 'shotsOnTarget') ?? 0;
  const nm = l => l === 'local' ? s.local : l === 'visita' ? s.visita : '';
  for (const k of s.picks || []) {
    const ok = checkPick(k, rr, arcoJug); if (ok == null) continue;
    const txt = k.stat === 'resultado' ? (k.op === 'gana' ? 'Gana ' : 'Gana o empata ') + nm(k.lado) : k.stat === 'btts' ? 'Ambos marcan: ' + k.op : k.stat === 'jugador' ? k.jugador : `${nm(k.lado) ? nm(k.lado) + ': ' : ''}${k.op === 'over' ? 'más' : 'menos'} de ${k.linea} ${k.stat}`;
    add('Pick ' + (k.destacado ? 'destacado' : 'confianza ' + k.nivel), txt, k.p, ok);
  }
  const brier = ['local', 'empate', 'visita'].reduce((a, k) => a + (s.resultado[k] - (k === res ? 1 : 0)) ** 2, 0);
  return { real, apuestas: out, brier };
}

export async function updateHistory(file, partidos, getSummary, log) {
  let H = {}; try { H = JSON.parse(await fs.readFile(file, 'utf8')); } catch {}
  const now = Date.now();
  for (const p of partidos) if (p.prediccion && new Date(p.fecha) > now) H[p.id] = { ...(H[p.id] || {}), ...snapshot(p) };
  let nuevos = 0;
  for (const s of Object.values(H)) {
    if (s.eval || new Date(s.fecha).getTime() > now - 3 * 3600e3) continue;
    const g = await getSummary(s.lg, s.id);
    if (g?.completo && g.stats?.length === 2) { s.eval = evaluate(s, g); nuevos++; }
    else if (new Date(s.fecha).getTime() < now - 5 * 864e5) s.eval = { omitido: true };
  }
  await fs.writeFile(file, JSON.stringify(H));
  log('historial:', Object.keys(H).length, 'partidos guardados,', nuevos, 'evaluados ahora');
  // Resumen para la página
  const done = Object.values(H).filter(s => s.eval?.apuestas).sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
  const por = {};
  for (const s of done) for (const a of s.eval.apuestas) {
    const t = por[a.tipo] ||= { tipo: a.tipo, n: 0, aciertos: 0, probMedia: 0 };
    t.n++; t.aciertos += a.ok ? 1 : 0; t.probMedia += a.p;
  }
  const tipos = Object.values(por).map(t => ({ ...t, probMedia: t.probMedia / t.n }));
  const brier = done.length ? done.reduce((a, s) => a + s.eval.brier, 0) / done.length : null;
  return { partidos: done.length, brier, tipos,
    ultimos: done.slice(0, 40).map(s => ({ fecha: s.fecha, liga: s.liga, local: s.local, visita: s.visita, real: s.eval.real, apuestas: s.eval.apuestas })) };
}
