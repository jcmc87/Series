'use strict';
// Metadatos opcionales con TMDB (desactivado por defecto). Sin internet, todo sigue funcionando.
const fs = require('fs');
const path = require('path');
const log = require('./logger').make('tmdb');
const settings = require('./settings');
const library = require('./library');
const { paths } = require('./config');

let running = false;

async function getJson(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

async function refresh() {
  const cfg = settings.get().tmdb;
  if (!cfg.enabled || !cfg.apiKey || running) return;
  running = true;
  let done = 0;
  try {
    const lang = cfg.language || 'es-MX';
    for (const s of library.state.series.values()) {
      const m = library.meta.data.series[s.id];
      if (m && (m.checked || 0) > Date.now() - 30 * 86400000) continue;
      const type = s.kind === 'movie' ? 'movie' : 'tv';
      try {
        let url = 'https://api.themoviedb.org/3/search/' + type + '?api_key=' + encodeURIComponent(cfg.apiKey) + '&language=' + encodeURIComponent(lang) + '&query=' + encodeURIComponent(s.title);
        if (s.year) url += '&' + (type === 'movie' ? 'year=' : 'first_air_date_year=') + s.year;
        const j = await getJson(url);
        const r = j.results && j.results[0];
        const entry = { checked: Date.now() };
        if (r) {
          entry.title = r.title || r.name || '';
          entry.overview = r.overview || '';
          entry.rating = r.vote_average ? Math.round(r.vote_average * 10) / 10 : null;
          entry.year = parseInt(String(r.release_date || r.first_air_date || '').slice(0, 4), 10) || null;
          if (r.poster_path && !s.posterFile) {
            const img = await fetch('https://image.tmdb.org/t/p/w342' + r.poster_path);
            if (img.ok) fs.writeFileSync(path.join(paths.TMDB_DIR, s.id + '.jpg'), Buffer.from(await img.arrayBuffer()));
          }
        }
        library.meta.data.series[s.id] = entry;
        library.meta.save();
        done++;
      } catch (e) {
        log.warn('TMDB: sin datos para "' + s.title + '" (' + e.message + ')');
        if (/fetch failed|abort|ENOTFOUND|ECONN/i.test(e.message)) break; // sin internet: no insistir
      }
    }
    if (done) log.info('TMDB: metadatos actualizados para ' + done + ' titulos');
  } finally { running = false; }
}

module.exports = { refresh };
