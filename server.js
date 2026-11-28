// server.js — serves the pages and relays heartbeats from phones to the big screen.
//   node server.js            (port 3000, or PORT=...; RECORD=0 turns recording off)
//   npm run go                same, plus a public https tunnel (see start.js)
//   The Cloudflare version of this file is worker/index.js: keep the two in step.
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
//   display-> {type:'coach', bond, stage, flooded, A:{text, breaths}, B:{...}}   relayed to the phones (not recorded)
//   server -> display: the same beat/status messages with `player` added,
//             plus {type:'presence', A:bool, B:bool}
//   server -> everyone: {type:'guide', on, rate, t0}   t0 = server time the guide started
//   server -> phone:  {type:'replaced'}         another phone took this slot; stop reconnecting
//   server -> phone:  {type:'partnerBeat', t}   the OTHER phone's heartbeat (felt as a vibration in the app)
//
// Online rooms (no big screen): two phones join the same code and the phones
// do everything themselves (see public/duo.js).
//   phone  -> {type:'hello', role:'phone', player, room:'K7M2', key, join?}
//             key = a random id per device (a reload keeps its slot, a stranger can't take it)
//             join = true the first time B connects: refused if nobody is waiting
//   server -> phone: {type:'joined', room, player} | {type:'noroom'} | {type:'taken'} | {type:'full'}
//   server -> phones in the room: {type:'presence', A, B, room}
//   beat / status from one phone are passed to the other phone (with `player`);
//   {type:'sync', ...} and {type:'ctl', ...} are passed on as they are (A's phone
//   runs the session and sends 'sync'; B's phone sends 'ctl' requests). Not recorded.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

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

  let file = url.pathname === '/' ? '/display.html' : url.pathname;
  if (!path.extname(file)) file += '.html'; // /phone -> phone.html (same as on Cloudflare)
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
const phones = { A: null, B: null };           // the big-screen room
const rooms = new Map();                       // online rooms: code -> { A, B }
const cleanRoom = (r) => (typeof r === 'string' && /^[A-Z0-9]{4,8}$/.test(r) ? r : '');
const slotsOf = (room) => {
  if (!room) return phones;
  if (!rooms.has(room)) rooms.set(room, { A: null, B: null });
  return rooms.get(room);
};
const alive = (w) => w && w.readyState === 1;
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
function presence(room = '') {
  if (room) {
    const s = slotsOf(room);
    const msg = { type: 'presence', A: !!s.A, B: !!s.B, room };
    for (const p of ['A', 'B']) send(s[p], msg);
    return;
  }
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
        const room = cleanRoom(m.room);
        const key = String(m.key || '').slice(0, 40);
        const slots = slotsOf(room);
        if (room) {
          // nobody is waiting with this code
          if (m.join && !alive(slots.A) && !alive(slots.B)) { if (!slots.A && !slots.B) rooms.delete(room); return send(ws, { type: 'noroom', room }); }
          // the slot belongs to another device that is still connected
          const holder = slots[p];
          if (alive(holder) && holder !== ws && holder.key && holder.key !== key) return send(ws, { type: p === 'A' ? 'taken' : 'full', room });
        }
        if (ws.player && (ws.player !== p || ws.room !== room)) { // switched slot or room
          const was = slotsOf(ws.room || '');
          if (was[ws.player] === ws) { was[ws.player] = null; presence(ws.room || ''); }
        }
        const old = slots[p];
        if (old && old !== ws) {
          // newest phone takes the slot. Tell the old one, so it doesn't
          // reconnect and kick the new one straight back out.
          send(old, { type: 'replaced' });
          old.role = 'replaced';
          old.close();
        }
        slots[p] = ws; ws.role = 'phone'; ws.player = p; ws.room = room; ws.key = key;
        console.log(`phone ${p} connected${room ? ' to online room ' + room : ''}`);
        if (room) send(ws, { type: 'joined', room, player: p });
        else send(ws, guide);
        presence(room);
      }
      return;
    }

    if (ws.role === 'phone' && ws.room) {
      // online room: the two phones talk to each other
      const other = slotsOf(ws.room)[ws.player === 'A' ? 'B' : 'A'];
      if (m.type === 'beat' || m.type === 'status') send(other, { ...m, player: ws.player });
      else if (m.type === 'sync' || m.type === 'ctl') {
        const s = JSON.stringify({ ...m, player: ws.player });
        if (s.length < 8000 && alive(other)) other.send(s);
      }
      return;
    }

    if (ws.role === 'phone') {
      if (m.type === 'beat' || m.type === 'status') {
        const msg = { ...m, player: ws.player };
        toDisplays(msg);
        record(msg);
        // the other phone feels this heartbeat (a vibration in the iPhone app)
        if (m.type === 'beat' && !m.filled) send(phones[ws.player === 'A' ? 'B' : 'A'], { type: 'partnerBeat', t: m.t });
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
      } else if (m.type === 'coach') {
        const s = JSON.stringify(m);
        if (s.length > 4000) return;
        for (const p of ['A', 'B']) if (phones[p] && phones[p].readyState === 1) phones[p].send(s);
      } else if (m.type === 'mark') {
        const label = String(m.label || 'mark').slice(0, 80);
        console.log(`mark: ${label}`);
        record({ type: 'mark', label });
      }
    }
  });

  ws.on('close', () => {
    displays.delete(ws);
    if (ws.role !== 'phone') return;
    const room = ws.room || '';
    const slots = slotsOf(room);
    if (slots[ws.player] === ws) {
      slots[ws.player] = null;
      console.log(`phone ${ws.player} left${room ? ' online room ' + room : ''}`);
      presence(room);
    }
    if (room && !slots.A && !slots.B) rooms.delete(room);
  });
});

server.listen(PORT, () => {
  console.log(`Heart Sync running on http://localhost:${PORT}`);
  console.log(`Big screen: /display   Phones: /phone?p=A and /phone?p=B`);
  if (!process.env.HS_LAUNCHER) console.log(`Phones need HTTPS for the camera: use  npm run go  instead (starts a tunnel too)`);
  if (!RECORD) console.log('recording is off (RECORD=0)');
});
