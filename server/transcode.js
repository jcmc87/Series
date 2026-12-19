'use strict';
// Utilidades compartidas: eleccion de audio, argumentos de video/audio para FFmpeg.
const ff = require('./ffmpeg');
const subtitles = require('./subtitles');

const SPANISH = ['spa', 'es', 'esp', 'esl', 'lat', 'spanish'];

function isSpanish(a) {
  return SPANISH.indexOf(String(a.lang || '').toLowerCase()) >= 0 || /espa[nñ]ol|latino|spanish|castellano/i.test(a.title || '');
}

function pickAudio(probe, pref) {
  const list = (probe && probe.audio) || [];
  if (!list.length) return -1;
  pref = pref || {};
  if (pref.audioIndex !== undefined && list[pref.audioIndex] && (!pref.audioLang || list[pref.audioIndex].lang === pref.audioLang)) return pref.audioIndex;
  if (pref.audioLang) {
    const m = list.find((a) => a.lang === pref.audioLang);
    if (m) return m.index;
  }
  const es = list.filter(isSpanish);
  if (es.length) {
    const lat = es.find((a) => /latino|latam|\blat\b/i.test(a.title || '') || String(a.lang).toLowerCase() === 'lat');
    return (lat || es[0]).index;
  }
  return 0;
}

function audioLabel(a) {
  let label = subtitles.langName(a.lang) || ('Pista ' + (a.index + 1));
  if (a.title && label.toLowerCase().indexOf(a.title.toLowerCase()) < 0) label += ' - ' + a.title;
  const ch = a.channels > 6 ? '7.1' : a.channels > 2 ? '5.1' : a.channels === 1 ? 'mono' : 'estéreo';
  return label + ' (' + String(a.codec || '?').toUpperCase() + ' ' + ch + ')';
}

function audioList(probe) {
  return ((probe && probe.audio) || []).map((a) => ({ index: a.index, label: audioLabel(a), lang: a.lang, codec: a.codec, channels: a.channels }));
}

// ---- argumentos de video (codificacion completa a H.264) ----
function videoFilter(probe, limits, encoder) {
  const v = probe.video;
  const f = [];
  if (v && v.interlaced) f.push('yadif');
  if (v && v.hdr && ff.status.filters.zscale && ff.status.filters.tonemap) {
    f.push('zscale=t=linear:npl=100', 'format=gbrpf32le', 'zscale=p=bt709', 'tonemap=tonemap=hable:desat=0', 'zscale=t=bt709:m=bt709:r=tv');
  }
  f.push('scale=-2:min(ih\\,' + limits.maxHeight + ')');
  f.push('format=' + (encoder === 'h264_qsv' ? 'nv12' : 'yuv420p'));
  return f.join(',');
}

function videoEncodeArgs(encoder, probe, limits) {
  const k = limits.maxBitrateK;
  const level = limits.maxHeight > 1080 ? '5.1' : '4.1';
  const common = ['-vf', videoFilter(probe, limits, encoder)];
  switch (encoder) {
    case 'h264_nvenc':
      return common.concat(['-c:v', 'h264_nvenc', '-preset', 'fast', '-rc', 'vbr', '-cq', '24', '-b:v', Math.round(k * 0.7) + 'k', '-maxrate', k + 'k', '-bufsize', (k * 2) + 'k', '-profile:v', 'high', '-level', level]);
    case 'h264_qsv':
      return common.concat(['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '24', '-b:v', Math.round(k * 0.7) + 'k', '-maxrate', k + 'k', '-profile:v', 'high']);
    case 'h264_amf':
      return common.concat(['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'vbr_peak', '-b:v', Math.round(k * 0.7) + 'k', '-maxrate', k + 'k', '-profile:v', 'high']);
    default:
      return common.concat(['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', k + 'k', '-bufsize', (k * 2) + 'k', '-profile:v', 'high', '-level', level]);
  }
}

const KEYFRAME_ARGS = ['-force_key_frames', 'expr:gte(t,n_forced*4)', '-sc_threshold', '0'];
const AUDIO_AAC_ARGS = ['-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-af', 'aresample=async=1:first_pts=0'];

module.exports = { pickAudio, audioLabel, audioList, videoEncodeArgs, KEYFRAME_ARGS, AUDIO_AAC_ARGS, isSpanish };
