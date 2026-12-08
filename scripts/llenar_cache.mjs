// Descarga todos los partidos jugados de la temporada para tener más historia (backtest y perfiles).
// Uso: node scripts/llenar_cache.mjs 2026-07-01
import { CFG, getJSON, pool, summary } from './fetch.mjs';
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const desde = new Date(process.argv[2] || '2026-07-01'), hoy = new Date();
const days = []; for (let d = new Date(desde); d < hoy; d = new Date(d.getTime() + 864e5)) days.push(d.toISOString().slice(0, 10).replace(/-/g, ''));
for (const L of CFG.ligas) {
  const ids = new Set();
  await pool(days, 6, async d => {
    const sb = await getJSON(`${ESPN}/${L.espn}/scoreboard?dates=${d}`);
    for (const e of sb?.events || []) if (e.competitions?.[0]?.status?.type?.completed) ids.add(e.id);
  });
  let ok = 0;
  await pool([...ids], 6, async id => { const s = await summary(L.espn, id); if (s?.completo) ok++; });
  console.log(L.nombre, 'partidos jugados:', ids.size, 'en caché:', ok);
}
