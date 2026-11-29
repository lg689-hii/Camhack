// lib/leaderboard.js — the leaderboard rules shared by server.js (local, a JSON
// file) and worker/index.js (Cloudflare, Durable Object storage). Pure: the
// callers load and store the list. See public/leaderboard.js for the API.
'use strict';
const LEVELS = ['gentle', 'normal', 'deep'];
const MODES = ['screen', 'online'];
const MAX_ENTRIES = 1000;

// a POST body -> a clean entry, or a string saying what is wrong
function clean(body, now = Date.now()) {
  if (!body || typeof body !== 'object') return 'bad body';
  const id = String(body.id || '');
  if (!/^[\w.:-]{1,80}$/.test(id)) return 'bad id';
  const name = String(body.name || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
  if (!name) return 'name needed';
  const ms = Math.round(Number(body.ms));
  if (!(ms >= 3000 && ms <= 60 * 60 * 1000)) return 'bad time';
  const level = LEVELS.includes(body.level) ? body.level : 'normal';
  const mode = MODES.includes(body.mode) ? body.mode : 'screen';
  return { id, name, ms, level, mode, at: now };
}

// add (or rename: same id) an entry; returns the new list, fastest first
function upsert(list, entry) {
  const out = (Array.isArray(list) ? list : []).filter((e) => e.id !== entry.id);
  const old = (Array.isArray(list) ? list : []).find((e) => e.id === entry.id);
  out.push(old ? { ...old, name: entry.name } : entry); // a rename keeps the round's own time
  out.sort((a, b) => a.ms - b.ms || a.at - b.at);
  return out.slice(0, MAX_ENTRIES);
}

function forLevel(list, level) {
  const l = Array.isArray(list) ? list : [];
  return LEVELS.includes(level) ? l.filter((e) => e.level === level) : l;
}

// what a POST answers: the rank within the round's level, and the top of that board
function answer(list, entry) {
  const board = forLevel(list, entry.level);
  return { ok: true, rank: board.findIndex((e) => e.id === entry.id) + 1, entries: board.slice(0, 50) };
}

module.exports = { clean, upsert, forLevel, answer, LEVELS };
