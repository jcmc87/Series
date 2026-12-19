'use strict';
const fs = require('fs');
const path = require('path');
const { paths } = require('./config');

const RING_MAX = 800;
const ring = [];
let currentDay = '';
let stream = null;

function pad(n) { return n < 10 ? '0' + n : '' + n; }

function openStream() {
  const d = new Date();
  const day = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  if (day === currentDay && stream) return;
  currentDay = day;
  try { if (stream) stream.end(); } catch (e) { /* ignorar */ }
  try {
    stream = fs.createWriteStream(path.join(paths.LOG_DIR, 'series-' + day + '.log'), { flags: 'a' });
    stream.on('error', () => { stream = null; });
  } catch (e) { stream = null; }
}

function cleanOldLogs() {
  try {
    const limit = Date.now() - 14 * 86400000;
    for (const f of fs.readdirSync(paths.LOG_DIR)) {
      const p = path.join(paths.LOG_DIR, f);
      if (/^series-.*\.log$/.test(f) && fs.statSync(p).mtimeMs < limit) fs.unlinkSync(p);
    }
  } catch (e) { /* ignorar */ }
}

function stamp() {
  const d = new Date();
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function write(level, scope, msg) {
  const text = typeof msg === 'string' ? msg : (msg && msg.stack) || String(msg);
  const line = stamp() + ' ' + level.padEnd(5) + ' [' + scope + '] ' + text;
  ring.push(line);
  if (ring.length > RING_MAX) ring.shift();
  if (level === 'ERROR') console.error(line);
  else if (level === 'WARN') console.warn(line);
  else console.log(line);
  try {
    openStream();
    if (stream) stream.write(new Date().toISOString() + ' ' + line + '\n');
  } catch (e) { /* ignorar */ }
}

function make(scope) {
  return {
    info: (m) => write('INFO', scope, m),
    warn: (m) => write('WARN', scope, m),
    error: (m) => write('ERROR', scope, m),
    debug: (m) => { if (process.env.SERIES_DEBUG) write('DEBUG', scope, m); }
  };
}

function tail(n) {
  return ring.slice(-(n || 200));
}

cleanOldLogs();

module.exports = { make, tail };
