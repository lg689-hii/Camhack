// tools/sim-phone.js — a fake phone, so you can test the big screen without fingers.
//   node tools/sim-phone.js A 72            player A at 72 bpm
//   node tools/sim-phone.js B 80 ws://localhost:3000/ws
//
// Like a real heart, the rate wobbles about ±4 bpm with the fake person's own
// breathing (every ~4-5.5 s). When the display's breathing guide is on (press G),
// the fake person gradually follows it, so two fake phones end up in sync.
const WebSocket = require('ws');
const player = process.argv[2] === 'B' ? 'B' : 'A';
const base = Number(process.argv[3] || 72);
const url = process.argv[4] || 'ws://localhost:3000/ws';

const ws = new WebSocket(url);
let guide = { on: false, rate: 6, t0: 0 };
let lastCoach = '';
ws.on('message', (d) => {
  const m = JSON.parse(d);
  if (m.type === 'guide') { guide = m; console.log(`guide ${m.on ? 'on, ' + m.rate + '/min' : 'off'}`); }
  if (m.type === 'coach' && m[player]) {
    const line = `bond ${m.bond}% · ${m[player].text} · breaths ${m[player].breaths.map((g) => (g ? '●' : '○')).join('')}`;
    if (line !== lastCoach) { lastCoach = line; console.log(line); }
  }
  if (m.type === 'replaced') { console.log('another phone took this slot'); process.exit(0); }
});
ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'hello', role: 'phone', player, match: process.env.MATCH || '' })); // MATCH=K7M2: the big screen's code (shown under its QR codes)
  console.log(`fake phone ${player} at ${base} bpm -> ${url}`);
  const breathS = 4 + Math.random() * 1.5;
  let psi = Math.random() * 2 * Math.PI; // breathing phase
  let hr = base;
  let last = Date.now();
  // (server and this script share a machine, so Date.now() is server time)
  setInterval(() => {
    ws.send(JSON.stringify({ type: 'status', finger: true, bpm: hr, quality: 0.9, torch: 'sim' }));
  }, 500);
  let next = Date.now();
  (function beat() {
    const now = Date.now();
    const dt = now - last; last = now;
    let omega = 2 * Math.PI / (breathS * 1000);
    if (guide.on) {
      const period = 60000 / guide.rate;
      omega = 2 * Math.PI / period + 0.0004 * Math.sin(2 * Math.PI * (now - guide.t0) / period - psi);
    }
    psi += omega * dt;
    hr = base - 4 * Math.cos(psi);
    ws.send(JSON.stringify({ type: 'beat', t: next, bpm: hr, quality: 0.9 }));
    next += 60000 / hr + (Math.random() - 0.5) * 30;
    setTimeout(beat, Math.max(0, next - Date.now()));
  })();
});
ws.on('error', (e) => { console.error('could not connect:', e.message); process.exit(1); });
