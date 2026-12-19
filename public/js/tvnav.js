'use strict';
/* tvnav.js - Navegacion espacial con D-pad (flechas, Enter, Back/Escape) para Android TV y control remoto. */
(function () {
  var SL = window.SL = window.SL || {};

  function focusables() {
    var sel = 'button:not([disabled]):not(.hidden), a[href]:not(.hidden), input:not([disabled]):not(.hidden), select:not([disabled]):not(.hidden), [tabindex="0"]:not(.hidden)';
    var list = document.querySelectorAll(sel);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (el.offsetParent === null && el.getBoundingClientRect().width === 0) continue;
      if (el.closest && el.closest('.hidden')) continue;
      out.push(el);
    }
    return out;
  }

  function center(r) { return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }

  function move(dir) {
    var cur = document.activeElement;
    var items = focusables();
    if (!items.length) return;
    if (!cur || items.indexOf(cur) < 0) { items[0].focus(); return; }
    var cr = cur.getBoundingClientRect();
    var c = center(cr);
    var best = null, bestScore = Infinity;
    for (var i = 0; i < items.length; i++) {
      var el = items[i];
      if (el === cur) continue;
      var r = el.getBoundingClientRect();
      var p = center(r);
      var dx = p.x - c.x, dy = p.y - c.y;
      var ok = false, primary = 0, secondary = 0;
      if (dir === 'right' && dx > 4) { ok = true; primary = dx; secondary = Math.abs(dy); }
      else if (dir === 'left' && dx < -4) { ok = true; primary = -dx; secondary = Math.abs(dy); }
      else if (dir === 'down' && dy > 4) { ok = true; primary = dy; secondary = Math.abs(dx); }
      else if (dir === 'up' && dy < -4) { ok = true; primary = -dy; secondary = Math.abs(dx); }
      if (!ok) continue;
      var score = primary + secondary * 2.5;
      if (score < bestScore) { bestScore = score; best = el; }
    }
    if (best) {
      best.focus();
      try { best.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* */ }
    }
  }

  window.addEventListener('keydown', function (ev) {
    if (SL.player && SL.player.isOpen()) return;
    var t = ev.target;
    var inInput = t && /INPUT|TEXTAREA/.test(t.tagName);
    var k = ev.key || '';
    var c = ev.keyCode || 0;
    if (k === 'ArrowRight' && !inInput) { ev.preventDefault(); move('right'); }
    else if (k === 'ArrowLeft' && !inInput) { ev.preventDefault(); move('left'); }
    else if (k === 'ArrowDown' && !inInput) { ev.preventDefault(); move('down'); }
    else if (k === 'ArrowUp' && !inInput) { ev.preventDefault(); move('up'); }
    else if ((k === 'Escape' || k === 'Back' || k === 'GoBack' || k === 'BrowserBack' || c === 4) && !inInput) {
      if (SL.app && SL.app.onBack) { ev.preventDefault(); SL.app.onBack(); }
    }
  });
})();
