'use strict';
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const log = require('./logger').make('ffmpeg');
const { paths } = require('./config');
const { JsonStore } = require('./jsonstore');

const status = {
  ready: false,
  ffmpeg: null,
  ffprobe: null,
  source: null,
  version: '',
  encoders: {},      // h264_nvenc, h264_qsv, h264_amf, libx264, libx265 -> disponible
  hwWorking: {},     // resultado de la prueba real de codificacion
  filters: {},
  problem: null,
  installHint: 'winget install Gyan.FFmpeg   (luego cierra y abre PowerShell / vuelve a ejecutar iniciar.bat)'
};

const children = new Set();
let hwDisabled = {};

function which(name) {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').concat(['']) : [''];
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    for (const e of exts) {
      const p = path.join(d.replace(/^"|"$/g, ''), name + e);
      try { if (fs.statSync(p).isFile()) return p; } catch (x) { /* siguiente */ }
    }
  }
  return null;
}

function locate() {
  let ff = which('ffmpeg');
  let fp = which('ffprobe');
  if (ff && fp) { status.source = 'sistema (PATH)'; status.ffmpeg = ff; status.ffprobe = fp; return; }
  let sff = null, sfp = null;
  try { sff = require('ffmpeg-static'); } catch (e) { /* no instalado */ }
  try { sfp = require('ffprobe-static').path; } catch (e) { /* no instalado */ }
  if (sff && !fs.existsSync(sff)) sff = null;
  if (sfp && !fs.existsSync(sfp)) sfp = null;
  status.ffmpeg = ff || sff;
  status.ffprobe = fp || sfp;
  status.source = (ff || fp) ? 'mixto (sistema + ffmpeg-static)' : (sff || sfp) ? 'ffmpeg-static / ffprobe-static (npm)' : null;
}

function run(bin, args, opts) {
  opts = opts || {};
  return new Promise((resolve) => {
    let out = '', err = '';
    let child;
    try {
      child = cp.spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { return resolve({ code: -1, stdout: '', stderr: e.message }); }
    children.add(child);
    let timer = null;
    if (opts.timeout) timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) { /* */ } err += '\n[timeout]'; }, opts.timeout);
    child.stdout.on('data', (d) => { out += d; if (out.length > 5e6) out = out.slice(-2e6); });
    child.stderr.on('data', (d) => { err += d; if (err.length > 2e5) err = err.slice(-1e5); });
    child.on('error', (e) => { err += e.message; });
    child.on('close', (code) => {
      children.delete(child);
      if (timer) clearTimeout(timer);
      resolve({ code: code === null ? -1 : code, stdout: out, stderr: err });
    });
  });
}

async function init(settings) {
  locate();
  if (!status.ffmpeg || !status.ffprobe) {
    status.problem = 'No se encontro FFmpeg/FFprobe. Instala con: ' + status.installHint + ' o ejecuta "npm install" para usar ffmpeg-static.';
    log.error(status.problem);
    status.ready = false;
    return status;
  }
  const v = await run(status.ffmpeg, ['-hide_banner', '-version'], { timeout: 15000 });
  if (v.code !== 0) {
    status.problem = 'FFmpeg no se pudo ejecutar (' + status.ffmpeg + '): ' + v.stderr.slice(0, 200);
    log.error(status.problem);
    return status;
  }
  status.version = (v.stdout.split('\n')[0] || '').trim();
  log.info('FFmpeg: ' + status.ffmpeg + ' [' + status.source + '] ' + status.version);
  const enc = await run(status.ffmpeg, ['-hide_banner', '-encoders'], { timeout: 15000 });
  ['libx264', 'libx265', 'h264_nvenc', 'h264_qsv', 'h264_amf', 'aac', 'libvpx-vp9', 'mpeg4'].forEach((e) => {
    status.encoders[e] = new RegExp('\\s' + e + '\\s').test(enc.stdout);
  });
  const fl = await run(status.ffmpeg, ['-hide_banner', '-filters'], { timeout: 15000 });
  ['zscale', 'tonemap', 'scale_cuda'].forEach((f) => { status.filters[f] = new RegExp('\\s' + f + '\\s').test(fl.stdout); });
  status.ready = true;
  status.problem = null;
  // Prueba real de los codificadores por hardware (en segundo plano)
  testHardware(settings).catch(() => {});
  return status;
}

async function testHardware() {
  for (const enc of ['h264_nvenc', 'h264_qsv', 'h264_amf']) {
    if (!status.encoders[enc]) { status.hwWorking[enc] = false; continue; }
    const r = await run(status.ffmpeg, ['-hide_banner', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25:duration=0.6',
      '-pix_fmt', 'yuv420p', '-c:v', enc, '-f', 'null', '-'], { timeout: 20000 });
    status.hwWorking[enc] = r.code === 0;
    log.info('Codificador por hardware ' + enc + ': ' + (r.code === 0 ? 'FUNCIONA' : 'no disponible en este equipo'));
  }
}

// Elige el codificador H.264 segun ajustes + deteccion
function pickEncoder(hwAccel) {
  if (status.ready && hwAccel !== 'off') {
    const map = { nvenc: 'h264_nvenc', qsv: 'h264_qsv', amf: 'h264_amf' };
    const order = hwAccel && map[hwAccel] ? [map[hwAccel]] : ['h264_nvenc', 'h264_qsv', 'h264_amf'];
    for (const e of order) if (status.hwWorking[e] && !hwDisabled[e]) return e;
  }
  return status.encoders.libx264 === false ? 'mpeg4' : 'libx264';
}

function disableEncoder(e) { hwDisabled[e] = true; log.warn('Codificador ' + e + ' desactivado tras un fallo; se usara libx264.'); }

// ---------- ffprobe ----------
const probeCache = new JsonStore(path.join(paths.DATA_DIR, 'probe-cache.json'), { v: 2, items: {} });
if (probeCache.data.v !== 2) probeCache.data = { v: 2, items: {} };

function bitDepth(s) {
  const b = parseInt(s.bits_per_raw_sample, 10);
  if (b) return b;
  const pf = s.pix_fmt || '';
  if (/p010|10le|10be/.test(pf)) return 10;
  if (/12le|12be/.test(pf)) return 12;
  return 8;
}

const IMAGE_SUBS = ['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub'];

function parse(j, file) {
  const fmt = j.format || {};
  const st = j.streams || [];
  const vs = st.filter((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const v = vs[0];
  const audio = st.filter((s) => s.codec_type === 'audio').map((s, i) => ({
    index: i, streamIndex: s.index, codec: s.codec_name, profile: s.profile || '', channels: s.channels || 2,
    lang: (s.tags && (s.tags.language || s.tags.LANGUAGE)) || '', title: (s.tags && (s.tags.title || s.tags.TITLE)) || '',
    default: !!(s.disposition && s.disposition.default)
  }));
  const subs = st.filter((s) => s.codec_type === 'subtitle').map((s, i) => ({
    index: i, streamIndex: s.index, codec: s.codec_name,
    lang: (s.tags && (s.tags.language || s.tags.LANGUAGE)) || '', title: (s.tags && (s.tags.title || s.tags.TITLE)) || '',
    image: IMAGE_SUBS.indexOf(s.codec_name) >= 0, forced: !!(s.disposition && s.disposition.forced)
  }));
  let duration = parseFloat(fmt.duration);
  if (!(duration > 0) && v) duration = parseFloat(v.duration);
  if (!(duration > 0)) duration = 0;
  const ext = path.extname(file).slice(1).toLowerCase();
  let container = String(fmt.format_name || '').split(',')[0];
  if (/matroska/.test(fmt.format_name || '')) container = ext === 'webm' ? 'webm' : 'matroska';
  else if (/mp4|mov/.test(fmt.format_name || '')) container = ext === 'mov' ? 'mov' : 'mp4';
  const trans = v && v.color_transfer;
  return {
    ok: !!(v || audio.length),
    container, ext, duration,
    bitrate: parseInt(fmt.bit_rate, 10) || 0,
    video: v ? {
      codec: v.codec_name, profile: v.profile || '', level: v.level || 0, pixFmt: v.pix_fmt || '', bitDepth: bitDepth(v),
      width: v.width || 0, height: v.height || 0, hdr: trans === 'smpte2084' || trans === 'arib-std-b67',
      fps: (function () { const p = String(v.avg_frame_rate || '0/1').split('/'); const n = parseFloat(p[0]) / (parseFloat(p[1]) || 1); return n > 0 ? n : 0; })(),
      interlaced: v.field_order && v.field_order !== 'progressive' && v.field_order !== 'unknown'
    } : null,
    audio, subs
  };
}

async function probe(file, size, mtimeMs) {
  if (!status.ffprobe) return { ok: false, error: 'FFprobe no disponible. ' + (status.problem || '') };
  const key = file + '|' + size + '|' + Math.floor(mtimeMs || 0);
  const hit = probeCache.data.items[key];
  if (hit) return hit;
  const r = await run(status.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { timeout: 40000 });
  if (r.code !== 0 && !r.stdout) {
    log.error('ffprobe fallo para "' + path.basename(file) + '": ' + (r.stderr || 'sin salida').trim().slice(0, 300));
    return { ok: false, error: 'No se pudo leer el archivo (posiblemente corrupto o incompleto): ' + (r.stderr || '').trim().slice(0, 160) };
  }
  let j;
  try { j = JSON.parse(r.stdout); } catch (e) { return { ok: false, error: 'ffprobe devolvio datos invalidos.' }; }
  const p = parse(j, file);
  if (!p.ok) { p.error = 'El archivo no contiene video ni audio reproducible.'; return p; }
  probeCache.data.items[key] = p;
  probeCache.save();
  return p;
}

function killAll() {
  for (const c of children) { try { c.kill('SIGKILL'); } catch (e) { /* */ } }
  children.clear();
}

function spawnFf(args, opts) {
  const child = cp.spawn(status.ffmpeg, args, Object.assign({ windowsHide: true }, opts || {}));
  children.add(child);
  child.on('close', () => children.delete(child));
  child.on('error', (e) => log.error('Error al lanzar ffmpeg: ' + e.message));
  if (child.stdin) child.stdin.on('error', () => {});
  return child;
}

module.exports = { status, init, run, probe, pickEncoder, disableEncoder, killAll, spawnFf, children, probeCache };
