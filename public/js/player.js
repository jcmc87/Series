'use strict';
/* player.js - Reproductor propio con HLS (nativo o hls.js), MP4 directo, MP4 fragmentado,
   seek por reinicio de FFmpeg, respaldo automatico, progreso real, audio, subtitulos y panel Info. */
(function () {
  var SL = window.SL = window.SL || {};
  var active = null; // estado actual

  function clearEl(e) { while (e.firstChild) e.removeChild(e.firstChild); }

  function reqFull(el) {
    if (el.requestFullscreen) return el.requestFullscreen();
    if (el.webkitRequestFullscreen) return el.webkitRequestFullscreen();
    if (el.mozRequestFullScreen) return el.mozRequestFullScreen();
    return null;
  }
  function exitFull() {
    if (document.exitFullscreen) return document.exitFullscreen();
    if (document.webkitExitFullscreen) return document.webkitExitFullscreen();
    if (document.mozCancelFullScreen) return document.mozCancelFullScreen();
    return null;
  }
  function isFull() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement);
  }

  SL.player = {
    isOpen: function () { return !!active; },
    getState: function () {
      if (!active) return { status: 'idle' };
      var v = active.video;
      return {
        status: active.closed ? 'stopped' : (active.loading ? 'loading' : (v.paused ? 'paused' : 'playing')),
        episodeId: active.epId,
        seriesId: active.data ? active.data.seriesId : '',
        title: active.data ? active.data.seriesTitle : '',
        label: active.data ? active.data.label : '',
        pos: active.realPos(),
        dur: active.realDur(),
        volume: v.volume,
        muted: v.muted,
        speed: v.playbackRate,
        audioIndex: active.audioIdx,
        audioTracks: active.data ? active.data.audioTracks : [],
        subKey: active.subKey,
        subtitles: active.data ? active.data.subtitles : [],
        mode: active.data ? active.data.mode : '',
        modeLabel: active.data ? active.data.modeLabel : ''
      };
    },
    command: function (cmd) {
      if (!active || !cmd) return;
      var v = active.video;
      switch (cmd.action) {
        case 'play': v.play().catch(function () { active.askUnmute(); }); break;
        case 'pause': v.pause(); break;
        case 'toggle': if (v.paused) v.play().catch(function () { active.askUnmute(); }); else v.pause(); break;
        case 'seek': active.seekTo(Number(cmd.pos) || 0); break;
        case 'seekrel': active.seekTo(active.realPos() + (Number(cmd.delta) || 0)); break;
        case 'volume': v.muted = false; v.volume = Math.max(0, Math.min(1, Number(cmd.value))); break;
        case 'mute': v.muted = cmd.value !== undefined ? !!cmd.value : !v.muted; break;
        case 'audio': active.setAudio(parseInt(cmd.index, 10)); break;
        case 'sub': active.setSub(cmd.key || ''); break;
        case 'speed': v.playbackRate = Number(cmd.value) || 1; break;
        case 'next': if (active.data && active.data.next) SL.player.open(active.data.next.id, { profileId: active.profileId, isScreen: active.isScreen, onClose: active.onClose }); break;
        case 'prev': if (active.data && active.data.prev) SL.player.open(active.data.prev.id, { profileId: active.profileId, isScreen: active.isScreen, onClose: active.onClose }); break;
        case 'stop': SL.player.close(); break;
        default: break;
      }
      active.reportNow();
    },
    close: function () {
      if (!active) return;
      var st = active;
      active = null;
      st.closed = true;
      st.saveProgress(true);
      st.cleanup();
      if (st.wrap.parentNode) st.wrap.parentNode.removeChild(st.wrap);
      if (st.onClose) st.onClose();
    },
    open: function (epId, opts) {
      opts = opts || {};
      if (active) { var prevClose = active.onClose; active.onClose = null; SL.player.close(); if (!opts.onClose) opts.onClose = prevClose; }

      var wrap = SL.el('div', { 'class': 'player-wrap', id: 'sl-player' });
      var video = SL.el('video', { playsinline: 'playsinline', 'webkit-playsinline': 'webkit-playsinline', preload: 'auto' });
      wrap.appendChild(video);

      var ui = SL.el('div', { 'class': 'player-ui' });
      var top = SL.el('div', { 'class': 'player-top' });
      var btnBack = SL.el('button', { 'class': 'p-btn p-btn-back', title: 'Volver', 'aria-label': 'Volver' },
        '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>');
      var topLeft = SL.el('div', { 'class': 'player-title-box' });
      var titleEl = SL.el('div', { 'class': 'player-title', text: 'Cargando...' });
      var subEl = SL.el('div', { 'class': 'player-sub', text: '' });
      topLeft.appendChild(titleEl);
      topLeft.appendChild(subEl);
      var topRight = SL.el('div', { 'class': 'p-top-actions' });
      var btnCompat = SL.el('button', { 'class': 'p-btn p-btn-pill', title: 'Forzar modo compatible', text: 'Compat' });
      var btnInfo = SL.el('button', { 'class': 'p-btn p-btn-pill', title: 'Información de reproducción', text: 'Info' });
      topRight.appendChild(btnCompat);
      topRight.appendChild(btnInfo);
      top.appendChild(btnBack);
      top.appendChild(topLeft);
      top.appendChild(topRight);

      var bottom = SL.el('div', { 'class': 'player-bottom' });
      var seekRow = SL.el('div', { 'class': 'p-seek-row' });
      var timeCurEl = SL.el('span', { 'class': 'p-time', text: '0:00' });
      var seekBar = SL.el('div', { 'class': 'p-seek' });
      var seekTrack = SL.el('div', { 'class': 'p-seek-track' });
      var seekFill = SL.el('div', { 'class': 'p-seek-fill' });
      var seekThumb = SL.el('div', { 'class': 'p-seek-thumb' });
      seekFill.appendChild(seekThumb);
      seekTrack.appendChild(seekFill);
      seekBar.appendChild(seekTrack);
      var timeDurEl = SL.el('span', { 'class': 'p-time p-time-dur', text: '--:--' });
      seekRow.appendChild(timeCurEl);
      seekRow.appendChild(seekBar);
      seekRow.appendChild(timeDurEl);

      var controls = SL.el('div', { 'class': 'p-controls' });
      var gLeft = SL.el('div', { 'class': 'p-group p-group-transport' });
      var btnPrev = SL.el('button', { 'class': 'p-btn', title: 'Capítulo anterior', 'aria-label': 'Anterior' },
        '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>');
      var btnRw = SL.el('button', { 'class': 'p-btn p-btn-text', title: 'Retroceder 10 s', 'aria-label': 'Retroceder 10 segundos' },
        '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 17a6 6 0 1 0-1-11.9"/><path d="M10 3L7 6l3 3"/></svg><span>10</span>');
      var ICON_PLAY = '<svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
      var ICON_PAUSE = '<svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>';
      var ICON_VOL = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>';
      var ICON_MUTE = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/></svg>';
      var ICON_FULL = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>';
      var ICON_EXIT_FULL = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"/></svg>';
      var btnPlay = SL.el('button', { 'class': 'p-btn p-btn-play', title: 'Reproducir / Pausar', 'aria-label': 'Reproducir o pausar' }, ICON_PAUSE);
      var btnFw = SL.el('button', { 'class': 'p-btn p-btn-text', title: 'Adelantar 10 s', 'aria-label': 'Adelantar 10 segundos' },
        '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 17a6 6 0 1 1 1-11.9"/><path d="M14 3l3 3-3 3"/></svg><span>10</span>');
      var btnNext = SL.el('button', { 'class': 'p-btn', title: 'Siguiente capítulo', 'aria-label': 'Siguiente' },
        '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>');
      gLeft.appendChild(btnPrev); gLeft.appendChild(btnRw); gLeft.appendChild(btnPlay); gLeft.appendChild(btnFw); gLeft.appendChild(btnNext);

      var gRight = SL.el('div', { 'class': 'p-group p-group-right' });
      var selAudio = SL.el('select', { 'class': 'p-select', title: 'Audio', 'aria-label': 'Pista de audio' });
      var selSub = SL.el('select', { 'class': 'p-select', title: 'Subtítulos', 'aria-label': 'Subtítulos' });
      var selSpeed = SL.el('select', { 'class': 'p-select p-select-speed', title: 'Velocidad', 'aria-label': 'Velocidad' });
      [0.75, 1, 1.25, 1.5, 2].forEach(function (sp) {
        var o = SL.el('option', { value: String(sp), text: sp + 'x' });
        if (sp === 1) o.selected = true;
        selSpeed.appendChild(o);
      });
      var btnMute = SL.el('button', { 'class': 'p-btn', title: 'Silenciar / Activar sonido', 'aria-label': 'Silenciar' }, ICON_VOL);
      var btnTransfer = SL.el('button', { 'class': 'p-btn p-btn-pill hide-tv', title: 'Transferir a otro dispositivo', 'aria-label': 'Transferir' },
        '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M1 18v3h3c0-1.66-1.34-3-3-3zm0-4v2c2.76 0 5 2.24 5 5h2c0-3.87-3.13-7-7-7zm0-4v2c4.97 0 9 4.03 9 9h2c0-6.08-4.93-11-11-11zm20-7H3c-1.1 0-2 .9-2 2v3h2V5h18v14h-7v2h7c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2z"/></svg><span class="hide-mob" style="margin-left:5px">Transferir</span>');
      var btnFull = SL.el('button', { 'class': 'p-btn', title: 'Pantalla completa', 'aria-label': 'Pantalla completa' }, ICON_FULL);
      gRight.appendChild(selAudio); gRight.appendChild(selSub); gRight.appendChild(selSpeed); gRight.appendChild(btnMute); gRight.appendChild(btnTransfer); gRight.appendChild(btnFull);

      controls.appendChild(gLeft); controls.appendChild(gRight);
      bottom.appendChild(seekRow); bottom.appendChild(controls);
      ui.appendChild(top); ui.appendChild(bottom);

      var statusEl = SL.el('div', { 'class': 'player-status', text: 'Analizando archivo...' });
      var infoEl = SL.el('div', { 'class': 'player-info hidden' });
      var nextCard = SL.el('div', { 'class': 'next-card hidden' });
      var unmuteBtn = SL.el('button', { 'class': 'btn-red unmute-btn hidden', text: '🔇 Activar sonido' });

      wrap.appendChild(ui);
      wrap.appendChild(statusEl);
      wrap.appendChild(infoEl);
      wrap.appendChild(nextCard);
      wrap.appendChild(unmuteBtn);
      document.body.appendChild(wrap);

      var st = active = {
        epId: epId, wrap: wrap, video: video, hls: null, data: null,
        profileId: opts.profileId !== undefined ? opts.profileId : SL.store.get('profileId'),
        isScreen: !!opts.isScreen, onClose: opts.onClose || null,
        offset: 0, audioIdx: null, subKey: '', loading: true, closed: false,
        okReported: false, autoNextTimer: null, autoNextCancelled: false,
        saveIv: null, reportIv: null, hideTimer: null, lastTap: 0, lastTapX: 0,
        realDur: function () {
          if (st.data && st.data.duration > 0) return st.data.duration;
          return isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        },
        realPos: function () {
          var t = isFinite(video.currentTime) ? video.currentTime : 0;
          if (!st.data) return t;
          if (st.data.type === 'direct') return t;
          return st.offset + t;
        },
        setStatus: function (msg) {
          if (!msg) statusEl.classList.add('hidden');
          else { statusEl.textContent = msg; statusEl.classList.remove('hidden'); }
        },
        askUnmute: function () {
          video.muted = true;
          unmuteBtn.classList.remove('hidden');
          video.play().catch(function () {});
        },
        showUi: function () {
          ui.classList.remove('hide');
          clearTimeout(st.hideTimer);
          if (!video.paused) st.hideTimer = setTimeout(function () { if (!video.paused) ui.classList.add('hide'); }, 4000);
        },
        cleanup: function () {
          clearInterval(st.saveIv);
          clearInterval(st.reportIv);
          clearTimeout(st.hideTimer);
          clearInterval(st.autoNextTimer);
          window.removeEventListener('keydown', onKey, true);
          window.removeEventListener('visibilitychange', onVis);
          window.removeEventListener('pagehide', onHide);
          window.removeEventListener('mousemove', onDragMove);
          window.removeEventListener('mouseup', onDragUp);
          if (st.hls) { try { st.hls.destroy(); } catch (e) { /* */ } st.hls = null; }
          if (st.data && st.data.sessionId) {
            try {
              var body = JSON.stringify({ sessionId: st.data.sessionId });
              if (navigator.sendBeacon) navigator.sendBeacon('/api/play/stop', new Blob([body], { type: 'application/json' }));
              else SL.api('POST', '/api/play/stop', { sessionId: st.data.sessionId }).catch(function () {});
            } catch (e) { /* */ }
          }
          try { video.pause(); video.removeAttribute('src'); video.load(); } catch (e) { /* */ }
        },
        saveProgress: function (useBeacon) {
          if (!st.profileId || !st.data || st.epId.indexOf('t-') === 0) return;
          var pos = st.realPos(), dur = st.realDur();
          if (pos < 2 && !useBeacon) return;
          var payload = JSON.stringify({ profileId: st.profileId, episodeId: st.epId, pos: pos, dur: dur });
          if (useBeacon) {
            try {
              if (navigator.sendBeacon) { navigator.sendBeacon('/api/progress', new Blob([payload], { type: 'application/json' })); return; }
            } catch (e) { /* */ }
            if (window.fetch) { try { fetch('/api/progress', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: true }); return; } catch (e) { /* */ } }
          }
          SL.api('POST', '/api/progress', { profileId: st.profileId, episodeId: st.epId, pos: pos, dur: dur }).catch(function () {});
        },
        reportNow: function () {
          if (SL.rt && SL.rt.isConnected()) SL.rt.reportState(SL.player.getState());
        },
        renderInfo: function () {
          if (!st.data) return;
          var d = st.data;
          var v = d.video || {};
          infoEl.innerHTML = '<b>Modo:</b> ' + SL.esc(d.modeLabel) +
            (d.encoder ? ' (' + SL.esc(d.encoder) + ')' : '') + '<br>' +
            '<b>Motivo:</b> ' + SL.esc(d.reason || '-') + '<br>' +
            '<b>Archivo:</b> ' + SL.esc((d.container || '').toUpperCase()) + ' · ' + SL.esc((v.codec || '').toUpperCase()) +
            (v.height ? ' ' + v.width + 'x' + v.height : '') + (v.bitDepth ? ' ' + v.bitDepth + '-bit' : '') + (v.hdr ? ' HDR' : '') + '<br>' +
            '<b>Audio:</b> ' + SL.esc((d.audioCodec || '-').toUpperCase()) + '<br>' +
            '<b>Desplazamiento:</b> ' + SL.fmtTime(st.offset) + ' · <b>Posición real:</b> ' + SL.fmtTime(st.realPos());
        },
        populateSelectors: function () {
          clearEl(selAudio);
          var ats = st.data.audioTracks || [];
          if (ats.length <= 1) selAudio.classList.add('hidden');
          else {
            selAudio.classList.remove('hidden');
            ats.forEach(function (a) {
              var o = SL.el('option', { value: String(a.index), text: a.label });
              if (a.index === st.audioIdx) o.selected = true;
              selAudio.appendChild(o);
            });
          }
          clearEl(selSub);
          var subs = st.data.subtitles || [];
          selSub.appendChild(SL.el('option', { value: '', text: 'Subtítulos: Ninguno' }));
          subs.forEach(function (t) {
            var o = SL.el('option', { value: t.key, text: t.label });
            if (!t.supported) o.disabled = true;
            if (t.key === st.subKey) o.selected = true;
            selSub.appendChild(o);
          });
        },
        setAudio: function (idx) {
          if (!st.data || isNaN(idx) || idx === st.audioIdx) return;
          var pos = st.realPos();
          st.audioIdx = idx;
          var track = (st.data.audioTracks || []).find(function (a) { return a.index === idx; });
          if (st.profileId && st.data.seriesId) {
            SL.api('POST', '/api/prefs', { profileId: st.profileId, seriesId: st.data.seriesId, audioIndex: idx, audioLang: track ? track.lang : '' }).catch(function () {});
          }
          startSession({ startAt: pos, audio: idx });
        },
        setSub: function (key) {
          st.subKey = key || '';
          Array.prototype.slice.call(video.querySelectorAll('track')).forEach(function (tr) { tr.parentNode.removeChild(tr); });
          if (st.profileId && st.data && st.data.seriesId) {
            SL.api('POST', '/api/prefs', { profileId: st.profileId, seriesId: st.data.seriesId, subKey: st.subKey }).catch(function () {});
          }
          if (!st.subKey) return;
          var off = (st.data && st.data.type !== 'direct' && st.offset > 0) ? st.offset : 0;
          var subUrl = '/api/subs/' + encodeURIComponent(st.epId) + '/' + encodeURIComponent(st.subKey) + (off > 0 ? ('?offset=' + off.toFixed(2)) : '');
          var tr = SL.el('track', { kind: 'subtitles', srclang: 'es', label: 'Subtítulos', 'default': 'default', src: subUrl });
          video.appendChild(tr);
          setTimeout(function () {
            if (video.textTracks && video.textTracks.length) video.textTracks[0].mode = 'showing';
          }, 150);
        },
        seekTo: function (target) {
          if (!st.data) return;
          var dur = st.realDur();
          if (dur > 0) target = Math.max(0, Math.min(dur - 1, target));
          else target = Math.max(0, target);
          if (st.data.type === 'direct') {
            try { video.currentTime = target; } catch (e) { /* */ }
            st.showUi();
            return;
          }
          // Si ya esta dentro del rango buffered/generado en HLS
          if (st.data.type === 'hls') {
            var rel = target - st.offset;
            var maxReady = 0;
            if (video.seekable && video.seekable.length) maxReady = video.seekable.end(video.seekable.length - 1);
            if (rel >= 0 && rel <= maxReady - 1) {
              try { video.currentTime = rel; } catch (e) { /* */ }
              st.showUi();
              return;
            }
          }
          // Reiniciar FFmpeg en la posicion pedida
          st.setStatus('Saltando a ' + SL.fmtTime(target) + '...');
          st.loading = true;
          SL.api('POST', '/api/play/seek', { sessionId: st.data.sessionId, t: target, audio: st.audioIdx }).then(function (r) {
            if (st.closed) return;
            st.offset = r.offset;
            st.data.url = r.url;
            attachStream(r.type, r.url, 0);
          }).catch(function (e) {
            if (e.code === 'gone') startSession({ startAt: target });
            else st.setStatus('Error al adelantar: ' + e.message);
          });
        },
        showNextCard: function () {
          if (!st.data || !st.data.next || st.autoNextCancelled || st.autoNextTimer) return;
          var secs = (SL.boot && SL.boot.settings && SL.boot.settings.autoNextSeconds) || 10;
          var left = secs;
          function draw() {
            nextCard.innerHTML = '<div><b>Siguiente capítulo en ' + left + ' s</b></div>' +
              '<div class="muted">' + SL.esc(st.data.next.label + ' ' + (st.data.next.title || '')) + '</div>';
            var bGo = SL.el('button', { 'class': 'btn-red btn-small', text: 'Reproducir ahora' });
            var bNo = SL.el('button', { 'class': 'btn-ghost btn-small', text: 'Cancelar' });
            bGo.onclick = function () { clearInterval(st.autoNextTimer); SL.player.open(st.data.next.id, { profileId: st.profileId, isScreen: st.isScreen, onClose: st.onClose }); };
            bNo.onclick = function () { clearInterval(st.autoNextTimer); st.autoNextTimer = null; st.autoNextCancelled = true; nextCard.classList.add('hidden'); };
            nextCard.appendChild(bGo); nextCard.appendChild(bNo);
          }
          nextCard.classList.remove('hidden');
          draw();
          st.autoNextTimer = setInterval(function () {
            if (st.closed) { clearInterval(st.autoNextTimer); return; }
            left--;
            if (left <= 0) {
              clearInterval(st.autoNextTimer);
              SL.player.open(st.data.next.id, { profileId: st.profileId, isScreen: st.isScreen, onClose: st.onClose });
            } else draw();
          }, 1000);
        }
      };

      var triedFallback = false;
      function tryFallback(reason) {
        if (st.closed || !st.data || triedFallback) return;
        if (st.data.mode === 'fmp4') { st.setStatus('No se pudo reproducir en este dispositivo: ' + reason); return; }
        triedFallback = true;
        st.setStatus('Probando modo más compatible...');
        var pos = st.realPos();
        startSession({ startAt: pos, failed: st.data.mode, failedSource: st.data.source, failReason: reason });
      }

      function attachStream(type, url, directStart) {
        if (st.hls) { try { st.hls.destroy(); } catch (e) { /* */ } st.hls = null; }
        triedFallback = false;
        var caps = SL.probeCaps();
        var onReady = function () {
          st.loading = false;
          st.setStatus('');
          if (type === 'direct' && directStart > 0) {
            try { video.currentTime = directStart; } catch (e) { /* */ }
          }
          var p = video.play();
          if (p && p.catch) p.catch(function () { st.askUnmute(); });
          if (st.subKey) st.setSub(st.subKey);
          st.showUi();
        };

        if (type === 'hls') {
          if (caps.hlsNative && !caps.hlsjs) {
            video.src = url;
            video.onloadedmetadata = onReady;
          } else if (window.Hls && window.Hls.isSupported()) {
            var hls = new window.Hls({ enableWorker: true, maxBufferLength: 30, backBufferLength: 30 });
            st.hls = hls;
            hls.loadSource(url);
            hls.attachMedia(video);
            hls.on(window.Hls.Events.MANIFEST_PARSED, onReady);
            hls.on(window.Hls.Events.ERROR, function (ev, data) {
              if (data && data.fatal) {
                if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
                else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
                  if (!st._recovered) { st._recovered = true; hls.recoverMediaError(); }
                  else tryFallback('Error de decodificación HLS: ' + data.details);
                } else tryFallback('Error HLS: ' + data.details);
              }
            });
          } else if (caps.hlsNative) {
            video.src = url;
            video.onloadedmetadata = onReady;
          } else {
            tryFallback('El navegador no soporta HLS.');
          }
        } else {
          video.src = url;
          video.onloadedmetadata = onReady;
          video.load();
        }
      }

      function startSession(extra) {
        extra = extra || {};
        st.loading = true;
        st.okReported = false;
        st._recovered = false;
        st.setStatus(extra.failed ? 'Probando modo más compatible...' : 'Preparando reproducción...');
        var req = {
          episodeId: epId, deviceId: SL.deviceId, kind: SL.kind, caps: SL.probeCaps(),
          profileId: st.profileId,
          startAt: extra.startAt !== undefined ? extra.startAt : opts.startAt,
          audio: extra.audio !== undefined ? extra.audio : st.audioIdx,
          failed: extra.failed || null, failedSource: extra.failedSource || null, failReason: extra.failReason || null,
          force: extra.force || null
        };
        SL.api('POST', '/api/play', req).then(function (data) {
          if (st.closed) {
            if (data.sessionId) SL.api('POST', '/api/play/stop', { sessionId: data.sessionId }).catch(function () {});
            return;
          }
          st.data = data;
          st.offset = data.type === 'direct' ? 0 : (data.offset || 0);
          st.audioIdx = data.audioIndex;
          titleEl.textContent = (data.seriesTitle || data.title) + (data.label && !data.isMovie ? ' · ' + data.label : '');
          subEl.textContent = (data.isMovie ? '' : data.title + ' — ') + data.modeLabel;
          btnPrev.style.visibility = data.prev ? 'visible' : 'hidden';
          btnNext.style.visibility = data.next ? 'visible' : 'hidden';
          if (st.subKey === '' && data.subDefault && !extra.failed && !extra.force) st.subKey = data.subDefault;
          st.populateSelectors();
          st.renderInfo();
          attachStream(data.type, data.url, data.type === 'direct' ? (data.startAt || 0) : 0);
        }).catch(function (e) {
          st.loading = false;
          st.setStatus('Error: ' + e.message);
        });
      }

      // Eventos del elemento video
      video.addEventListener('playing', function () {
        btnPlay.innerHTML = ICON_PAUSE;
        st.loading = false;
        st.setStatus('');
        if (!st.okReported && st.data && st.data.sig) {
          st.okReported = true;
          SL.api('POST', '/api/play/ok', { deviceId: SL.deviceId, sig: st.data.sig, mode: st.data.mode }).catch(function () {});
        }
        st.showUi();
        st.reportNow();
      });
      video.addEventListener('pause', function () {
        btnPlay.innerHTML = ICON_PLAY;
        st.saveProgress(false);
        st.showUi();
        st.reportNow();
      });
      video.addEventListener('waiting', function () { if (!st.closed && !video.paused) st.setStatus('Cargando...'); });
      video.addEventListener('timeupdate', function () {
        var pos = st.realPos(), dur = st.realDur();
        if (!dragging) {
          timeCurEl.textContent = SL.fmtTime(pos);
          if (dur > 0) seekFill.style.width = Math.min(100, (pos / dur) * 100) + '%';
        }
        timeDurEl.textContent = dur ? SL.fmtTime(dur) : '--:--';
        if (!infoEl.classList.contains('hidden')) st.renderInfo();
        if (dur > 30 && dur - pos <= 25 && st.data && st.data.next) st.showNextCard();
      });
      video.addEventListener('ended', function () {
        st.saveProgress(true);
        if (st.data && st.data.next) st.showNextCard();
        else st.reportNow();
      });
      video.addEventListener('error', function () {
        var err = video.error;
        var msg = err ? ('código ' + err.code) : 'error de video';
        tryFallback(msg);
      });
      video.addEventListener('volumechange', function () { btnMute.innerHTML = video.muted || video.volume === 0 ? ICON_MUTE : ICON_VOL; });

      // Controles
      btnBack.onclick = function () { SL.player.close(); };
      btnInfo.onclick = function () { infoEl.classList.toggle('hidden'); st.renderInfo(); };
      btnCompat.onclick = function () { startSession({ startAt: st.realPos(), force: 'compat' }); };
      btnPlay.onclick = function () { SL.player.command({ action: 'toggle' }); };
      btnRw.onclick = function () { st.seekTo(st.realPos() - 10); };
      btnFw.onclick = function () { st.seekTo(st.realPos() + 10); };
      btnPrev.onclick = function () { SL.player.command({ action: 'prev' }); };
      btnNext.onclick = function () { SL.player.command({ action: 'next' }); };
      btnMute.onclick = function () { video.muted = !video.muted; };
      unmuteBtn.onclick = function () { video.muted = false; unmuteBtn.classList.add('hidden'); video.play().catch(function () {}); };
      selAudio.onchange = function () { st.setAudio(parseInt(selAudio.value, 10)); };
      selSub.onchange = function () { st.setSub(selSub.value); };
      selSpeed.onchange = function () { video.playbackRate = parseFloat(selSpeed.value) || 1; };
      btnTransfer.onclick = function () {
        if (SL.app && SL.app.openTransfer) SL.app.openTransfer(st.epId, st.realPos(), st.profileId);
      };
      btnFull.onclick = function () {
        if (isFull()) {
          exitFull();
          btnFull.innerHTML = ICON_FULL;
          return;
        }
        // iOS Safari solo permite pantalla completa en el elemento <video>
        var isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent || '');
        if (isIOS && video.webkitEnterFullscreen) {
          try { video.webkitEnterFullscreen(); return; } catch (e) { /* respaldo */ }
        }
        var r = reqFull(wrap);
        if (r && r.then) {
          r.then(function () { btnFull.innerHTML = ICON_EXIT_FULL; }).catch(function () {
            if (video.webkitEnterFullscreen) {
              try { video.webkitEnterFullscreen(); return; } catch (e) { /* respaldo */ }
            }
            wrap.classList.toggle('css-fullscreen');
          });
        } else if (!r && video.webkitEnterFullscreen) {
          try { video.webkitEnterFullscreen(); } catch (e) { wrap.classList.toggle('css-fullscreen'); }
        } else if (!r) {
          wrap.classList.toggle('css-fullscreen');
        }
      };
      var dragging = false;
      var dragPct = 0;
      function pctFromClientX(clientX) {
        var rect = seekTrack.getBoundingClientRect();
        if (!rect.width) return 0;
        return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      }
      function previewDrag(clientX) {
        dragPct = pctFromClientX(clientX);
        seekFill.style.width = (dragPct * 100) + '%';
        var dur = st.realDur();
        if (dur > 0) timeCurEl.textContent = SL.fmtTime(dragPct * dur);
        st.showUi();
      }
      function endDrag() {
        if (!dragging) return;
        dragging = false;
        seekBar.classList.remove('dragging');
        var dur = st.realDur();
        if (dur > 0) st.seekTo(dragPct * dur);
      }
      seekBar.addEventListener('mousedown', function (ev) {
        ev.preventDefault();
        dragging = true;
        seekBar.classList.add('dragging');
        previewDrag(ev.clientX);
      });
      function onDragMove(ev) { if (dragging) previewDrag(ev.clientX); }
      function onDragUp() { if (dragging) endDrag(); }
      window.addEventListener('mousemove', onDragMove);
      window.addEventListener('mouseup', onDragUp);
      seekBar.addEventListener('touchstart', function (ev) {
        if (!ev.touches || !ev.touches.length) return;
        ev.stopPropagation();
        dragging = true;
        seekBar.classList.add('dragging');
        previewDrag(ev.touches[0].clientX);
      }, { passive: true });
      seekBar.addEventListener('touchmove', function (ev) {
        if (!dragging || !ev.touches || !ev.touches.length) return;
        ev.preventDefault();
        previewDrag(ev.touches[0].clientX);
      }, { passive: false });
      seekBar.addEventListener('touchend', function () {
        if (dragging) endDrag();
      });
      seekBar.addEventListener('touchcancel', function () {
        if (dragging) { dragging = false; seekBar.classList.remove('dragging'); }
      });

      // Tocar video: mostrar controles / doble toque +-10 s en celular
      video.onclick = function (ev) {
        var now = Date.now();
        if (SL.kind === 'mobile' && now - st.lastTap < 300) {
          var rect = video.getBoundingClientRect();
          if (ev.clientX < rect.left + rect.width / 2) st.seekTo(st.realPos() - 10);
          else st.seekTo(st.realPos() + 10);
          st.lastTap = 0;
        } else {
          st.lastTap = now;
          st.showUi();
        }
      };
      wrap.onmousemove = function () { st.showUi(); };

      function onKey(ev) {
        if (ev.target && /SELECT|INPUT|TEXTAREA/.test(ev.target.tagName)) return;
        var k = ev.key || '';
        var c = ev.keyCode || 0;
        if (k === ' ' || k === 'MediaPlayPause' || c === 179) { ev.preventDefault(); SL.player.command({ action: 'toggle' }); }
        else if (k === 'MediaPlay' || c === 415) { ev.preventDefault(); SL.player.command({ action: 'play' }); }
        else if (k === 'MediaPause' || c === 19) { ev.preventDefault(); SL.player.command({ action: 'pause' }); }
        else if (k === 'ArrowRight' || k === 'MediaFastForward' || c === 417) { ev.preventDefault(); st.seekTo(st.realPos() + 10); }
        else if (k === 'ArrowLeft' || k === 'MediaRewind' || c === 412) { ev.preventDefault(); st.seekTo(st.realPos() - 10); }
        else if (k === 'f' || k === 'F') { ev.preventDefault(); btnFull.click(); }
        else if (k === 'm' || k === 'M') { ev.preventDefault(); btnMute.click(); }
        else if (k === 'c' || k === 'C') {
          ev.preventDefault();
          var opts = selSub.options;
          if (opts.length > 1) {
            var ni = (selSub.selectedIndex + 1) % opts.length;
            selSub.selectedIndex = ni;
            st.setSub(selSub.value);
          }
        }
        else if (k === 'Escape' || k === 'Back' || k === 'GoBack' || k === 'BrowserBack' || c === 4) {
          ev.preventDefault();
          SL.player.close();
        }
        st.showUi();
      }
      function onVis() { if (document.visibilityState === 'hidden') st.saveProgress(true); }
      function onHide() { st.saveProgress(true); }

      window.addEventListener('keydown', onKey, true);
      window.addEventListener('visibilitychange', onVis);
      window.addEventListener('pagehide', onHide);

      st.saveIv = setInterval(function () { if (!video.paused) st.saveProgress(false); }, 10000);
      st.reportIv = setInterval(function () { st.reportNow(); }, 1000);

      startSession({});
      btnPlay.focus();
    }
  };
})();
