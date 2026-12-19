'use strict';
const path = require('path');
const crypto = require('crypto');
const { paths } = require('./config');
const { JsonStore } = require('./jsonstore');
const settings = require('./settings');
const library = require('./library');

const profilesStore = new JsonStore(path.join(paths.DATA_DIR, 'profiles.json'), { profiles: [] });
const progressStore = new JsonStore(path.join(paths.DATA_DIR, 'progress.json'), {});
const userStore = new JsonStore(path.join(paths.DATA_DIR, 'userdata.json'), {});

if (!Array.isArray(profilesStore.data.profiles)) profilesStore.data.profiles = [];
if (!profilesStore.data.profiles.length) {
  profilesStore.data.profiles.push({ id: crypto.randomBytes(4).toString('hex'), name: 'Principal', color: '#e50914', emoji: '😀', pinHash: '', created: Date.now() });
  profilesStore.save();
}

const MAX_PROFILES = 10;
const COLORS = ['#e50914', '#0a84ff', '#30b050', '#f5a623', '#9b59b6', '#e84393', '#16a085', '#7f8c8d'];

function publicProfile(p) {
  return { id: p.id, name: p.name, color: p.color, emoji: p.emoji, hasPin: !!p.pinHash };
}

function list() { return profilesStore.data.profiles.map(publicProfile); }
function find(id) { return profilesStore.data.profiles.find((p) => p.id === id) || null; }

function cleanName(n) { return String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24); }
function cleanColor(c) { return /^#[0-9a-f]{6}$/i.test(c || '') ? c : COLORS[0]; }
function cleanEmoji(e) { return String(e || '🙂').slice(0, 8); }

function create(body) {
  if (profilesStore.data.profiles.length >= MAX_PROFILES) return { error: 'Maximo ' + MAX_PROFILES + ' perfiles.' };
  const name = cleanName(body.name);
  if (!name) return { error: 'El perfil necesita un nombre.' };
  const p = { id: crypto.randomBytes(4).toString('hex'), name, color: cleanColor(body.color), emoji: cleanEmoji(body.emoji), pinHash: '', created: Date.now() };
  if (body.pin) {
    if (!/^\d{4}$/.test(String(body.pin))) return { error: 'El PIN del perfil debe tener 4 digitos.' };
    p.pinHash = settings.hashSecret(String(body.pin));
  }
  profilesStore.data.profiles.push(p);
  profilesStore.save();
  return { profile: publicProfile(p) };
}

function update(id, body) {
  const p = find(id);
  if (!p) return { error: 'Perfil no encontrado.', status: 404 };
  if (body.name !== undefined) { const n = cleanName(body.name); if (!n) return { error: 'El perfil necesita un nombre.' }; p.name = n; }
  if (body.color !== undefined) p.color = cleanColor(body.color);
  if (body.emoji !== undefined) p.emoji = cleanEmoji(body.emoji);
  if (body.newPin !== undefined) {
    const np = String(body.newPin);
    if (!np) p.pinHash = '';
    else if (!/^\d{4}$/.test(np)) return { error: 'El PIN del perfil debe tener 4 digitos.' };
    else p.pinHash = settings.hashSecret(np);
  }
  profilesStore.save();
  return { profile: publicProfile(p) };
}

function remove(id) {
  const i = profilesStore.data.profiles.findIndex((p) => p.id === id);
  if (i < 0) return { error: 'Perfil no encontrado.', status: 404 };
  if (profilesStore.data.profiles.length <= 1) return { error: 'Debe existir al menos un perfil.' };
  profilesStore.data.profiles.splice(i, 1);
  profilesStore.save();
  delete progressStore.data[id];
  delete userStore.data[id];
  progressStore.save();
  userStore.save();
  return { ok: true };
}

function verifyPin(id, pin) {
  const p = find(id);
  if (!p) return false;
  if (!p.pinHash) return true;
  return settings.verifySecret(pin, p.pinHash);
}

// ---------- progreso ----------
function prof(pid) { return progressStore.data[pid] || (progressStore.data[pid] = {}); }

function isFinished(pos, dur) {
  return dur > 0 && (pos / dur >= 0.92 || (dur > 180 && dur - pos <= 90));
}

function saveProgress(pid, epId, pos, dur) {
  if (!find(pid)) return { error: 'Perfil desconocido.' };
  const ep = library.getEpisode(epId);
  if (!ep || ep.virtual) return { error: 'Capitulo desconocido.' };
  pos = Math.max(0, Number(pos) || 0);
  dur = Math.max(0, Number(dur) || 0);
  const all = prof(pid);
  const prev = all[epId];
  if (!dur && prev) dur = prev.duracionSeg || 0;
  if (!prev && pos < 5) return { ok: true, skipped: true };
  if (dur && pos > dur) pos = dur;
  all[epId] = { posicionSeg: Math.round(pos * 10) / 10, duracionSeg: Math.round(dur), visto: isFinished(pos, dur), actualizado: Date.now(), serieId: ep.seriesId };
  progressStore.save();
  return { ok: true, entry: all[epId] };
}

function setWatched(pid, epIds, watched) {
  const all = prof(pid);
  epIds.forEach((id) => {
    const ep = library.getEpisode(id);
    if (!ep) return;
    const prev = all[id] || {};
    all[id] = {
      posicionSeg: watched ? (prev.duracionSeg || prev.posicionSeg || 0) : 0,
      duracionSeg: prev.duracionSeg || 0,
      visto: !!watched, actualizado: Date.now(), serieId: ep.seriesId
    };
  });
  progressStore.save();
}

function getEntry(pid, epId) { return (progressStore.data[pid] || {})[epId] || null; }

function seriesProgress(pid, series) {
  const all = progressStore.data[pid] || {};
  const out = {};
  series.episodes.forEach((e) => { if (all[e.id]) out[e.id] = { pos: all[e.id].posicionSeg, dur: all[e.id].duracionSeg, visto: all[e.id].visto }; });
  return out;
}

// Posicion de reanudacion: 5 s antes; si estaba visto, desde 0
function resumePosition(pid, epId) {
  const e = getEntry(pid, epId);
  if (!e || e.visto) return 0;
  return Math.max(0, e.posicionSeg - 5);
}

function continueWatching(pid) {
  const all = progressStore.data[pid] || {};
  const latest = {};
  Object.keys(all).forEach((epId) => {
    const ep = library.getEpisode(epId);
    if (!ep || ep.virtual || !library.getSeries(ep.seriesId)) return;
    const p = all[epId];
    const cur = latest[ep.seriesId];
    if (!cur || p.actualizado > cur.p.actualizado) latest[ep.seriesId] = { ep, p };
  });
  const out = [];
  Object.keys(latest).forEach((sid) => {
    const s = library.getSeries(sid);
    let ep = latest[sid].ep;
    const p = latest[sid].p;
    let pos = 0, dur = p.duracionSeg || 0;
    if (p.visto) {
      const nx = library.neighbors(ep.id).next;
      if (!nx || s.kind === 'movie') return;
      const np = all[nx.id];
      if (np && np.visto) return;
      ep = nx;
      pos = np ? np.posicionSeg : 0;
      dur = np ? np.duracionSeg : 0;
    } else {
      if (p.posicionSeg < 10) return;
      pos = p.posicionSeg;
    }
    out.push({
      seriesId: sid, episodeId: ep.id, label: library.epLabel(s, ep), epTitle: ep.title || '', seriesTitle: s.title, kind: s.kind,
      pos, dur, updated: p.actualizado, resume: Math.max(0, pos - 5)
    });
  });
  out.sort((a, b) => b.updated - a.updated);
  return out;
}

// ---------- favoritos y preferencias ----------
function ud(pid) {
  const u = userStore.data[pid] || (userStore.data[pid] = {});
  if (!u.favorites) u.favorites = [];
  if (!u.prefs) u.prefs = {};
  return u;
}

function favorites(pid) { return ud(pid).favorites.slice(); }

function setFavorite(pid, sid, on) {
  const u = ud(pid);
  const i = u.favorites.indexOf(sid);
  if (on && i < 0) u.favorites.unshift(sid);
  if (!on && i >= 0) u.favorites.splice(i, 1);
  userStore.save();
}

function prefs(pid, sid) { return ud(pid).prefs[sid] || {}; }

function setPrefs(pid, sid, patch) {
  const u = ud(pid);
  const cur = u.prefs[sid] || {};
  ['audioLang', 'audioIndex', 'subKey', 'subLang'].forEach((k) => { if (patch[k] !== undefined) cur[k] = patch[k]; });
  u.prefs[sid] = cur;
  userStore.save();
}

module.exports = {
  list, find, create, update, remove, verifyPin, saveProgress, setWatched, getEntry, seriesProgress, resumePosition,
  continueWatching, favorites, setFavorite, prefs, setPrefs, progressStore, profilesStore, userStore, isFinished
};
