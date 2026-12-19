'use strict';
/* core.js - Utilidades base (ES2017): HTTP, almacenamiento con respaldo en cookie, deteccion de dispositivo y capacidades. */
(function () {
  var SL = window.SL = window.SL || {};

  SL.esc = function (s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  SL.fmtTime = function (sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return h > 0 ? h + ':' + p(m) + ':' + p(s) : m + ':' + p(s);
  };

  // Almacenamiento: localStorage con respaldo en cookie (algunos navegadores de TV no persisten localStorage)
  SL.store = {
    get: function (k) {
      var v = null;
      try { v = window.localStorage.getItem('sl_' + k); } catch (e) { v = null; }
      if (v === null || v === undefined || v === '') {
        var m = document.cookie.match(new RegExp('(?:^|;\\s*)sl_' + k + '=([^;]*)'));
        if (m) v = decodeURIComponent(m[1]);
      }
      return v || '';
    },
    set: function (k, v) {
      v = String(v === undefined || v === null ? '' : v);
      try { window.localStorage.setItem('sl_' + k, v); } catch (e) { /* respaldo cookie */ }
      try {
        document.cookie = 'sl_' + k + '=' + encodeURIComponent(v) + '; path=/; max-age=31536000; SameSite=Lax';
      } catch (e) { /* ignorar */ }
    },
    del: function (k) {
      try { window.localStorage.removeItem('sl_' + k); } catch (e) { /* */ }
      try { document.cookie = 'sl_' + k + '=; path=/; max-age=0'; } catch (e) { /* */ }
    }
  };

  // deviceId persistente
  SL.getDeviceId = function () {
    var id = SL.store.get('deviceId');
    if (!id || !/^[a-zA-Z0-9_-]{6,64}$/.test(id)) {
      id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      SL.store.set('deviceId', id);
    }
    return id;
  };
  SL.deviceId = SL.getDeviceId();

  // Deteccion automatica del tipo de dispositivo
  SL.detectKind = function () {
    var forced = SL.store.get('uiMode');
    if (forced === 'tv' || forced === 'mobile' || forced === 'pc') return forced;
    var ua = navigator.userAgent || '';
    if (/\bTV\b|AndroidTV|Android TV|AFTT|AFTM|BRAVIA|SmartTV|Tizen|Web0S|webOS|HbbTV|Philips/i.test(ua)) return 'tv';
    if (/Android/i.test(ua) && !/Mobile/i.test(ua) && !/Tablet/i.test(ua)) return 'tv';
    if (/iPhone|iPad|iPod|Mobile|Android/i.test(ua)) return 'mobile';
    return 'pc';
  };
  SL.kind = SL.detectKind();

  SL.applyModeClass = function () {
    SL.kind = SL.detectKind();
    document.body.classList.remove('mode-tv', 'mode-mobile', 'mode-pc');
    document.body.classList.add('mode-' + SL.kind);
  };

  // Capacidades reales del navegador para el pipeline de reproduccion
  SL.probeCaps = function () {
    var v = document.createElement('video');
    function cp(type) {
      try { var r = v.canPlayType ? v.canPlayType(type) : ''; return r === 'probably' || r === 'maybe'; } catch (e) { return false; }
    }
    function mse(type) {
      try { return !!(window.MediaSource && window.MediaSource.isTypeSupported && window.MediaSource.isTypeSupported(type)); } catch (e) { return false; }
    }
    var hlsNative = cp('application/vnd.apple.mpegurl') || cp('application/x-mpegURL');
    var hlsjs = false;
    try { hlsjs = !!(window.Hls && window.Hls.isSupported && window.Hls.isSupported()); } catch (e) { hlsjs = false; }
    var h264 = cp('video/mp4; codecs="avc1.42E01E"') || cp('video/mp4; codecs="avc1.4d401f"') || cp('video/mp4; codecs="avc1.640028"');
    var hevc = cp('video/mp4; codecs="hev1.1.6.L93.B0"') || cp('video/mp4; codecs="hvc1.1.6.L93.B0"');
    var vp9 = cp('video/webm; codecs="vp9"') || cp('video/mp4; codecs="vp09.00.10.08"');
    var av1 = cp('video/mp4; codecs="av01.0.05M.08"') || cp('video/webm; codecs="av01.0.05M.08"');
    var aac = cp('video/mp4; codecs="mp4a.40.2"') || cp('audio/mp4; codecs="mp4a.40.2"');
    var mp3 = cp('audio/mpeg');
    var ac3 = cp('audio/mp4; codecs="ac-3"') || cp('video/mp4; codecs="ac-3"');
    var eac3 = cp('audio/mp4; codecs="ec-3"') || cp('video/mp4; codecs="ec-3"');
    var opus = cp('audio/webm; codecs="opus"') || cp('video/webm; codecs="vp9,opus"');
    var mp4 = cp('video/mp4');
    var webm = cp('video/webm');
    return {
      h264: !!h264, hevc: !!hevc, vp9: !!vp9, av1: !!av1,
      aac: !!aac, mp3: !!mp3, ac3: !!ac3, eac3: !!eac3, opus: !!opus,
      mp4: !!mp4, webm: !!webm, hlsNative: !!hlsNative,
      mse: !!(window.MediaSource && (mse('video/mp4; codecs="avc1.42E01E,mp4a.40.2"') || mse('video/mp4'))),
      hlsjs: !!hlsjs,
      ws: !!window.WebSocket,
      localStorage: (function () { try { window.localStorage.setItem('_t', '1'); window.localStorage.removeItem('_t'); return true; } catch (e) { return false; } })(),
      fullscreen: !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen || document.documentElement.mozRequestFullScreen)
    };
  };

  SL.adminPin = SL.store.get('adminPin');

  // HTTP relativo usando XMLHttpRequest (maxima compatibilidad con navegadores viejos)
  SL.api = function (method, url, body, headers) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open(method, url, true);
      x.setRequestHeader('Accept', 'application/json');
      var prof = SL.store.get('profileId');
      if (prof) x.setRequestHeader('X-Profile', prof);
      if (SL.adminPin) x.setRequestHeader('X-Admin-Pin', SL.adminPin);
      if (headers) {
        Object.keys(headers).forEach(function (k) { x.setRequestHeader(k, headers[k]); });
      }
      if (body !== undefined && body !== null) x.setRequestHeader('Content-Type', 'application/json');
      x.onreadystatechange = function () {
        if (x.readyState !== 4) return;
        var data = null;
        try { data = x.responseText ? JSON.parse(x.responseText) : {}; } catch (e) { data = { error: x.responseText || ('HTTP ' + x.status) }; }
        if (x.status >= 200 && x.status < 300) resolve(data);
        else {
          var err = new Error((data && data.error) || ('Error HTTP ' + x.status));
          err.status = x.status;
          err.code = data && data.code;
          err.data = data;
          reject(err);
        }
      };
      x.onerror = function () { reject(new Error('Sin conexion con el servidor. Verifica que la PC este encendida y en la misma red WiFi.')); };
      x.send(body !== undefined && body !== null ? JSON.stringify(body) : null);
    });
  };

  var toastTimer = null;
  SL.toast = function (msg, ms) {
    var old = document.getElementById('sl-toast');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var d = document.createElement('div');
    d.id = 'sl-toast';
    d.className = 'toast';
    d.textContent = msg;
    document.body.appendChild(d);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, ms || 3500);
  };

  SL.el = function (tag, attrs, html) {
    var e = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') e.className = attrs[k];
        else if (k === 'text') e.textContent = attrs[k];
        else e.setAttribute(k, attrs[k]);
      });
    }
    if (html !== undefined && html !== null) e.innerHTML = html;
    return e;
  };
})();
