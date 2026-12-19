'use strict';
const http = require('http');
const path = require('path');
const express = require('express');
const log = require('./logger').make('servidor');
const { paths } = require('./config');
const settings = require('./settings');
const ff = require('./ffmpeg');
const library = require('./library');
const playback = require('./playback');
const realtime = require('./realtime');
const security = require('./security');
const network = require('./network');
const tunnel = require('./tunnel');
const tmdb = require('./tmdb');
const testmedia = require('./testmedia');
const userdata = require('./userdata');
const prepare = require('./prepare');
const api = require('./api');
const pkg = require('../package.json');

let httpServer = null;
let shuttingDown = false;
const IGNORED = /EPIPE|ECONNRESET|ERR_STREAM_PREMATURE_CLOSE|ECONNABORTED|ERR_STREAM_DESTROYED/;

function installProcessGuards() {
  process.on('uncaughtException', (e) => {
    if (e && (IGNORED.test(e.code || '') || IGNORED.test(e.message || ''))) return; // cierres abruptos del cliente
    log.error('Excepcion no controlada: ' + (e && e.stack || e));
  });
  process.on('unhandledRejection', (e) => {
    if (e && (IGNORED.test(e.code || '') || IGNORED.test(e.message || ''))) return;
    log.error('Promesa rechazada sin control: ' + (e && e.stack || e));
  });
  process.on('exit', () => { try { ff.killAll(); } catch (e) { /* */ } });
}

function listen(server, port, host, maxTries) {
  return new Promise((resolve, reject) => {
    let p = port, tries = 0;
    const attempt = () => {
      const onError = (e) => {
        server.removeListener('listening', onOk);
        if (e.code === 'EADDRINUSE' && port !== 0 && tries < maxTries) {
          log.warn('El puerto ' + p + ' esta ocupado; probando el ' + (p + 1) + '...');
          p++; tries++;
          attempt();
        } else if (e.code === 'EADDRINUSE') reject(new Error('Ningun puerto libre entre ' + port + ' y ' + p + '. Cierra la otra aplicacion o cambia el puerto en data/settings.json.'));
        else if (e.code === 'EACCES') reject(new Error('Sin permiso para usar el puerto ' + p + '. Usa un puerto mayor a 1024.'));
        else reject(e);
      };
      const onOk = () => { server.removeListener('error', onError); resolve(server.address().port); };
      server.once('error', onError);
      server.once('listening', onOk);
      server.listen(p, host);
    };
    attempt();
  });
}

async function start(opts) {
  opts = opts || {};
  installProcessGuards();
  log.info('Series Local v' + pkg.version + ' - Node ' + process.version + ' - ' + process.platform);
  playback.cleanCache();
  const s = settings.get();
  await ff.init(s);
  if (!ff.status.ready) log.error('FFmpeg no esta disponible: solo funcionara la reproduccion directa NO (se necesita ffprobe). ' + ff.status.problem);
  testmedia.register();
  await library.init();
  userdata.list();

  const app = express();
  app.disable('x-powered-by');
  app.set('etag', true);
  app.use(security.gate);
  app.use(api.build());
  app.use(express.static(paths.PUBLIC_DIR, {
    extensions: ['html'], dotfiles: 'ignore', index: 'index.html',
    setHeaders: (res, p) => {
      if (/[\\/]vendor[\\/]/.test(p)) res.setHeader('Cache-Control', 'public, max-age=86400');
      else res.setHeader('Cache-Control', 'no-cache');
    }
  }));
  app.use((req, res) => res.status(404).type('text').send('No encontrado'));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err && IGNORED.test(err.code || err.message || '')) return;
    log.error('Error en ' + req.method + ' ' + req.originalUrl + ': ' + (err && err.stack || err));
    if (!res.headersSent) res.status(err.status || 500).json({ error: err.message || 'Error interno' });
  });

  httpServer = http.createServer(app);
  httpServer.requestTimeout = 0;
  httpServer.keepAliveTimeout = 65000;
  httpServer.on('clientError', (e, socket) => { try { socket.destroy(); } catch (x) { /* */ } });
  realtime.attachWs(httpServer);

  const wanted = opts.port !== undefined ? opts.port : (parseInt(process.env.SERIES_PORT, 10) || s.port || 8080);
  const port = await listen(httpServer, wanted, '0.0.0.0', 20);
  api.ctx.port = port;
  if (port !== wanted && wanted !== 0) log.warn('Se uso el puerto ' + port + ' en lugar del ' + wanted + '. Abre http://IP:' + port);

  library.onChange(() => { setTimeout(() => tmdb.refresh().catch(() => {}), 2000); });
  tmdb.refresh().catch(() => {});
  tunnel.start(port);

  if (!opts.quiet) await banner(port);
  network.hints(port).then((h) => { api.ctx.netHints = h; h.forEach((x) => log.warn('RED: ' + x.text)); }).catch(() => {});

  return { server: httpServer, port, close: shutdown };
}

async function banner(port) {
  const urls = network.urls(port);
  const line = '='.repeat(64);
  console.log('\n' + line);
  console.log('  MI NETFLIX CASERO esta funcionando');
  console.log(line);
  console.log('  En esta PC:           http://localhost:' + port);
  if (urls.length) {
    urls.forEach((u) => console.log('  Desde otros equipos:  ' + u.url + '   (' + u.name + ')'));
    console.log('  Pagina con QR:        ' + urls[0].url + '/conectar');
    console.log('  Pantalla (TV):        ' + urls[0].url + '/pantalla');
    console.log('  Diagnostico:          ' + urls[0].url + '/diagnostico');
    try { console.log('\n' + await network.qrTerminal(urls[0].url)); } catch (e) { /* sin QR */ }
  } else {
    console.log('  No se detecto una IP de red local (¿WiFi/cable desconectado?).');
  }
  if (!settings.get().libraries.length) {
    console.log('\n  AUN NO HAY CARPETAS: abre la app > Ajustes y agrega tus carpetas (ej. D:/Series),');
    console.log('  o edita data/settings.json -> "libraries".');
  }
  console.log('  Si otro dispositivo no puede abrir la pagina, revisa el Firewall (ver README o /conectar).');
  console.log(line + '\n');
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info('Apagando servidor...');
  try { prepare.cancelAll(); } catch (e) { /* */ }
  try { tunnel.stop(); } catch (e) { /* */ }
  try { library.stopWatching(); } catch (e) { /* */ }
  try { playback.shutdown(); } catch (e) { /* */ }
  try {
    [userdata.progressStore, userdata.profilesStore, userdata.userStore, realtime.store, settings.store, ff.probeCache].forEach((s) => s.flushSync());
  } catch (e) { /* */ }
  if (httpServer) { try { httpServer.close(); httpServer.closeAllConnections && httpServer.closeAllConnections(); } catch (e) { /* */ } }
}

if (require.main === module) {
  start().catch((e) => {
    log.error('No se pudo iniciar el servidor: ' + (e && e.message || e));
    process.exit(1);
  });
  const quit = () => { shutdown().then(() => setTimeout(() => process.exit(0), 300)); };
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
  process.on('SIGHUP', quit);
  process.on('SIGBREAK', quit);
}

module.exports = { start, shutdown };
