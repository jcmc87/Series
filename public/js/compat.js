/* compat.js - ES5 puro. Detecta navegadores demasiado viejos y muestra errores legibles (nunca pantalla en blanco). */
(function () {
  var SL = window.SL = window.SL || {};
  SL.errors = [];
  SL.started = false;

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  SL.showFatal = function (title, detail) {
    function paint() {
      var old = document.getElementById('sl-fatal');
      if (old && old.parentNode) old.parentNode.removeChild(old);
      var d = document.createElement('div');
      d.id = 'sl-fatal';
      d.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;z-index:99999;background:#141414;color:#fff;font-family:Arial,sans-serif;padding:5%;overflow:auto;font-size:20px;line-height:1.4';
      d.innerHTML = '<h1 style="color:#e50914;margin:0 0 16px">' + esc(title) + '</h1>' +
        '<p>' + esc(detail || '') + '</p>' +
        '<p style="color:#aaa;font-size:15px">Navegador: ' + esc(navigator.userAgent) + '</p>' +
        (SL.errors.length ? '<pre style="color:#f88;font-size:14px;white-space:pre-wrap">' + esc(SL.errors.slice(-4).join('\n')) + '</pre>' : '') +
        '<p><a href="/diagnostico" style="color:#4da3ff">Abrir diagnostico</a> &nbsp; <a href="javascript:location.reload()" style="color:#4da3ff">Reintentar</a></p>';
      (document.body || document.documentElement).appendChild(d);
    }
    if (document.body) paint(); else document.addEventListener('DOMContentLoaded', paint);
  };

  window.onerror = function (msg, src, line, col) {
    var m = msg + ' (' + String(src || '').split('/').pop() + ':' + line + ':' + col + ')';
    SL.errors.push(m);
    if (!SL.started && !SL.ignoreErrors) SL.showFatal('Error al cargar la aplicacion', m);
    return false;
  };

  // Comprobacion de sintaxis moderna (ES2017) y funciones basicas
  var okSyntax = true;
  try { new Function('"use strict"; class A{}; const f=(a)=>a*2; let x=`t${f(1)}`; (async function(){ await 1; }); return [1].indexOf(1);'); } catch (e) { okSyntax = false; }
  var missing = [];
  if (!window.Promise) missing.push('Promise');
  if (!window.XMLHttpRequest) missing.push('XMLHttpRequest');
  if (!window.JSON) missing.push('JSON');
  if (!Object.assign) missing.push('Object.assign');
  if (!Array.prototype.find) missing.push('Array.find');
  if (!('classList' in document.documentElement)) missing.push('classList');
  if (!okSyntax || missing.length) {
    SL.incompatible = true;
    SL.showFatal('Este navegador es demasiado antiguo', 'Faltan funciones: ' + (okSyntax ? '' : 'JavaScript moderno (ES2015+) ') + missing.join(', ') +
      '. Actualiza el navegador (en Android TV: actualiza "Android System WebView" o instala Chrome/Firefox desde Play Store) o abre /diagnostico desde otro dispositivo.');
  }

  // Si despues de unos segundos la app no arranco, avisar en vez de dejar pantalla en blanco
  setTimeout(function () {
    if (!SL.started && !SL.incompatible) SL.showFatal('La aplicacion no pudo iniciar', 'Es posible que el navegador no soporte alguna funcion necesaria o que el servidor no responda. Si usas una TV, prueba otro navegador.');
  }, 9000);
})();
