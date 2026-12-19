'use strict';
const crypto = require('crypto');
const path = require('path');
const { paths, DEFAULT_SETTINGS } = require('./config');
const { JsonStore, clone } = require('./jsonstore');

const store = new JsonStore(path.join(paths.DATA_DIR, 'settings.json'), DEFAULT_SETTINGS);

function merge(base, over) {
  const out = clone(base);
  if (!over || typeof over !== 'object') return out;
  Object.keys(over).forEach((k) => {
    if (over[k] && typeof over[k] === 'object' && !Array.isArray(over[k]) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = merge(out[k], over[k]);
    } else if (over[k] !== undefined) {
      out[k] = over[k];
    }
  });
  return out;
}

// Completa con valores por defecto (por si el usuario edito el JSON a mano)
store.data = merge(DEFAULT_SETTINGS, store.data);
if (!store.data.remote.secret) store.data.remote.secret = crypto.randomBytes(24).toString('hex');
store.save();

function hashSecret(s) {
  const salt = crypto.randomBytes(12).toString('hex');
  const h = crypto.scryptSync(String(s), salt, 32).toString('hex');
  return 'scrypt$' + salt + '$' + h;
}

function verifySecret(s, stored) {
  if (!stored) return false;
  const parts = String(stored).split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const h = crypto.scryptSync(String(s), parts[1], 32);
    const exp = Buffer.from(parts[2], 'hex');
    return exp.length === h.length && crypto.timingSafeEqual(h, exp);
  } catch (e) { return false; }
}

function get() { return store.data; }

function num(v, min, max, def) {
  const n = parseInt(v, 10);
  if (isNaN(n)) return def;
  return Math.max(min, Math.min(max, n));
}

// Vista segura para el cliente (sin hashes ni claves)
function publicView() {
  const s = store.data;
  return {
    port: s.port,
    libraries: s.libraries,
    autoScan: s.autoScan,
    autoNextSeconds: s.autoNextSeconds,
    uiMode: s.uiMode,
    tmdb: { enabled: !!s.tmdb.enabled, hasKey: !!s.tmdb.apiKey, language: s.tmdb.language },
    transcode: s.transcode,
    adminPinSet: !!s.adminPinHash,
    remote: { enabled: !!s.remote.enabled, passwordSet: !!s.remote.passwordHash, tunnel: s.remote.tunnel }
  };
}

// Aplica cambios validando campos permitidos
function update(patch) {
  const s = store.data;
  const errors = [];
  if (patch.port !== undefined) s.port = num(patch.port, 1, 65535, s.port);
  if (Array.isArray(patch.libraries)) {
    s.libraries = patch.libraries.map((l) => {
      if (typeof l === 'string') l = { path: l };
      const p = String(l.path || '').trim();
      if (!p) return null;
      const kind = ['auto', 'series', 'movies'].indexOf(l.kind) >= 0 ? l.kind : 'auto';
      return { path: p, name: String(l.name || '').trim() || path.basename(p.replace(/[\\/]+$/, '')) || p, kind };
    }).filter(Boolean);
  }
  if (patch.autoScan !== undefined) s.autoScan = !!patch.autoScan;
  if (patch.autoNextSeconds !== undefined) s.autoNextSeconds = num(patch.autoNextSeconds, 3, 60, 10);
  if (patch.uiMode !== undefined && ['auto', 'tv', 'mobile', 'pc'].indexOf(patch.uiMode) >= 0) s.uiMode = patch.uiMode;
  if (patch.tmdb) {
    if (patch.tmdb.enabled !== undefined) s.tmdb.enabled = !!patch.tmdb.enabled;
    if (typeof patch.tmdb.apiKey === 'string' && patch.tmdb.apiKey.trim()) s.tmdb.apiKey = patch.tmdb.apiKey.trim();
    if (patch.tmdb.clearKey) s.tmdb.apiKey = '';
    if (typeof patch.tmdb.language === 'string' && patch.tmdb.language) s.tmdb.language = patch.tmdb.language;
  }
  if (patch.transcode) {
    const t = patch.transcode;
    if (t.maxSessions !== undefined) s.transcode.maxSessions = num(t.maxSessions, 1, 16, 3);
    if (t.hwAccel !== undefined && ['auto', 'off', 'nvenc', 'qsv', 'amf'].indexOf(t.hwAccel) >= 0) s.transcode.hwAccel = t.hwAccel;
    ['tv', 'pc', 'mobile'].forEach((k) => {
      if (t[k]) {
        if (t[k].maxHeight !== undefined) s.transcode[k].maxHeight = num(t[k].maxHeight, 240, 2160, s.transcode[k].maxHeight);
        if (t[k].maxBitrateK !== undefined) s.transcode[k].maxBitrateK = num(t[k].maxBitrateK, 500, 60000, s.transcode[k].maxBitrateK);
      }
    });
  }
  if (patch.adminPinNew !== undefined) {
    const pin = String(patch.adminPinNew).trim();
    if (!pin) s.adminPinHash = '';
    else if (!/^\d{4,12}$/.test(pin)) errors.push('El PIN de administrador debe tener entre 4 y 12 digitos.');
    else s.adminPinHash = hashSecret(pin);
  }
  if (patch.remote) {
    const r = patch.remote;
    if (typeof r.password === 'string' && r.password) {
      if (r.password.length < 6) errors.push('La contrasena de acceso remoto debe tener al menos 6 caracteres.');
      else { s.remote.passwordHash = hashSecret(r.password); s.remote.secret = crypto.randomBytes(24).toString('hex'); }
    }
    if (r.tunnel !== undefined && ['cloudflared', 'ngrok'].indexOf(r.tunnel) >= 0) s.remote.tunnel = r.tunnel;
    if (r.enabled !== undefined) {
      if (r.enabled && !s.remote.passwordHash) errors.push('Para activar el modo remoto primero define una contrasena de acceso.');
      else s.remote.enabled = !!r.enabled;
    }
  }
  store.save();
  return errors;
}

module.exports = { get, update, publicView, hashSecret, verifySecret, store };
