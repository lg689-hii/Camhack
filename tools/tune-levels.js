// tune-levels.js — how long does winning take at each difficulty level?
// Simulated pairs (synthetic beats, not real people): each person's heart rate
// wobbles with their breathing (RSA, 2-5 bpm), with beat-detection jitter.
//   together: both start on their own breathing pace and are drawn onto the
//             6/min guide over ~20-40 s (like people following the circle)
//   apart:    each keeps their own pace the whole time (should not win)
// Prints the median / 90th percentile time to win and how many pairs won.
//   node tools/tune-levels.js [--pairs=60] [--minutes=4]
// Real recordings are the better test: npm run analyse -- file.jsonl --level=normal
const Bond = require('../public/bond.js');

const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
const PAIRS = Number(flags.pairs) || 60, SECONDS = (Number(flags.minutes) || 4) * 60;

let seed = 7;
const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };

// one person: beat times (ms) over SECONDS
function person(follow) {
  const base = 58 + rand() * 30, amp = 2 + rand() * 3, own = 3.5 + rand() * 3; // own breath (s)
  const guideS = 10, lagS = 0.5 + rand() * 1.5, joinS = 20 + rand() * 20;
  const beats = [];
  let t = 0, psi = rand();
  while (t < SECONDS * 1000) {
    beats.push(t + (rand() - 0.5) * 40);
    const pull = follow ? Math.max(0, Math.min(1, (t / 1000 - 5) / joinS)) : 0;
    const period = own + (guideS - own) * pull;
    // the guide's phase (shifted by this heart's lag), blended in as they follow it
    const target = ((t / 1000 - lagS) / guideS) % 1;
    let d = target - (psi % 1); if (d > 0.5) d -= 1; if (d < -0.5) d += 1;
    const hr = base + amp * Math.sin(2 * Math.PI * psi) + (rand() - 0.5) * 1.5;
    const ibi = 60000 / hr;
    psi += ibi / 1000 / period + (follow ? 0.08 * pull * d * ibi / 1000 : 0);
    t += ibi;
  }
  return beats;
}

function run(levelName, follow) {
  const m = new Bond.BondMeter(Bond.levelOpts(levelName));
  const A = person(follow), B = person(follow);
  const evs = A.map((t) => [t, 'A']).concat(B.map((t) => [t, 'B'])).sort((x, y) => x[0] - y[0]);
  let i = 0;
  for (let now = 0; now < SECONDS * 1000; now += 250) {
    while (i < evs.length && evs[i][0] <= now) { m.beat(evs[i][1], evs[i][0]); i++; }
    m.tick(true, true, 250);
    if (m.won) return now / 1000;
  }
  return null;
}

const q = (xs, p) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
console.log(`${PAIRS} simulated pairs per row, ${SECONDS / 60} min each\n`);
console.log('level   | breathing together: won  median  90%   | breathing apart: won by luck');
for (const name of Object.keys(Bond.LEVELS)) {
  const t = [], a = [];
  for (let k = 0; k < PAIRS; k++) { const x = run(name, true); if (x !== null) t.push(x); }
  for (let k = 0; k < PAIRS; k++) { const x = run(name, false); if (x !== null) a.push(x); }
  const f = (x) => (x === null ? '  -' : String(Math.round(x)).padStart(4) + ' s');
  console.log(`${name.padEnd(7)} |              ${String(t.length).padStart(3)}/${PAIRS}  ${f(q(t, 0.5))}  ${f(q(t, 0.9))} |  ${a.length}/${PAIRS}`);
}
