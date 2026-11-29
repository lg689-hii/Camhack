// tools/analyse.js — re-run the bond maths over a recorded session, with any settings.
//
//   node tools/analyse.js recordings/<file>.jsonl
//   node tools/analyse.js recordings/<file>.jsonl --sigma=6 --cFull=0.8 --on=0.85
//   node tools/analyse.js recordings/<file>.jsonl --redetect     use beats re-detected from the raw camera samples
//   node tools/analyse.js recordings/<file>.jsonl --every=2      print a line every 2 s (default 5)
//   node tools/analyse.js recordings/<file>.jsonl --round=2      only round 2 (rounds are marked with N on the display)
//
// Settings: level (gentle|normal|deep), hold (s), wRate, sigmaRate, cFull, minWobble, window (s), maxLag (s), breath=0, rate, on, off, fade (see public/bond.js)
const fs = require('fs');
const { BondMeter } = require('../public/bond.js');
const { PPGDetector } = require('../public/ppg.js');

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (!file) { console.error('usage: node tools/analyse.js <recording.jsonl> [--sigma=6 ...]'); process.exit(1); }
const flags = {};
for (const a of args) if (a.startsWith('--')) { const [k, v] = a.slice(2).split('='); flags[k] = v === undefined ? true : v; }

const opts = {};
// --level=gentle|normal|deep: the difficulty presets (on, off, rate, holdMs, cFull), before any other flags
if (flags.level) Object.assign(opts, require('../public/bond.js').levelOpts(flags.level));
if ('hold' in flags) opts.holdMs = Number(flags.hold) * 1000;
for (const k of ['wRate', 'sigmaRate', 'sigma', 'wR', 'wP', 'cFull', 'minWobble', 'rate', 'on', 'off', 'fade']) if (k in flags) opts[k] = Number(flags[k]);
if ('window' in flags) opts.windowMs = Number(flags.window) * 1000;
if ('maxLag' in flags) opts.maxLagMs = Number(flags.maxLag) * 1000;   // --maxLag=0: compare the waves at the same moment only
if (flags.breath === '0') opts.useBreath = false;
const every = Number(flags.every || 5) * 1000;

// ---- read and split into rounds at each mark
// (a message resent after a reconnect can be in the file twice: keep one per sid/seq)
const seenSeq = new Set();
const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  .filter((e) => { if (!e.sid || !e.seq) return true; const k = e.sid + ':' + e.seq; if (seenSeq.has(k)) return false; seenSeq.add(k); return true; });
if ('mode' in flags) opts.mode = flags.mode; // --mode=guide|classic|trend
const rounds = [{ label: 'start', entries: [] }];
for (const e of lines) {
  if (e.type === 'mark') rounds.push({ label: e.label, entries: [] });
  else rounds[rounds.length - 1].entries.push(e);
}

// re-detect beats from the raw brightness samples, exactly as the phone does
// (both colour channels, keep whichever is cleaner, reset when the finger lifts)
function redetect(samples) {
  const det = { r: new PPGDetector(), g: new PPGDetector() };
  let channel = 'g', finger = false;
  const beats = [];
  for (const [t, r, g, b] of samples) {
    const nowFinger = r > 40 && r > 1.6 * g && r > 1.6 * b;
    if (nowFinger !== finger) { finger = nowFinger; if (!finger) { det.r.reset(); det.g.reset(); } }
    if (!finger) continue;
    const br = det.r.push(t, r), bg = det.g.push(t, g);
    if (det.r.quality > det.g.quality + 0.15) channel = 'r';
    else if (det.g.quality > det.r.quality + 0.15) channel = 'g';
    const beat = channel === 'r' ? br : bg;
    if (beat && beat.bpm) beats.push({ t: beat.t, bpm: beat.bpm, quality: beat.quality });
  }
  return beats;
}

const bar = (x, w = 20) => { const n = Math.round(Math.max(0, Math.min(1, x ?? 0)) * w); return '█'.repeat(n) + '·'.repeat(w - n); };
const f = (x, d = 2) => (x === null || x === undefined ? '  - ' : x.toFixed(d).padStart(4));

rounds.forEach((round, i) => {
  if (flags.round !== undefined && Number(flags.round) !== i) return;
  const recorded = { A: [], B: [] }, samples = { A: [], B: [] };
  for (const e of round.entries) {
    if (e.type === 'beat' && recorded[e.player]) recorded[e.player].push({ t: e.t, bpm: e.bpm, quality: e.quality, moved: !!e.moved });
    if (e.type === 'samples' && samples[e.player]) samples[e.player].push(...e.data);
  }
  for (const k of ['A', 'B']) { samples[k].sort((a, b) => a[0] - b[0]); recorded[k].sort((a, b) => a.t - b.t); }
  // the breathing guide as it was at each moment (mode 'guide' listens for it)
  const guides = lines.filter((e) => e.type === 'guide').map((e) => ({ at: e.t0 ?? e.ts, g: e }));
  const redet = { A: redetect(samples.A), B: redetect(samples.B) };
  const use = flags.redetect ? redet : recorded;
  if (!recorded.A.length && !recorded.B.length && !redet.A.length && !redet.B.length) return;

  console.log(`\n=== round ${i}: ${round.label} ===`);
  for (const k of ['A', 'B']) {
    const mean = (bs) => (bs.length ? (bs.reduce((s, b) => s + b.bpm, 0) / bs.length).toFixed(1) : '-');
    const meanQ = (bs) => (bs.length ? (bs.reduce((s, b) => s + b.quality, 0) / bs.length).toFixed(2) : '-');
    console.log(`player ${k}: ${recorded[k].length} beats live (mean ${mean(recorded[k])} bpm, quality ${meanQ(recorded[k])})` +
      (samples[k].length ? ` · ${samples[k].length} raw samples → ${redet[k].length} beats re-detected (mean ${mean(redet[k])} bpm, quality ${meanQ(redet[k])})` : ' · no raw samples'));
  }

  // replay through the same meter the display uses, in beat-time order,
  // with a 250 ms tick for "is this heart still live?"
  const events = [...use.A.map((b) => ['A', b.t, b.moved]), ...use.B.map((b) => ['B', b.t, b.moved])].sort((x, y) => x[1] - y[1]);
  if (!events.length) return;
  const meter = new BondMeter(opts);
  const lastBeat = { A: -1e15, B: -1e15 };
  const t0 = events[0][1], tEnd = events[events.length - 1][1];
  let nextTick = t0 + 250, nextPrint = t0, ei = 0;
  let peak = 0, floodAt = null, floodMs = 0, wonAt = null;
  console.log('   time  bpm A  bpm B |  rate (PLV) | together (C) |  raw  | bond');
  for (let t = t0; t <= tEnd + 250; t = nextTick, nextTick += 250) {
    while (ei < events.length && events[ei][1] <= t) {
      const [who, bt, moved] = events[ei++];
      let g = null; for (const x of guides) if (x.at <= bt) g = x.g;
      if (g !== meter._g) { meter._g = g; meter.setGuide(g); }
      meter.beat(who, bt, !!moved); lastBeat[who] = bt;
    }
    meter.tick(t - lastBeat.A < 3000, t - lastBeat.B < 3000);
    peak = Math.max(peak, meter.bond);
    if (meter.flooded) { floodMs += 250; if (floodAt === null) floodAt = t - t0; }
    if (meter.won && wonAt === null) wonAt = t - t0;
    if (t >= nextPrint) {
      nextPrint += every;
      const L = meter.last;
      console.log(`${((t - t0) / 1000).toFixed(0).padStart(5)}s  ${f(L.fA, 0).padStart(5)}  ${f(L.fB, 0).padStart(5)} | ${f(L.mode === 'trend' ? L.tempo : L.rate)} (${f(L.PLV)}) | ${f(L.breath)} (${f(L.C)}) | ${f(L.raw)}  | ${bar(meter.bond)} ${(meter.bond * 100).toFixed(0).padStart(3)}%${meter.flooded ? '  IN SYNC' : ''}`);
    }
  }
  console.log(`peak bond ${(peak * 100).toFixed(0)}% · ` +
    (floodAt === null ? 'never reached IN SYNC' : `IN SYNC after ${(floodAt / 1000).toFixed(0)} s, for ${(floodMs / 1000).toFixed(0)} s in total`) +
    (wonAt === null ? ` · not won (needs ${(meter.holdMs / 1000).toFixed(0)} s in a row)` : ` · WON after ${(wonAt / 1000).toFixed(0)} s (held ${(meter.holdMs / 1000).toFixed(0)} s)`) +
    ` · over ${((tEnd - t0) / 1000).toFixed(0)} s`);
});
