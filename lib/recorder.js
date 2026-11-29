// lib/recorder.js — the recording logic shared by server.js (local) and
// worker/index.js (Cloudflare). Only decides WHAT goes where; the two callers
// do the actual storing (a file, or Durable Object storage). See RECORDINGS.md.
//
//   const rec = new Recorder();
//   rec.add(key, entry, from)   key = '' for the big screen, else the room code;
//                               from = {sid, seq} when the sender wants an ack
//   rec.take()                  -> batches [{name, text, meta, acks}] to store now
//   rec.stored(batch)           -> [{sid, upto}] acks to send once it is stored
//   rec.duplicate(sid, seq)     -> true if already recorded (don't record or relay)
//
// Sessions: one per key (big screen / online room), a new one after
// NEW_SESSION_MS without anything from a phone. Names sort by time:
//   2026-11-28T14-03-22-118Z_screen-K7M2 (big-screen match)   ..._room-K7M2 (online room)
'use strict';
const SCHEMA = 2;
const NEW_SESSION_MS = 120000;

class Recorder {
  constructor(now = () => Date.now()) {
    this.now = now;
    this.sessions = new Map(); // key -> {name, meta, lines: [], lastPhone}
    this.seen = new Map();     // sid -> {rec, durable}: highest seq recorded / safely stored
  }
  sessionFor(key, fromPhone) {
    const now = this.now();
    let s = this.sessions.get(key);
    if (!s || (fromPhone && now - s.lastPhone > NEW_SESSION_MS)) {
      // key: '' = the shared big screen, 'M:K7M2' = big-screen match K7M2,
      // 'lab' / 'upload', anything else = an online room code
      const match = key.startsWith('M:') ? key.slice(2) : '';
      const kind = key === 'lab' || key === 'upload' ? key : !key || match ? 'screen' : 'room';
      const suffix = kind === 'screen' ? (match ? 'screen-' + match : 'screen') : kind === 'room' ? 'room-' + key : key;
      const name = new Date(now).toISOString().replace(/[:.]/g, '-') + '_' + suffix;
      const prev = s;
      s = { name, lines: [], lastPhone: now,
        meta: { name, schema: SCHEMA, kind, room: kind === 'room' ? key : '', match, started: now, last: now, lines: 0, bytes: 0, types: {}, players: [], sids: [] } };
      this.sessions.set(key, s);
      // anything not yet stored from the old session is still taken by take()
      if (prev && prev.lines.length) this.retired = (this.retired || []).concat([prev]);
    }
    if (fromPhone) s.lastPhone = now;
    return s;
  }
  duplicate(sid, seq) {
    const v = sid && this.seen.get(sid);
    return !!(v && seq <= v.rec);
  }
  // highest seq of sid that is already safely stored (for an immediate ack)
  durable(sid) { const v = this.seen.get(sid); return v ? v.durable : 0; }
  add(key, entry, from) {
    const fromPhone = entry.role === 'phone' || (entry.player && entry.type !== 'guide');
    const s = this.sessionFor(key || '', fromPhone);
    const line = JSON.stringify({ ts: this.now(), v: SCHEMA, ...entry }) + '\n';
    s.lines.push({ line, from });
    const m = s.meta;
    m.last = this.now(); m.lines++; m.bytes += line.length;
    m.types[entry.type] = (m.types[entry.type] || 0) + 1;
    if (entry.player && !m.players.includes(entry.player)) m.players.push(entry.player);
    if (from && from.sid) {
      if (!m.sids.includes(from.sid) && m.sids.length < 200) m.sids.push(from.sid);
      const v = this.seen.get(from.sid) || { rec: 0, durable: 0 };
      v.rec = Math.max(v.rec, from.seq); this.seen.set(from.sid, v);
      if (this.seen.size > 5000) this.seen.delete(this.seen.keys().next().value);
    }
    return s.name;
  }
  pending() { let n = 0; for (const s of [...(this.retired || []), ...this.sessions.values()]) n += s.lines.length; return n; }
  take() {
    const out = [];
    for (const s of [...(this.retired || []), ...this.sessions.values()]) {
      if (!s.lines.length) continue;
      const acks = new Map();
      for (const { from } of s.lines) if (from && from.sid) acks.set(from.sid, Math.max(acks.get(from.sid) || 0, from.seq));
      out.push({ name: s.name, text: s.lines.map((l) => l.line).join(''), meta: JSON.parse(JSON.stringify(s.meta)), acks, lines: s.lines.length });
      s.lines = [];
    }
    this.retired = [];
    return out;
  }
  // a batch was stored: the acks to send
  stored(batch) {
    const out = [];
    for (const [sid, upto] of batch.acks) {
      const v = this.seen.get(sid) || { rec: upto, durable: 0 };
      v.durable = Math.max(v.durable, upto); this.seen.set(sid, v);
      out.push({ sid, upto: v.durable });
    }
    return out;
  }
  // a batch could not be stored: put it back in front (it'll be tried again)
  failed(batch) {
    const s = [...this.sessions.values()].find((x) => x.name === batch.name);
    const lines = batch.text.split('\n').filter(Boolean).map((l) => ({ line: l + '\n', from: null }));
    if (s) s.lines = lines.concat(s.lines);
    else (this.retired = this.retired || []).push({ name: batch.name, lines, meta: batch.meta });
    // no acks for these: the phones will send them again anyway
  }
}
Recorder.SCHEMA = SCHEMA;
Recorder.NEW_SESSION_MS = NEW_SESSION_MS;
module.exports = Recorder;
