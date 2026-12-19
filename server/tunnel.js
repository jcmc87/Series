'use strict';
// Modo remoto opcional: lanza cloudflared o ngrok. Solo con contrasena de acceso definida.
const cp = require('child_process');
const log = require('./logger').make('remoto');
const settings = require('./settings');

let proc = null;
let publicUrl = null;
let lastError = null;

function status() {
  return { running: !!proc, url: publicUrl, error: lastError };
}

function stop() {
  if (proc) { try { proc.kill('SIGKILL'); } catch (e) { /* */ } proc = null; }
  publicUrl = null;
}

function start(port) {
  stop();
  lastError = null;
  const s = settings.get();
  if (!s.remote.enabled) return;
  if (!s.remote.passwordHash) { lastError = 'Modo remoto activo pero sin contrasena: no se inicia el tunel.'; log.error(lastError); return; }
  const kind = s.remote.tunnel;
  const cmd = kind === 'ngrok' ? 'ngrok' : 'cloudflared';
  const args = kind === 'ngrok' ? ['http', String(port)] : ['tunnel', '--url', 'http://localhost:' + port];
  try {
    proc = cp.spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) { lastError = e.message; log.error('No se pudo iniciar ' + cmd + ': ' + e.message); return; }
  proc.on('error', (e) => {
    lastError = e.code === 'ENOENT' ? cmd + ' no esta instalado o no esta en el PATH (winget install Cloudflare.cloudflared / winget install Ngrok.Ngrok).' : e.message;
    log.error('Tunel: ' + lastError);
    proc = null;
  });
  proc.on('close', (code) => { if (proc) { log.warn('El tunel (' + cmd + ') termino con codigo ' + code); proc = null; publicUrl = null; } });
  if (kind === 'cloudflared') {
    const onData = (d) => {
      const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m && !publicUrl) { publicUrl = m[0]; log.info('Acceso remoto activo: ' + publicUrl + ' (protegido con contrasena)'); }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
  } else {
    let tries = 0;
    const iv = setInterval(async () => {
      if (!proc || ++tries > 20) return clearInterval(iv);
      try {
        const r = await fetch('http://127.0.0.1:4040/api/tunnels');
        const j = await r.json();
        const t = (j.tunnels || []).find((x) => /^https:/.test(x.public_url));
        if (t) { publicUrl = t.public_url; log.info('Acceso remoto activo: ' + publicUrl); clearInterval(iv); }
      } catch (e) { /* aun no listo */ }
    }, 1500);
  }
}

module.exports = { start, stop, status };
