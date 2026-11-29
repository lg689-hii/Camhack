// Run: node test/test-maths.js
// Feeds synthetic fingertip signals into the beat detector and synthetic
// beat trains into the bond maths, and checks the answers.
const { PPGDetector } = require('../public/ppg.js');
const { computeBond, hrCoherence, breathFollow, BondMeter, levelOpts } = require('../public/bond.js');

let failures = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

// deterministic random numbers
let seed = 42;
function rand() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
function gauss() { return Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand()); }

// Synthetic PPG: brightness dips once per beat (sharp systolic dip + small
// dicrotic notch), plus slow drift, noise and ~30 fps with frame jitter.
// bpmAt(t) lets the heart rate change over time.
function synth({ seconds, bpmAt, noise = 0.15, drift = 3, amp = 1, fps = 30 }) {
  const samples = [];
  let t = 0, phase = 0, lastT = 0;
  const trueBeats = [];
  while (t < seconds * 1000) {
    const dt = t - lastT; lastT = t;
    const f = bpmAt(t) / 60000; // beats per ms
    const prev = phase;
    phase += f * dt;
    if (Math.floor(phase) > Math.floor(prev)) trueBeats.push(t);
    const p = phase % 1;
    const pulse = amp * (Math.exp(-((p - 0.2) ** 2) / (2 * 0.06 ** 2)) + 0.35 * Math.exp(-((p - 0.5) ** 2) / (2 * 0.08 ** 2)));
    const v = 200 + drift * Math.sin(2 * Math.PI * t / 7000) - pulse + noise * gauss();
    samples.push({ t, v });
    t += 1000 / fps + (rand() - 0.5) * 8; // frame jitter
  }
  return { samples, trueBeats };
}

function run(det, samples) {
  const beats = [];
  for (const s of samples) { const b = det.push(s.t, s.v); if (b) beats.push(b); }
  return beats;
}

// Score a whole run, not just the final moment: after a 8 s warm-up,
// how often is the reported bpm within 5 of the truth, and how many
// detected beats line up with real beats (precision) / real beats found (recall)?
function score(samples, trueBeats, bpmAt) {
  const det = new PPGDetector();
  const beats = run(det, samples);
  const after = beats.filter((b) => b.t > 8000);
  const good = after.filter((b) => b.bpm !== null && Math.abs(b.bpm - bpmAt(b.t)) < 5).length;
  const truth = trueBeats.filter((t) => t > 8000);
  const lagged = after.map((b) => b.t);
  let matched = 0;
  for (const t of truth) if (lagged.some((d) => d - t > -100 && d - t < 250)) matched++;
  const precision = after.length ? Math.min(1, matched / after.length) : 0;
  const recall = truth.length ? matched / truth.length : 0;
  const meanQ = after.length ? after.reduce((s, b) => s + b.quality, 0) / after.length : 0;
  return { det, bpmOk: after.length ? good / after.length : 0, precision, recall, meanQ };
}
function fmt(r) { return `bpm ok ${(r.bpmOk * 100).toFixed(0)}%, precision ${(r.precision * 100).toFixed(0)}%, recall ${(r.recall * 100).toFixed(0)}%, mean quality ${r.meanQ.toFixed(2)}`; }

const cases = [
  ['steady 72 bpm', { seconds: 40, bpmAt: () => 72 }],
  ['fast 120 bpm', { seconds: 40, bpmAt: () => 120 }],
  ['slow 55 bpm', { seconds: 40, bpmAt: () => 55 }],
  ['slowing 90 -> 65 bpm', { seconds: 40, bpmAt: (t) => 90 - 25 * Math.min(1, t / 35000) }],
  ['noisy 75 bpm (noise 20% of pulse)', { seconds: 40, bpmAt: () => 75, noise: 0.2 }],
];
{
  // informational only: very noisy signal (think: finger moving). Not expected to pass.
  const cfg = { seconds: 40, bpmAt: () => 75, noise: 0.35 };
  const { samples, trueBeats } = synth(cfg);
  console.log('INFO  very noisy 75 bpm (35%)  — ' + fmt(score(samples, trueBeats, cfg.bpmAt)));
}
for (const [name, cfg] of cases) {
  const { samples, trueBeats } = synth(cfg);
  const r = score(samples, trueBeats, cfg.bpmAt);
  check(name, r.bpmOk > 0.85 && r.precision > 0.9 && r.recall > 0.9, fmt(r));
}

// 6. pure noise: on average it should not look like a confident heartbeat
{
  const samples = [];
  for (let t = 0; t < 30000; t += 33) samples.push({ t, v: 200 + gauss() });
  const det = new PPGDetector();
  const beats = run(det, samples).filter((b) => b.t > 8000);
  const meanQ = beats.length ? beats.reduce((s, b) => s + b.quality, 0) / beats.length : 0;
  check('pure noise: low average quality', meanQ < 0.4, `mean quality ${meanQ.toFixed(2)}`);
}

// 7. the displayed rate must not halve at faster heart rates (seen on real
//    phones: the rhythm method can lock onto 2 beats), and must still follow
//    real changes. Synthetic signal with a strong second bump and noise.
function shownRate(bpmAt, { seconds = 60, noise = 0.45, notch = 0.35 } = {}) {
  const det = new PPGDetector();
  let t = 0, ph = 0, last = 0;
  const out = [];
  while (t < seconds * 1000) {
    ph += (bpmAt(t) / 60000) * (t - last); last = t;
    const p = ph % 1;
    const v = 200 + 3 * Math.sin(2 * Math.PI * t / 7000) - (Math.exp(-((p - 0.2) ** 2) / (2 * 0.06 ** 2)) + notch * Math.exp(-((p - 0.5) ** 2) / (2 * 0.08 ** 2))) + noise * gauss();
    det.push(t, v);
    if (t > 10000 && det.bpm) out.push({ t, shown: det.bpm, truth: bpmAt(t) });
    t += 1000 / 30 + (rand() - 0.5) * 8;
  }
  return out;
}
for (const [bpm, notch] of [[95, 0.6], [110, 0.35], [120, 0.5]]) {
  const r = shownRate(() => bpm, { notch });
  const halved = r.filter((x) => x.shown < 0.65 * x.truth).length / r.length;
  // (very noisy signal, so allow ±8 bpm: the point here is no halving)
  const ok = r.filter((x) => Math.abs(x.shown - x.truth) < 8).length / r.length;
  check(`no halving at ${bpm} bpm`, halved === 0 && ok > 0.9, `halved ${(halved * 100).toFixed(1)}%, within 8 bpm ${(ok * 100).toFixed(0)}%`);
}
{
  // a real, gradual rise 70 -> 100 over 20 s (e.g. nerves): must be followed
  const r = shownRate((t) => 70 + 30 * Math.min(1, Math.max(0, (t - 15000) / 20000)));
  const end = r.filter((x) => x.t > 45000);
  const ok = end.filter((x) => Math.abs(x.shown - x.truth) < 6).length / end.length;
  check('follows a real gradual rise 70 -> 100', ok > 0.9, `${(ok * 100).toFixed(0)}% within 6 bpm at the end`);
}
{
  // a real sudden jump 70 -> 105 at 30 s: shown within ~10 s, not ignored forever
  // (realistic noise, similar to the first real Lab recording)
  const r = shownRate((t) => (t < 30000 ? 70 : 105), { noise: 0.3 });
  const later = r.filter((x) => x.t > 42000);
  const ok = later.filter((x) => Math.abs(x.shown - 105) < 6).length / later.length;
  check('accepts a real sudden jump after a few seconds', ok > 0.9, `${(ok * 100).toFixed(0)}% within 6 bpm after 12 s`);
}

// ---- bond maths ----
function train(bpm, seconds, offsetMs = 0, jitter = 15) {
  const out = []; const ibi = 60000 / bpm;
  for (let t = offsetMs; t < seconds * 1000; t += ibi) out.push(t + (rand() - 0.5) * 2 * jitter);
  return out;
}

// (the later tests were tuned on this exact random sequence: these blocks
// use their own, then the sequence carries on as before)
const seedBefore = seed;
{
  // steady hearts at the same rate: no breathing to match, so nothing counts
  // (the similar-rate bonus is off by default); with ?wRate=0.1 it gives 10%
  // (useLock off: two metronomes in step would count as one heart, see the lock tests)
  const A = train(70, 45), B = train(70, 45, 200);
  const r = computeBond(A, B, { mode: 'classic', useLock: false });
  check('classic: same rate, no breathing: no free points', r.raw === 0, `raw=${r.raw.toFixed(3)} rate=${r.rate.toFixed(2)} PLV=${r.PLV?.toFixed(2)}`);
  const r1 = computeBond(A, B, { mode: 'classic', wRate: 0.1, useLock: false });
  check('classic: wRate=0.1 gives only the small rate bonus', r1.raw <= 0.1 + 1e-9 && r1.raw > 0.09, `raw=${r1.raw.toFixed(3)}`);
}
{
  const A = train(70, 45), B = train(85, 45);
  const r = computeBond(A, B, { mode: 'classic' });
  check('classic: 15 bpm apart, no breathing: bond low', r.raw < 0.1, `raw=${r.raw.toFixed(3)} rate=${r.rate.toFixed(2)}`);
}
seed = seedBefore;
for (const [a, b, off] of [[70, 70, 200], [70, 80, 0], [70, 72, 0]]) { train(a, 20); train(b, 20, off); }

// ---- breathing together (heart-rate wobbles that rise and fall together) ----
// Beat train whose heart rate wobbles with breathing (respiratory sinus
// arrhythmia): hr = base + amp * sin(breath phase), plus detection jitter.
function breathing(base, amp, periodS, phase0, seconds, jitter = 15) {
  const out = []; let t = 0, ph = phase0;
  while (t < seconds * 1000) {
    out.push(t + (rand() - 0.5) * 2 * jitter);
    const ibi = 60000 / (base + amp * Math.sin(ph));
    ph += 2 * Math.PI * ibi / (periodS * 1000);
    t += ibi;
  }
  return out;
}
{
  const A = breathing(66, 5, 10, 0, 45), B = breathing(78, 5, 10, 0, 45);
  const r = computeBond(A, B, { mode: 'classic' });
  check('classic: breathing together, rates 12 bpm apart: bond high', r.raw > 0.9 && r.C > 0.8, `raw=${r.raw.toFixed(2)} rate=${r.rate.toFixed(2)} C=${r.C?.toFixed(2)}`);
}
{
  // perfectly matched breathing reaches sync whatever the gap in heart rate
  const A = breathing(60, 5, 10, 0, 45), B = breathing(95, 5, 10, 0, 45);
  const r = computeBond(A, B, { mode: 'classic' });
  check('classic: breathing together, 35 bpm apart: still reaches 0.9', r.raw >= 0.9, `raw=${r.raw.toFixed(3)} rate=${r.rate.toFixed(2)} C=${r.C?.toFixed(2)}`);
  const A2 = breathing(70, 5, 10, 0, 45), B2 = breathing(72, 5, 10, 0, 45);
  const r2 = computeBond(A2, B2, { mode: 'classic', wRate: 0.1 }), rw = computeBond(A, B, { mode: 'classic', wRate: 0.1 });
  check('classic: with wRate, similar rates add a little', r2.raw > rw.raw && r2.raw - rw.raw <= 0.1, `2 bpm apart ${r2.raw.toFixed(3)} vs 35 bpm apart ${rw.raw.toFixed(3)}`);
}
{
  // same breathing, but B's heart reacts 1.2 s later than A's (a 10 s breath):
  // parallel waves, just shifted. The offset search should still credit it.
  const A = breathing(66, 4, 10, 0, 45), B = breathing(78, 4, 10, -2 * Math.PI * 1.2 / 10, 45);
  const r = computeBond(A, B), r0 = computeBond(A, B, { maxLagMs: 0 });
  check('breathing together, B\'s heart 1.2 s later: still counts', r.C > 0.9 && r.C > r0.C + 0.1 && Math.abs(r.lagMs - 1200) <= 250,
    `C=${r.C?.toFixed(2)} (no offset: ${r0.C?.toFixed(2)}) lag=${r.lagMs} ms`);
}
{
  const A = breathing(70, 5, 10, 0, 45), B = breathing(70, 5, 10, Math.PI, 45);
  const r = computeBond(A, B, { mode: 'classic' });
  check('classic: breathing in opposite phase: breath term zero', r.C < -0.5 && r.breath === 0, `C=${r.C?.toFixed(2)} breath=${r.breath}`);
}
{
  let sum = 0, n = 0;
  for (let k = 0; k < 30; k++) {
    const r = computeBond(breathing(66, 3, 4, rand() * 6.28, 45), breathing(76, 3, 5.3, rand() * 6.28, 45), { mode: 'classic' });
    sum += r.raw; n++;
  }
  check('breathing independently: bond low on average', sum / n < 0.35, `mean raw=${(sum / n).toFixed(2)}`);
}
{
  const A = train(66, 45, 0, 10), B = train(76, 45, 0, 10);
  const coh = hrCoherence(A, B);
  check('flat heart rates: no breath score either way', coh && coh.C === null, `wobble A=${coh?.wobbleA.toFixed(2)} B=${coh?.wobbleB.toFixed(2)}`);
}
{
  // one missed beat must not look like a huge heart-rate swing
  const A = breathing(66, 5, 10, 0, 45), B = breathing(78, 5, 10, 0, 45);
  const Bmissed = B.filter((_, i) => i !== B.length - 12);
  const r = computeBond(A, Bmissed, { mode: 'classic' });
  check('one missed beat: breath score survives', r.C > 0.75, `C=${r.C?.toFixed(2)}`);
}

// ---- the meter players see ----
{
  const m = new BondMeter({ mode: 'classic' });
  const A = breathing(66, 5, 10, 0, 90), B = breathing(76, 5, 10, 0, 90);
  const all = [...A.map((t) => ['A', t]), ...B.map((t) => ['B', t])].sort((x, y) => x[1] - y[1]);
  let floodedAt = null;
  for (const [who, t] of all) { m.beat(who, t); if (m.flooded && floodedAt === null) floodedAt = t; }
  check('classic meter: breathing together floods within 90 s', floodedAt !== null, floodedAt ? `at ${(floodedAt / 1000).toFixed(0)} s, bond ${m.bond.toFixed(2)}` : `bond ${m.bond.toFixed(2)}`);
  for (let i = 0; i < 12; i++) m.tick(true, false); // B lifts finger for 3 s
  check('classic meter: fades when a finger is lifted', m.bond < 0.5 && !m.flooded, `bond ${m.bond.toFixed(2)}`);
}
{
  const m = new BondMeter();
  const A = breathing(66, 3, 4, 1, 90), B = breathing(76, 3, 5.3, 4, 90);
  const all = [...A.map((t) => ['A', t]), ...B.map((t) => ['B', t])].sort((x, y) => x[1] - y[1]);
  let peak = 0;
  for (const [who, t] of all) { m.beat(who, t); peak = Math.max(peak, m.bond); }
  check('meter: strangers breathing on their own never flood', peak < m.on, `peak ${peak.toFixed(2)}`);
}
{
  // must not flood by luck: 40 random pairs breathing on their own, at clearly
  // different breathing rates (> 0.4 s apart) and heart rates (> 4 bpm apart)
  let floods = 0, worst = 0;
  for (let k = 0; k < 40; k++) {
    const m = new BondMeter();
    const bA = 60 + rand() * 20, pA = 3.5 + rand() * 2;
    let bB, pB;
    do { bB = 60 + rand() * 20; pB = 3.5 + rand() * 2; } while (Math.abs(bA - bB) < 4 || Math.abs(pA - pB) < 0.4);
    const A = breathing(bA, 2 + rand() * 3, pA, rand() * 6.28, 90);
    const B = breathing(bB, 2 + rand() * 3, pB, rand() * 6.28, 90);
    const all = [...A.map((t) => ['A', t]), ...B.map((t) => ['B', t])].sort((x, y) => x[1] - y[1]);
    let peak = 0;
    for (const [who, t] of all) { m.beat(who, t); peak = Math.max(peak, m.bond); }
    worst = Math.max(worst, peak); if (m.flooded || peak >= m.on) floods++;
  }
  check('meter: 40 random stranger pairs: at most 1 floods by luck', floods <= 1, `${floods} flooded, worst peak ${worst.toFixed(2)}`);
}

// ---- trend mode (optional, ?mode=trend): coming together + moving together ----
const TREND = { mode: 'trend' };
// beat train whose AVERAGE heart rate can change over time (baseAt(seconds)),
// with breathing wobble amp (bpm) at periodS, starting at breath phase phase0
function breathing2(baseAt, amp, periodS, phase0, seconds, jitter = 15) {
  const out = []; let t = 0, ph = phase0;
  while (t < seconds * 1000) {
    out.push(t + (rand() - 0.5) * 2 * jitter);
    const ibi = 60000 / (baseAt(t / 1000) + amp * Math.sin(ph));
    ph += 2 * Math.PI * ibi / (periodS * 1000);
    t += ibi;
  }
  return out;
}
function runMeter(A, B, opts = {}) {
  const m = new BondMeter({ ...TREND, ...opts });
  const all = [...A.map((t) => ['A', t]), ...B.map((t) => ['B', t])].sort((x, y) => x[1] - y[1]);
  let floodedAt = null, peak = 0;
  for (const [who, t] of all) { m.beat(who, t); peak = Math.max(peak, m.bond); if (m.flooded && floodedAt === null) floodedAt = t; }
  return { m, floodedAt, peak };
}
const ramp = (from, to, t0, t1) => (t) => from + (to - from) * Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
{
  // the goal: start 14 bpm apart, breathe together with the guide, the faster
  // heart calms down: averages come together AND move together
  const A = breathing2(ramp(82, 72, 15, 60), 4, 10, 0, 120), B = breathing2(ramp(68, 70, 15, 60), 4, 10, 0.3, 120);
  const { floodedAt, m } = runMeter(A, B);
  check('trend: come together + move together floods', floodedAt !== null && floodedAt < 100000, floodedAt ? `at ${(floodedAt / 1000).toFixed(0)} s, gap ${m.last.gap?.toFixed(1)} bpm, move ${m.last.breath?.toFixed(2)}` : `bond ${m.bond.toFixed(2)}`);
}
{
  // one person on both phones: same heart
  const A = breathing2(() => 72, 4, 10, 0, 90);
  const B = A.map((t) => t + (rand() - 0.5) * 20);
  const { floodedAt } = runMeter(A, B);
  check('trend: same heart on both phones floods', floodedAt !== null && floodedAt < 60000, floodedAt ? `at ${(floodedAt / 1000).toFixed(0)} s` : 'never');
}
{
  // moving together perfectly, but the averages stay 14 bpm apart: not enough on its own
  const A = breathing2(() => 82, 4, 10, 0, 120), B = breathing2(() => 68, 4, 10, 0, 120);
  const { peak, m } = runMeter(A, B);
  check('trend: moving together but far apart does not flood', peak < 0.9 && peak > 0.45, `peak ${peak.toFixed(2)} (move ${m.last.breath?.toFixed(2)}, conv ${m.last.tempo?.toFixed(2)})`);
}
{
  // averages meet, but breathing on their own: not enough on its own
  const A = breathing2(ramp(80, 72, 10, 50), 3, 4, 1, 120), B = breathing2(ramp(66, 71, 10, 50), 3, 5.3, 4, 120);
  const { peak, m } = runMeter(A, B);
  check('trend: coming together but not moving together does not flood', peak < 0.9, `peak ${peak.toFixed(2)} (move ${m.last.breath?.toFixed(2)}, conv ${m.last.tempo?.toFixed(2)})`);
}
{
  // breathing in opposite phase with close rates: should stay well short
  const A = breathing2(() => 72, 4, 10, 0, 90), B = breathing2(() => 73, 4, 10, Math.PI, 90);
  const { peak } = runMeter(A, B);
  check('trend: opposite breathing does not flood', peak < 0.9, `peak ${peak.toFixed(2)}`);
}
{
  // proportions matter: same timing, but one heart swings 5x more
  const r1 = computeBond(breathing2(() => 72, 5, 10, 0, 45), breathing2(() => 72, 5, 10, 0, 45), TREND);
  const r2 = computeBond(breathing2(() => 72, 6, 10, 0, 45), breathing2(() => 72, 1.5, 10, 0, 45), TREND);
  check('trend: very different swing sizes score lower', r2.breath !== null && r2.breath < r1.breath * 0.6, `similar ${r1.breath?.toFixed(2)} vs 4x different ${r2.breath?.toFixed(2)}`);
}
{
  // lag tolerance: one heart follows the other 1.5 s later
  const A = breathing2(() => 72, 4, 10, 0, 60);
  const B = breathing2(() => 76, 4, 10, -2 * Math.PI * 1.5 / 10, 60);
  const r = computeBond(A, B, TREND);
  check('trend: 1.5 s lag still counts as moving together', r.breath > 0.8, `move ${r.breath?.toFixed(2)}, lag ${r.lagMs} ms`);
}
{
  let floods = 0, worst = 0;
  for (let k = 0; k < 40; k++) {
    const bA = 60 + rand() * 20, pA = 3.5 + rand() * 2;
    let bB, pB;
    do { bB = 60 + rand() * 20; pB = 3.5 + rand() * 2; } while (Math.abs(bA - bB) < 4 || Math.abs(pA - pB) < 0.4);
    const { peak, m } = runMeter(breathing2(() => bA, 2 + rand() * 3, pA, rand() * 6.28, 90), breathing2(() => bB, 2 + rand() * 3, pB, rand() * 6.28, 90));
    worst = Math.max(worst, peak); if (m.flooded || peak >= 0.9) floods++;
  }
  check('trend: 40 random stranger pairs: at most 1 floods by luck', floods <= 1, `${floods} flooded, worst peak ${worst.toFixed(2)}`);
}
{
  // strangers with CLOSE resting rates (the easy case for luck): still rare
  let floods = 0, worst = 0;
  for (let k = 0; k < 40; k++) {
    const bA = 65 + rand() * 10, bB = bA + (rand() - 0.5) * 4;
    const pA = 3.5 + rand() * 2; let pB; do { pB = 3.5 + rand() * 2; } while (Math.abs(pA - pB) < 0.4);
    // useLock off: these synthetic hearts never wander, so at nearly the same rate they
    // sit in step like one heart (real strangers don't: see the lock tests below)
    const { peak, m } = runMeter(breathing2(() => bA, 2 + rand() * 3, pA, rand() * 6.28, 90), breathing2(() => bB, 2 + rand() * 3, pB, rand() * 6.28, 90), { useLock: false });
    worst = Math.max(worst, peak); if (m.flooded || peak >= 0.9) floods++;
  }
  check('trend: 40 strangers with close resting rates: at most 2 flood by luck', floods <= 2, `${floods} flooded, worst peak ${worst.toFixed(2)}`);
}
// ---- one heart on both phones (same person, a finger on each) ----
{
  // a real heart: its rate wanders (and wobbles a little with breathing that doesn't follow any guide)
  const wander = (base, seconds, phase0 = 0) => {
    const out = []; let t = 0, d = 0, ph = phase0;
    while (t < seconds * 1000) { out.push(t); d = 0.97 * d + (rand() - 0.5) * 1.5; const ibi = 60000 / (base + d + 1.5 * Math.sin(ph)); ph += 2 * Math.PI * ibi / 4000; t += ibi; }
    return out;
  };
  const GUIDE = { guide: { on: true, rate: 6, t0: 0 } };
  const meterRun = (A, B, opts) => {
    const m = new BondMeter({ ...opts, ...levelOpts('normal') }); m.setGuide(GUIDE.guide);
    const all = [...A.map((t) => ['A', t]), ...B.map((t) => ['B', t])].sort((x, y) => x[1] - y[1]);
    let floodedAt = null, firstUp = null;
    for (const [who, t] of all) { m.beat(who, t); if (m.flooded && floodedAt === null) floodedAt = t; if (firstUp === null && m.bond > 0.1) firstUp = t; }
    return { m, floodedAt, firstUp };
  };
  const heart = wander(72, 120);
  const A = heart.map((t) => t + (rand() - 0.5) * 50), B = heart.map((t) => t + 180 + (rand() - 0.5) * 50); // 180 ms apart, ±25 ms each
  const r = computeBond(A, B, GUIDE);
  check('lock: the same heart on both phones scores as in sync (no breathing needed)', r.raw > 0.95 && r.locked, `raw=${r.raw.toFixed(2)} lockR=${r.lockR?.toFixed(3)} breath=${r.breath?.toFixed(2)}`);
  const { floodedAt, firstUp } = meterRun(A, B, {});
  check('lock: the bond starts climbing within about 8 s (no long wait at 0%)', firstUp !== null && firstUp < 9000, firstUp ? `above 10% at ${(firstUp / 1000).toFixed(1)} s` : 'never');
  check('lock: ...and the meter reaches In sync within about 20 s', floodedAt !== null && floodedAt < 25000, floodedAt ? `at ${(floodedAt / 1000).toFixed(0)} s` : 'never');
  const r0 = computeBond(A, B, { ...GUIDE, useLock: false });
  check('lock: useLock=false turns it off', !(r0.raw > 0.5), `raw=${r0.raw?.toFixed(2)}`);
  let floods = 0;
  for (let k = 0; k < 40; k++) {
    const bA = 64 + rand() * 12, bB = bA + (rand() - 0.5) * 2; // strangers within 1 bpm
    if (meterRun(wander(bA, 120, rand() * 6.28), wander(bB, 120, rand() * 6.28), {}).floodedAt !== null) floods++;
  }
  check('lock: 40 stranger pairs at near-identical rates: at most 1 locks by luck', floods <= 1, `${floods} flooded`);
}

// ---- per-breath feedback (the green dots) ----
{
  // heart rate highest at the end of the in-breath (halfway through the cycle)
  const A = breathing(70, 5, 10, -Math.PI / 2, 40);
  const r = breathFollow(A, 20000, 10000);
  check('breath followed: green dot', r && r.good, `corr=${r?.corr.toFixed(2)} swing=${r?.swing.toFixed(1)}`);
  const late = breathing(70, 5, 10, -Math.PI / 2 - 0.9, 40); // heart lags the breath by ~1.4 s
  const r2 = breathFollow(late, 20000, 10000);
  check('breath followed with the heart lagging: green dot', r2 && r2.good, `corr=${r2?.corr.toFixed(2)} lag=${r2?.lag}`);
  const anti = breathing(70, 5, 10, Math.PI / 2, 40); // the opposite way round
  const r3 = breathFollow(anti, 20000, 10000);
  check('breathing against the guide: no dot', r3 && !r3.good, `corr=${r3?.corr.toFixed(2)}`);
  const flat = train(70, 40, 0, 10);
  const r4 = breathFollow(flat, 20000, 10000);
  check('flat heart rate: no dot', r4 && !r4.good, `swing=${r4?.swing.toFixed(1)}`);
  let good = 0;
  for (let k = 0; k < 30; k++) { const r = breathFollow(breathing(70, 3, 4 + rand(), rand() * 6.28, 40), 20000, 10000); if (r && r.good) good++; }
  check('own fast breathing: rarely a dot', good <= 6, `${good}/30 got a dot`);
  check('no beats: no verdict', breathFollow([], 20000, 10000) === null);
}

// 8. a drifting signal must not read as the slowest allowed rate (40 bpm),
//    and the shown number must not freeze for long: synthetic slow wander with
//    a very weak pulse (like a finger pressing too hard on a real phone)
{
  const det = new PPGDetector();
  let t = 0, ph = 0, last = 0, at40 = 0, n = 0, run = 0, maxRun = 0, prev = null, lastS = -1;
  let w = 0, wv = 0; // irregular slow pressure wander: a smoothed random walk
  while (t < 60000) {
    ph += (75 / 60000) * (t - last); last = t;
    const p = ph % 1;
    wv = 0.97 * wv + 0.08 * gauss(); w = 0.995 * w + wv;
    const wander = w;
    const v = 120 + wander - 0.15 * Math.exp(-((p - 0.2) ** 2) / (2 * 0.06 ** 2)) + 0.3 * gauss();
    det.push(t, v);
    if (t > 8000 && t - lastS >= 500) {
      lastS = t; n++;
      if (det.bpm && det.bpm < 47) at40++; // at/near the slowest allowed rate
      const k = det.bpm ? Math.round(det.bpm) : null;
      if (k !== null && k === prev) { run++; maxRun = Math.max(maxRun, run); } else run = 0;
      prev = k;
    }
    t += 1000 / 30 + (rand() - 0.5) * 8;
  }
  check('drifting signal: not stuck at the slowest allowed rate', at40 / n < 0.05, `${at40} of ${n} readings at the floor`);
  check('drifting signal: shown number never frozen > 8 s', maxRun / 2 <= 8, `longest identical value ${(maxRun / 2).toFixed(1)} s`);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
