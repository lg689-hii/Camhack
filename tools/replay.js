// tools/replay.js — play a recorded session back into a running server, as if
// the two phones were there. Useful for demos and for tuning the display.
//
//   node tools/replay.js recordings/<file>.jsonl
//   node tools/replay.js recordings/<file>.jsonl --round=2 --loop
//   node tools/replay.js recordings/<file>.jsonl --url=ws://localhost:3000/ws
//
// Run it with RECORD=0 on the server if you don't want the replay recorded again.
const fs = require('fs');
const WebSocket = require('ws');

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (!file) { console.error('usage: node tools/replay.js <recording.jsonl> [--round=N] [--loop] [--url=...]'); process.exit(1); }
const flags = {};
for (const a of args) if (a.startsWith('--')) { const [k, v] = a.slice(2).split('='); flags[k] = v === undefined ? true : v; }
const url = flags.url || 'ws://localhost:3000/ws';

// split into rounds at marks, keep only what the display needs
const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
let roundNo = 0;
const entries = [];
for (const e of lines) {
  if (e.type === 'mark') { roundNo++; continue; }
  if (flags.round !== undefined && Number(flags.round) !== roundNo) continue;
  if ((e.type === 'beat' || e.type === 'status') && (e.player === 'A' || e.player === 'B')) entries.push(e);
}
if (!entries.length) { console.error('nothing to replay (no beats in that part of the recording)'); process.exit(1); }
console.log(`${entries.length} messages over ${((entries[entries.length - 1].ts - entries[0].ts) / 1000).toFixed(0)} s → ${url}`);

function connect(player) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.on('open', () => { ws.send(JSON.stringify({ type: 'hello', role: 'phone', player, match: process.env.MATCH || '' })); // MATCH=K7M2: the big screen's code (shown under its QR codes) resolve(ws); });
    ws.on('error', reject);
    ws.on('message', (d) => { if (JSON.parse(d).type === 'replaced') { console.error(`a real phone took slot ${player}`); process.exit(1); } });
  });
}

(async () => {
  let socks;
  try { socks = { A: await connect('A'), B: await connect('B') }; }
  catch (e) { console.error('could not connect:', e.message); process.exit(1); }

  const play = () => {
    // shift every recorded time so the session starts now. Beat times are in
    // server time and this is the same kind of clock, so they stay comparable.
    const shift = Date.now() + 500 - entries[0].ts;
    let i = 0;
    (function next() {
      if (i >= entries.length) {
        if (flags.loop) { console.log('loop'); return setTimeout(play, 3000); }
        console.log('done'); return setTimeout(() => process.exit(0), 500);
      }
      const e = entries[i];
      const wait = e.ts + shift - Date.now();
      if (wait > 0) return setTimeout(next, wait);
      const { ts, player, ...msg } = e;
      if (msg.type === 'beat') msg.t += shift;
      socks[player].send(JSON.stringify(msg));
      i++;
      next();
    })();
  };
  play();
})();
