// Tests for the guide-rhythm scoring (bond.js mode 'guide').
// Simulated people: heart rate = resting rate + swing * (breathing wave) + noise.
const assert = require('assert');
const Bond = require('../public/bond.js');

let seed = 11;
const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
const G = { on: true, rate: 6, t0: 0 };

// follow: breathes with the guide (heart lags the breath by lagS); otherwise own pace
function person({ base, swing, follow, lagS = 1.5, pace = 14, phase = 0, seconds = 120, glitch = false }) {
  const beats = [], bad = []; let t = 0, ph = phase;
  while (t < seconds * 1000) {
    const wave = follow ? Math.sin(2 * Math.PI * (G.rate / 60) * (t / 1000 - lagS)) : Math.sin(ph);
    const ibi = 60000 / (base + swing * wave + gauss());
    let tb = t + (rand() - 0.5) * 40, isBad = false;
    if (glitch && (t / 1000) % 15 < 3) { tb += (rand() - 0.5) * 400; isBad = true; }
    beats.push(tb); bad.push(isBad);
    ph += 2 * Math.PI * (pace / 60) * ibi / 1000; t += ibi;
  }
  return { beats, bad };
}
function play(A, B, { level = 'normal', guide = G, ...opts } = {}) {
  const m = new Bond.BondMeter({ ...Bond.levelOpts(level), ...opts });
  m.setLevel(level); m.setGuide(guide);
  const ev = [...A.beats.map((t, i) => ['A', t, A.bad[i]]), ...B.beats.map((t, i) => ['B', t, B.bad[i]])].sort((x, y) => x[1] - y[1]);
  let tick = 0, wonAt = null;
  for (const [w, t, bad] of ev) {
    while (tick + 250 <= t) { tick += 250; m.tick(true, true, 250); if (m.won && wonAt === null) wonAt = tick; }
    m.beat(w, t, bad);
  }
  return { m, wonAt };
}
const rb = () => 62 + rand() * 25;
let fails = 0;
function check(name, fn) { try { fn(); console.log('ok  ', name); } catch (e) { fails++; console.log('FAIL', name, '-', e.message); } }

check('guide fit finds the rhythm, swing and timing of one follower', () => {
  const p = person({ base: 70, swing: 6, follow: true, lagS: 0, seconds: 60 });
  const s = Bond.hrSeries(p.beats);
  const f = Bond.guideFit(s, G, { ...Bond.DEFAULTS }, s[s.length - 1].t);
  assert(f.share > 0.7, 'share ' + f.share);
  assert(Math.abs(f.swing - 6) < 1.5, 'swing ' + f.swing);
});
check('default mode is guide; it falls back to classic with the guide off', () => {
  const A = person({ base: 70, swing: 5, follow: true }), B = person({ base: 75, swing: 5, follow: true });
  assert.strictEqual(Bond.DEFAULTS.mode, 'guide');
  const off = play(A, B, { guide: { on: false } });
  assert.strictEqual(off.m.last.mode, 'classic');
  const on = play(A, B);
  assert.strictEqual(on.m.last.mode, 'guide');
  assert(on.m.last.guideMode);
});
check('pairs who follow the guide win within 90 s (at least 36 of 40)', () => {
  let won = 0;
  for (let k = 0; k < 40; k++) {
    const r = play(person({ base: rb(), swing: 4 + rand() * 4, follow: true, lagS: 0.5 + rand() * 2.5 }), person({ base: rb(), swing: 4 + rand() * 4, follow: true, lagS: 0.5 + rand() * 2.5 }));
    if (r.wonAt !== null && r.wonAt < 90000) won++;
  }
  assert(won >= 36, `${won}/40`);
});
check('movement bursts flagged as bad beats do not stop a following pair', () => {
  let won = 0;
  for (let k = 0; k < 20; k++) if (play(person({ base: rb(), swing: 5, follow: true, glitch: true }), person({ base: rb(), swing: 5, follow: true, glitch: true })).wonAt !== null) won++;
  assert(won >= 18, `${won}/20`);
});
check('strangers breathing at their own pace never sync (0 of 150)', () => {
  let won = 0;
  for (let k = 0; k < 150; k++) if (play(person({ base: rb(), swing: 2 + rand() * 3, follow: false, pace: 11 + rand() * 6, phase: rand() * 6 }), person({ base: rb(), swing: 2 + rand() * 3, follow: false, pace: 11 + rand() * 6, phase: rand() * 6 })).wonAt !== null) won++;
  assert.strictEqual(won, 0);
});
check('only one person following never syncs', () => {
  for (let k = 0; k < 30; k++) assert.strictEqual(play(person({ base: rb(), swing: 6, follow: true }), person({ base: rb(), swing: 3, follow: false, pace: 12 + rand() * 4, phase: rand() * 6 })).wonAt, null);
});
check('breathing in opposite halves of the guide never syncs', () => {
  for (let k = 0; k < 20; k++) assert.strictEqual(play(person({ base: rb(), swing: 6, follow: true, lagS: 1 }), person({ base: rb(), swing: 6, follow: true, lagS: 6 })).wonAt, null);
});
check('?mode=classic still scores the classic way with the guide on', () => {
  const r = play(person({ base: 70, swing: 5, follow: true }), person({ base: 72, swing: 5, follow: true }), { mode: 'classic' });
  assert.strictEqual(r.m.last.mode, 'classic');
});
check('bad beats are not stored', () => {
  const m = new Bond.BondMeter({}); m.beat('A', 1000); m.beat('A', 1800, true); m.beat('A', 2600);
  assert.deepStrictEqual(m.beats.A, [1000, 2600]);
});
check('guide scoring uses the configured delay tolerance', () => {
  const A = person({ base: 68, swing: 6, follow: true, lagS: 0.9 });
  const B = person({ base: 78, swing: 6, follow: true, lagS: 2.3 });
  assert(play(A, B).wonAt !== null);
  assert.strictEqual(play(A, B, Bond.lagOptions(new URLSearchParams('maxLag=0'))).wonAt, null);
});
check('guide delay tolerance cannot align opposite breaths', () => {
  const A = person({ base: 68, swing: 6, follow: true, lagS: 1 });
  const B = person({ base: 78, swing: 6, follow: true, lagS: 6 });
  const opts = Bond.lagOptions(new URLSearchParams('maxLag=60'));
  assert.strictEqual(play(A, B, opts).wonAt, null);
});
if (fails) { console.log(fails + ' failed'); process.exit(1); } else console.log('all passed');
