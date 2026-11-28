// tools/sim-phone.js — a fake phone, so you can test the big screen without fingers.
//   node tools/sim-phone.js A 72            player A at 72 bpm
//   node tools/sim-phone.js B 80 ws://localhost:3000/ws
const WebSocket = require('ws');
const player = process.argv[2] === 'B' ? 'B' : 'A';
const bpm = Number(process.argv[3] || 72);
const url = process.argv[4] || 'ws://localhost:3000/ws';

const ws = new WebSocket(url);
ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'hello', role: 'phone', player }));
  console.log(`fake phone ${player} at ${bpm} bpm -> ${url}`);
  let next = Date.now();
  setInterval(() => {
    ws.send(JSON.stringify({ type: 'status', finger: true, bpm, quality: 0.9, torch: 'sim' }));
  }, 500);
  (function beat() {
    ws.send(JSON.stringify({ type: 'beat', t: next, bpm, quality: 0.9 }));
    next += 60000 / bpm + (Math.random() - 0.5) * 30;
    setTimeout(beat, Math.max(0, next - Date.now()));
  })();
});
ws.on('error', (e) => { console.error('could not connect:', e.message); process.exit(1); });
