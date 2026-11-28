// server.js — serves the pages and relays heartbeats from phones to the big screen.
//   node server.js            (port 3000, or PORT=...)
//
// Messages (JSON over WebSocket at /ws):
//   any    -> {type:'ping', c}                  server -> {type:'pong', c, s}   (clock sync)
//   phone  -> {type:'hello', role:'phone', player:'A'|'B'}
//   display-> {type:'hello', role:'display'}
//   phone  -> {type:'beat', t, bpm, quality}    t is in SERVER time (ms)
//   phone  -> {type:'status', finger, bpm, quality, torch}
//   server -> display: the same beat/status messages with `player` added,
//             plus {type:'presence', A:bool, B:bool}
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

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

function toDisplays(msg) {
  const s = JSON.stringify(msg);
  for (const d of displays) if (d.readyState === 1) d.send(s);
}
function presence() {
  toDisplays({ type: 'presence', A: !!phones.A, B: !!phones.B });
}

wss.on('connection', (ws) => {
  ws.on('message', (buf) => {
    let m;
    try { m = JSON.parse(buf); } catch { return; }

    if (m.type === 'ping') return ws.send(JSON.stringify({ type: 'pong', c: m.c, s: Date.now() }));

    if (m.type === 'hello') {
      if (m.role === 'display') { displays.add(ws); ws.role = 'display'; presence(); }
      if (m.role === 'phone') {
        const p = m.player === 'B' ? 'B' : 'A';
        if (ws.player && ws.player !== p && phones[ws.player] === ws) phones[ws.player] = null; // switched slot
        if (phones[p] && phones[p] !== ws) phones[p].close(); // newest phone takes the slot
        phones[p] = ws; ws.role = 'phone'; ws.player = p;
        console.log(`phone ${p} connected`);
        presence();
      }
      return;
    }

    if (ws.role === 'phone' && (m.type === 'beat' || m.type === 'status')) {
      toDisplays({ ...m, player: ws.player });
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
});
