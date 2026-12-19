'use strict';
/* realtime.js - Cliente WebSocket con reconexion automatica, heartbeat cada 10 s y respaldo long-polling HTTP. */
(function () {
  var SL = window.SL = window.SL || {};
  var ws = null;
  var pollAbort = false;
  var usingPoll = false;
  var backoff = 1000;
  var hbTimer = null;
  var reconnTimer = null;
  var isScreen = false;
  var handlers = {};
  var connected = false;
  var devices = [];

  SL.rt = {
    on: function (t, fn) { (handlers[t] = handlers[t] || []).push(fn); },
    isConnected: function () { return connected; },
    getDevices: function () { return devices; },
    setScreen: function (on) { isScreen = !!on; this.send({ t: 'screen', on: isScreen }); },
    send: function (msg) {
      if (ws && ws.readyState === 1) {
        try { ws.send(JSON.stringify(msg)); return true; } catch (e) { /* respaldo */ }
      }
      if (usingPoll) {
        var x = new XMLHttpRequest();
        x.open('POST', '/api/rt/send', true);
        x.setRequestHeader('Content-Type', 'application/json');
        x.send(JSON.stringify({ d: SL.deviceId, msg: msg }));
        return true;
      }
      return false;
    },
    cmd: function (toId, cmd) { return this.send({ t: 'cmd', to: toId, cmd: cmd }); },
    subscribe: function (toId) { return this.send({ t: 'sub', to: toId }); },
    unsubscribe: function (toId) { return this.send({ t: 'unsub', to: toId }); },
    reportState: function (state) { return this.send({ t: 'state', s: state }); },
    start: function (opts) {
      opts = opts || {};
      isScreen = !!opts.screen;
      connect();
    }
  };

  function emit(t, data) {
    (handlers[t] || []).forEach(function (fn) { try { fn(data); } catch (e) { /* ignorar */ } });
  }

  function handleMsg(m) {
    if (!m || !m.t) return;
    if (m.t === 'rehello') { sendHello(); return; }
    if (m.t === 'welcome') {
      devices = m.devices || [];
      SL.deviceInfo = m.device;
      emit('welcome', m);
      emit('devices', devices);
      return;
    }
    if (m.t === 'devices') {
      devices = m.devices || [];
      emit('devices', devices);
      return;
    }
    emit(m.t, m);
  }

  function sendHello() {
    SL.rt.send({ t: 'hello', ua: navigator.userAgent, kind: SL.kind, screen: isScreen });
  }

  function startHb() {
    clearInterval(hbTimer);
    hbTimer = setInterval(function () { SL.rt.send({ t: 'hb' }); }, 10000);
  }

  function scheduleReconnect() {
    clearTimeout(reconnTimer);
    var wait = Math.min(15000, backoff);
    backoff = Math.min(15000, Math.round(backoff * 1.6));
    reconnTimer = setTimeout(connect, wait);
  }

  function startPolling() {
    if (usingPoll) return;
    usingPoll = true;
    connected = true;
    sendHello();
    startHb();
    emit('status', { connected: true, transport: 'poll' });
    (function loop() {
      if (pollAbort) return;
      var x = new XMLHttpRequest();
      x.open('GET', '/api/rt/poll?d=' + encodeURIComponent(SL.deviceId) + '&_=' + Date.now(), true);
      x.timeout = 35000;
      x.onreadystatechange = function () {
        if (x.readyState !== 4) return;
        if (x.status === 200) {
          backoff = 1000;
          try {
            var j = JSON.parse(x.responseText);
            (j.msgs || []).forEach(handleMsg);
          } catch (e) { /* */ }
          setTimeout(loop, 80);
        } else {
          setTimeout(loop, Math.min(8000, backoff));
          backoff = Math.min(8000, backoff * 1.5);
        }
      };
      x.ontimeout = function () { setTimeout(loop, 200); };
      x.onerror = function () { setTimeout(loop, 3000); };
      x.send();
    })();
  }

  function connect() {
    if (!window.WebSocket) { startPolling(); return; }
    var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    var url = proto + location.host + '/ws?d=' + encodeURIComponent(SL.deviceId);
    var opened = false;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      startPolling();
      return;
    }
    var failTimer = setTimeout(function () {
      if (!opened) {
        try { ws.close(); } catch (e) { /* */ }
        startPolling();
      }
    }, 6000);

    ws.onopen = function () {
      opened = true;
      clearTimeout(failTimer);
      usingPoll = false;
      connected = true;
      backoff = 1000;
      sendHello();
      startHb();
      emit('status', { connected: true, transport: 'ws' });
    };
    ws.onmessage = function (ev) {
      try { handleMsg(JSON.parse(ev.data)); } catch (e) { /* */ }
    };
    ws.onclose = function () {
      clearTimeout(failTimer);
      clearInterval(hbTimer);
      connected = false;
      emit('status', { connected: false, transport: 'ws' });
      if (!opened) startPolling();
      else scheduleReconnect();
    };
    ws.onerror = function () { /* se maneja en onclose */ };
  }
})();
