// net.js — WebSocket connection with auto-reconnect and clock sync.
// Clock sync: every 2 s we ask the server for its time. If the round trip
// took RTT ms, the server's clock read s at roughly the midpoint, so
//   offset ≈ s - (sent + received) / 2
// We keep the estimate from the fastest recent round trip (least uncertainty).
(function () {
  'use strict';
  window.Net = function connect(hello, onMessage, onState) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const api = { offset: 0, rtt: null, connected: false, send() {} };
    let samples = [];
    let ws;

    function open() {
      ws = new WebSocket(`${proto}//${location.host}/ws`);
      ws.onopen = () => {
        api.connected = true; onState && onState(true);
        ws.send(JSON.stringify(hello));
        ping();
      };
      ws.onclose = () => {
        api.connected = false; onState && onState(false);
        setTimeout(open, 1000);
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
        onMessage && onMessage(m);
      };
    }
    function ping() {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping', c: Date.now() }));
    }
    setInterval(ping, 2000);
    api.send = (m) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };
    api.serverNow = () => Date.now() + api.offset;
    open();
    return api;
  };
})();
