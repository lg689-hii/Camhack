// Run: node test/test-lab.js
// Checks the one-phone test page's analysis on synthetic recordings.
const L = require('../public/lab-algos.js');

let failures = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}
let seed = 7;
const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());

// synthetic recording: frames [t, r, g, b, coverage, satR, satG]
function synth({ seconds = 30, bpm = 72, amp = 1, noise = 0.15, jumpsAt = [] }) {
  const frames = []; let t = 1e6, ph = 0, last = t;
  while (t < 1e6 + seconds * 1000) {
    ph += (bpm / 60000) * (t - last); last = t;
    const p = ph % 1;
    const pulse = amp * (Math.exp(-((p - 0.2) ** 2) / (2 * 0.06 ** 2)) + 0.35 * Math.exp(-((p - 0.5) ** 2) / (2 * 0.08 ** 2)));
    let jump = 0; for (const j of jumpsAt) if (t - 1e6 > j * 1000) jump += 20;
    const g = 90 + jump - pulse + noise * gauss();
    frames.push([t, 230 + jump * 0.2 - 0.3 * pulse + noise * gauss(), g, 20 + noise * gauss(), 0.97, 0.1, 0]);
    t += 33.3 + (rand() - 0.5) * 6;
  }
  return frames;
}

// clean pulse
{
  const a = L.analyse(synth({ bpm: 72 }), { referenceBpm: 72 });
  check('clean: spectrum finds 72 bpm', Math.abs(a.ch[a.best].spectralBpm - 72) < 2, `${a.ch[a.best].spectralBpm.toFixed(1)}`);
  check('clean: clear signal (SNR >= 8 dB)', a.ch[a.best].snrDb >= 8, `${a.ch[a.best].snrDb.toFixed(1)} dB`);
  check('clean: rhythm method ~72', Math.abs(a.methods.rhythm.stats.median - 72) < 3, `${a.methods.rhythm.stats.median?.toFixed(1)}`);
  check('clean: verdict good', a.verdict.level === 'good', a.verdict.headline);
  check('clean: ~30 fps measured', Math.abs(a.timing.fps - 30) < 2, `${a.timing.fps.toFixed(1)}`);
}
// no pulse at all
{
  const a = L.analyse(synth({ amp: 0, noise: 0.3 }));
  check('no pulse: verdict sensing problem', a.verdict.level === 'bad', `${a.ch[a.best].snrDb.toFixed(1)} dB`);
}
// weak but real pulse in noise (should still count as visible)
{
  const a = L.analyse(synth({ amp: 0.3, noise: 0.3 }));
  console.log(`INFO  weak pulse: clarity ${a.ch[a.best].snrDb.toFixed(1)} dB, verdict ${a.verdict.level}`);
}
// a regular pattern with no finger on the lens must not pass
{
  const f = synth({ bpm: 100 }).map((x) => { x[4] = 0.05; return x; });
  const a = L.analyse(f);
  check('no finger: verdict bad even if signal is regular', a.verdict.level === 'bad' && /NO FINGER/.test(a.verdict.headline), a.verdict.headline.slice(0, 40));
}
// movement jumps are reported
{
  const a = L.analyse(synth({ jumpsAt: [5, 9, 13, 17, 21, 25] }));
  check('jumps: detected', a.scene.jumps.length >= 5, `${a.scene.jumps.length} jumps`);
}
// spike repair on a beat list with a missed beat, an extra beat, and a real rate change
{
  const beats = []; let t = 0;
  for (let i = 0; i < 12; i++) beats.push((t += 800));          // 75 bpm
  beats.splice(8, 1);                                             // missed beat -> one 1600 ms interval
  beats.push(beats[beats.length - 1] + 300, beats[beats.length - 1] + 800); // extra beat: 300 + 500
  t = beats[beats.length - 1];
  for (let i = 0; i < 10; i++) beats.push((t += 1000));          // genuinely slows to 60 bpm
  const { accepted, log } = L.correctIBIs(beats);
  const acts = log.map((l) => l.action);
  check('repair: missed beat split', acts.includes('split'));
  check('repair: extra beat merged', acts.includes('merge'));
  const lastBpm = 60000 / L.median(accepted.slice(-4).map((a) => a.ibi));
  check('repair: follows a real rate change (recovers)', Math.abs(lastBpm - 60) < 2, `ends at ${lastBpm.toFixed(1)} bpm, actions: ${acts.join(' ')}`);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
