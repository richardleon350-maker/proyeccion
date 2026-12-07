# Proyección

Predictor personal de partidos de fútbol. Tres veces al día una tarea de GitHub descarga datos de fuentes gratuitas, calcula las probabilidades de cada partido de los próximos días y publica la página en GitHub Pages.

## Fuentes
- **ESPN** (sin clave): partidos, estadísticas por partido y por jugador, noticias.
- **API-Football** (plan gratis, secreto `APIFOOTBALL_KEY`): lesiones y sanciones.
- **football-data.org** (plan gratis, secreto `FOOTBALLDATA_KEY`): tabla de posiciones y forma.

Las claves son opcionales: sin ellas funciona solo con ESPN.

## Ligas
Se editan en `config.json` (código de liga de ESPN, por ejemplo `ecu.1`, `esp.1`, `eng.1`).

## Modelo
`scripts/engine.mjs`: goles con Poisson; córners, tiros al arco, faltas y tarjetas con binomial negativa; jugadores según su ritmo por 90 minutos. Las bajas de jugadores clave reducen el ataque del equipo.
