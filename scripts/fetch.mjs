// Descarga partidos, estadísticas, lesiones y noticias de fuentes gratuitas
// y escribe docs/data/predicciones.json con la predicción de cada partido.
// Fuentes: ESPN (sin clave), API-Football plan gratis (APIFOOTBALL_KEY), football-data.org (FOOTBALLDATA_KEY).
import fs from 'node:fs/promises';
import path from 'node:path';
import { predict } from './engine.mjs';
import { updateHistory } from './historial.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CFG = JSON.parse(await fs.readFile(path.join(ROOT, 'config.json'), 'utf8'));
const CACHE = path.join(ROOT, 'data', 'cache');
const OUT = path.join(ROOT, 'docs', 'data', 'predicciones.json');
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/\b(fc|cf|sc|cd|club|deportivo|sporting|ac|afc|the|de|ssc|as)\b/g, '').replace(/[^a-z0-9]/g, '');

async function getJSON(url, headers = {}, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 proyeccion-personal', ...headers } });
      if (r.status === 429) { await sleep(5000 * (i + 1)); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (await r.text()).slice(0, 160));
      return await r.json();
    } catch (e) { if (i === tries - 1) { log('fallo', url.replace(/\?.*/, ''), e.message); return null; } await sleep(1500); }
  }
  return null;
}
async function pool(items, n, fn) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}
const statsMap = arr => Object.fromEntries((arr || []).map(s => [String(s.name || s.abbreviation || '').toLowerCase(), parseFloat(s.value ?? s.displayValue) || 0]));
const pick = (m, ...keys) => { for (const k of keys) if (m[k.toLowerCase()] != null) return m[k.toLowerCase()]; return null; };

// ---------- ESPN ----------
async function summary(lg, id) {
  const f = path.join(CACHE, `${lg}-${id}.json`);
  try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch {}
  const s = await getJSON(`${ESPN}/${lg}/summary?event=${id}`);
  if (!s) return null;
  // Guardamos solo lo que el modelo usa, para que el caché sea pequeño.
  const comp = s.header?.competitions?.[0] || {};
  const done = comp.status?.type?.completed;
  const slim = {
    id, fecha: comp.date, completo: !!done,
    equipos: (comp.competitors || []).map(c => ({ id: c.id || c.team?.id, local: c.homeAway === 'home', goles: parseFloat(c.score) || 0 })),
    stats: (s.boxscore?.teams || []).map(t => ({ id: t.team?.id, s: statsMap(t.statistics) })),
    jugadores: (s.rosters || []).map(r => ({ id: r.team?.id, lista: (r.roster || []).map(p => ({
      id: p.athlete?.id, nombre: p.athlete?.displayName, titular: !!p.starter, entro: !!(p.subbedIn?.didSub ?? p.subbedIn), salio: !!(p.subbedOut?.didSub ?? p.subbedOut), s: statsMap(p.stats) })) })),
  };
  if (done) await fs.writeFile(f, JSON.stringify(slim));
  return slim;
}

function teamProfile(teamId, games) {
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

async function teamGames(lg, teamId, n) {
  const sc = await getJSON(`${ESPN}/${lg}/teams/${teamId}/schedule`);
  const evs = (sc?.events || []).filter(e => e.competitions?.[0]?.status?.type?.completed)
    .sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, n);
  const out = [];
  for (const e of evs) { const s = await summary(lg, e.id); if (s?.stats?.length === 2) out.push(s); }
  return out;
}

async function teamNews(lg, teamId) {
  const n = await getJSON(`${ESPN}/${lg}/news?team=${teamId}&limit=6`);
  const FLAG = /(lesi|baja|injur|sancion|suspend|crisis|conflict|pelea|disput|despid|sack|fired|duda|doubt|out for|ausen)/i;
  const lim = Date.now() - 45 * 864e5;
  return (n?.articles || []).filter(a => !a.published || new Date(a.published) > lim).slice(0, 6).map(a => ({ titulo: a.headline, fecha: a.published, url: a.links?.web?.href, alerta: FLAG.test((a.headline || '') + ' ' + (a.description || '')) }));
}

// ---------- API-Football (plan gratis: 100 consultas al día) ----------
const AF_KEY = (process.env.APIFOOTBALL_KEY || '').trim().replace(/^["']|["']$/g, '');
let afCalls = 0; const AF_MAX = 80;
async function af(pathq) {
  if (!AF_KEY || afCalls >= AF_MAX) return null; afCalls++;
  const j = await getJSON('https://v3.football.api-sports.io/' + pathq, { 'x-apisports-key': AF_KEY });
  if (j?.errors && Object.keys(j.errors).length) { log('API-Football:', JSON.stringify(j.errors)); return null; }
  return j?.response || null;
}
async function injuriesByDate(dates) {
  // Una consulta por día devuelve todas las bajas de los partidos de ese día.
  const out = [];
  for (const d of dates) { const r = await af(`injuries?date=${d}`); if (!r) break; out.push(...r); }
  return out.map(i => ({ equipo: norm(i.team?.name), jugador: i.player?.name, tipo: i.player?.type, motivo: i.player?.reason }));
}

// ---------- football-data.org (plan gratis) ----------
const FD_KEY = (process.env.FOOTBALLDATA_KEY || '').trim().replace(/^["']|["']$/g, '');
log('claves: API-Football', AF_KEY ? AF_KEY.length + ' caracteres' : 'no', '| football-data', FD_KEY ? FD_KEY.length + ' caracteres' : 'no');
async function standings(code) {
  if (!FD_KEY || !code) return {};
  const j = await getJSON(`https://api.football-data.org/v4/competitions/${code}/standings`, { 'X-Auth-Token': FD_KEY });
  await sleep(6500); // máximo 10 consultas por minuto
  const tbl = j?.standings?.find(s => s.type === 'TOTAL')?.table || [];
  return Object.fromEntries(tbl.map(r => [norm(r.team?.shortName || r.team?.name), { pos: r.position, pts: r.points, forma: r.form }]));
}

// ---------- Ajustes por contexto ----------
function nameMatch(a, b) {
  const x = norm(a), y = norm(b); if (!x || !y) return false;
  if (x === y) return true;
  const la = String(a).split(' ').at(-1), lb = String(b).split(' ').at(-1);
  return norm(la) === norm(lb) && norm(la).length > 3;
}
function applyContext(t, bajas) {
  t.ataque = 1; t.defensa = 1; t.bajas = bajas;
  const out = new Set();
  for (const b of bajas) {
    const p = t.jugadores.find(j => nameMatch(j.nombre, b.jugador));
    if (p && b.tipo !== 'Questionable') {
      out.add(p.id);
      // Un jugador que aporta X goles por partido: el equipo pierde parte de ese aporte (el reemplazo cubre ~40%).
      const share = t.gf > 0 ? (p.goles90 * p.min / 90) / t.gf : 0;
      t.ataque *= 1 - Math.min(0.25, share * 0.6);
      b.impacto = 'Jugador clave en ataque';
    }
  }
  t.ataque *= 1 - Math.min(0.08, 0.012 * bajas.filter(b => b.tipo !== 'Questionable').length);
  t.jugadores = t.jugadores.filter(j => !out.has(j.id));
  return t;
}

// ---------- Principal ----------
async function main() {
  await fs.mkdir(CACHE, { recursive: true }); await fs.mkdir(path.dirname(OUT), { recursive: true });
  const now = new Date();
  const dates = Array.from({ length: CFG.dias_adelante + 1 }, (_, i) => new Date(now.getTime() + i * 864e5).toISOString().slice(0, 10));
  const bajas = await injuriesByDate(dates);
  log('bajas API-Football:', bajas.length, AF_KEY ? '' : '(sin clave)');
  const partidos = [];
  for (const L of CFG.ligas) {
    const seen = new Set(), evs = [];
    for (const d of dates) {
      const sb = await getJSON(`${ESPN}/${L.espn}/scoreboard?dates=${d.replace(/-/g, '')}`);
      for (const e of sb?.events || []) if (!seen.has(e.id) && (e.competitions?.[0]?.status?.type?.state || 'pre') === 'pre') { seen.add(e.id); evs.push(e); }
    }
    log(L.nombre, 'partidos próximos:', evs.length);
    if (!evs.length) continue;
    const tabla = await standings(L.footballdata);
    const teams = [...new Set(evs.flatMap(e => e.competitions[0].competitors.map(c => c.id)))];
    const prof = {}, news = {};
    await pool(teams, 4, async id => {
      const games = await teamGames(L.espn, id, CFG.partidos_historial);
      prof[id] = teamProfile(id, games); news[id] = await teamNews(L.espn, id);
    });
    const profs = Object.values(prof).filter(Boolean);
    const avg = k => profs.reduce((s, p) => s + p[k], 0) / Math.max(1, profs.length);
    const liga = { g: avg('gf') || 1.3, c: avg('cf') || 4.8, s: avg('sf') || 4, t: avg('tf') || 11, f: avg('fc') || 12, k: avg('k') || 2.2 };
    for (const e of evs) {
      const c = e.competitions[0], H = c.competitors.find(x => x.homeAway === 'home'), A = c.competitors.find(x => x.homeAway === 'away');
      const ph = prof[H.id] && structuredClone(prof[H.id]), pa = prof[A.id] && structuredClone(prof[A.id]);
      if (ph) Object.assign(ph, ph.casa); if (pa) Object.assign(pa, pa.fuera);
      const base = { liga: L.nombre, lg: L.espn, id: e.id, fecha: e.date, estadio: c.venue?.fullName,
        local: { nombre: H.team.displayName, logo: H.team.logo }, visita: { nombre: A.team.displayName, logo: A.team.logo } };
      if (!ph || !pa || ph.partidos < 3 || pa.partidos < 3) { partidos.push({ ...base, sinDatos: true }); continue; }
      const bh = bajas.filter(b => b.equipo && (b.equipo === norm(H.team.displayName) || b.equipo === norm(H.team.shortDisplayName)));
      const ba = bajas.filter(b => b.equipo && (b.equipo === norm(A.team.displayName) || b.equipo === norm(A.team.shortDisplayName)));
      applyContext(ph, bh); applyContext(pa, ba);
      const pr = predict(ph, pa, liga);
      const pos = n => tabla[norm(n)] || null;
      partidos.push({ ...base,
        local: { ...base.local, partidos: ph.partidos, bajas: bh, noticias: news[H.id] || [], tabla: pos(H.team.shortDisplayName) || pos(H.team.displayName) },
        visita: { ...base.visita, partidos: pa.partidos, bajas: ba, noticias: news[A.id] || [], tabla: pos(A.team.shortDisplayName) || pos(A.team.displayName) },
        prediccion: pr });
    }
  }
  partidos.sort((a, b) => new Date(a.fecha) - new Date(b.fecha));
  const ac = await updateHistory(path.join(ROOT, 'data', 'historial.json'), partidos, summary, log);
  await fs.writeFile(path.join(path.dirname(OUT), 'aciertos.json'), JSON.stringify({ actualizado: now.toISOString(), ...ac }));
  await fs.writeFile(OUT, JSON.stringify({ actualizado: now.toISOString(), fuentes: { espn: true, apifootball: !!AF_KEY, footballdata: !!FD_KEY }, consultasApiFootball: afCalls, partidos }, null, 1));
  log('listo:', partidos.length, 'partidos,', partidos.filter(p => p.prediccion).length, 'con predicción');
}
await main();
