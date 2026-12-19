'use strict';
// Videos de prueba cortos para /diagnostico (se generan con FFmpeg la primera vez que se piden).
const fs = require('fs');
const path = require('path');
const ff = require('./ffmpeg');
const library = require('./library');
const { paths } = require('./config');

const SRC = ['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25:duration=8', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=8'];

const KINDS = {
  't-direct': { title: 'Prueba: MP4 H.264/AAC (modo directo)', file: 'test-direct.mp4', args: ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart'] },
  't-remux': { title: 'Prueba: MKV H.264/AAC (remux)', file: 'test-remux.mkv', args: ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'] },
  't-audio': { title: 'Prueba: MKV H.264/AC3 (audio transcodificado)', file: 'test-audio.mkv', args: ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'ac3', '-shortest'] },
  't-full': { title: 'Prueba: MKV HEVC 10-bit (transcodificacion completa)', file: 'test-full.mkv', args: ['-c:v', 'libx265', '-pix_fmt', 'yuv420p10le', '-c:a', 'aac', '-shortest'] }
};

function register() {
  Object.keys(KINDS).forEach((id) => {
    library.registerVirtual({
      id, seriesId: '__test', season: 1, number: 1, title: KINDS[id].title, name: KINDS[id].file, ext: path.extname(KINDS[id].file).slice(1),
      file: path.join(paths.TEST_DIR, KINDS[id].file), size: 0, mtime: 0
    });
  });
}

async function ensure(id) {
  const k = KINDS[id];
  if (!k) return null;
  const ep = library.getEpisode(id);
  if (!ep) return null;
  if (!fs.existsSync(ep.file) || fs.statSync(ep.file).size < 1000) {
    let args = k.args;
    if (id === 't-full' && !ff.status.encoders.libx265) args = ['-c:v', 'mpeg4', '-c:a', 'aac', '-shortest'];
    const r = await ff.run(ff.status.ffmpeg, ['-hide_banner', '-v', 'error'].concat(SRC, args, ['-y', ep.file]), { timeout: 60000 });
    if (r.code !== 0) throw new Error('No se pudo generar el video de prueba: ' + r.stderr.slice(0, 200));
  }
  const st = fs.statSync(ep.file);
  ep.size = st.size;
  ep.mtime = st.mtimeMs;
  return ep;
}

module.exports = { register, ensure, KINDS };
