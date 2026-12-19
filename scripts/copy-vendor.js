'use strict';
// Copia hls.js a public/vendor para servirlo localmente (sin CDN, funciona sin internet).
const fs = require('fs');
const path = require('path');

const src = path.join(__dirname, '..', 'node_modules', 'hls.js', 'dist', 'hls.min.js');
const dstDir = path.join(__dirname, '..', 'public', 'vendor');
const dst = path.join(dstDir, 'hls.min.js');

try {
  fs.mkdirSync(dstDir, { recursive: true });
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, dst);
    console.log('[vendor] hls.js copiado a public/vendor/hls.min.js');
  } else if (fs.existsSync(dst)) {
    console.log('[vendor] hls.js ya existe en public/vendor (no se encontro en node_modules).');
  } else {
    console.warn('[vendor] AVISO: no se encontro hls.js. Ejecuta "npm install" de nuevo.');
  }
} catch (e) {
  console.warn('[vendor] No se pudo copiar hls.js:', e.message);
}
