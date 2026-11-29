// net.js — WebSocket connection with auto-reconnect and clock sync.
// Clock sync: every 2 s we ask the server for its time. If the round trip
// took RTT ms, the server's clock read s at roughly the midpoint, so
//   offset ≈ s - (sent + received) / 2
// We keep the estimate from the fastest recent round trip (least uncertainty).
//
// `hello` may be an object or a function returning one; it is sent on every
// (re)connect, so a function lets the page change it (e.g. switching player).
//
// Recording (see RECORDINGS.md): api.rec(msg) sends a message that must end
// up in the recording. Each gets {sid, seq}: sid = this page load, seq counts
// up. It stays in an outbox until the server says it is safely stored
// ({type:'ack', sid, upto}), and is sent again after every reconnect
// (marked resend: true, so it isn't passed on live a second time). The outbox
// is also copied to localStorage every few seconds, so a reload or a crash
// doesn't lose it: the next page load sends what was left.
(function () {
  'use strict';
  const OUTBOX_KEY = 'hs-outbox:'; // + sid: one key per page load (two tabs don't clash)
  const MAX_OUTBOX = 6000;          // messages (~50 min of half-second batches)
  const MAX_SAVE_CHARS = 3000000;   // localStorage copy (bytes ~ chars)
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  window.Net = function connect(hello, onMessage, onState) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const api = { offset: 0, rtt: null, connected: false, replaced: false, send() {}, sid: newId(), unconfirmed: 0, confirmed: 0 };
    let samples = [];
    let ws;
    let seq = 0;
    let outbox = [];
    // what earlier page loads left unconfirmed (each keeps its own sid/seq).
    // Duplicates are harmless: the server and tools/fetch-recordings.js drop
    // repeats by (sid, seq).
    const adopted = new Set();
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(OUTBOX_KEY)) continue;
        const left = JSON.parse(localStorage.getItem(k) || '[]');
        adopted.add(k.slice(OUTBOX_KEY.length));
        if (Array.isArray(left)) for (const m of left) if (m && m.sid && m.seq) outbox.push(m);
      }
      outbox.sort((a, b) => (a.sid === b.sid ? a.seq - b.seq : a.sid < b.sid ? -1 : 1));
    } catch (e) {}
    let saveDirty = true;
    function saveOutbox() {
      if (!saveDirty) return;
      saveDirty = false;
      try {
        const bySid = new Map([[api.sid, []], ...[...adopted].map((k) => [k, []])]);
        for (const m of outbox) { if (!bySid.has(m.sid)) bySid.set(m.sid, []); bySid.get(m.sid).push(m); }
        for (const [sid, items] of bySid) {
          let keep = items, text = JSON.stringify(keep);
          // too big for localStorage: keep the newest part (the rest is still in memory)
          while (text.length > MAX_SAVE_CHARS && keep.length > 1) { keep = keep.slice(Math.ceil(keep.length / 4)); text = JSON.stringify(keep); }
          if (keep.length) localStorage.setItem(OUTBOX_KEY + sid, text);
          else { localStorage.removeItem(OUTBOX_KEY + sid); adopted.delete(sid); }
        }
      } catch (e) {}
    }
    setInterval(saveOutbox, 3000);
    addEventListener('pagehide', () => { saveDirty = true; saveOutbox(); });
    function flushOutbox() {
      if (!ws || ws.readyState !== 1) return;
      for (const m of outbox) ws.send(JSON.stringify({ ...m, resend: true }));
    }

    function open() {
      ws = new WebSocket(`${proto}//${location.host}/ws`);
      ws.onopen = () => {
        api.connected = true;
        ws.send(JSON.stringify(typeof hello === 'function' ? hello() : hello));
        flushOutbox(); // whatever the server hasn't confirmed yet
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
        if (m.type === 'ack') {
          const before = outbox.length;
          outbox = outbox.filter((x) => !(x.sid === m.sid && x.seq <= m.upto));
          api.confirmed += before - outbox.length; api.unconfirmed = outbox.length;
          if (before !== outbox.length) saveDirty = true;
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
    // send AND keep until the server confirms it is stored (see the top)
    api.rec = (m) => {
      const msg = { ...m, sid: api.sid, seq: ++seq };
      outbox.push(msg);
      if (outbox.length > MAX_OUTBOX) outbox.splice(0, outbox.length - MAX_OUTBOX);
      api.unconfirmed = outbox.length; saveDirty = true;
      if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
      return msg;
    };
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
