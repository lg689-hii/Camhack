// worker/index.js — the Cloudflare version of server.js (same message protocol;
// keep the two in step). Deployed automatically from GitHub, see README.
//
// Files in public/ are served by Cloudflare directly (wrangler.jsonc). This
// Worker only handles what isn't a file:
//   /ws          -> the Room: a Durable Object, i.e. one always-on instance
//                   holding every WebSocket, so phones and the big screen can talk
//   /recordings  -> list of recorded sessions; ?name=... downloads one as .jsonl
//                   (same format as local recordings/*.jsonl, for tools/analyse.js)
import { DurableObject } from 'cloudflare:workers';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/') return Response.redirect(`${url.origin}/display`, 302);
    if (url.pathname === '/ws' || url.pathname === '/recordings') {
      return env.ROOM.get(env.ROOM.idFromName('main')).fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};

const FLUSH_MS = 10000;      // write recordings to storage every 10 s
const NEW_SESSION_MS = 120000; // 2 min of silence starts a new recording

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.guide = { type: 'guide', on: false, rate: 6, t0: Date.now() };
    this.buf = [];          // recording lines not yet saved
    this.bufSince = 0;
    this.session = null;    // name of the current recording
    this.lastRecord = 0;
    this.chunk = 0;
    ctx.blockConcurrencyWhile(async () => {
      const g = await ctx.storage.get('guide');
      if (g) this.guide = g;
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      const pair = new WebSocketPair();
      // "hibernation" API: Cloudflare may sleep the Room while nothing is
      // happening without dropping the sockets
      this.ctx.acceptWebSocket(pair[1]);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (url.pathname === '/recordings') {
      await this.flush();
      const name = url.searchParams.get('name');
      if (name) {
        const parts = await this.ctx.storage.list({ prefix: `rec:${name}:` });
        if (!parts.size) return new Response('not found', { status: 404 });
        return new Response([...parts.values()].join(''), {
          headers: { 'Content-Type': 'application/x-ndjson', 'Content-Disposition': `attachment; filename="${name}.jsonl"` },
        });
      }
      const keys = [...(await this.ctx.storage.list({ prefix: 'rec:' })).keys()];
      const names = [...new Set(keys.map((k) => k.split(':')[1]))].sort().reverse();
      const links = names.map((n) => `<li><a href="/recordings?name=${encodeURIComponent(n)}">${n}.jsonl</a></li>`).join('');
      return new Response(`<!doctype html><meta charset="utf-8"><title>Recordings</title><h1>Recorded sessions</h1><p>Analyse with <code>npm run analyse -- file.jsonl</code></p><ul>${links || '<li>none yet</li>'}</ul>`, { headers: { 'Content-Type': 'text/html' } });
    }
    return new Response('not found', { status: 404 });
  }

  // ---- recording (same line format as server.js) ----
  record(entry) {
    const now = Date.now();
    if (!this.session || now - this.lastRecord > NEW_SESSION_MS) {
      this.flush();
      this.session = new Date(now).toISOString().replace(/[:.]/g, '-');
      this.chunk = 0;
    }
    this.lastRecord = now;
    if (!this.buf.length) this.bufSince = now;
    this.buf.push(JSON.stringify({ ts: now, ...entry }) + '\n');
    if (now - this.bufSince > FLUSH_MS) this.flush();
  }
  async flush() {
    if (!this.buf.length || !this.session) return;
    const key = `rec:${this.session}:${String(this.chunk++).padStart(5, '0')}`;
    const text = this.buf.join('');
    this.buf = [];
    await this.ctx.storage.put(key, text);
  }

  // ---- connections ----
  sockets(exclude) {
    return this.ctx.getWebSockets().filter((w) => w !== exclude).map((w) => ({ w, a: w.deserializeAttachment() || {} }));
  }
  send(ws, msg) { try { ws.send(JSON.stringify(msg)); } catch {} }
  toDisplays(msg, exclude) {
    const s = JSON.stringify(msg);
    for (const { w, a } of this.sockets(exclude)) if (a.role === 'display') { try { w.send(s); } catch {} }
  }
  toEveryone(msg) {
    const s = JSON.stringify(msg);
    for (const { w, a } of this.sockets()) if (a.role === 'display' || (a.role === 'phone' && !a.room)) { try { w.send(s); } catch {} }
  }
  presence(exclude, room = '') {
    const all = this.sockets(exclude).filter(({ a }) => (a.room || '') === room);
    const has = (p) => all.some(({ a }) => a.role === 'phone' && a.player === p);
    if (room) {
      // online room: the two phones are told about each other
      const msg = JSON.stringify({ type: 'presence', A: has('A'), B: has('B'), room });
      for (const { w, a } of all) if (a.role === 'phone') { try { w.send(msg); } catch {} }
      return;
    }
    const msg = { type: 'presence', A: has('A'), B: has('B') };
    this.toDisplays(msg, exclude);
    this.record(msg);
  }
  roomPhones(room, exclude) {
    return this.sockets(exclude).filter(({ a }) => a.role === 'phone' && (a.room || '') === room);
  }

  async webSocketMessage(ws, raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }

    if (m.type === 'ping') return this.send(ws, { type: 'pong', c: m.c, s: Date.now() });

    if (m.type === 'hello') {
      if (m.role === 'display') {
        ws.serializeAttachment({ role: 'display' });
        this.send(ws, this.guide);
      }
      let room = '';
      if (m.role === 'phone') {
        const p = m.player === 'B' ? 'B' : 'A';
        room = typeof m.room === 'string' && /^[A-Z0-9]{4,8}$/.test(m.room) ? m.room : '';
        const key = String(m.key || '').slice(0, 40);
        const before = ws.deserializeAttachment() || {};
        const inRoom = this.roomPhones(room, ws);
        if (room) {
          // nobody is waiting with this code
          if (m.join && !inRoom.length) return this.send(ws, { type: 'noroom', room });
          // the slot belongs to another device that is still connected
          if (inRoom.some(({ a }) => a.player === p && a.key && a.key !== key)) return this.send(ws, { type: p === 'A' ? 'taken' : 'full', room });
        }
        // newest phone takes the slot. Tell the old one, so it doesn't
        // reconnect and kick the new one straight back out.
        for (const { w, a } of inRoom) {
          if (a.player === p) {
            this.send(w, { type: 'replaced' });
            w.serializeAttachment({ role: 'replaced' });
            try { w.close(1000, 'replaced'); } catch {}
          }
        }
        ws.serializeAttachment({ role: 'phone', player: p, room, key });
        if (before.role === 'phone' && (before.room || '') !== room) this.presence(undefined, before.room || '');
        if (room) this.send(ws, { type: 'joined', room, player: p });
        else this.send(ws, this.guide);
      }
      this.presence(undefined, room);
      return;
    }

    const a = ws.deserializeAttachment() || {};
    if (a.role === 'phone' && a.room) {
      // online room: the two phones talk to each other (not recorded)
      const other = a.player === 'A' ? 'B' : 'A';
      let out = null;
      if (m.type === 'beat' || m.type === 'status') out = JSON.stringify({ ...m, player: a.player });
      else if (m.type === 'sync' || m.type === 'ctl') { out = JSON.stringify({ ...m, player: a.player }); if (out.length >= 8000) out = null; }
      if (out) for (const { w, a: oa } of this.roomPhones(a.room, ws)) if (oa.player === other) { try { w.send(out); } catch {} }
      return;
    }
    if (a.role === 'phone') {
      if (m.type === 'beat' || m.type === 'status') {
        const msg = { ...m, player: a.player };
        this.toDisplays(msg);
        this.record(msg);
        // the other phone feels this heartbeat (a vibration in the iPhone app)
        if (m.type === 'beat' && !m.filled) {
          const other = a.player === 'A' ? 'B' : 'A';
          for (const { w, a: oa } of this.sockets(ws)) if (oa.role === 'phone' && !oa.room && oa.player === other) this.send(w, { type: 'partnerBeat', t: m.t });
        }
      } else if (m.type === 'samples' && Array.isArray(m.data)) {
        this.record({ type: 'samples', player: a.player, data: m.data });
      }
      return;
    }

    if (a.role === 'display') {
      if (m.type === 'guide') {
        const rate = Math.max(3, Math.min(20, Number(m.rate) || 6));
        // restart the cycle on every change, so "breathe in" always comes first
        this.guide = { type: 'guide', on: !!m.on, rate, t0: Date.now() };
        await this.ctx.storage.put('guide', this.guide);
        this.toEveryone(this.guide);
        this.record(this.guide);
      } else if (m.type === 'coach') {
        // the display's coaching, passed on to the phones (not recorded)
        const s = JSON.stringify(m);
        if (s.length > 4000) return;
        for (const { w, a } of this.sockets()) if (a.role === 'phone' && !a.room) { try { w.send(s); } catch {} }
      } else if (m.type === 'mark') {
        this.record({ type: 'mark', label: String(m.label || 'mark').slice(0, 80) });
      }
    }
  }

  async webSocketClose(ws) {
    try { ws.close(); } catch {}
    const a = ws.deserializeAttachment() || {};
    this.presence(ws, a.role === 'phone' ? a.room || '' : '');
    await this.flush();
  }

  async webSocketError(ws) {
    const a = ws.deserializeAttachment() || {};
    this.presence(ws, a.role === 'phone' ? a.room || '' : '');
  }
}
