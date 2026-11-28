// node test/test-runlog.js — the run log's diagnosis on synthetic runs
const RunLog = require('../public/runlog.js');
let fail = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`); if (!ok) fail++; };

// two hearts, 8 bpm apart, each with its own breathing wobble (not shared)
function fakeRun(wobbleA, wobbleB, sharedBreath, seconds = 120, mode = 'classic') {
  const rec = new RunLog.Recorder({});
  const meterOpts = { mode };
  if (rec.run && rec.run.meta) rec.run.meta.settings = { ...(rec.run.meta.settings || {}), mode };
  const t0 = 1e6;
  for (const [k, base, amp, period, ph] of [['A', 64, wobbleA, 10000, 0], ['B', 72, wobbleB, sharedBreath ? 10000 : 13700, sharedBreath ? 0 : 1.3]]) {
    let t = t0;
    while (t < t0 + seconds * 1000) {
      const bpm = base + amp * Math.sin(2 * Math.PI * t / period + ph);
      t += 60000 / bpm;
      rec.beat(k, t, bpm, 0.9);
    }
  }
  // rebuild the per-second samples from a replay, like the display does live
  const { Bond } = { Bond: require('../public/bond.js') };
  const m = new Bond.BondMeter(meterOpts);
  const evs = [];
  for (const k of ['A', 'B']) for (const b of rec.run.beats[k]) evs.push([b[0], k]);
  evs.sort((a, b) => a[0] - b[0]);
  let i = 0;
  for (let s = 1; s <= seconds; s++) {
    while (i < evs.length && evs[i][0] <= t0 + s * 1000) { m.beat(evs[i][1], evs[i][0]); i++; }
    const L = m.last;
    rec.run.samples.push({ t: s, bond: m.bond, raw: L.raw, tempo: L.tempo, breath: L.breath, R: L.R, PLV: L.PLV, C: L.C, fA: L.fA, fB: L.fB,
      wobA: L.wobbleA, wobB: L.wobbleB, span: L.spanMs, liveA: true, liveB: true, flooded: m.flooded });
  }
  return rec.finish('test');
}

let r = fakeRun(0.2, 0.2, false);
check('flat heart rates -> "too flat"', r.summary.main === 'flat', r.summary.verdict);
r = fakeRun(3, 3, false);
check('wobbling but not together -> "breathing not matched"', r.summary.main === 'lowC', r.summary.verdict + ' C ' + r.summary.C.median);
r = fakeRun(3, 3, true);
check('breathing together -> in sync', r.summary.main === 'ok' && r.summary.inSyncSeconds > 0, r.summary.verdict);
r = fakeRun(3, 3, true, 120, 'trend');
check('trend mode: breathing together but 8 bpm apart -> "averages too far apart"', r.summary.main === 'far', r.summary.verdict);
check('what-if replays every variant', r.whatIf.length === RunLog.VARIANTS.length);
check('CSV has a header and one row', RunLog.toCSV([r]).trim().split('\n').length === 2);
console.log(fail ? `\n${fail} failed` : '\nall passed');
process.exit(fail ? 1 : 0);
