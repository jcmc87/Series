'use strict';
// Dispositivos y control remoto: registro persistente, WebSocket con respaldo de long-polling.
const path = require('path');
const { WebSocketServer } = require('ws');
const log = require('./logger').make('dispositivos');
const { paths } = require('./config');
const { JsonStore } = require('./jsonstore');
const security = require('./security');

const store = new JsonStore(path.join(paths.DATA_DIR, 'devices.json'), { devices: {} });
if (!store.data.devices) store.data.devices = {};

const conns = new Map();      // deviceId -> Set(conn)
const lastState = new Map();  // deviceId -> {state, ts}
const lastLoad = new Map();   // deviceId -> {cmd, ts}
const ACTIONS = ['load', 'play', 'pause', 'toggle', 'seek', 'seekrel', 'volume', 'mute', 'next', 'prev', 'audio', 'sub', 'speed', 'stop', 'activate'];
let broadcastTimer = null;
let nextConnId = 1;

function detectName(ua) {
  ua = String(ua || '');
  let os = 'Dispositivo';
  const isAndroid = /Android/i.test(ua);
  if (isAndroid && (/\bTV\b|AFTT|AFTM|BRAVIA|SmartTV|AndroidTV|Android TV|Philips|HbbTV/i.test(ua) || !/Mobile/i.test(ua))) return /Mobile/i.test(ua) || /Tablet/i.test(ua) ? 'Tablet Android' : 'Android TV';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (isAndroid) { const m = ua.match(/;\s*([^;)]+?)\s+Build/); return 'Android' + (m ? ' (' + m[1] + ')' : ' (móvil)'); }
  if (/Tizen/i.test(ua)) return 'Samsung TV';
  if (/Web0S|webOS/i.test(ua)) return 'LG TV';
  if (/Windows/i.test(ua)) os = 'Windows'; else if (/Mac OS X|Macintosh/i.test(ua)) os = 'Mac'; else if (/CrOS/i.test(ua)) os = 'ChromeOS'; else if (/Linux/i.test(ua)) os = 'Linux';
  let br = 'Navegador';
  if (/Edg\//.test(ua)) br = 'Edge'; else if (/OPR\//.test(ua)) br = 'Opera'; else if (/Firefox\//.test(ua)) br = 'Firefox';
  else if (/Chrome\//.test(ua)) br = 'Chrome'; else if (/Safari\//.test(ua)) br = 'Safari';
  return br + ' en ' + os;
}

function sanitizeName(n) { return String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 32); }

function ensure(id) {
  let d = store.data.devices[id];
  if (!d) { d = store.data.devices[id] = { id, name: '', customName: '', kind: 'pc', ua: '', screen: false, lastSeen: Date.now(), works: {}, created: Date.now() }; }
  if (!d.works) d.works = {};
  return d;
}

function validId(id) { return typeof id === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(id); }

function isOnline(id) {
  const set = conns.get(id);
  return !!(set && set.size);
}

function playingInfo(id) {
  const ls = lastState.get(id);
  if (!ls || Date.now() - ls.ts > 8000) return null;
  const s = ls.state || {};
  if (!s.episodeId || s.status === 'stopped' || s.status === 'idle') return null;
  return { title: s.title || '', label: s.label || '', status: s.status, pos: s.pos || 0, dur: s.dur || 0, profileId: s.profileId || null, episodeId: s.episodeId };
}

function view(d) {
  return {
    id: d.id, name: d.customName || d.name || detectName(d.ua), customName: d.customName || '', kind: d.kind, screen: !!d.screen,
    online: isOnline(d.id), playing: playingInfo(d.id), lastSeen: d.lastSeen
  };
}

function list() {
  const arr = Object.keys(store.data.devices).map((id) => view(store.data.devices[id]));
  const count = {};
  arr.forEach((d) => { count[d.name] = (count[d.name] || 0) + 1; });
  arr.forEach((d) => { if (count[d.name] > 1) d.name += ' · ' + d.id.slice(0, 3); });
  arr.sort((a, b) => (b.online - a.online) || (b.screen - a.screen) || a.name.localeCompare(b.name));
  return arr;
}

function broadcastDevices() {
  clearTimeout(broadcastTimer);
  broadcastTimer = setTimeout(() => {
    const msg = { t: 'devices', devices: list() };
    conns.forEach((set) => set.forEach((c) => c.send(msg)));
  }, 150);
}

function addConn(id, c) {
  let set = conns.get(id);
  if (!set) { set = new Set(); conns.set(id, set); }
  const was = set.size > 0;
  set.add(c);
  if (!was) broadcastDevices();
}

function removeConn(c) {
  const set = conns.get(c.deviceId);
  if (!set) return;
  set.delete(c);
  if (!set.size) {
    conns.delete(c.deviceId);
    const d = store.data.devices[c.deviceId];
    if (d) { d.lastSeen = Date.now(); store.save(); log.info('Dispositivo sin conexion: ' + view(d).name); }
    broadcastDevices();
  }
}

function sendTo(id, msg) {
  const set = conns.get(id);
  if (!set) return 0;
  set.forEach((c) => c.send(msg));
  return set.size;
}

function handle(c, msg) {
  if (!msg || typeof msg !== 'object') return;
  c.lastBeat = Date.now();
  switch (msg.t) {
    case 'hello': {
      const d = ensure(c.deviceId);
      const wasKnown = !!d.ua;
      d.ua = String(msg.ua || d.ua || '').slice(0, 300);
      d.name = detectName(d.ua);
      if (['tv', 'mobile', 'pc'].indexOf(msg.kind) >= 0) d.kind = msg.kind;
      if (msg.screen !== undefined) d.screen = !!msg.screen;
      d.lastSeen = Date.now();
      store.save();
      if (!wasKnown) log.info('Dispositivo nuevo: ' + view(d).name + ' (' + d.kind + ')');
      c.hello = true;
      addConn(c.deviceId, c);
      let resume = null;
      const ll = lastLoad.get(c.deviceId);
      const ls = lastState.get(c.deviceId);
      if (d.screen && ll && ls && Date.now() - ls.ts < 10 * 60000 && ls.state && (ls.state.status === 'playing' || ls.state.status === 'paused') && ls.state.episodeId === ll.cmd.episodeId) {
        resume = Object.assign({}, ll.cmd, { pos: ls.state.pos || ll.cmd.pos || 0, action: 'load', resumed: true });
      }
      c.send({ t: 'welcome', device: view(d), devices: list(), resume, serverTime: Date.now() });
      broadcastDevices();
      break;
    }
    case 'hb':
      c.send({ t: 'hb', serverTime: Date.now() });
      break;
    case 'screen': {
      const d = ensure(c.deviceId);
      d.screen = !!msg.on;
      store.save();
      broadcastDevices();
      break;
    }
    case 'state': {
      if (!msg.s || typeof msg.s !== 'object') return;
      const prev = lastState.get(c.deviceId);
      lastState.set(c.deviceId, { state: msg.s, ts: Date.now() });
      conns.forEach((set) => set.forEach((o) => { if (o.subs.has(c.deviceId)) o.send({ t: 'state', deviceId: c.deviceId, s: msg.s }); }));
      const was = prev && prev.state && prev.state.status;
      if (was !== msg.s.status) broadcastDevices();
      break;
    }
    case 'sub': {
      if (!msg.to) return;
      c.subs.add(msg.to);
      const ls = lastState.get(msg.to);
      if (ls && Date.now() - ls.ts < 8000) c.send({ t: 'state', deviceId: msg.to, s: ls.state });
      break;
    }
    case 'unsub':
      c.subs.delete(msg.to);
      break;
    case 'cmd': {
      const cmd = msg.cmd;
      if (!cmd || ACTIONS.indexOf(cmd.action) < 0 || !validId(msg.to)) return;
      const target = store.data.devices[msg.to];
      if (!target) return c.send({ t: 'error', msg: 'Dispositivo desconocido.' });
      if (!isOnline(msg.to)) return c.send({ t: 'error', code: 'offline', msg: 'La pantalla "' + view(target).name + '" esta sin conexion. Enciende el dispositivo y abre /pantalla.' });
      if (cmd.action === 'load') lastLoad.set(msg.to, { cmd, ts: Date.now() });
      if (cmd.action === 'stop') { lastLoad.delete(msg.to); }
      sendTo(msg.to, { t: 'cmd', from: c.deviceId, cmd });
      break;
    }
    default:
      break;
  }
}

function newConn(deviceId, send, transport) {
  return { id: nextConnId++, deviceId, transport, send, subs: new Set(), lastBeat: Date.now(), hello: false };
}

// ---------- WebSocket ----------
function attachWs(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws') { socket.destroy(); return; }
    const deny = security.checkUpgrade(req);
    if (deny) { socket.write('HTTP/1.1 ' + deny + '\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }
    const id = url.searchParams.get('d');
    if (!validId(id)) { socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const c = newConn(id, (obj) => { if (ws.readyState === 1) { try { ws.send(JSON.stringify(obj)); } catch (e) { /* cerrado */ } } }, 'ws');
      c.ws = ws;
      ws.on('message', (data) => {
        let m; try { m = JSON.parse(String(data)); } catch (e) { return; }
        try { handle(c, m); } catch (e) { log.error('Error procesando mensaje WS: ' + e.stack); }
      });
      ws.on('close', () => removeConn(c));
      ws.on('error', () => { try { ws.terminate(); } catch (e) { /* */ } });
    });
  });
  return wss;
}

// ---------- Long-polling (respaldo) ----------
const pollConns = new Map(); // deviceId -> conn

function getPollConn(id) {
  let c = pollConns.get(id);
  if (!c) {
    c = newConn(id, null, 'poll');
    c.queue = [];
    c.waiter = null;
    c.send = (obj) => {
      c.queue.push(obj);
      if (c.waiter) { const w = c.waiter; c.waiter = null; w(); }
    };
    pollConns.set(id, c);
  }
  return c;
}

function poll(req, res) {
  const id = String(req.query.d || '');
  if (!validId(id)) return res.status(400).json({ error: 'Dispositivo invalido' });
  const c = getPollConn(id);
  c.lastBeat = Date.now();
  if (c.hello) addConn(id, c);
  else if (!c.queue.length) c.queue.push({ t: 'rehello' });
  const flush = () => {
    const msgs = c.queue.splice(0, c.queue.length);
    res.json({ msgs });
  };
  if (c.queue.length) return flush();
  if (c.waiter) { const w = c.waiter; c.waiter = null; w(); }
  let done = false;
  const finish = () => { if (done) return; done = true; clearTimeout(t); c.lastBeat = Date.now(); if (!res.writableEnded) flush(); };
  const t = setTimeout(finish, 25000);
  c.waiter = finish;
  req.on('close', () => { if (!done) { done = true; clearTimeout(t); if (c.waiter === finish) c.waiter = null; } });
}

function pollSend(req, res) {
  const id = String(req.body.d || '');
  if (!validId(id)) return res.status(400).json({ error: 'Dispositivo invalido' });
  const c = getPollConn(id);
  handle(c, req.body.msg);
  res.json({ ok: true });
}

// ---------- mantenimiento ----------
const hbTimer = setInterval(() => {
  const now = Date.now();
  conns.forEach((set) => set.forEach((c) => {
    const limit = c.transport === 'ws' ? 35000 : 40000;
    if (now - c.lastBeat > limit) {
      if (c.transport === 'ws' && c.ws) { try { c.ws.terminate(); } catch (e) { /* */ } }
      removeConn(c);
      if (c.transport === 'poll') pollConns.delete(c.deviceId);
    }
  }));
}, 5000);
hbTimer.unref();

function setCustomName(id, name) {
  const d = store.data.devices[id];
  if (!d) return false;
  d.customName = sanitizeName(name);
  store.save();
  broadcastDevices();
  return true;
}

function forget(id) {
  if (isOnline(id)) return false;
  delete store.data.devices[id];
  store.save();
  broadcastDevices();
  return true;
}

function rememberWorks(id, sig, mode) {
  const d = ensure(id);
  if (d.works[sig] !== mode) {
    d.works[sig] = mode;
    const keys = Object.keys(d.works);
    if (keys.length > 200) delete d.works[keys[0]];
    store.save();
  }
}

function getWorks(id, sig) {
  const d = store.data.devices[id];
  return d && d.works ? d.works[sig] : undefined;
}

function touch(id, info) {
  const d = ensure(id);
  if (info) {
    if (info.ua) { d.ua = String(info.ua).slice(0, 300); d.name = detectName(d.ua); }
    if (['tv', 'mobile', 'pc'].indexOf(info.kind) >= 0) d.kind = info.kind;
  }
  d.lastSeen = Date.now();
  return d;
}

function getDevice(id) { return store.data.devices[id] || null; }
function nameOf(id) { const d = store.data.devices[id]; return d ? view(d).name : id; }
function connectedCount() { let n = 0; conns.forEach((s) => { if (s.size) n++; }); return n; }

module.exports = {
  attachWs, poll, pollSend, list, setCustomName, forget, rememberWorks, getWorks, touch, getDevice, nameOf, validId,
  detectName, connectedCount, store, broadcastDevices
};
