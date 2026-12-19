'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const log = require('./logger').make('subtitulos');
const ff = require('./ffmpeg');
const { paths } = require('./config');

const LANGS = {
  spa: 'Español', es: 'Español', esp: 'Español', esl: 'Español', lat: 'Español (Latino)', latino: 'Español (Latino)',
  eng: 'Inglés', en: 'Inglés', por: 'Portugués', pt: 'Portugués', fre: 'Francés', fra: 'Francés', fr: 'Francés',
  ger: 'Alemán', deu: 'Alemán', de: 'Alemán', ita: 'Italiano', it: 'Italiano', jpn: 'Japonés', ja: 'Japonés', jp: 'Japonés',
  kor: 'Coreano', ko: 'Coreano', chi: 'Chino', zho: 'Chino', zh: 'Chino', rus: 'Ruso', ru: 'Ruso', und: '', unk: ''
};

function langName(code) {
  const c = String(code || '').toLowerCase();
  return LANGS[c] !== undefined ? LANGS[c] : (c || '');
}

function decode(buf) {
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return buf.slice(3).toString('utf8');
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return buf.slice(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    const b = Buffer.from(buf.slice(2));
    for (let i = 0; i + 1 < b.length; i += 2) { const t = b[i]; b[i] = b[i + 1]; b[i + 1] = t; }
    return b.toString('utf16le');
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { /* no es UTF-8 */ }
  try { return new TextDecoder('windows-1252').decode(buf); } catch (e) { return buf.toString('latin1'); }
}

function srtToVtt(text) {
  const t = text.replace(/\r\n?/g, '\n').replace(/\{\\[^}]*\}/g, '')
    .replace(/(\d{1,2}:\d{2}:\d{2}),(\d{1,3})/g, '$1.$2');
  return 'WEBVTT\n\n' + t.trim() + '\n';
}

function listExternal(ep) {
  const out = [];
  const dir = path.dirname(ep.file);
  const base = path.basename(ep.file, path.extname(ep.file)).toLowerCase();
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return out; }
  names.forEach((n) => {
    const m = n.match(/\.(srt|vtt|ass|ssa)$/i);
    if (!m) return;
    const low = n.toLowerCase();
    if (low.indexOf(base) !== 0) return;
    const rest = low.slice(base.length, low.length - m[0].length);
    const tokens = rest.split(/[.\-_\s\[\]()]+/).filter(Boolean);
    let lang = '';
    tokens.forEach((tk) => { if (!lang && LANGS[tk] !== undefined && LANGS[tk]) lang = tk; });
    const abs = path.join(dir, n);
    let mt = 0; try { mt = fs.statSync(abs).mtimeMs; } catch (e) { return; }
    out.push({
      key: 'x' + crypto.createHash('sha1').update(n).digest('hex').slice(0, 8), source: 'external', codec: m[1].toLowerCase(),
      lang, label: (langName(lang) || 'Externo') + ' (' + m[1].toLowerCase() + ')', supported: true, file: abs, mtime: mt
    });
  });
  return out;
}

function tracks(ep, probe) {
  const res = [];
  ((probe && probe.subs) || []).forEach((s) => {
    const ln = langName(s.lang);
    let label = ln || ('Pista ' + (s.index + 1));
    if (s.title && label.toLowerCase().indexOf(s.title.toLowerCase()) < 0) label += ' - ' + s.title;
    if (s.forced) label += ' (forzados)';
    if (s.image) label += ' (imagen: no soportado)';
    res.push({ key: 'e' + s.index, source: 'embedded', codec: s.codec, lang: s.lang, label, supported: !s.image, index: s.index });
  });
  listExternal(ep).forEach((t) => res.push(t));
  return res.map((t) => ({ key: t.key, label: t.label, lang: t.lang, supported: t.supported, source: t.source, codec: t.codec }));
}

const inflight = new Map();

function cacheName(ep, key, mt) { return path.join(paths.SUB_DIR, ep.id + '-' + key + (mt ? '-' + Math.floor(mt) : '') + '.vtt'); }

async function externalToVtt(ep, t) {
  const out = cacheName(ep, t.key, t.mtime);
  if (fs.existsSync(out)) return out;
  const buf = await fs.promises.readFile(t.file);
  let text = decode(buf);
  if (t.codec === 'srt') text = srtToVtt(text);
  else if (t.codec === 'vtt') text = /^WEBVTT/.test(text.trim()) ? text.replace(/\r\n?/g, '\n') : 'WEBVTT\n\n' + text;
  else {
    const tmp = path.join(paths.SUB_DIR, ep.id + '-' + t.key + '.src.ass');
    await fs.promises.writeFile(tmp, text, 'utf8');
    const r = await ff.run(ff.status.ffmpeg, ['-hide_banner', '-v', 'error', '-sub_charenc', 'UTF-8', '-i', tmp, '-f', 'webvtt', '-y', out], { timeout: 30000 });
    try { fs.unlinkSync(tmp); } catch (e) { /* */ }
    if (r.code !== 0) throw new Error('No se pudo convertir el subtitulo ASS: ' + r.stderr.slice(0, 160));
    return out;
  }
  await fs.promises.writeFile(out, text, 'utf8');
  return out;
}

// Extrae TODAS las pistas de texto de una vez (una sola lectura del archivo)
async function extractEmbedded(ep, probe) {
  const text = probe.subs.filter((s) => !s.image);
  if (!text.length) throw new Error('El archivo no tiene subtitulos de texto.');
  const args = ['-hide_banner', '-v', 'error', '-i', ep.file];
  const outs = [];
  text.forEach((s) => {
    const o = cacheName(ep, 'e' + s.index, 0);
    outs.push(o);
    args.push('-map', '0:s:' + s.index, '-c:s', 'webvtt', '-f', 'webvtt', '-y', o + '.part');
  });
  const r = await ff.run(ff.status.ffmpeg, args, { timeout: 15 * 60 * 1000 });
  let okAny = false;
  outs.forEach((o) => {
    try {
      if (fs.existsSync(o + '.part') && fs.statSync(o + '.part').size > 0) { fs.renameSync(o + '.part', o); okAny = true; }
      else { fs.writeFileSync(o, 'WEBVTT\n\n'); }
    } catch (e) { /* */ }
  });
  if (!okAny && r.code !== 0) throw new Error('FFmpeg no pudo extraer los subtitulos: ' + r.stderr.slice(0, 200));
}

async function getVtt(ep, key, probe) {
  const ext = listExternal(ep).find((t) => t.key === key);
  if (ext) return externalToVtt(ep, ext);
  const m = key.match(/^e(\d+)$/);
  if (!m) throw new Error('Subtitulo desconocido.');
  const idx = parseInt(m[1], 10);
  const s = probe.subs[idx];
  if (!s) throw new Error('La pista de subtitulos no existe.');
  if (s.image) throw new Error('Los subtitulos de imagen (PGS/VobSub) no estan soportados.');
  const out = cacheName(ep, key, 0);
  if (fs.existsSync(out)) return out;
  const k = ep.id + ':emb';
  if (!inflight.has(k)) {
    const p = extractEmbedded(ep, probe).finally(() => inflight.delete(k));
    inflight.set(k, p);
  }
  await inflight.get(k);
  if (!fs.existsSync(out)) throw new Error('No se pudo extraer el subtitulo.');
  return out;
}

function parseVttTime(s) {
  const parts = String(s).trim().split(':');
  if (parts.length === 3) return parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseFloat(parts[2]);
  if (parts.length === 2) return parseInt(parts[0], 10) * 60 + parseFloat(parts[1]);
  return NaN;
}

function fmtVttTime(sec) {
  if (sec < 0) sec = 0;
  const ms = Math.round(sec * 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  const p2 = (n) => (n < 10 ? '0' + n : '' + n);
  const p3 = (n) => (n < 10 ? '00' + n : n < 100 ? '0' + n : '' + n);
  return p2(h) + ':' + p2(m) + ':' + p2(s) + '.' + p3(r);
}

// Desplaza los tiempos de un WebVTT restando offsetSec (necesario cuando HLS/fMP4 empieza con -ss)
function shiftVtt(vttText, offsetSec) {
  const off = Number(offsetSec) || 0;
  if (off <= 0) return vttText;
  const blocks = String(vttText).replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const out = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i].trim();
    if (!b) continue;
    if (i === 0 && /^WEBVTT/i.test(b)) { out.push(b); continue; }
    if (/^(NOTE|STYLE|REGION)\b/.test(b)) { out.push(b); continue; }
    const lines = b.split('\n');
    let timeIdx = -1;
    for (let j = 0; j < lines.length; j++) {
      if (lines[j].indexOf('-->') >= 0) { timeIdx = j; break; }
    }
    if (timeIdx < 0) continue;
    const m = lines[timeIdx].match(/^(\S+)\s+-->\s+(\S+)(.*)$/);
    if (!m) continue;
    const start = parseVttTime(m[1]) - off;
    const end = parseVttTime(m[2]) - off;
    if (isNaN(start) || isNaN(end) || end <= 0) continue;
    lines[timeIdx] = fmtVttTime(Math.max(0, start)) + ' --> ' + fmtVttTime(end) + (m[3] || '');
    out.push(lines.join('\n'));
  }
  return out.join('\n\n') + '\n';
}

module.exports = { tracks, getVtt, decode, srtToVtt, langName, shiftVtt };
