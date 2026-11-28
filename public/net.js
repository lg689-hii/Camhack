// net.js — WebSocket connection with auto-reconnect and clock sync.
// Clock sync: every 2 s we ask the server for its time. If the round trip
// took RTT ms, the server's clock read s at roughly the midpoint, so
//   offset ≈ s - (sent + received) / 2
// We keep the estimate from the fastest recent round trip (least uncertainty).
//
// `hello` may be an object or a function returning one; it is sent on every
// (re)connect, so a function lets the page change it (e.g. switching player).
(function () {
  'use strict';
  window.Net = function connect(hello, onMessage, onState) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const api = { offset: 0, rtt: null, connected: false, replaced: false, send() {} };
    let samples = [];
    let ws;

    function open() {
      ws = new WebSocket(`${proto}//${location.host}/ws`);
      ws.onopen = () => {
        api.connected = true;
        ws.send(JSON.stringify(typeof hello === 'function' ? hello() : hello));
        ping();
        onState && onState(true);
      };
      ws.onclose = () => {
        api.connected = false; onState && onState(false);
        if (!api.replaced) setTimeout(open, 1000);
      };
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.type === 'pong') {
          const now = Date.now();
          const rtt = now - m.c;
          samples.push({ rtt, offset: m.s - (m.c + now) / 2 });
          if (samples.length > 10) samples.shift();
          const best = samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
          api.offset = best.offset; api.rtt = best.rtt;
          return;
        }
        if (m.type === 'replaced') api.replaced = true; // someone else took our slot: don't fight back
        onMessage && onMessage(m);
      };
    }
    function ping() {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping', c: Date.now() }));
    }
    setInterval(ping, 2000);
    api.send = (m) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };
    api.serverNow = () => Date.now() + api.offset;
    // after being replaced, the user can take the slot back explicitly
    api.reconnect = () => { api.replaced = false; if (!ws || ws.readyState === 3) open(); };
    open();
    return api;
  };

  // Breathing guide shared by display and phones. Everyone computes the
  // phase from the server clock, so all screens say "in" at the same moment.
  // Returns {inhale, progress 0..1 within the current half, size 0..1}.
  window.breathPhase = function (guide, serverNow) {
    const period = 60000 / guide.rate;
    const x = (((serverNow - guide.t0) % period) + period) % period / period; // 0..1
    const inhale = x < 0.5;
    const progress = inhale ? x * 2 : (x - 0.5) * 2;
    // ease in and out, so the circle slows down at full and empty
    const size = 0.5 - 0.5 * Math.cos(2 * Math.PI * x);
    return { inhale, progress, size };
  };
})();
