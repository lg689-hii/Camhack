// Run: node test/test-fx.js
// The heart pictures (hearts-fx.js HeartClock): with no bond they beat with
// the real hearts; at full bond two different heart rates beat as one.
const { HeartClock } = require('../public/hearts-fx.js');
let failures = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

function run(bpmA, bpmB, target, seconds = 90) {
  const clock = new HeartClock();
  const vis = { A: [], B: [] }, real = { A: [], B: [] };
  clock.onBeat = (k) => vis[k].push(t);
  let t = 0;
  const next = { A: 300, B: 700 };
  const ibi = { A: 60000 / bpmA, B: 60000 / bpmB };
  let together = 0, n = 0;
  for (; t < seconds * 1000; t += 16) {
    for (const k of ['A', 'B']) {
      if (t >= next[k]) { clock.beat(k, next[k]); real[k].push(next[k]); next[k] += ibi[k] * (1 + 0.03 * Math.sin(next[k] / 2000)); }
    }
    clock.step(t, target);
    if (t > 30000) { together += clock.together(); n++; }
  }
  return { vis, real, together: together / n, clock };
}

// 1. no bond: each picture follows its own heart
{
  const r = run(64, 78, 0);
  const rate = (b) => 60000 * (b.length - 1) / (b[b.length - 1] - b[0]);
  check('w=0: A picture beats at A\'s rate', Math.abs(rate(r.vis.A.filter((x) => x > 20000)) - 64) < 2, rate(r.vis.A.filter((x) => x > 20000)).toFixed(1));
  check('w=0: B picture beats at B\'s rate', Math.abs(rate(r.vis.B.filter((x) => x > 20000)) - 78) < 2, rate(r.vis.B.filter((x) => x > 20000)).toFixed(1));
  // each picture beat lands close to a real beat
  const errs = r.vis.A.filter((x) => x > 20000).map((v) => Math.min(...r.real.A.map((x) => Math.abs(x - v))));
  errs.sort((a, b) => a - b);
  check('w=0: picture beats land on the real beats', errs[errs.length >> 1] < 60, `median ${errs[errs.length >> 1].toFixed(0)} ms`);
  check('w=0: different rates do not look together', r.together < 0.75, r.together.toFixed(2));
}
// 2. full bond: two different rates beat as one
{
  const r = run(64, 78, 1);
  const rate = (b) => 60000 * (b.length - 1) / (b[b.length - 1] - b[0]);
  const ra = rate(r.vis.A.filter((x) => x > 30000)), rb = rate(r.vis.B.filter((x) => x > 30000));
  check('w=1: both pictures beat at the shared rate', Math.abs(ra - rb) < 0.5 && Math.abs(ra - 71) < 2.5, `${ra.toFixed(1)} / ${rb.toFixed(1)} bpm`);
  check('w=1: and at the same moment', r.together > 0.95, r.together.toFixed(3));
  // no skipped or doubled beats: smooth intervals
  const iv = []; const vb = r.vis.A.filter((x) => x > 30000);
  for (let i = 1; i < vb.length; i++) iv.push(vb[i] - vb[i - 1]);
  check('w=1: no jumps (all intervals 650-1050 ms)', iv.every((d) => d > 650 && d < 1050), `${Math.min(...iv).toFixed(0)}-${Math.max(...iv).toFixed(0)} ms`);
}
// 3. a heart that stops beating fades out
{
  const clock = new HeartClock();
  for (let t = 0; t < 5000; t += 800) clock.beat('A', t);
  for (let t = 0; t < 12000; t += 16) clock.step(t, 0);
  check('a quiet heart fades out', clock.h.A.amp < 0.05, clock.h.A.amp.toFixed(3));
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
