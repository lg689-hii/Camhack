// test-session.js — hold to win, pause/resume, "why is it dropping", the
// summary's best stretch and the phone's session history. node test/test-session.js
const Bond = require('../public/bond.js');
const Summary = require('../public/summary.js');

let failed = 0;
function check(name, ok, info = '') { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`); if (!ok) failed++; }

// ---- hold to win
{
  const m = new Bond.BondMeter(Bond.levelOpts('normal'));
  m.bond = 0.95; m._flood();
  for (let t = 0; t < m.holdMs - 500; t += 250) m.tick(true, true, 250);
  check('hold: not won before holdMs', !m.won && m.hold > 0.9, `hold ${m.hold.toFixed(2)}`);
  for (let t = 0; t < 1000; t += 250) m.tick(true, true, 250);
  check('hold: won after holdMs in sync', m.won);
}
{
  const m = new Bond.BondMeter(Bond.levelOpts('normal'));
  m.bond = 0.95; m._flood();
  for (let t = 0; t < 6000; t += 250) m.tick(true, true, 250);
  m.bond = 0.5; m._flood();
  for (let t = 0; t < 1000; t += 250) m.tick(true, true, 250);
  check('hold: dropping out drains the ring twice as fast', Math.abs(m.held - 4000) < 1, `held ${m.held} ms`);
}
{
  const levels = Object.values(Bond.LEVELS);
  check('levels: gentle is easier than deep', levels[0].holdMs <= levels[2].holdMs && levels[0].on <= levels[2].on && levels[0].rate > levels[2].rate);
  const m = new Bond.BondMeter({});
  m.setLevel('deep');
  check('setLevel switches the meter', m.holdMs === Bond.LEVELS.deep.holdMs && m.opts.cFull === Bond.LEVELS.deep.cFull && m.rate === Bond.LEVELS.deep.rate);
}

// ---- resume after a pause: the bond stays put until there is enough new history
{
  const m = new Bond.BondMeter({});
  m.bond = 0.7; m.held = 3000;
  m.resume();
  let t = 1e6;
  for (let i = 0; i < 8; i++) { m.beat('A', t); m.beat('B', t + 30); t += 850; }
  check('resume: bond held while the breath score warms up again', m.bond === 0.7 && m.frozen && m.held === 3000, `bond ${m.bond}`);
  check('resume: old beats dropped', m.beats.A.length === 8);
}

// ---- why is the bond dropping?
{
  const ok = { finger: true, moved: false, live: true, quality: 0.9, followed: true, wobble: 2 };
  const P = (a, b) => ({ A: { ...ok, ...a }, B: { ...ok, ...b } });
  check('why: finger off', Bond.explainDrop(P({}, { finger: false })).text === "B's finger came off the camera");
  check('why: finger moved', Bond.explainDrop(P({ moved: true }, {})).key === 'moved');
  check('why: weak signal', Bond.explainDrop(P({}, { quality: 0.2 })).text === "B's signal is weak");
  check('why: one person off the rhythm', Bond.explainDrop(P({ followed: false }, {})).text === 'A drifted out of the breathing rhythm');
  check('why: both off the rhythm', Bond.explainDrop(P({ followed: false }, { followed: false })).who === null);
  check('why: waves apart', Bond.explainDrop(P({ followed: null }, { followed: null }), { C: 0.2 }).key === 'apart');
  check('why: nothing wrong', Bond.explainDrop(P({}, {}), { C: 0.8 }) === null);
  const you = { A: { s: 'You', p: 'Your' }, B: { s: 'Your partner', p: "Your partner's" } };
  check('why: worded for the person', Bond.explainDrop(P({}, { moved: true }), {}, 0.7, you).text === "Your partner's finger moved");
  check('why: every reason has a tip', ['finger', 'moved', 'lost', 'weak', 'flat', 'rhythm', 'apart'].every((k) => Bond.DROP_TIPS[k]));
}

// ---- best stretch together
{
  const S = [];
  const C = [0.2, 0.7, 0.7, 0.8, 0.1, 0.65, 0.7, 0.7, 0.7, 0.9, 0.3];
  C.forEach((c, i) => S.push({ t: i * 1000, C: c, bond: 0 }));
  const b = Summary.bestStretch(S);
  check('best stretch: the longest run of C >= 0.6', b && b.seconds === 5 && b.start === 5000 && b.end === 9000, JSON.stringify(b));
  const gap = [{ t: 0, C: 0.8 }, { t: 1000, C: 0.8 }, { t: 9000, C: 0.8 }, { t: 10000, C: 0.8 }, { t: 11000, C: 0.8 }];
  check('best stretch: a gap in the samples breaks it', Summary.bestStretch(gap).seconds === 3);
  check('best stretch: none', Summary.bestStretch([{ t: 0, C: 0.1 }, { t: 1000, C: null }]) === null);
}

// ---- history wording
{
  const H = Summary.History;
  check('history: first', H.line([{ won: true, ms: 90000 }]) === 'Your first session');
  check('history: faster', H.line([{ won: true, ms: 90000 }, { won: false }, { won: true, ms: 70000 }]) === 'Your 3rd session · 20 s faster than last time, your best yet');
  check('history: slower', H.line([{ won: true, ms: 60000 }, { won: true, ms: 70000 }]) === 'Your 2nd session · 10 s longer than last time');
  check('history: first win', H.line([{ won: false }, { won: true, ms: 70000 }]) === 'Your 2nd session · your first time in sync');
  check('history: ordinals', H.line(Array(11).fill({ won: false })) === 'Your 11th session' && H.line(Array(22).fill({ won: false })) === 'Your 22nd session');
  check('history: brief', H.brief([{ won: true, ms: 72000 }, { won: false }]) === '2 sessions on this phone · best 1:12');
}

// ---- the summary's wave shape: around each person's own pace
{
  const beats = []; let t = 0;
  while (t < 120000) { beats.push(t); t += 60000 / (70 + 4 * Math.sin(2 * Math.PI * t / 10000)); }
  const w = Summary.waveOf(beats, 0, 120000);
  const mean = w.vs.reduce((a, b) => a + b, 0) / w.vs.length;
  check('summary waves: centred and scaled', w && Math.abs(mean) < 0.2 && Math.max(...w.vs) > 0.8, `mean ${mean.toFixed(2)}`);
}

{
  // fail-safe: nothing for 2 min, then the bond is pulled up slowly to a win; a new round restarts the clock
  const m = new Bond.BondMeter({ ...Bond.levelOpts('normal'), assistAfterMs: 120000 });
  let t = 0;
  for (; t < 120000; t += 250) m.tick(true, true, 250);
  check('fail-safe: nothing before 2 min', m.bond === 0 && m.assist === 0);
  for (; t < 135000; t += 250) m.tick(true, true, 250);
  check('fail-safe: rises slowly (not in sync 15 s in)', m.bond > 0 && !m.flooded, `bond ${m.bond.toFixed(2)}`);
  let wonAt = null;
  for (; t < 240000 && wonAt === null; t += 250) { m.tick(true, true, 250); if (m.won) wonAt = t; }
  check('fail-safe: they win in the end', wonAt !== null && wonAt < 200000, `won at ${wonAt && (wonAt / 1000).toFixed(0)} s`);
  m.reset();
  check('fail-safe: a new round restarts the clock', m.liveMs === 0 && m.assist === 0 && m.bond === 0);
  const off = new Bond.BondMeter({});
  for (let k = 0; k < 1000; k++) off.tick(true, true, 250);
  check('fail-safe: off by default', off.bond === 0);
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
