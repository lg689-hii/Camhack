// server.js — serves the pages and relays heartbeats from phones to the big screen.
//   node server.js            (port 3000, or PORT=...; RECORD=0 turns recording off)
//   npm run go                same, plus a public https tunnel (see start.js)
//   The Cloudflare version of this file is worker/index.js: keep the two in step.
//
// Messages (JSON over WebSocket at /ws):
//   any    -> {type:'ping', c}                  server -> {type:'pong', c, s}   (clock sync)
//   phone  -> {type:'hello', role:'phone', player:'A'|'B', match}   joins that big screen only
//             (each big screen makes a code and puts it in its QR codes: /phone?p=A&m=K7M2;
//             no match = the old shared match)
//   display-> {type:'hello', role:'display', match}   match = the big screen's own code (see below)
//   phone  -> {type:'beat', t, bpm, quality, moved, sid, seq}    t is in SERVER time (ms)
//   phone  -> {type:'newRound'}     after a won round: ask the big screen to start the next one
//   server -> display: {type:'phoneHello', player, load}   a phone (re)connected; `load` is new for
//             every page load (a fresh QR scan), the same on reconnects: the big screen starts a new round
//   phone  -> {type:'status', finger, bpm, quality, torch, sid, seq}
//   phone  -> {type:'samples', cols, data:[[t, r, g, b, coverage, saturated, finger], ...], sid, seq}   every camera frame, recorded only
//   phone  -> {type:'camera'|'device'|'score'|'event', ..., sid, seq}  recorded only (score/event: online host)
//   display-> {type:'score'|'event'|'device'|'run', ..., sid, seq}     recorded only
//   server -> sender: {type:'ack', sid, upto}  everything up to seq `upto` of page load `sid` is
//             safely stored. Until then the page keeps it and sends it again after a
//             reconnect (with resend: true; resent beats are not passed on). See RECORDINGS.md.
//   POST /upload {kind:'lab', ...}             a Lab run (lab.js); 200 once stored
//   GET /recordings[?format=json | ?name=...]  list / index / download one session
//   GET /leaderboard[?level=...]  POST /leaderboard {id, name, ms, level, mode}   named rounds (lib/leaderboard.js)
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
//   runs the session and sends 'sync'; B's phone sends 'ctl' requests). All recorded.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.wav': 'audio/wav' };

// ---- recording (RECORDINGS.md): every session (big screen, or one online
// room) goes to recordings/<name>.jsonl plus <name>.meta.json, written about
// once a second. Pages get an ack once their data is on disk.
const Recorder = require('./lib/recorder.js');
const RECORD = process.env.RECORD !== '0';
const REC_DIR = process.env.REC_DIR || path.join(__dirname, 'recordings');
const rec = new Recorder();
const sidSocket = new Map(); // page load (sid) -> its socket, for acks
let flushTimer = null, flushing = Promise.resolve();
const announced = new Set();
function scheduleFlush() { if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; flushNow(); }, 1000); }
function flushNow() {
  flushing = flushing.then(async () => {
    const batches = rec.take();
    if (!batches.length) return;
    await fs.promises.mkdir(REC_DIR, { recursive: true });
    for (const b of batches) {
      const file = path.join(REC_DIR, b.name + '.jsonl');
      try {
        await fs.promises.appendFile(file, b.text);
        await fs.promises.writeFile(path.join(REC_DIR, b.name + '.meta.json'), JSON.stringify(b.meta, null, 1));
      } catch (e) { console.error('recording failed:', e.message); rec.failed(b); continue; }
      if (!announced.has(b.name)) { announced.add(b.name); console.log(`recording to ${path.relative(process.cwd(), file)}`); }
      for (const a of rec.stored(b)) send(sidSocket.get(a.sid), { type: 'ack', sid: a.sid, upto: a.upto });
    }
  });
  return flushing;
}
// server-made lines (guide, presence, connections)
function record(entry, key = '') {
  if (!RECORD) return;
  rec.add(key, entry, null);
  scheduleFlush();
}
// a message from a page. Returns false if it was a repeat (already recorded):
// then it must not be passed on again either.
function recordFrom(ws, key, m, extra) {
  if (m.sid && m.seq) sidSocket.set(m.sid, ws);
  if (!RECORD) { if (m.sid && m.seq) send(ws, { type: 'ack', sid: m.sid, upto: m.seq }); return true; }
  if (m.sid && m.seq && rec.duplicate(m.sid, m.seq)) {
    const d = rec.durable(m.sid);
    if (d) send(ws, { type: 'ack', sid: m.sid, upto: d });
    return false;
  }
  rec.add(key, { ...m, ...extra }, m.sid && m.seq ? { sid: m.sid, seq: m.seq } : null);
  scheduleFlush();
  return true;
}
// which session a phone's message belongs to (a resent message keeps its own room)
const keyOf = (ws, m) => {
  const room = typeof m.room === 'string' ? cleanRoom(m.room) : ws.room || '';
  if (room) return room;
  const match = typeof m.match === 'string' ? cleanRoom(m.match) : ws.match || '';
  return match ? 'M:' + match : '';
};
const PHONE_REC = new Set(['beat', 'status', 'samples', 'camera', 'device', 'score', 'event', 'air']);
const DISPLAY_REC = new Set(['score', 'event', 'device', 'run']);

// recordings over http: list, JSON index, download
async function listRecordings() {
  let files = [];
  try { files = await fs.promises.readdir(REC_DIR); } catch (e) {}
  const out = [];
  for (const f of files.filter((x) => x.endsWith('.jsonl'))) {
    const name = f.slice(0, -6);
    let meta = { name, legacy: true };
    try { meta = JSON.parse(await fs.promises.readFile(path.join(REC_DIR, name + '.meta.json'), 'utf8')); } catch (e) {}
    try { meta.size = (await fs.promises.stat(path.join(REC_DIR, f))).size; } catch (e) {}
    out.push(meta);
  }
  return out.sort((a, b) => (a.name < b.name ? 1 : -1));
}
async function recordingsHttp(req, res, url) {
  await flushNow();
  const name = url.searchParams.get('name');
  if (name) {
    if (!/^[\w.-]+$/.test(name)) { res.writeHead(400); return res.end(); }
    const file = path.join(REC_DIR, name + '.jsonl');
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Content-Disposition': `attachment; filename="${name}.jsonl"` });
    return fs.createReadStream(file).pipe(res);
  }
  const list = await listRecordings();
  if (url.searchParams.get('format') === 'json') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ schema: Recorder.SCHEMA, sessions: list }));
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(recordingsPage(list));
}
function recordingsPage(list) {
  const esc = (x) => String(x).replace(/[<&"]/g, (c) => ({ '<': '&lt;', '&': '&amp;', '"': '&quot;' }[c]));
  const rows = list.map((m) => `<li><a href="/recordings?name=${encodeURIComponent(m.name)}">${esc(m.name)}.jsonl</a> ${m.lines ? `· ${m.lines} lines` : ''} ${m.size || m.bytes ? `· ${((m.size || m.bytes) / 1e6).toFixed(2)} MB` : ''} ${m.players && m.players.length ? '· ' + esc(m.players.join(', ')) : ''}</li>`).join('');
  return `<!doctype html><meta charset="utf-8"><title>Recordings</title><h1>Recorded sessions</h1><p>Download everything with <code>node tools/fetch-recordings.js &lt;this site&gt;</code>. Format: RECORDINGS.md. <a href="/recordings?format=json">JSON index</a></p><ul>${rows || '<li>none yet</li>'}</ul>`;
}
// POST /upload: a Lab run. 200 once it is on disk.
function uploadHttp(req, res) {
  let size = 0; const parts = [];
  req.on('data', (c) => { size += c.length; if (size > 20e6) { res.writeHead(413); res.end(); req.destroy(); } else parts.push(c); });
  req.on('end', async () => {
    let body;
    try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch (e) { res.writeHead(400); return res.end('bad json'); }
    const kind = body.kind === 'lab' ? 'lab' : 'upload';
    if (RECORD) { rec.add(kind, { type: kind, ...body }, null); await flushNow(); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
}

// ---- leaderboard: rounds a pair chose to name (lib/leaderboard.js), kept in a JSON file
const LB = require('./lib/leaderboard.js');
const LB_FILE = process.env.LB_FILE || path.join(__dirname, 'leaderboard.json');
let lbList = [];
try { lbList = JSON.parse(fs.readFileSync(LB_FILE, 'utf8')); } catch (e) { lbList = []; }
function leaderboardHttp(req, res, url) {
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'GET') return json(200, { entries: LB.forLevel(lbList, url.searchParams.get('level')).slice(0, 50) });
  if (req.method !== 'POST') return json(405, { error: 'GET or POST' });
  let text = '';
  req.on('data', (c) => { text += c; if (text.length > 4000) req.destroy(); });
  req.on('end', () => {
    let body; try { body = JSON.parse(text); } catch (e) { return json(400, { error: 'bad json' }); }
    const entry = LB.clean(body);
    if (typeof entry === 'string') return json(400, { error: entry });
    lbList = LB.upsert(lbList, entry);
    fs.writeFile(LB_FILE, JSON.stringify(lbList), (err) => {
      if (err) return json(500, { error: 'not stored' });
      console.log(`leaderboard: "${entry.name}" ${Math.round(entry.ms / 1000)} s (${entry.level})`);
      json(200, LB.answer(lbList, entry));
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/recordings') return recordingsHttp(req, res, url);
  if (url.pathname === '/leaderboard') return leaderboardHttp(req, res, url);
  if (url.pathname === '/upload' && req.method === 'POST') return uploadHttp(req, res);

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
// Big-screen matches: each big screen makes its own code (?m=K7M2 on its QR
// codes), and only the phones with that code join it. '' = the old shared
// match (a phone link without ?m=).
const matches = new Map();                     // code -> { code, displays, phones: {A, B}, guide }
const rooms = new Map();                       // online rooms: code -> { A, B }
const cleanRoom = (r) => (typeof r === 'string' && /^[A-Z0-9]{4,8}$/.test(r) ? r : '');
function matchOf(code) {
  code = cleanRoom(code);
  if (!matches.has(code)) matches.set(code, { code, displays: new Set(), phones: { A: null, B: null }, guide: { type: 'guide', on: false, rate: 6, t0: Date.now() } });
  return matches.get(code);
}
function dropMatchIfEmpty(M) { if (M.code && !M.displays.size && !M.phones.A && !M.phones.B) matches.delete(M.code); }
const slotsOf = (room, match = '') => {
  if (!room) return matchOf(match).phones;
  if (!rooms.has(room)) rooms.set(room, { A: null, B: null });
  return rooms.get(room);
};
// the recording a big-screen match goes to ('' keeps the old name)
const matchKey = (match) => (match ? 'M:' + match : '');
const alive = (w) => w && w.readyState === 1;

function send(ws, msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function toDisplays(M, msg) {
  const s = JSON.stringify(msg);
  for (const d of M.displays) if (d.readyState === 1) d.send(s);
}
function toEveryone(M, msg) {
  toDisplays(M, msg);
  for (const p of ['A', 'B']) send(M.phones[p], msg);
}
function presence(room = '', match = '') {
  if (room) {
    const s = slotsOf(room);
    const msg = { type: 'presence', A: !!s.A, B: !!s.B, room };
    for (const p of ['A', 'B']) send(s[p], msg);
    record(msg, room);
    return;
  }
  const M = matchOf(match);
  const msg = { type: 'presence', A: !!M.phones.A, B: !!M.phones.B, match: M.code };
  toDisplays(M, msg);
  record(msg, matchKey(M.code));
}

wss.on('connection', (ws) => {
  ws.match = '';
  ws.on('message', (buf) => {
    let m;
    try { m = JSON.parse(buf); } catch { return; }

    if (m.type === 'ping') return send(ws, { type: 'pong', c: m.c, s: Date.now() });

    if (m.type === 'hello') {
      if (m.role === 'display') {
        const match = cleanRoom(m.match);
        if (ws.role === 'display' && ws.match !== match) { const was = matchOf(ws.match); was.displays.delete(ws); dropMatchIfEmpty(was); }
        const M = matchOf(match);
        M.displays.add(ws); ws.role = 'display'; ws.match = match;
        record({ type: 'conn', role: 'display', up: true, match }, matchKey(match));
        send(ws, M.guide);
        presence('', match);
      }
      if (m.role === 'phone') {
        const p = m.player === 'B' ? 'B' : 'A';
        const room = cleanRoom(m.room);
        const match = room ? '' : cleanRoom(m.match);
        const key = String(m.key || '').slice(0, 40);
        const slots = slotsOf(room, match);
        if (room) {
          // nobody is waiting with this code
          if (m.join && !alive(slots.A) && !alive(slots.B)) { if (!slots.A && !slots.B) rooms.delete(room); return send(ws, { type: 'noroom', room }); }
          // the slot belongs to another device that is still connected
          const holder = slots[p];
          if (alive(holder) && holder !== ws && holder.key && holder.key !== key) return send(ws, { type: p === 'A' ? 'taken' : 'full', room });
        }
        if (ws.player && (ws.player !== p || ws.room !== room || ws.match !== match)) { // switched slot, room or match
          const was = slotsOf(ws.room || '', ws.match);
          if (was[ws.player] === ws) { was[ws.player] = null; presence(ws.room || '', ws.match); }
        }
        const old = slots[p];
        if (old && old !== ws) {
          // newest phone takes the slot. Tell the old one, so it doesn't
          // reconnect and kick the new one straight back out.
          send(old, { type: 'replaced' });
          old.role = 'replaced';
          old.close();
        }
        slots[p] = ws; ws.role = 'phone'; ws.player = p; ws.room = room; ws.match = match; ws.key = key;
        record({ type: 'conn', role: 'phone', player: p, up: true, match: match || undefined, dev: key || String(m.dev || '').slice(0, 40) || undefined }, room || matchKey(match));
        console.log(`phone ${p} connected${room ? ' to online room ' + room : match ? ' to match ' + match : ''}`);
        if (room) send(ws, { type: 'joined', room, player: p });
        else {
          send(ws, matchOf(match).guide);
          // tell the big screen which page load this is: a new one = a fresh scan = a new round
          toDisplays(matchOf(match), { type: 'phoneHello', player: p, load: String(m.load || '').slice(0, 40) });
        }
        presence(room, match);
      }
      return;
    }

    if (ws.role === 'phone' && ws.room) {
      // online room: the two phones talk to each other
      const other = slotsOf(ws.room)[ws.player === 'A' ? 'B' : 'A'];
      if (PHONE_REC.has(m.type) || m.type === 'sync' || m.type === 'ctl') {
        const fresh = recordFrom(ws, keyOf(ws, m), m, { role: 'phone', player: m.player || ws.player });
        if (!fresh || m.resend) return; // already passed on the first time
      }
      if (m.type === 'beat' || m.type === 'status') send(other, { ...m, player: ws.player });
      else if (m.type === 'sync' || m.type === 'ctl') {
        const s = JSON.stringify({ ...m, player: ws.player });
        if (s.length < 8000 && alive(other)) other.send(s);
      }
      return;
    }

    if (ws.role === 'phone') {
      if (m.type === 'newRound') {
        // a phone asks its big screen for a new round (after a won one, see display.js)
        toDisplays(matchOf(ws.match), { type: 'newRound', player: ws.player });
        record({ type: 'mark', label: `new round asked by phone ${ws.player}` }, matchKey(ws.match));
        return;
      }
      if (!PHONE_REC.has(m.type)) return;
      const fresh = recordFrom(ws, keyOf(ws, m), m, { role: 'phone', player: m.player || ws.player });
      if (!fresh || m.resend) return; // already passed on the first time
      const M = matchOf(ws.match);
      if (m.type === 'beat' || m.type === 'status') {
        toDisplays(M, { ...m, player: ws.player });
        // the other phone hears this heartbeat
        if (m.type === 'beat' && !m.filled) send(M.phones[ws.player === 'A' ? 'B' : 'A'], { type: 'partnerBeat', t: m.t });
      }
      return;
    }

    if (ws.role === 'display') {
      const M = matchOf(ws.match), rk = matchKey(ws.match);
      if (DISPLAY_REC.has(m.type)) { recordFrom(ws, rk, m, { role: 'display' }); return; }
      if (m.type === 'guide') {
        const rate = Math.max(3, Math.min(20, Number(m.rate) || 6));
        // restart the cycle on every change, so "breathe in" always comes first
        M.guide = { type: 'guide', on: !!m.on, rate, t0: Date.now() };
        toEveryone(M, M.guide);
        record(M.guide, rk);
      } else if (m.type === 'coach' || m.type === 'sessionCue') {
        const s = JSON.stringify(m);
        if (s.length > 4000) return;
        for (const p of ['A', 'B']) if (alive(M.phones[p])) M.phones[p].send(s);
      } else if (m.type === 'mark') {
        const label = String(m.label || 'mark').slice(0, 80);
        console.log(`mark: ${label}`);
        record({ type: 'mark', label }, rk);
      }
    }
  });

  ws.on('close', () => {
    if (ws.role === 'display') {
      const M = matchOf(ws.match);
      M.displays.delete(ws);
      record({ type: 'conn', role: 'display', up: false }, matchKey(ws.match));
      dropMatchIfEmpty(M);
    }
    if (ws.role !== 'phone') return;
    const room = ws.room || '';
    record({ type: 'conn', role: 'phone', player: ws.player, up: false }, room || matchKey(ws.match));
    const slots = slotsOf(room, ws.match);
    if (slots[ws.player] === ws) {
      slots[ws.player] = null;
      console.log(`phone ${ws.player} left${room ? ' online room ' + room : ws.match ? ' match ' + ws.match : ''}`);
      presence(room, ws.match);
    }
    if (room && !slots.A && !slots.B) rooms.delete(room);
    if (!room) dropMatchIfEmpty(matchOf(ws.match));
  });
});

server.listen(PORT, () => {
  console.log(`Heart Sync running on http://localhost:${PORT}`);
  console.log(`Big screen: /display   Phones: /phone?p=A and /phone?p=B`);
  if (!process.env.HS_LAUNCHER) console.log(`Phones need HTTPS for the camera: use  npm run go  instead (starts a tunnel too)`);
  if (!RECORD) console.log('recording is off (RECORD=0)');
});
// store what is buffered before stopping
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { flushNow().finally(() => process.exit(0)); });
