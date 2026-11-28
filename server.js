// server.js — serves the pages and relays heartbeats from phones to the big screen.
//   node server.js            (port 3000, or PORT=...; RECORD=0 turns recording off)
//
// Messages (JSON over WebSocket at /ws):
//   any    -> {type:'ping', c}                  server -> {type:'pong', c, s}   (clock sync)
//   phone  -> {type:'hello', role:'phone', player:'A'|'B'}
//   display-> {type:'hello', role:'display'}
//   phone  -> {type:'beat', t, bpm, quality}    t is in SERVER time (ms)
//   phone  -> {type:'status', finger, bpm, quality, torch}
//   phone  -> {type:'samples', data:[[t, r, g, b], ...]}   raw brightness (t in server time), recorded only
//   display-> {type:'guide', on, rate}          breathing guide (rate = breaths/min)
//   display-> {type:'mark', label}              marks a moment in the recording
//   server -> display: the same beat/status messages with `player` added,
//             plus {type:'presence', A:bool, B:bool}
//   server -> everyone: {type:'guide', on, rate, t0}   t0 = server time the guide started
//   server -> phone:  {type:'replaced'}         another phone took this slot; stop reconnecting
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

// ---- recording: every session goes to recordings/<time>.jsonl, so the
// maths can be re-run and tuned later on real data (tools/analyse.js)
const RECORD = process.env.RECORD !== '0';
let recStream = null;
function record(entry) {
  if (!RECORD) return;
  if (!recStream) {
    const dir = path.join(__dirname, 'recordings');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, new Date().toISOString().replace(/[:.]/g, '-') + '.jsonl');
    recStream = fs.createWriteStream(file, { flags: 'a' });
    console.log(`recording to ${path.relative(process.cwd(), file)}`);
  }
  recStream.write(JSON.stringify({ ts: Date.now(), ...entry }) + '\n');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');

  // QR code that opens the phone page for a player, on whatever address
  // the display was opened from (e.g. the https tunnel address)
  if (url.pathname === '/qr.svg') {
    const proto = req.headers['x-forwarded-proto'] || 'http';
    const player = url.searchParams.get('p') === 'B' ? 'B' : 'A';
    const target = `${proto}://${req.headers.host}/phone.html?p=${player}`;
    const svg = await QRCode.toString(target, { type: 'svg', margin: 1 });
    res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
    return res.end(svg);
  }

  let file = url.pathname === '/' ? '/display.html' : url.pathname;
  file = path.normalize(path.join(PUBLIC, file));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: '/ws' });
const displays = new Set();
const phones = { A: null, B: null };
let guide = { type: 'guide', on: false, rate: 6, t0: Date.now() };

function send(ws, msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function toDisplays(msg) {
  const s = JSON.stringify(msg);
  for (const d of displays) if (d.readyState === 1) d.send(s);
}
function toEveryone(msg) {
  toDisplays(msg);
  for (const p of ['A', 'B']) send(phones[p], msg);
}
function presence() {
  const msg = { type: 'presence', A: !!phones.A, B: !!phones.B };
  toDisplays(msg);
  record(msg);
}

wss.on('connection', (ws) => {
  ws.on('message', (buf) => {
    let m;
    try { m = JSON.parse(buf); } catch { return; }

    if (m.type === 'ping') return send(ws, { type: 'pong', c: m.c, s: Date.now() });

    if (m.type === 'hello') {
      if (m.role === 'display') {
        displays.add(ws); ws.role = 'display';
        send(ws, guide);
        presence();
      }
      if (m.role === 'phone') {
        const p = m.player === 'B' ? 'B' : 'A';
        if (ws.player && ws.player !== p && phones[ws.player] === ws) phones[ws.player] = null; // switched slot
        const old = phones[p];
        if (old && old !== ws) {
          // newest phone takes the slot. Tell the old one, so it doesn't
          // reconnect and kick the new one straight back out.
          send(old, { type: 'replaced' });
          old.role = 'replaced';
          old.close();
        }
        phones[p] = ws; ws.role = 'phone'; ws.player = p;
        console.log(`phone ${p} connected`);
        send(ws, guide);
        presence();
      }
      return;
    }

    if (ws.role === 'phone') {
      if (m.type === 'beat' || m.type === 'status') {
        const msg = { ...m, player: ws.player };
        toDisplays(msg);
        record(msg);
      } else if (m.type === 'samples' && Array.isArray(m.data)) {
        record({ type: 'samples', player: ws.player, data: m.data });
      }
      return;
    }

    if (ws.role === 'display') {
      if (m.type === 'guide') {
        const rate = Math.max(3, Math.min(20, Number(m.rate) || 6));
        // restart the cycle on every change, so "breathe in" always comes first
        guide = { type: 'guide', on: !!m.on, rate, t0: Date.now() };
        toEveryone(guide);
        record(guide);
      } else if (m.type === 'mark') {
        const label = String(m.label || 'mark').slice(0, 80);
        console.log(`mark: ${label}`);
        record({ type: 'mark', label });
      }
    }
  });

  ws.on('close', () => {
    displays.delete(ws);
    if (ws.role === 'phone' && phones[ws.player] === ws) {
      phones[ws.player] = null;
      console.log(`phone ${ws.player} left`);
      presence();
    }
  });
});

server.listen(PORT, () => {
  console.log(`Heart Sync running on http://localhost:${PORT}`);
  console.log(`Big screen: /display.html   Phones: /phone.html?p=A and ?p=B`);
  console.log(`Phones need HTTPS for the camera: run  cloudflared tunnel --url http://localhost:${PORT}`);
  if (!RECORD) console.log('recording is off (RECORD=0)');
});
