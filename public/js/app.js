'use strict';
/* app.js - Interfaz principal estilo Netflix (ES2017): perfiles, inicio, detalle de serie,
   busqueda, control remoto ("¿Dónde quieres reproducir?") y ajustes con explorador de carpetas. */
(function () {
  var SL = window.SL = window.SL || {};
  var main = null;
  var nav = null;
  var profiles = [];
  var currentProfile = null;
  var view = { name: 'profiles' };
  var remoteTarget = null;
  var remoteState = null;
  var lastModalClose = null;

  var COLORS = ['#e50914', '#0a84ff', '#30b050', '#f5a623', '#9b59b6', '#e84393', '#16a085', '#7f8c8d'];
  var EMOJIS = ['😀', '😎', '🎬', '🍿', '🦊', '🐱', '🚀', '🎮', '🌟', '🔥', '👑', '🎧'];

  function clearEl(e) { while (e.firstChild) e.removeChild(e.firstChild); }

  // ---------- Modales ----------
  function showModal(title, contentEl, onClose) {
    closeModal();
    var bg = SL.el('div', { 'class': 'modal-bg', id: 'sl-modal' });
    var box = SL.el('div', { 'class': 'modal' });
    box.appendChild(SL.el('h2', { text: title }));
    box.appendChild(contentEl);
    bg.appendChild(box);
    bg.onclick = function (ev) { if (ev.target === bg) closeModal(); };
    document.body.appendChild(bg);
    lastModalClose = onClose || null;
    var first = box.querySelector('button, input, select');
    if (first) setTimeout(function () { first.focus(); }, 30);
    return box;
  }

  function closeModal() {
    var m = document.getElementById('sl-modal');
    if (m && m.parentNode) m.parentNode.removeChild(m);
    if (lastModalClose) { var fn = lastModalClose; lastModalClose = null; fn(); }
  }

  // ---------- Navegacion ----------
  function renderNav() {
    if (!currentProfile || view.name === 'profiles') { nav.classList.add('hidden'); return; }
    nav.classList.remove('hidden');
    clearEl(nav);
    var left = SL.el('div', { 'class': 'nav-left' });
    var brand = SL.el('button', { 'class': 'brand', text: 'SERIES' });
    brand.onclick = function () { goHome(); };
    left.appendChild(brand);

    function navBtn(label, active, fn, cls) {
      var b = SL.el('button', { 'class': 'nav-btn' + (active ? ' active' : '') + (cls ? ' ' + cls : ''), text: label });
      b.onclick = fn;
      left.appendChild(b);
    }
    navBtn('Inicio', view.name === 'home', goHome);
    navBtn('Buscar', view.name === 'search', goSearch);
    navBtn('Pantalla TV', false, function () { location.href = '/pantalla'; }, 'hide-mob');
    navBtn('Conectar', false, function () { location.href = '/conectar'; }, 'hide-mob');
    navBtn('Ajustes', view.name === 'settings', goSettings);

    var right = SL.el('div', { 'class': 'nav-right' });
    if (remoteTarget) {
      var rc = SL.el('button', { 'class': 'rc-badge', text: '🎮 ' + (remoteTarget.name || 'Control') });
      rc.onclick = function () { goRemote(remoteTarget); };
      right.appendChild(rc);
    }
    var pill = SL.el('button', { 'class': 'profile-pill' });
    var dot = SL.el('span', { 'class': 'profile-dot', text: currentProfile.emoji || '😀' });
    dot.style.background = currentProfile.color || '#e50914';
    pill.appendChild(dot);
    pill.appendChild(SL.el('span', { 'class': 'hide-mob', text: currentProfile.name }));
    pill.onclick = function () { showProfiles(); };
    right.appendChild(pill);

    nav.appendChild(left);
    nav.appendChild(right);
  }

  // ---------- Pantalla "¿Quién está viendo?" ----------
  function showProfiles(manage) {
    view = { name: 'profiles' };
    renderNav();
    clearEl(main);
    var wrap = SL.el('div', { 'class': 'profiles-page' });
    wrap.appendChild(SL.el('h1', { 'class': 'profiles-title', text: manage ? 'Administrar perfiles' : '¿Quién está viendo?' }));
    var grid = SL.el('div', { 'class': 'profiles-grid' });

    SL.api('GET', '/api/profiles').then(function (r) {
      profiles = r.profiles || [];
      profiles.forEach(function (p) {
        var card = SL.el('button', { 'class': 'profile-card' });
        var av = SL.el('div', { 'class': 'profile-avatar', text: p.emoji || '😀' });
        av.style.background = p.color || '#e50914';
        card.appendChild(av);
        card.appendChild(SL.el('div', { 'class': 'profile-name', text: p.name + (p.hasPin ? ' 🔒' : '') }));
        card.onclick = function () {
          if (manage) openProfileEditor(p);
          else selectProfile(p);
        };
        grid.appendChild(card);
      });
      var add = SL.el('button', { 'class': 'profile-card' });
      add.appendChild(SL.el('div', { 'class': 'profile-avatar', text: '+' }));
      add.appendChild(SL.el('div', { 'class': 'profile-name', text: 'Agregar' }));
      add.onclick = function () { openProfileEditor(null); };
      grid.appendChild(add);
      var first = grid.querySelector('button');
      if (first) first.focus();
    }).catch(function (e) {
      grid.appendChild(SL.el('div', { 'class': 'err', text: e.message }));
    });

    wrap.appendChild(grid);
    var acts = SL.el('div', { style: 'margin-top:24px' });
    var bMan = SL.el('button', { 'class': 'btn-ghost', text: manage ? 'Listo' : 'Administrar perfiles' });
    bMan.onclick = function () { showProfiles(!manage); };
    acts.appendChild(bMan);
    wrap.appendChild(acts);
    main.appendChild(wrap);
  }

  function selectProfile(p) {
    if (!p.hasPin) {
      currentProfile = p;
      SL.store.set('profileId', p.id);
      goHome();
      return;
    }
    var body = SL.el('div', {});
    var inp = SL.el('input', { type: 'password', placeholder: 'PIN de 4 dígitos', maxlength: '4' });
    var err = SL.el('div', { 'class': 'err', style: 'min-height:20px;margin-top:6px' });
    var r1 = SL.el('div', { 'class': 'modal-row' });
    r1.appendChild(SL.el('label', { text: 'Introduce el PIN de ' + p.name }));
    r1.appendChild(inp); r1.appendChild(err);
    var ma = SL.el('div', { 'class': 'modal-actions' });
    var bCancel = SL.el('button', { 'class': 'btn-ghost', text: 'Cancelar' });
    var bOk = SL.el('button', { 'class': 'btn-red', text: 'Entrar' });
    bCancel.onclick = closeModal;
    function submit() {
      SL.api('POST', '/api/profiles/' + p.id + '/verify', { pin: inp.value }).then(function () {
        closeModal();
        currentProfile = p;
        SL.store.set('profileId', p.id);
        goHome();
      }).catch(function (e) { err.textContent = e.message; });
    }
    bOk.onclick = submit;
    inp.onkeydown = function (ev) { if (ev.key === 'Enter') submit(); };
    ma.appendChild(bCancel); ma.appendChild(bOk);
    body.appendChild(r1); body.appendChild(ma);
    showModal('Perfil protegido', body);
  }

  function openProfileEditor(p) {
    var body = SL.el('div', {});
    var selColor = (p && p.color) || COLORS[0];
    var selEmoji = (p && p.emoji) || EMOJIS[0];
    var rName = SL.el('div', { 'class': 'modal-row' });
    rName.appendChild(SL.el('label', { text: 'Nombre' }));
    var inpName = SL.el('input', { type: 'text', value: p ? p.name : '', maxlength: '24' });
    rName.appendChild(inpName);

    var rCol = SL.el('div', { 'class': 'modal-row' });
    rCol.appendChild(SL.el('label', { text: 'Color' }));
    var swWrap = SL.el('div', {});
    COLORS.forEach(function (c) {
      var b = SL.el('button', { 'class': 'swatch' + (c === selColor ? ' sel' : ''), type: 'button' });
      b.style.background = c;
      b.onclick = function () {
        selColor = c;
        Array.prototype.slice.call(swWrap.children).forEach(function (x) { x.classList.remove('sel'); });
        b.classList.add('sel');
      };
      swWrap.appendChild(b);
    });
    rCol.appendChild(swWrap);

    var rEmo = SL.el('div', { 'class': 'modal-row' });
    rEmo.appendChild(SL.el('label', { text: 'Avatar' }));
    var emWrap = SL.el('div', {});
    EMOJIS.forEach(function (em) {
      var b = SL.el('button', { 'class': 'emoji-btn' + (em === selEmoji ? ' sel' : ''), type: 'button', text: em });
      b.onclick = function () {
        selEmoji = em;
        Array.prototype.slice.call(emWrap.children).forEach(function (x) { x.classList.remove('sel'); });
        b.classList.add('sel');
      };
      emWrap.appendChild(b);
    });
    rEmo.appendChild(emWrap);

    var rPin = SL.el('div', { 'class': 'modal-row' });
    rPin.appendChild(SL.el('label', { text: p ? 'Nuevo PIN (4 dígitos, dejar vacío para quitar o mantener)' : 'PIN opcional (4 dígitos)' }));
    var inpPin = SL.el('input', { type: 'password', maxlength: '4', placeholder: 'Opcional' });
    rPin.appendChild(inpPin);

    var rCurPin = null, inpCurPin = null;
    if (p && p.hasPin) {
      rCurPin = SL.el('div', { 'class': 'modal-row' });
      rCurPin.appendChild(SL.el('label', { text: 'PIN actual (necesario para editar/borrar)' }));
      inpCurPin = SL.el('input', { type: 'password', maxlength: '4' });
      rCurPin.appendChild(inpCurPin);
    }

    var err = SL.el('div', { 'class': 'err', style: 'min-height:20px' });
    var ma = SL.el('div', { 'class': 'modal-actions' });
    if (p) {
      var bDel = SL.el('button', { 'class': 'btn-ghost', text: 'Borrar' });
      bDel.onclick = function () {
        var hdr = inpCurPin ? { 'X-Profile-Pin': inpCurPin.value } : {};
        SL.api('DELETE', '/api/profiles/' + p.id, null, hdr).then(function () {
          if (currentProfile && currentProfile.id === p.id) { currentProfile = null; SL.store.del('profileId'); }
          closeModal(); showProfiles(true);
        }).catch(function (e) { err.textContent = e.message; });
      };
      ma.appendChild(bDel);
    }
    var bCancel = SL.el('button', { 'class': 'btn-ghost', text: 'Cancelar' });
    bCancel.onclick = closeModal;
    var bSave = SL.el('button', { 'class': 'btn-red', text: 'Guardar' });
    bSave.onclick = function () {
      var data = { name: inpName.value, color: selColor, emoji: selEmoji };
      var hdr = inpCurPin ? { 'X-Profile-Pin': inpCurPin.value } : {};
      var pr;
      if (p) {
        if (inpPin.value) data.newPin = inpPin.value;
        pr = SL.api('PUT', '/api/profiles/' + p.id, data, hdr);
      } else {
        if (inpPin.value) data.pin = inpPin.value;
        pr = SL.api('POST', '/api/profiles', data);
      }
      pr.then(function () { closeModal(); showProfiles(true); }).catch(function (e) { err.textContent = e.message; });
    };
    ma.appendChild(bCancel); ma.appendChild(bSave);
    body.appendChild(rName); body.appendChild(rCol); body.appendChild(rEmo); body.appendChild(rPin);
    if (rCurPin) body.appendChild(rCurPin);
    body.appendChild(err); body.appendChild(ma);
    showModal(p ? 'Editar perfil' : 'Nuevo perfil', body);
  }

  // ---------- Inicio ----------
  function goHome() {
    view = { name: 'home' };
    renderNav();
    clearEl(main);
    main.appendChild(SL.el('div', { 'class': 'page muted', text: 'Cargando biblioteca...' }));

    SL.api('GET', '/api/home').then(function (data) {
      clearEl(main);
      if (SL.boot && SL.boot.ffmpeg && !SL.boot.ffmpeg.ready) {
        var fb = SL.el('div', { 'class': 'banner error' });
        fb.textContent = 'FFmpeg no está instalado: ' + SL.boot.ffmpeg.problem;
        main.appendChild(fb);
      }
      var unavail = (data.roots || []).filter(function (r) { return !r.available; });
      if (unavail.length) {
        var ub = SL.el('div', { 'class': 'banner' });
        ub.textContent = 'Carpetas no disponibles: ' + unavail.map(function (r) { return r.name; }).join(', ');
        main.appendChild(ub);
      }
      if (!data.total) {
        var empty = SL.el('div', { 'class': 'page' });
        empty.appendChild(SL.el('h2', { text: 'Tu biblioteca está vacía' }));
        empty.appendChild(SL.el('p', { 'class': 'muted', text: 'Agrega las carpetas donde tienes tus series y películas desde Ajustes > Biblioteca.' }));
        var bSet = SL.el('button', { 'class': 'btn-red', text: 'Abrir Ajustes' });
        bSet.onclick = goSettings;
        empty.appendChild(bSet);
        main.appendChild(empty);
        return;
      }

      if (data.hero) {
        var h = data.hero;
        var hero = SL.el('div', { 'class': 'hero' });
        hero.style.backgroundImage = 'url("' + (h.thumb || h.cover) + '")';
        hero.appendChild(SL.el('div', { 'class': 'hero-shade' }));
        var hb = SL.el('div', { 'class': 'hero-body' });
        hb.appendChild(SL.el('h1', { 'class': 'hero-title', text: h.title }));
        if (h.continue) hb.appendChild(SL.el('div', { 'class': 'hero-meta', text: (h.label ? h.label + ' · ' : '') + (h.pos > 5 ? 'En ' + SL.fmtTime(h.pos) : 'Siguiente capítulo') }));
        if (h.overview) hb.appendChild(SL.el('p', { 'class': 'hero-overview', text: h.overview }));
        var ha = SL.el('div', { 'class': 'hero-actions' });
        var bPlay = SL.el('button', { 'class': 'btn-primary', text: h.continue ? ('▶ Continuar' + (h.label ? ' ' + h.label : '')) : '▶ Reproducir' });
        bPlay.onclick = function () { askWhereToPlay(h.episodeId, h.resume || 0, h.title); };
        var bMore = SL.el('button', { 'class': 'btn-ghost', text: 'Más información' });
        bMore.onclick = function () { goSeries(h.seriesId); };
        ha.appendChild(bPlay); ha.appendChild(bMore);
        hb.appendChild(ha);
        hero.appendChild(hb);
        main.appendChild(hero);
      }

      if (data.continue && data.continue.length) {
        main.appendChild(makeRow('Continuar viendo', data.continue, true));
      }
      if (data.myList && data.myList.length) {
        main.appendChild(makeRow('Mi lista', data.myList, false));
      }
      if (data.series && data.series.length) {
        main.appendChild(makeRow('Mis series', data.series, false));
      }
      if (data.movies && data.movies.length) {
        main.appendChild(makeRow('Películas', data.movies, false));
      }
      if (data.recent && data.recent.length) {
        main.appendChild(makeRow('Agregadas recientemente', data.recent, false));
      }
    }).catch(function (e) {
      clearEl(main);
      main.appendChild(SL.el('div', { 'class': 'page err', text: 'Error cargando inicio: ' + e.message }));
    });
  }

  function makeCard(item, isContinue) {
    var card = SL.el('div', { 'class': 'card' + (isContinue ? ' card-wide' : ''), tabindex: '0' });
    var imgBox = SL.el('div', { 'class': 'card-img' });
    var img = SL.el('img', { src: isContinue ? item.thumb : item.cover, alt: item.title || item.seriesTitle || '', loading: 'lazy' });
    imgBox.appendChild(img);
    if (isContinue && item.percent > 0) {
      var pb = SL.el('div', { 'class': 'pbar' });
      var fill = SL.el('div', {});
      fill.style.width = item.percent + '%';
      pb.appendChild(fill);
      imgBox.appendChild(pb);
    }
    var body = SL.el('div', { 'class': 'card-body' });
    if (isContinue) {
      body.appendChild(SL.el('div', { 'class': 'card-title', text: item.seriesTitle }));
      body.appendChild(SL.el('div', { 'class': 'card-sub', text: (item.label ? item.label + ' · ' : '') + (item.pos > 5 ? SL.fmtTime(item.pos) : 'Siguiente') }));
      card.onclick = function () { askWhereToPlay(item.episodeId, item.resume || 0, item.seriesTitle); };
    } else {
      body.appendChild(SL.el('div', { 'class': 'card-title', text: item.title }));
      var sub = item.kind === 'movie' ? (item.year || 'Película') : ((item.seasonCount || 1) + ' temp · ' + item.episodeCount + ' cap');
      body.appendChild(SL.el('div', { 'class': 'card-sub', text: sub }));
      card.onclick = function () { goSeries(item.id); };
    }
    card.onkeydown = function (ev) { if (ev.key === 'Enter') card.click(); };
    card.appendChild(imgBox);
    card.appendChild(body);
    return card;
  }

  function makeRow(title, items, isContinue) {
    var row = SL.el('div', { 'class': 'row' });
    row.appendChild(SL.el('h2', { 'class': 'row-title', text: title }));
    var track = SL.el('div', { 'class': 'row-track' });
    items.forEach(function (it) { track.appendChild(makeCard(it, isContinue)); });
    row.appendChild(track);
    return row;
  }

  // ---------- Detalle de Serie / Pelicula ----------
  function goSeries(id, seasonNum) {
    view = { name: 'series', id: id };
    renderNav();
    clearEl(main);
    main.appendChild(SL.el('div', { 'class': 'page muted', text: 'Cargando...' }));

    SL.api('GET', '/api/series/' + id).then(function (data) {
      clearEl(main);
      var s = data.series;
      var prog = data.progress || {};
      var head = SL.el('div', { 'class': 'detail-head' });
      var poster = SL.el('div', { 'class': 'detail-poster' });
      poster.appendChild(SL.el('img', { src: s.cover, alt: s.title }));
      var info = SL.el('div', { 'class': 'detail-info' });
      info.appendChild(SL.el('h1', { 'class': 'detail-title', text: s.title }));
      var metaParts = [];
      if (s.year) metaParts.push(s.year);
      metaParts.push(s.kind === 'movie' ? 'Película' : (s.seasonCount + ' temporada' + (s.seasonCount === 1 ? '' : 's') + ' · ' + s.episodeCount + ' capítulos'));
      if (s.rating) metaParts.push('★ ' + s.rating);
      info.appendChild(SL.el('div', { 'class': 'detail-meta', text: metaParts.join(' · ') }));
      if (s.overview) info.appendChild(SL.el('p', { text: s.overview }));

      var acts = SL.el('div', { 'class': 'detail-actions' });
      if (data.continue) {
        var bCont = SL.el('button', { 'class': 'btn-primary', text: data.continue.fresh ? '▶ Reproducir' : ('▶ Continuar ' + data.continue.label) });
        bCont.onclick = function () { askWhereToPlay(data.continue.episodeId, data.continue.resume || 0, s.title); };
        acts.appendChild(bCont);
      }
      var isFav = !!data.favorite;
      var bFav = SL.el('button', { 'class': 'btn-ghost', text: isFav ? '✓ En Mi lista' : '+ Mi lista' });
      bFav.onclick = function () {
        isFav = !isFav;
        SL.api('POST', '/api/favorite', { profileId: currentProfile.id, seriesId: s.id, on: isFav }).then(function () {
          bFav.textContent = isFav ? '✓ En Mi lista' : '+ Mi lista';
        });
      };
      acts.appendChild(bFav);

      var bWatchAll = SL.el('button', { 'class': 'btn-ghost', text: 'Marcar todo visto' });
      bWatchAll.onclick = function () {
        SL.api('POST', '/api/watched', { profileId: currentProfile.id, seriesId: s.id, watched: true }).then(function () { goSeries(s.id, seasonNum); });
      };
      acts.appendChild(bWatchAll);

      var bPrep = SL.el('button', { 'class': 'btn-ghost', text: 'Preparar para TV' });
      var prepBox = SL.el('div', { 'class': 'prepare-box hidden' });
      function drawPrep(ps) {
        if (!ps || (ps.ready === 0 && !ps.active && !(ps.errors && ps.errors.length))) { prepBox.classList.add('hidden'); return; }
        prepBox.classList.remove('hidden');
        prepBox.innerHTML = '<div><b>Preparar para TV:</b> ' + ps.ready + ' / ' + ps.total + ' listos' +
          (ps.active ? ' (' + ps.percent + '%)' : '') + '</div>' +
          '<div class="progress-track"><div class="progress-fill" style="width:' + ps.percent + '%"></div></div>' +
          (ps.errors && ps.errors.length ? '<div class="err" style="margin-top:6px;font-size:13px">' + SL.esc(ps.errors[0]) + '</div>' : '');
        if (ps.active) {
          var bCan = SL.el('button', { 'class': 'btn-ghost btn-small', style: 'margin-top:8px', text: 'Cancelar' });
          bCan.onclick = function () { SL.api('POST', '/api/prepare/' + s.id, { action: 'cancel' }).then(function (r) { drawPrep(r.status); }); };
          prepBox.appendChild(bCan);
          setTimeout(function () {
            if (view.name === 'series' && view.id === s.id) {
              SL.api('GET', '/api/prepare/' + s.id).then(function (r) { drawPrep(r.status); }).catch(function () {});
            }
          }, 2500);
        } else if (ps.ready > 0) {
          var bRem = SL.el('button', { 'class': 'btn-ghost btn-small', style: 'margin-top:8px', text: 'Borrar versiones preparadas' });
          bRem.onclick = function () { SL.api('POST', '/api/prepare/' + s.id, { action: 'remove' }).then(function (r) { drawPrep(r.status); }); };
          prepBox.appendChild(bRem);
        }
      }
      bPrep.onclick = function () {
        SL.api('POST', '/api/prepare/' + s.id, { action: 'start' }).then(function (r) {
          SL.toast('Preparación para TV iniciada en segundo plano');
          drawPrep(r.status);
        }).catch(function (e) { SL.toast(e.message); });
      };
      acts.appendChild(bPrep);

      info.appendChild(acts);
      info.appendChild(prepBox);
      drawPrep(data.prepare);

      head.appendChild(poster);
      head.appendChild(info);
      main.appendChild(head);

      // Temporadas y capitulos
      var seasons = s.seasons || [];
      if (!seasons.length) return;
      var activeS = seasonNum !== undefined ? seasonNum : seasons[0].number;
      if (!seasons.some(function (x) { return x.number === activeS; })) activeS = seasons[0].number;

      var sBar = SL.el('div', { 'class': 'season-bar' });
      var list = SL.el('div', { 'class': 'ep-list' });
      function drawSeason(num) {
        activeS = num;
        clearEl(list);
        Array.prototype.slice.call(sBar.children).forEach(function (b) { b.classList.toggle('active', parseInt(b.getAttribute('data-s'), 10) === num); });
        var season = seasons.find(function (x) { return x.number === num; });
        if (!season) return;
        season.episodes.forEach(function (ep) {
          var row = SL.el('div', { 'class': 'ep-row', tabindex: '0' });
          var th = SL.el('div', { 'class': 'ep-thumb' });
          th.appendChild(SL.el('img', { src: ep.thumb, alt: ep.title, loading: 'lazy' }));
          th.appendChild(SL.el('span', { 'class': 'badge-ext', text: ep.ext }));
          var epProg = prog[ep.id];
          if (epProg && epProg.visto) th.appendChild(SL.el('span', { 'class': 'badge-watched', text: '✓' }));
          else if (epProg && epProg.dur > 0) {
            var pb = SL.el('div', { 'class': 'pbar' });
            var pf = SL.el('div', {});
            pf.style.width = Math.min(100, Math.round((epProg.pos / epProg.dur) * 100)) + '%';
            pb.appendChild(pf);
            th.appendChild(pb);
          }
          var einfo = SL.el('div', { 'class': 'ep-info' });
          einfo.appendChild(SL.el('div', { 'class': 'ep-num', text: s.kind === 'movie' ? 'Película' : ('T' + ep.season + ' · Capítulo ' + ep.number) }));
          einfo.appendChild(SL.el('div', { 'class': 'ep-title', text: ep.title }));
          var metaTxt = [];
          if (ep.duration > 0) metaTxt.push(SL.fmtTime(ep.duration));
          if (epProg && !epProg.visto && epProg.pos > 5) metaTxt.push('Continuar en ' + SL.fmtTime(epProg.pos));
          if (epProg && epProg.visto) metaTxt.push('Visto');
          einfo.appendChild(SL.el('div', { 'class': 'ep-meta', text: metaTxt.join(' · ') }));

          var side = SL.el('div', { 'class': 'ep-side' });
          var bW = SL.el('button', { 'class': 'btn-ghost btn-small', text: epProg && epProg.visto ? 'No visto' : 'Visto' });
          bW.onclick = function (ev) {
            ev.stopPropagation();
            var next = !(epProg && epProg.visto);
            SL.api('POST', '/api/watched', { profileId: currentProfile.id, episodeIds: [ep.id], watched: next }).then(function () { goSeries(s.id, activeS); });
          };
          side.appendChild(bW);

          row.onclick = function () { askWhereToPlay(ep.id, epProg && !epProg.visto ? Math.max(0, epProg.pos - 5) : 0, s.title); };
          row.onkeydown = function (ev) { if (ev.key === 'Enter') row.click(); };
          row.appendChild(th); row.appendChild(einfo); row.appendChild(side);
          list.appendChild(row);
        });
      }
      if (seasons.length > 1) {
        seasons.forEach(function (sn) {
          var b = SL.el('button', { 'class': 'btn-ghost', 'data-s': String(sn.number), text: sn.number === 0 ? 'Especiales' : ('Temporada ' + sn.number) });
          b.onclick = function () { drawSeason(sn.number); };
          sBar.appendChild(b);
        });
        main.appendChild(sBar);
      }
      main.appendChild(list);
      drawSeason(activeS);
    }).catch(function (e) {
      clearEl(main);
      main.appendChild(SL.el('div', { 'class': 'page err', text: e.message }));
    });
  }

  // ---------- Buscar ----------
  function goSearch() {
    view = { name: 'search' };
    renderNav();
    clearEl(main);
    var p = SL.el('div', { 'class': 'page' });
    p.appendChild(SL.el('h2', { text: 'Buscar' }));
    var inp = SL.el('input', { 'class': 'search-input', type: 'text', placeholder: 'Nombre de la serie o película...' });
    var res = SL.el('div', { 'class': 'grid' });
    var timer = null;
    inp.oninput = function () {
      clearTimeout(timer);
      timer = setTimeout(function () {
        SL.api('GET', '/api/search?q=' + encodeURIComponent(inp.value)).then(function (r) {
          clearEl(res);
          if (!r.items.length && inp.value.trim()) res.appendChild(SL.el('div', { 'class': 'muted', text: 'Sin resultados.' }));
          r.items.forEach(function (it) { res.appendChild(makeCard(it, false)); });
        });
      }, 220);
    };
    p.appendChild(inp);
    p.appendChild(res);
    main.appendChild(p);
    inp.focus();
  }

  // ---------- "¿Dónde quieres reproducir?" y Control remoto ----------
  function playLocal(epId, startAt) {
    SL.player.open(epId, {
      profileId: currentProfile ? currentProfile.id : '',
      startAt: startAt,
      onClose: function () {
        if (view.name === 'home') goHome();
        else if (view.name === 'series') goSeries(view.id);
      }
    });
  }

  function askWhereToPlay(epId, startAt, title) {
    var devs = (SL.rt.getDevices() || []).filter(function (d) { return d.id !== SL.deviceId && (d.online || d.screen); });
    // En TV o si no hay otros dispositivos conectados, reproducir directamente aqui
    if (SL.kind === 'tv' || !devs.length) {
      playLocal(epId, startAt);
      return;
    }
    var body = SL.el('div', {});
    var bHere = SL.el('button', { 'class': 'device-opt' });
    bHere.innerHTML = '<span><span class="dev-dot on"></span><b>Este dispositivo</b></span><span class="muted">Reproducir aquí</span>';
    bHere.onclick = function () { closeModal(); playLocal(epId, startAt); };
    body.appendChild(bHere);

    devs.forEach(function (d) {
      var b = SL.el('button', { 'class': 'device-opt' + (d.online ? '' : ' offline') });
      var st = !d.online ? 'Sin conexión' : (d.playing ? ('Reproduciendo: ' + d.playing.title) : 'Libre');
      b.innerHTML = '<span><span class="dev-dot ' + (d.online ? (d.playing ? 'play' : 'on') : '') + '"></span><b>' + SL.esc(d.name) + '</b></span><span class="muted">' + SL.esc(st) + '</span>';
      b.onclick = function () {
        if (!d.online) { SL.toast('Ese dispositivo está sin conexión. Abre /pantalla en él.'); return; }
        closeModal();
        remoteTarget = d;
        SL.rt.subscribe(d.id);
        SL.rt.cmd(d.id, { action: 'load', episodeId: epId, profileId: currentProfile ? currentProfile.id : '', pos: startAt || 0, title: title || '' });
        goRemote(d);
      };
      body.appendChild(b);
    });
    var ma = SL.el('div', { 'class': 'modal-actions' });
    var bCan = SL.el('button', { 'class': 'btn-ghost', text: 'Cancelar' });
    bCan.onclick = closeModal;
    ma.appendChild(bCan);
    body.appendChild(ma);
    showModal('¿Dónde quieres reproducir?', body);
  }

  SL.app = SL.app || {};
  SL.app.openTransfer = function (epId, pos, profileId) {
    var devs = (SL.rt.getDevices() || []).filter(function (d) { return d.id !== SL.deviceId && d.online; });
    var body = SL.el('div', {});
    if (!devs.length) {
      body.appendChild(SL.el('p', { 'class': 'muted', text: 'No hay otros dispositivos en línea. Abre /pantalla en la TV o en otra PC.' }));
    } else {
      devs.forEach(function (d) {
        var b = SL.el('button', { 'class': 'device-opt' });
        b.innerHTML = '<span><span class="dev-dot on"></span><b>' + SL.esc(d.name) + '</b></span><span class="muted">Enviar aquí en ' + SL.fmtTime(pos) + '</span>';
        b.onclick = function () {
          closeModal();
          SL.player.close();
          remoteTarget = d;
          SL.rt.subscribe(d.id);
          SL.rt.cmd(d.id, { action: 'load', episodeId: epId, profileId: profileId, pos: pos });
          goRemote(d);
        };
        body.appendChild(b);
      });
    }
    var ma = SL.el('div', { 'class': 'modal-actions' });
    var bCan = SL.el('button', { 'class': 'btn-ghost', text: 'Cerrar' });
    bCan.onclick = closeModal;
    ma.appendChild(bCan);
    body.appendChild(ma);
    showModal('Transferir reproducción', body);
  };

  function goRemote(target) {
    remoteTarget = target;
    view = { name: 'remote' };
    renderNav();
    drawRemote();
  }

  function drawRemote() {
    if (view.name !== 'remote' || !remoteTarget) return;
    clearEl(main);
    var p = SL.el('div', { 'class': 'page rc-wrap' });
    var panel = SL.el('div', { 'class': 'panel' });
    panel.appendChild(SL.el('div', { 'class': 'muted', text: 'Controlando: ' + remoteTarget.name }));
    var s = remoteState || {};
    panel.appendChild(SL.el('div', { 'class': 'rc-now', text: s.title ? (s.title + (s.label ? ' · ' + s.label : '')) : 'Esperando respuesta de la pantalla...' }));
    panel.appendChild(SL.el('div', { 'class': 'muted', text: s.modeLabel ? (s.status + ' — ' + s.modeLabel) : (s.status || '') }));

    var seek = SL.el('input', { 'class': 'rc-seek', type: 'range', min: '0', max: String(Math.max(1, Math.floor(s.dur || 1))), value: String(Math.floor(s.pos || 0)) });
    seek.onchange = function () { SL.rt.cmd(remoteTarget.id, { action: 'seek', pos: parseFloat(seek.value) }); };
    panel.appendChild(seek);
    panel.appendChild(SL.el('div', { 'class': 'muted', text: SL.fmtTime(s.pos || 0) + ' / ' + SL.fmtTime(s.dur || 0) }));

    var btns = SL.el('div', { 'class': 'rc-btns' });
    function rbtn(txt, act, extra, cls) {
      var b = SL.el('button', { 'class': cls || 'btn-ghost', text: txt });
      b.onclick = function () { SL.rt.cmd(remoteTarget.id, Object.assign({ action: act }, extra || {})); };
      btns.appendChild(b);
    }
    rbtn('⏮', 'prev');
    rbtn('-10s', 'seekrel', { delta: -10 });
    rbtn(s.status === 'playing' ? '❚❚' : '▶', 'toggle', null, 'rc-play');
    rbtn('+10s', 'seekrel', { delta: 10 });
    rbtn('⏭', 'next');
    panel.appendChild(btns);

    var volRow = SL.el('div', { style: 'margin:12px 0' });
    volRow.appendChild(SL.el('span', { 'class': 'muted', text: 'Volumen: ' }));
    var vol = SL.el('input', { type: 'range', min: '0', max: '1', step: '0.05', value: String(s.volume !== undefined ? s.volume : 1) });
    vol.onchange = function () { SL.rt.cmd(remoteTarget.id, { action: 'volume', value: parseFloat(vol.value) }); };
    volRow.appendChild(vol);
    panel.appendChild(volRow);

    if (s.audioTracks && s.audioTracks.length > 1) {
      var sa = SL.el('select', { style: 'margin:6px;padding:8px;background:#2c2c2c' });
      s.audioTracks.forEach(function (a) {
        var o = SL.el('option', { value: String(a.index), text: 'Audio: ' + a.label });
        if (a.index === s.audioIndex) o.selected = true;
        sa.appendChild(o);
      });
      sa.onchange = function () { SL.rt.cmd(remoteTarget.id, { action: 'audio', index: parseInt(sa.value, 10) }); };
      panel.appendChild(sa);
    }
    if (s.subtitles && s.subtitles.length) {
      var ss = SL.el('select', { style: 'margin:6px;padding:8px;background:#2c2c2c' });
      ss.appendChild(SL.el('option', { value: '', text: 'Subtítulos: Ninguno' }));
      s.subtitles.forEach(function (t) {
        var o = SL.el('option', { value: t.key, text: t.label });
        if (!t.supported) o.disabled = true;
        if (t.key === s.subKey) o.selected = true;
        ss.appendChild(o);
      });
      ss.onchange = function () { SL.rt.cmd(remoteTarget.id, { action: 'sub', key: ss.value }); };
      panel.appendChild(ss);
    }

    var bot = SL.el('div', { style: 'margin-top:16px' });
    var bStop = SL.el('button', { 'class': 'btn-red', text: 'Detener' });
    bStop.onclick = function () { SL.rt.cmd(remoteTarget.id, { action: 'stop' }); };
    var bHere = SL.el('button', { 'class': 'btn-ghost', style: 'margin-left:8px', text: 'Traer aquí' });
    bHere.onclick = function () {
      if (s.episodeId) {
        SL.rt.cmd(remoteTarget.id, { action: 'stop' });
        playLocal(s.episodeId, s.pos || 0);
      }
    };
    var bClose = SL.el('button', { 'class': 'btn-ghost', style: 'margin-left:8px', text: 'Volver' });
    bClose.onclick = goHome;
    bot.appendChild(bStop); bot.appendChild(bHere); bot.appendChild(bClose);
    panel.appendChild(bot);
    p.appendChild(panel);
    main.appendChild(p);
  }

  // ---------- Ajustes ----------
  function goSettings(tab) {
    view = { name: 'settings' };
    renderNav();
    clearEl(main);
    var p = SL.el('div', { 'class': 'page' });
    p.appendChild(SL.el('h2', { text: 'Ajustes' }));
    main.appendChild(p);

    SL.api('GET', '/api/settings').then(function (data) {
      drawSettings(p, data, tab || 'lib');
    }).catch(function (e) {
      if (e.code === 'admin') askAdminPin(function () { goSettings(tab); });
      else p.appendChild(SL.el('div', { 'class': 'err', text: e.message }));
    });
  }

  function askAdminPin(onOk) {
    var body = SL.el('div', {});
    var inp = SL.el('input', { type: 'password', placeholder: 'PIN de administrador' });
    var err = SL.el('div', { 'class': 'err', style: 'min-height:20px;margin-top:6px' });
    var r1 = SL.el('div', { 'class': 'modal-row' });
    r1.appendChild(SL.el('label', { text: 'Introduce el PIN de administrador' }));
    r1.appendChild(inp); r1.appendChild(err);
    var ma = SL.el('div', { 'class': 'modal-actions' });
    var bCan = SL.el('button', { 'class': 'btn-ghost', text: 'Cancelar' });
    bCan.onclick = function () { closeModal(); goHome(); };
    var bOk = SL.el('button', { 'class': 'btn-red', text: 'Entrar' });
    function go() {
      SL.api('POST', '/api/admin/verify', { pin: inp.value }).then(function () {
        SL.adminPin = inp.value;
        SL.store.set('adminPin', inp.value);
        closeModal();
        onOk();
      }).catch(function (e) { err.textContent = e.message; });
    }
    bOk.onclick = go;
    inp.onkeydown = function (ev) { if (ev.key === 'Enter') go(); };
    ma.appendChild(bCan); ma.appendChild(bOk);
    body.appendChild(r1); body.appendChild(ma);
    showModal('Ajustes protegidos', body);
  }

  function drawSettings(p, data, activeTab) {
    var s = data.settings;
    var tabs = SL.el('div', { 'class': 'tabs' });
    var box = SL.el('div', {});
    p.appendChild(tabs);
    p.appendChild(box);

    function tabBtn(id, label) {
      var b = SL.el('button', { 'class': 'btn-ghost' + (activeTab === id ? ' active' : ''), text: label });
      b.onclick = function () { activeTab = id; drawSettings(p, data, id); };
      tabs.appendChild(b);
    }
    clearEl(p);
    p.appendChild(SL.el('h2', { text: 'Ajustes' }));
    clearEl(tabs);
    tabBtn('lib', 'Biblioteca');
    tabBtn('play', 'Reproducción');
    tabBtn('dev', 'Este dispositivo');
    tabBtn('srv', 'Servidor y registros');
    p.appendChild(tabs);
    p.appendChild(box);

    if (activeTab === 'lib') {
      var pan = SL.el('div', { 'class': 'panel' });
      pan.appendChild(SL.el('h3', { text: 'Carpetas de series y películas' }));
      (s.libraries || []).forEach(function (lib, idx) {
        var row = SL.el('div', { 'class': 'kv' });
        row.appendChild(SL.el('div', { 'class': 'k', text: lib.name + ' (' + lib.kind + ')' }));
        var v = SL.el('div', { 'class': 'v', text: lib.path + ' ' });
        var bDel = SL.el('button', { 'class': 'btn-ghost btn-small', text: 'Quitar' });
        bDel.onclick = function () {
          var next = s.libraries.slice(); next.splice(idx, 1);
          SL.api('PUT', '/api/settings', { libraries: next }).then(function (r) { data.settings = r.settings; drawSettings(p, data, 'lib'); });
        };
        v.appendChild(bDel);
        row.appendChild(v);
        pan.appendChild(row);
      });
      if (!s.libraries || !s.libraries.length) pan.appendChild(SL.el('p', { 'class': 'muted', text: 'Todavía no hay carpetas configuradas.' }));

      var acts = SL.el('div', { style: 'margin-top:14px' });
      var bAdd = SL.el('button', { 'class': 'btn-red', text: '+ Agregar carpeta (explorador)' });
      bAdd.onclick = function () { openFolderPicker(function (dirPath, kind) {
        var next = (s.libraries || []).concat([{ path: dirPath, kind: kind }]);
        SL.api('PUT', '/api/settings', { libraries: next }).then(function (r) { data.settings = r.settings; SL.toast('Carpeta agregada y escaneando...'); drawSettings(p, data, 'lib'); });
      }); };
      var bScan = SL.el('button', { 'class': 'btn-ghost', style: 'margin-left:8px', text: 'Reescanear ahora' });
      bScan.onclick = function () { SL.api('POST', '/api/rescan').then(function () { SL.toast('Biblioteca reescaneada'); }); };
      acts.appendChild(bAdd); acts.appendChild(bScan);
      pan.appendChild(acts);
      box.appendChild(pan);
    } else if (activeTab === 'play') {
      var pan2 = SL.el('div', { 'class': 'panel' });
      pan2.appendChild(SL.el('h3', { text: 'Transcodificación y calidad máxima' }));
      function field(label, el) { var r = SL.el('div', { 'class': 'modal-row' }); r.appendChild(SL.el('label', { text: label })); r.appendChild(el); pan2.appendChild(r); }
      var inMax = SL.el('input', { type: 'number', value: String(s.transcode.maxSessions), min: '1', max: '16' });
      var inHw = SL.el('select', {});
      [['auto', 'Automática (hardware si funciona)'], ['off', 'Solo CPU (libx264)'], ['nvenc', 'NVIDIA NVENC'], ['qsv', 'Intel QuickSync'], ['amf', 'AMD AMF']].forEach(function (o) {
        var op = SL.el('option', { value: o[0], text: o[1] });
        if (s.transcode.hwAccel === o[0]) op.selected = true;
        inHw.appendChild(op);
      });
      var inTvH = SL.el('input', { type: 'number', value: String(s.transcode.tv.maxHeight) });
      var inMobH = SL.el('input', { type: 'number', value: String(s.transcode.mobile.maxHeight) });
      var inPin = SL.el('input', { type: 'password', placeholder: s.adminPinSet ? 'Dejar vacío para mantener (o nuevo PIN)' : 'Opcional, 4-12 dígitos' });
      field('Sesiones simultáneas máximas', inMax);
      field('Aceleración por hardware', inHw);
      field('Altura máxima TV/PC (px)', inTvH);
      field('Altura máxima celular (px)', inMobH);
      field('PIN de administrador para Ajustes', inPin);
      var bSave = SL.el('button', { 'class': 'btn-red', text: 'Guardar ajustes' });
      bSave.onclick = function () {
        var patch = {
          transcode: {
            maxSessions: parseInt(inMax.value, 10) || 3,
            hwAccel: inHw.value,
            tv: { maxHeight: parseInt(inTvH.value, 10) || 1080 },
            pc: { maxHeight: parseInt(inTvH.value, 10) || 1080 },
            mobile: { maxHeight: parseInt(inMobH.value, 10) || 720 }
          }
        };
        if (inPin.value) patch.adminPinNew = inPin.value;
        SL.api('PUT', '/api/settings', patch).then(function (r) {
          data.settings = r.settings;
          if (inPin.value) { SL.adminPin = inPin.value; SL.store.set('adminPin', inPin.value); }
          SL.toast(r.ok ? 'Ajustes guardados' : (r.errors || []).join(' '));
        }).catch(function (e) { SL.toast(e.message); });
      };
      pan2.appendChild(bSave);
      box.appendChild(pan2);
    } else if (activeTab === 'dev') {
      var pan3 = SL.el('div', { 'class': 'panel' });
      pan3.appendChild(SL.el('h3', { text: 'Este dispositivo' }));
      var inDevName = SL.el('input', { type: 'text', value: (SL.deviceInfo && SL.deviceInfo.customName) || '', placeholder: (SL.deviceInfo && SL.deviceInfo.name) || 'Ej. Sala, Proyector...' });
      var rdn = SL.el('div', { 'class': 'modal-row' });
      rdn.appendChild(SL.el('label', { text: 'Nombre visible para otros dispositivos' }));
      rdn.appendChild(inDevName);
      var bRen = SL.el('button', { 'class': 'btn-red btn-small', text: 'Guardar nombre' });
      bRen.onclick = function () {
        SL.api('PUT', '/api/devices/' + SL.deviceId, { name: inDevName.value }).then(function () { SL.toast('Nombre actualizado'); });
      };
      rdn.appendChild(bRen);
      pan3.appendChild(rdn);

      var rMode = SL.el('div', { 'class': 'modal-row' });
      rMode.appendChild(SL.el('label', { text: 'Modo de interfaz en este navegador' }));
      var selMode = SL.el('select', {});
      [['', 'Automático'], ['tv', 'TV (control remoto, texto grande)'], ['mobile', 'Celular (táctil)'], ['pc', 'PC']].forEach(function (o) {
        var op = SL.el('option', { value: o[0], text: o[1] });
        if (SL.store.get('uiMode') === o[0]) op.selected = true;
        selMode.appendChild(op);
      });
      selMode.onchange = function () {
        if (selMode.value) SL.store.set('uiMode', selMode.value); else SL.store.del('uiMode');
        SL.applyModeClass();
        SL.toast('Modo actualizado: ' + SL.kind.toUpperCase());
      };
      rMode.appendChild(selMode);
      pan3.appendChild(rMode);

      var links = SL.el('div', { style: 'margin-top:12px' });
      var bScr = SL.el('button', { 'class': 'btn-ghost', text: 'Usar este dispositivo como pantalla' });
      bScr.onclick = function () { location.href = '/pantalla'; };
      var bDiag = SL.el('button', { 'class': 'btn-ghost', style: 'margin-left:8px', text: 'Diagnóstico' });
      bDiag.onclick = function () { location.href = '/diagnostico'; };
      var bCon = SL.el('button', { 'class': 'btn-ghost', style: 'margin-left:8px', text: 'QR y URLs' });
      bCon.onclick = function () { location.href = '/conectar'; };
      links.appendChild(bScr); links.appendChild(bDiag); links.appendChild(bCon);
      pan3.appendChild(links);
      box.appendChild(pan3);
    } else if (activeTab === 'srv') {
      box.appendChild(SL.el('div', { 'class': 'muted', text: 'Cargando estado del servidor...' }));
      Promise.all([SL.api('GET', '/api/status'), SL.api('GET', '/api/logs?n=120')]).then(function (rs) {
        clearEl(box);
        var st = rs[0], logs = rs[1].lines || [];
        var pan4 = SL.el('div', { 'class': 'panel' });
        pan4.appendChild(SL.el('h3', { text: 'Estado de FFmpeg y sesiones' }));
        function kv(k, v) {
          var r = SL.el('div', { 'class': 'kv' });
          r.appendChild(SL.el('div', { 'class': 'k', text: k }));
          r.appendChild(SL.el('div', { 'class': 'v', text: v }));
          pan4.appendChild(r);
        }
        kv('FFmpeg', st.ffmpeg.ready ? (st.ffmpeg.version + ' [' + st.ffmpeg.source + ']') : ('NO DISPONIBLE: ' + st.ffmpeg.problem));
        var hw = Object.keys(st.ffmpeg.hwWorking || {}).filter(function (k) { return st.ffmpeg.hwWorking[k]; });
        kv('Hardware funcionando', hw.length ? hw.join(', ') : 'Ninguno (se usará libx264)');
        kv('Transcodificaciones activas', st.runningTranscodes + ' / ' + st.maxSessions);
        kv('Dispositivos conectados', String((st.devices || []).filter(function (d) { return d.online; }).length));
        kv('Biblioteca', st.library.series + ' títulos, ' + st.library.episodes + ' capítulos');
        var cb = SL.el('div', { style: 'margin-top:12px' });
        var bClr = SL.el('button', { 'class': 'btn-ghost btn-small', text: 'Limpiar caché (imágenes, subs, HLS)' });
        bClr.onclick = function () { SL.api('POST', '/api/cache/clear', { what: 'all' }).then(function () { SL.toast('Caché limpiada'); }); };
        cb.appendChild(bClr);
        pan4.appendChild(cb);
        box.appendChild(pan4);

        var pan5 = SL.el('div', { 'class': 'panel' });
        pan5.appendChild(SL.el('h3', { text: 'Dispositivos registrados' }));
        (st.devices || []).forEach(function (d) {
          var r = SL.el('div', { 'class': 'kv' });
          r.appendChild(SL.el('div', { 'class': 'k', text: (d.online ? '🟢 ' : '⚪ ') + d.name }));
          r.appendChild(SL.el('div', { 'class': 'v', text: d.kind + (d.screen ? ' · Pantalla' : '') + (d.playing ? (' · Viendo ' + d.playing.title) : '') }));
          pan5.appendChild(r);
        });
        box.appendChild(pan5);

        var pan6 = SL.el('div', { 'class': 'panel' });
        pan6.appendChild(SL.el('h3', { text: 'Registros recientes' }));
        pan6.appendChild(SL.el('div', { 'class': 'logbox', text: logs.join('\n') }));
        box.appendChild(pan6);
      }).catch(function (e) { clearEl(box); box.appendChild(SL.el('div', { 'class': 'err', text: e.message })); });
    }
  }

  function openFolderPicker(onPick) {
    var body = SL.el('div', {});
    var cur = '';
    var pathEl = SL.el('div', { 'class': 'muted', style: 'word-break:break-all;margin-bottom:6px' });
    var list = SL.el('div', { 'class': 'dir-list' });
    var selKind = SL.el('select', { style: 'margin-top:10px;width:100%;padding:8px;background:#2c2c2c;border:1px solid #444' });
    [['auto', 'Automático (series y películas)'], ['series', 'Solo series'], ['movies', 'Solo películas']].forEach(function (o) {
      selKind.appendChild(SL.el('option', { value: o[0], text: o[1] }));
    });
    function load(p) {
      SL.api('GET', '/api/fs?path=' + encodeURIComponent(p || '')).then(function (r) {
        cur = r.path || '';
        pathEl.textContent = cur || 'Unidades disponibles';
        clearEl(list);
        if (r.parent !== null && cur) {
          var up = SL.el('button', { 'class': 'dir-item', text: '⬆ Subir' });
          up.onclick = function () { load(r.parent); };
          list.appendChild(up);
        }
        r.dirs.forEach(function (d) {
          var b = SL.el('button', { 'class': 'dir-item', text: '📁 ' + d.name });
          b.onclick = function () { load(d.path); };
          list.appendChild(b);
        });
      }).catch(function (e) { clearEl(list); list.appendChild(SL.el('div', { 'class': 'err', text: e.message })); });
    }
    var ma = SL.el('div', { 'class': 'modal-actions' });
    var bCan = SL.el('button', { 'class': 'btn-ghost', text: 'Cancelar' });
    bCan.onclick = closeModal;
    var bUse = SL.el('button', { 'class': 'btn-red', text: 'Usar esta carpeta' });
    bUse.onclick = function () {
      if (!cur) { SL.toast('Entra a una carpeta primero.'); return; }
      closeModal();
      onPick(cur, selKind.value);
    };
    ma.appendChild(bCan); ma.appendChild(bUse);
    body.appendChild(pathEl); body.appendChild(list); body.appendChild(selKind); body.appendChild(ma);
    showModal('Elegir carpeta', body);
    load('');
  }

  SL.app.onBack = function () {
    if (document.getElementById('sl-modal')) { closeModal(); return; }
    if (view.name === 'series' || view.name === 'search' || view.name === 'settings' || view.name === 'remote') goHome();
  };

  // ---------- Arranque ----------
  function init() {
    if (SL.incompatible) return;
    SL.applyModeClass();
    nav = document.getElementById('nav');
    main = document.getElementById('main');
    SL.started = true;

    window.addEventListener('scroll', function () {
      if (window.scrollY > 20) nav.classList.add('solid'); else nav.classList.remove('solid');
    });

    SL.rt.on('state', function (m) {
      if (remoteTarget && m.deviceId === remoteTarget.id) {
        remoteState = m.s;
        if (view.name === 'remote') drawRemote();
      }
    });
    SL.rt.on('error', function (m) { if (m && m.msg) SL.toast(m.msg, 5000); });
    SL.rt.on('cmd', function (m) {
      var cmd = m && m.cmd;
      if (!cmd) return;
      if (cmd.action === 'load') {
        SL.player.open(cmd.episodeId, { profileId: cmd.profileId || (currentProfile && currentProfile.id) || '', startAt: cmd.pos || 0 });
      } else {
        SL.player.command(cmd);
      }
    });
    SL.rt.start({ screen: false });

    Promise.all([SL.api('GET', '/api/boot'), SL.api('GET', '/api/profiles')]).then(function (rs) {
      SL.boot = rs[0];
      profiles = rs[1].profiles || [];
      var saved = SL.store.get('profileId');
      var found = profiles.find(function (p) { return p.id === saved; });
      if (found && !found.hasPin) {
        currentProfile = found;
        goHome();
      } else {
        showProfiles(false);
      }
    }).catch(function (e) {
      SL.showFatal('No se pudo conectar con el servidor', e.message);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
