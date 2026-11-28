// tools/runs.js — compare runs exported from the big screen (Runs → Download).
//
//   node tools/runs.js heart-sync-runs-*.json            table of runs + what held them back
//   node tools/runs.js runs.json --cFull=0.6 --on=0.8     also replay every run with these settings
//   node tools/runs.js runs.json --csv > runs.csv         one row per run, for a spreadsheet
//
// Accepts files holding one run or a list of runs. Runs that appear in several
// files (same id) are counted once.
const fs = require('fs');
const RunLog = require('../public/runlog.js');

const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith('--'));
if (!files.length) { console.error('usage: node tools/runs.js <runs.json> [more.json ...] [--cFull=0.6 ...] [--csv]'); process.exit(1); }
const flags = {};
for (const a of args) if (a.startsWith('--')) { const [k, v] = a.slice(2).split('='); flags[k] = v === undefined ? true : v; }
const custom = {};
if (flags.level) Object.assign(custom, require('../public/bond.js').levelOpts(flags.level));
for (const k of ['wRate', 'sigmaRate', 'sigma', 'wR', 'wP', 'cFull', 'minWobble', 'rate', 'on', 'off', 'fade']) if (k in flags) custom[k] = Number(flags[k]);
if ('window' in flags) custom.windowMs = Number(flags.window) * 1000;

const byId = new Map();
for (const f of files) {
  const data = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const run of Array.isArray(data) ? data : [data]) if (run && run.samples) byId.set(run.id, run);
}
let runs = [...byId.values()].sort((a, b) => a.meta.startedAt.localeCompare(b.meta.startedAt));
if (!flags.demo) runs = runs.filter((r) => !r.meta.sim);
// recompute, so runs from older versions get the current analysis
for (const r of runs) { r.summary = RunLog.summarise(r); r.whatIf = RunLog.whatIf(r); }

if (flags.csv) { process.stdout.write(RunLog.toCSV(runs)); process.exit(0); }
if (!runs.length) { console.log('No real runs found (demo runs are skipped; add --demo to include them).'); process.exit(0); }

const p = (x) => (x === null || x === undefined ? '  –' : String(Math.round(x * 100)).padStart(3) + '%');
const n = (x, d = 2) => (x === null || x === undefined ? '   –' : x.toFixed(d).padStart(5));
const hasCustom = Object.keys(custom).length > 0;

console.log(`${runs.length} run(s)\n`);
console.log('start              len   peak  sync  main blocker            C med/need  wobble A/B   followed A/B  gap  felt' + (hasCustom ? '   custom peak/sync' : ''));
for (const r of runs) {
  const s = r.summary;
  const len = `${Math.floor(s.seconds / 60)}:${String(s.seconds % 60).padStart(2, '0')}`;
  let line = `${r.meta.startedAt.slice(0, 16).replace('T', ' ')}  ${len.padStart(5)}  ${p(s.maxBond)} ${String(s.inSyncSeconds).padStart(4)}s  ${s.verdict.padEnd(22)} ${n(s.C.median)}/${n(s.C.needed)}  ${n(s.wobble.A, 1)}/${n(s.wobble.B, 1)}  ${p(s.breathHits.A)}/${p(s.breathHits.B)}  ${n(s.rateGapMedian, 0)}  ${(r.feedback.feltInSync || '–').padEnd(5)}`;
  if (hasCustom) { const c = RunLog.replay(r, custom); line += `  ${p(c.maxBond)} ${c.inSyncSeconds}s`; }
  console.log(line);
}

// where the time went, over all runs
const tot = {}; let all = 0;
for (const r of runs) for (const [k, v] of Object.entries(r.summary.share)) { tot[k] = (tot[k] || 0) + v * r.summary.seconds; all += v * r.summary.seconds; }
console.log('\nWhere the time went (all runs):');
for (const [k, v] of Object.entries(tot).sort((a, b) => b[1] - a[1])) if (v > 0) console.log(`  ${RunLog.LABEL[k].padEnd(22)} ${p(v / all)}`);
const counts = {};
for (const r of runs) counts[r.summary.main] = (counts[r.summary.main] || 0) + 1;
const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
console.log(`\nMost common blocker: ${RunLog.LABEL[top]} (${counts[top]} of ${runs.length} runs)\n  ${RunLog.ADVICE[top]}`);

// which settings would have got more runs into sync
console.log('\nSame beats, other settings (runs reaching sync · median peak):');
const variants = RunLog.VARIANTS.concat(hasCustom ? [['your flags', custom]] : []);
for (const [name, o] of variants) {
  const res = runs.map((r) => RunLog.replay(r, o));
  const reach = res.filter((x) => x.inSyncSeconds > 0).length;
  const peaks = res.map((x) => x.maxBond).sort((a, b) => a - b);
  console.log(`  ${name.padEnd(20)} ${String(reach).padStart(3)} of ${runs.length}   ${p(peaks[peaks.length >> 1])}`);
}

// does the meter agree with how it felt?
const felt = runs.filter((r) => r.feedback.feltInSync);
if (felt.length) {
  console.log('\nFelt vs measured (median peak bond):');
  for (const v of ['yes', 'a bit', 'no']) {
    const g = felt.filter((r) => r.feedback.feltInSync === v).map((r) => r.summary.maxBond).sort((a, b) => a - b);
    if (g.length) console.log(`  felt "${v}"`.padEnd(14) + ` ${g.length} run(s)   peak ${p(g[g.length >> 1])}`);
  }
}
