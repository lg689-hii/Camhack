// worker/index.js — the Cloudflare version of server.js (same message protocol;
// keep the two in step). Deployed automatically from GitHub, see README.
//
// Files in public/ are served by Cloudflare directly (wrangler.jsonc). This
// Worker only handles what isn't a file:
//   /ws          -> the Room: a Durable Object, i.e. one always-on instance
//                   holding every WebSocket, so phones and the big screen can talk
//   /recordings  -> list of recorded sessions; ?format=json the index; ?name=...
//                   downloads one as .jsonl (same format as local recordings/*.jsonl,
//                   see RECORDINGS.md; tools/fetch-recordings.js downloads them all)
//   /upload      -> POST a Lab run (lab.js); 200 once stored
import { DurableObject } from 'cloudflare:workers';
import Recorder from '../lib/recorder.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/') return Response.redirect(`${url.origin}/display`, 302);
    if (url.pathname === '/ws' || url.pathname === '/recordings' || url.pathname === '/upload') {
      return env.ROOM.get(env.ROOM.idFromName('main')).fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};

// Recording (RECORDINGS.md). Storage layout:
//   rec:<session>:<13-digit ms>-<n>-<part>   pieces of the .jsonl text, in order
//   idx:<session>                            the session's index entry (meta)
// Written about every 2 s; pages get an ack once their data is stored and
// send it again otherwise (e.g. after a deploy restarts this object).
const FLUSH_MS = 2000;
const PIECE = 100000; // chars per stored value (the limit is 128 KiB)
const PHONE_REC = new Set(['beat', 'status', 'samples', 'camera', 'device', 'score', 'event']);
const DISPLAY_REC = new Set(['score', 'event', 'device', 'run']);
const cleanRoom = (r) => (typeof r === 'string' && /^[A-Z0-9]{4,8}$/.test(r) ? r : '');

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.guide = { type: 'guide', on: false, rate: 6, t0: Date.now() };
    this.rec = new Recorder();
    this.sidSocket = new Map(); // page load (sid) -> its socket, for acks
    this.flushTimer = null;
    this.flushing = Promise.resolve();
    this.pieceN = 0;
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
        if (!/^[\w.-]+$/.test(name)) return new Response('bad name', { status: 400 });
        const storage = this.ctx.storage, prefix = `rec:${name}:`;
        const first = await storage.list({ prefix, limit: 1 });
        if (!first.size) return new Response('not found', { status: 404 });
        // stream it a page of pieces at a time (a long session is many MB)
        let start = prefix, done = false;
        const enc = new TextEncoder();
        const body = new ReadableStream({
          async pull(ctl) {
            if (done) return ctl.close();
            const page = await storage.list({ prefix, start, limit: 40 });
            const keys = [...page.keys()].filter((k) => k !== start || start === prefix);
            if (!keys.length) { done = true; return ctl.close(); }
            for (const k of keys) ctl.enqueue(enc.encode(page.get(k)));
            start = keys[keys.length - 1];
            if (page.size < 40) done = true;
          },
        });
        return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson', 'Content-Disposition': `attachment; filename="${name}.jsonl"` } });
      }
      const list = await this.index();
      if (url.searchParams.get('format') === 'json') return Response.json({ schema: Recorder.SCHEMA, sessions: list });
      const esc = (x) => String(x).replace(/[<&"]/g, (c) => ({ '<': '&lt;', '&': '&amp;', '"': '&quot;' }[c]));
      const rows = list.map((m) => `<li><a href="/recordings?name=${encodeURIComponent(m.name)}">${esc(m.name)}.jsonl</a> ${m.lines ? `· ${m.lines} lines` : ''} ${m.bytes ? `· ${(m.bytes / 1e6).toFixed(2)} MB` : ''} ${m.players && m.players.length ? '· ' + esc(m.players.join(', ')) : ''}</li>`).join('');
      return new Response(`<!doctype html><meta charset="utf-8"><title>Recordings</title><h1>Recorded sessions</h1><p>Download everything with <code>node tools/fetch-recordings.js ${esc(url.origin)}</code>. Format: RECORDINGS.md. <a href="/recordings?format=json">JSON index</a></p><ul>${rows || '<li>none yet</li>'}</ul>`, { headers: { 'Content-Type': 'text/html' } });
    }
    if (url.pathname === '/upload' && request.method === 'POST') {
      const text = await request.text();
      if (text.length > 20e6) return new Response('too big', { status: 413 });
      let body;
      try { body = JSON.parse(text); } catch (e) { return new Response('bad json', { status: 400 }); }
      const kind = body.kind === 'lab' ? 'lab' : 'upload';
      this.rec.add(kind, { type: kind, ...body }, null);
      await this.flush();
      if (this.rec.pending()) return new Response('not stored, try again', { status: 503 });
      return Response.json({ ok: true });
    }
    return new Response('not found', { status: 404 });
  }

  // ---- recording ----
  // the index: idx:* entries, plus (once) sessions from before the index existed
  async index() {
    const out = [];
    let start;
    for (;;) {
      const page = await this.ctx.storage.list({ prefix: 'idx:', start, limit: 500 });
      for (const [k, v] of page) if (k !== start) out.push(v);
      if (page.size < 500) break;
      start = [...page.keys()].pop();
    }
    if (!(await this.ctx.storage.get('idx-legacy-done'))) {
      const known = new Set(out.map((m) => m.name)), legacy = new Map();
      const all = await this.ctx.storage.list({ prefix: 'rec:' });
      for (const [k, v] of all) {
        const n = k.split(':')[1];
        if (known.has(n)) continue;
        const m = legacy.get(n) || { name: n, legacy: true, schema: 1, lines: 0, bytes: 0 };
        m.bytes += v.length; m.lines += (v.match(/\n/g) || []).length; legacy.set(n, m);
      }
      const puts = {};
      for (const m of legacy.values()) { puts['idx:' + m.name] = m; out.push(m); }
      puts['idx-legacy-done'] = true;
      const entries = Object.entries(puts);
      for (let i = 0; i < entries.length; i += 100) await this.ctx.storage.put(Object.fromEntries(entries.slice(i, i + 100)));
    }
    return out.sort((a, b) => (a.name < b.name ? 1 : -1));
  }
  scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => { this.flushTimer = null; this.flush(); }, FLUSH_MS);
  }
  // server-made lines (guide, presence, connections)
  record(entry, key = '') { this.rec.add(key, entry, null); this.scheduleFlush(); }
  // a message from a page; false if it was a repeat (don't pass it on again)
  recordFrom(ws, key, m, extra) {
    if (m.sid && m.seq) this.sidSocket.set(m.sid, ws);
    if (m.sid && m.seq && this.rec.duplicate(m.sid, m.seq)) {
      const d = this.rec.durable(m.sid);
      if (d) this.send(ws, { type: 'ack', sid: m.sid, upto: d });
      return false;
    }
    this.rec.add(key, { ...m, ...extra }, m.sid && m.seq ? { sid: m.sid, seq: m.seq } : null);
    this.scheduleFlush();
    return true;
  }
  flush() {
    this.flushing = this.flushing.then(async () => {
      const batches = this.rec.take();
      for (const b of batches) {
        const puts = {}, ms = String(Date.now()).padStart(13, '0'), n = String(this.pieceN++).padStart(6, '0');
        for (let i = 0, part = 0; i < b.text.length; i += PIECE, part++) puts[`rec:${b.name}:${ms}-${n}-${String(part).padStart(4, '0')}`] = b.text.slice(i, i + PIECE);
        // the index entry keeps running totals across restarts of this object
        const old = (await this.ctx.storage.get('idx:' + b.name)) || null;
        const meta = old ? { ...old, last: b.meta.last, lines: (old.lines || 0) + b.lines, bytes: (old.bytes || 0) + b.text.length,
          types: Object.fromEntries([...new Set([...Object.keys(old.types || {}), ...Object.keys(b.meta.types)])].map((t) => [t, Math.max((old.types || {})[t] || 0, b.meta.types[t] || 0)])),
          players: [...new Set([...(old.players || []), ...b.meta.players])], sids: [...new Set([...(old.sids || []), ...b.meta.sids])].slice(0, 200) }
          : { ...b.meta, lines: b.lines, bytes: b.text.length };
        puts['idx:' + b.name] = meta;
        try {
          const entries = Object.entries(puts);
          // one put is atomic up to 128 keys; a huge upload goes in a few
          for (let i = 0; i < entries.length; i += 120) await this.ctx.storage.put(Object.fromEntries(entries.slice(i, i + 120)));
        } catch (e) { this.rec.failed(b); continue; }
        for (const a of this.rec.stored(b)) { const w = this.sidSocket.get(a.sid); if (w) this.send(w, { type: 'ack', sid: a.sid, upto: a.upto }); }
      }
    });
    return this.flushing;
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
      const obj = { type: 'presence', A: has('A'), B: has('B'), room }, msg = JSON.stringify(obj);
      for (const { w, a } of all) if (a.role === 'phone') { try { w.send(msg); } catch {} }
      this.record(obj, room);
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
        this.record({ type: 'conn', role: 'display', up: true });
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
        this.record({ type: 'conn', role: 'phone', player: p, up: true, dev: key || String(m.dev || '').slice(0, 40) || undefined }, room);
        if (before.role === 'phone' && (before.room || '') !== room) this.presence(undefined, before.room || '');
        if (room) this.send(ws, { type: 'joined', room, player: p });
        else this.send(ws, this.guide);
      }
      this.presence(undefined, room);
      return;
    }

    const a = ws.deserializeAttachment() || {};
    const keyOf = (m) => (typeof m.room === 'string' ? cleanRoom(m.room) : a.room || '');
    if (a.role === 'phone' && a.room) {
      // online room: the two phones talk to each other (all recorded)
      if (PHONE_REC.has(m.type) || m.type === 'sync' || m.type === 'ctl') {
        const fresh = this.recordFrom(ws, keyOf(m), m, { role: 'phone', player: m.player || a.player });
        if (!fresh || m.resend) return; // already passed on the first time
      }
      const other = a.player === 'A' ? 'B' : 'A';
      let out = null;
      if (m.type === 'beat' || m.type === 'status') out = JSON.stringify({ ...m, player: a.player });
      else if (m.type === 'sync' || m.type === 'ctl') { out = JSON.stringify({ ...m, player: a.player }); if (out.length >= 8000) out = null; }
      if (out) for (const { w, a: oa } of this.roomPhones(a.room, ws)) if (oa.player === other) { try { w.send(out); } catch {} }
      return;
    }
    if (a.role === 'phone') {
      if (!PHONE_REC.has(m.type)) return;
      const fresh = this.recordFrom(ws, keyOf(m), m, { role: 'phone', player: m.player || a.player });
      if (!fresh || m.resend) return; // already passed on the first time
      if (m.type === 'beat' || m.type === 'status') {
        this.toDisplays({ ...m, player: a.player });
        // the other phone hears this heartbeat
        if (m.type === 'beat' && !m.filled) {
          const other = a.player === 'A' ? 'B' : 'A';
          for (const { w, a: oa } of this.sockets(ws)) if (oa.role === 'phone' && !oa.room && oa.player === other) this.send(w, { type: 'partnerBeat', t: m.t });
        }
      }
      return;
    }

    if (a.role === 'display') {
      if (DISPLAY_REC.has(m.type)) { this.recordFrom(ws, '', m, { role: 'display' }); return; }
      if (m.type === 'guide') {
        const rate = Math.max(3, Math.min(20, Number(m.rate) || 6));
        // restart the cycle on every change, so "breathe in" always comes first
        this.guide = { type: 'guide', on: !!m.on, rate, t0: Date.now() };
        await this.ctx.storage.put('guide', this.guide);
        this.toEveryone(this.guide);
        this.record(this.guide);
      } else if (m.type === 'coach' || m.type === 'sessionCue') {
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
    if (a.role === 'phone' || a.role === 'display') this.record({ type: 'conn', role: a.role, player: a.player, up: false }, a.role === 'phone' ? a.room || '' : '');
    this.presence(ws, a.role === 'phone' ? a.room || '' : '');
    await this.flush();
  }

  async webSocketError(ws) {
    const a = ws.deserializeAttachment() || {};
    this.presence(ws, a.role === 'phone' ? a.room || '' : '');
  }
}
