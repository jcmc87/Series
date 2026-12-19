'use strict';
// PIN de administrador (con limite de intentos), mismo origen, acceso remoto con contrasena.
const crypto = require('crypto');
const settings = require('./settings');
const log = require('./logger').make('seguridad');

const fails = new Map(); // clave -> {n, until}
const MAX_FAILS = 5;
const LOCK_MS = 5 * 60 * 1000;

function blockedFor(key) {
  const f = fails.get(key);
  if (!f) return 0;
  if (f.until && f.until > Date.now()) return Math.ceil((f.until - Date.now()) / 1000);
  if (f.until && f.until <= Date.now()) fails.delete(key);
  return 0;
}

function registerFail(key) {
  const f = fails.get(key) || { n: 0, until: 0 };
  f.n++;
  if (f.n >= MAX_FAILS) { f.until = Date.now() + LOCK_MS; f.n = 0; log.warn('Demasiados intentos fallidos para ' + key + '; bloqueado 5 min'); }
  fails.set(key, f);
}

function clearFails(key) { fails.delete(key); }

function isPrivateIp(ip) {
  ip = String(ip || '').replace(/^::ffff:/, '');
  if (ip === '::1' || ip === '127.0.0.1' || ip === 'localhost') return true;
  if (/^10\./.test(ip) || /^192\.168\./.test(ip) || /^169\.254\./.test(ip) || /^127\./.test(ip)) return true;
  const m = ip.match(/^172\.(\d+)\./);
  if (m && +m[1] >= 16 && +m[1] <= 31) return true;
  if (/^fe80:/i.test(ip) || /^f[cd][0-9a-f]{2}:/i.test(ip)) return true;
  return false;
}

function viaTunnel(req) {
  const h = req.headers;
  return !!(h['cf-connecting-ip'] || h['x-forwarded-for'] || h['x-forwarded-host'] || h['cf-ray'] || h['ngrok-skip-browser-warning'] || h['x-original-host']);
}

function isRemote(req) {
  return viaTunnel(req) || !isPrivateIp(req.socket.remoteAddress);
}

function clientIp(req) {
  const h = req.headers;
  const fwd = h['cf-connecting-ip'] || (h['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

function authToken() {
  return crypto.createHmac('sha256', settings.get().remote.secret || 'x').update('series-local-auth-v1').digest('hex');
}

function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function hasAuthCookie(req) {
  const c = parseCookies(req).sl_auth;
  if (!c) return false;
  const exp = authToken();
  return c.length === exp.length && crypto.timingSafeEqual(Buffer.from(c), Buffer.from(exp));
}

function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o || o === 'null') return true; // peticiones sin Origin (navegadores viejos de TV, fetch GET)
  try { return new URL(o).host === req.headers.host; } catch (e) { return false; }
}

const LOGIN_PAGE = '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Acceso</title>' +
  '<style>body{margin:0;background:#141414;color:#fff;font-family:Arial,sans-serif;text-align:center;padding-top:15vh}input,button{font-size:18px;padding:12px 16px;border-radius:4px;border:0;margin:6px}' +
  'input{width:240px}button{background:#e50914;color:#fff;cursor:pointer}#e{color:#ff6b6b;min-height:24px}</style></head><body><h1>Mi Netflix casero</h1><p>Acceso remoto protegido</p>' +
  '<form id="f"><input id="p" type="password" placeholder="Contraseña" autofocus><br><button>Entrar</button></form><div id="e"></div>' +
  '<script>document.getElementById("f").onsubmit=function(ev){ev.preventDefault();var x=new XMLHttpRequest();x.open("POST","/api/auth/login");x.setRequestHeader("Content-Type","application/json");' +
  'x.onload=function(){if(x.status===200){location.reload()}else{var r={};try{r=JSON.parse(x.responseText)}catch(e){}document.getElementById("e").textContent=r.error||"Error"}};' +
  'x.send(JSON.stringify({password:document.getElementById("p").value}))};</script></body></html>';

// Middleware global: origen, acceso remoto
function gate(req, res, next) {
  const s = settings.get();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !sameOrigin(req)) {
    return res.status(403).json({ error: 'Origen no permitido (solo se acepta el mismo origen).' });
  }
  if (isRemote(req)) {
    if (!s.remote.enabled) {
      return res.status(403).type('text').send('El acceso remoto esta desactivado en este servidor.');
    }
    if (req.path === '/api/auth/login') return next();
    if (!hasAuthCookie(req)) {
      if (req.path.indexOf('/api/') === 0 || req.path === '/ws') return res.status(401).json({ error: 'Se requiere contrasena de acceso.', code: 'auth' });
      return res.status(401).type('html').send(LOGIN_PAGE);
    }
  }
  next();
}

function checkUpgrade(req) {
  if (!sameOrigin(req)) return '403 Forbidden';
  if (isRemote(req)) {
    if (!settings.get().remote.enabled) return '403 Forbidden';
    if (!hasAuthCookie(req)) return '401 Unauthorized';
  }
  return null;
}

function login(req, res) {
  const key = 'login:' + clientIp(req);
  const wait = blockedFor(key);
  if (wait) return res.status(429).json({ error: 'Demasiados intentos. Espera ' + wait + ' s.' });
  const s = settings.get();
  if (!s.remote.passwordHash || !settings.verifySecret(String((req.body && req.body.password) || ''), s.remote.passwordHash)) {
    registerFail(key);
    return res.status(401).json({ error: 'Contrasena incorrecta.' });
  }
  clearFails(key);
  const secure = String(req.headers['x-forwarded-proto'] || '').indexOf('https') >= 0 ? '; Secure' : '';
  res.setHeader('Set-Cookie', 'sl_auth=' + authToken() + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000' + secure);
  res.json({ ok: true });
}

// PIN de administrador para ajustes
function adminGuard(req, res, next) {
  const s = settings.get();
  if (!s.adminPinHash) return next();
  const key = 'admin:' + clientIp(req);
  const wait = blockedFor(key);
  if (wait) return res.status(429).json({ error: 'Demasiados intentos. Espera ' + wait + ' s.', code: 'admin' });
  const pin = req.headers['x-admin-pin'];
  if (!pin || !settings.verifySecret(String(pin), s.adminPinHash)) {
    if (pin) registerFail(key);
    return res.status(401).json({ error: pin ? 'PIN de administrador incorrecto.' : 'Se requiere el PIN de administrador.', code: 'admin' });
  }
  clearFails(key);
  next();
}

function verifyAdmin(req, res) {
  const s = settings.get();
  if (!s.adminPinHash) return res.json({ ok: true, required: false });
  const key = 'admin:' + clientIp(req);
  const wait = blockedFor(key);
  if (wait) return res.status(429).json({ error: 'Demasiados intentos. Espera ' + wait + ' s.' });
  if (settings.verifySecret(String((req.body && req.body.pin) || ''), s.adminPinHash)) { clearFails(key); return res.json({ ok: true, required: true }); }
  registerFail(key);
  res.status(401).json({ error: 'PIN de administrador incorrecto.' });
}

// Limite de intentos para PIN de perfil
function profilePinAttempt(req, profileId, ok) {
  const key = 'profile:' + clientIp(req) + ':' + profileId;
  if (ok) clearFails(key); else registerFail(key);
}
function profilePinBlocked(req, profileId) { return blockedFor('profile:' + clientIp(req) + ':' + profileId); }

module.exports = { gate, checkUpgrade, login, adminGuard, verifyAdmin, profilePinAttempt, profilePinBlocked, isRemote, clientIp, isPrivateIp, sameOrigin };
