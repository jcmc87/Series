'use strict';
// Almacen JSON: memoria como fuente de verdad, escritura atomica (tmp + rename),
// copia .bak y recuperacion automatica si el archivo se corrompe.
const fs = require('fs');
const path = require('path');
const log = require('./logger').make('json');

function clone(o) { return JSON.parse(JSON.stringify(o)); }

class JsonStore {
  constructor(file, defaults) {
    this.file = file;
    this.defaults = defaults;
    this.data = null;
    this.dirty = false;
    this._p = null;
    this.load();
  }

  _tryRead(f) {
    const txt = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
    if (!txt.trim()) throw new Error('archivo vacio');
    return JSON.parse(txt);
  }

  load() {
    const f = this.file;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (!fs.existsSync(f)) {
      if (fs.existsSync(f + '.bak')) {
        try {
          this.data = this._tryRead(f + '.bak');
          log.warn(path.basename(f) + ' no existe; restaurado desde .bak');
          this.save();
          return;
        } catch (e) { /* sigue a defaults */ }
      }
      this.data = clone(this.defaults);
      this.save();
      return;
    }
    try {
      this.data = this._tryRead(f);
    } catch (e) {
      log.error(path.basename(f) + ' esta danado (' + e.message + '). Intentando recuperar desde .bak');
      try {
        fs.copyFileSync(f, f + '.corrupt-' + Date.now());
      } catch (e2) { /* ignorar */ }
      try {
        this.data = this._tryRead(f + '.bak');
        log.warn(path.basename(f) + ' recuperado desde .bak');
        this.save();
      } catch (e3) {
        log.error('No hay respaldo valido para ' + path.basename(f) + '; se inicia vacio (copia danada guardada como .corrupt-*)');
        this.data = clone(this.defaults);
        this.save();
      }
    }
  }

  save() {
    this.dirty = true;
    if (!this._p) this._p = this._run();
    return this._p;
  }

  async _run() {
    try {
      while (this.dirty) {
        this.dirty = false;
        try { await this._writeOnce(); } catch (e) { log.error('No se pudo guardar ' + path.basename(this.file) + ': ' + e.message); }
      }
    } finally { this._p = null; }
  }

  async _writeOnce() {
    const fsp = fs.promises;
    const tmp = this.file + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(this.data, null, 2));
    try { await fsp.copyFile(this.file, this.file + '.bak'); } catch (e) { /* aun no existe */ }
    let lastErr;
    for (let i = 0; i < 6; i++) {
      try { await fsp.rename(tmp, this.file); return; } catch (e) {
        lastErr = e;
        await new Promise((r) => setTimeout(r, 40 * (i + 1)));
      }
    }
    throw lastErr;
  }

  flushSync() {
    try {
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      try { fs.copyFileSync(this.file, this.file + '.bak'); } catch (e) { /* ignorar */ }
      fs.renameSync(tmp, this.file);
    } catch (e) { log.error('flushSync fallo para ' + path.basename(this.file) + ': ' + e.message); }
  }
}

module.exports = { JsonStore, clone };
