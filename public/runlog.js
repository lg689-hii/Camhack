// runlog.js — record each run on the big screen, work out why it did (or
// didn't) reach "in sync", and export it for offline tuning.
// Works in the browser (window.RunLog) and in Node (tools/runs.js).
//
// A run is one attempt: it starts once both hearts are live, ends on R / N /
// "End run", or when a heart has been gone for 20 s. It holds:
//   meta      start time, URL, bond settings, guide
//   samples   one row per second: what the meter saw (bond, R, PLV, C, ...)
//   beats     every beat [t, bpm, quality] per person (server clock)
//   breaths   per finished guide breath: did each heart follow it?
//   events    guide changes, finger lost/found, sync reached/lost
//   feedback  what the people said: felt in sync? notes
//   summary   computed at the end: where the time went and what held it back
//   whatIf    the same beats replayed with other settings
(function (root) {
  'use strict';
  const Bond = root.Bond || (typeof require !== 'undefined' ? require('./bond.js') : null);

  // why the bond is not in sync right now, from one sample
  function reason(s, o) {
    if (!s.liveA || !s.liveB) return 'signal';
    if (s.raw === null) return 'warming';
    if (s.raw >= o.on) return 'ok';
    if (s.breath === null) {
      if ((s.span || 0) < o.minOverlapMs) return 'warming';
      return 'flat';
    }
    // trend mode needs BOTH parts: moving together (breath) AND the averages
    // coming together (tempo). Moving together well but still far apart = 'far'.
    if (o.mode === 'trend' && s.breath >= 0.6 && (s.tempo ?? 0) < 0.6) return 'far';
    // classic: the score is mostly the breath match; the similar-rate bonus is small
    return 'lowC';
  }

  const ADVICE = {
    signal: 'Pulse readings kept dropping out. Fix sensing first: check both fingers in /lab, keep hands rested and still.',
    warming: 'The run was too short to judge breathing (the breath score needs 10 s of shared heart-rate history).',
    flat: 'Heart rates barely moved with breathing (wobble below minWobble), so the breath score could not count. Try a slower guide (5–6 breaths/min) with deeper breaths, or lower minWobble.',
    lowC: 'Both heart rates wobbled, but not together enough: the correlation C stayed under what "in sync" needs (cFull × on). Compare the breath hit rates: if both follow most breaths but C is still low, the scoring is too strict (try a lower cFull); if one person rarely follows, coach that person.',
    far: 'Heart rates moved together nicely, but the AVERAGE rates stayed too far apart (trend mode needs both). Coach the faster person to slow down: long, slow out-breaths. Or be more forgiving: raise sigmaConv (bpm), or lower wConv.',
    ok: 'Reached sync for most of the run.',
  };
  const LABEL = { signal: 'Signal dropouts', warming: 'Still tuning in', flat: 'Heart rate too flat', lowC: 'Breathing not matched', far: 'Averages too far apart', ok: 'In sync' };

  const pct = (xs, p) => { if (!xs.length) return null; const s = xs.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
  const r2 = (x) => (x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 100) / 100);

  function summarise(run) {
    const o = { on: 0.9, minOverlapMs: 10000, cFull: 0.8, minWobble: 0.7, ...run.meta.settings };
    const S = run.samples;
    const counts = {};
    for (const s of S) { const r = reason(s, o); counts[r] = (counts[r] || 0) + 1; }
    const n = S.length || 1;
    const share = {};
    for (const k of Object.keys(LABEL)) share[k] = r2((counts[k] || 0) / n);
    // the biggest reason that isn't "ok" or "warming" (unless that is all there was)
    const blockers = Object.keys(counts).filter((k) => k !== 'ok').sort((a, b) => counts[b] - counts[a]);
    const real = blockers.filter((k) => k !== 'warming');
    const main = (counts.ok || 0) / n > 0.5 ? 'ok' : (real[0] || blockers[0] || 'warming');
    const both = S.filter((s) => s.liveA && s.liveB);
    const val = (k) => both.map((s) => s[k]).filter((x) => x !== null && x !== undefined);
    const gaps = both.filter((s) => s.fA && s.fB).map((s) => Math.abs(s.fA - s.fB));
    const hit = (k) => { const b = run.breaths.filter((x) => x[k] !== null); return b.length ? r2(b.filter((x) => x[k]).length / b.length) : null; };
    const lags = run.breaths.flatMap((x) => [x.lagA, x.lagB]).filter((x) => x !== null && x !== undefined);
    const qual = (k) => pct(run.beats[k].map((b) => b[2]).filter(Number.isFinite), 0.5);
    const firstSync = S.find((s) => s.flooded);
    return {
      seconds: S.length,
      bothLiveSeconds: both.length,
      maxBond: r2(Math.max(0, ...S.map((s) => s.bond))),
      maxRaw: r2(Math.max(0, ...val('raw'))),
      inSyncSeconds: S.filter((s) => s.flooded).length,
      firstSyncAfter: firstSync ? firstSync.t : null,
      rateGapMedian: r2(pct(gaps, 0.5)),
      C: { median: r2(pct(val('C'), 0.5)), p90: r2(pct(val('C'), 0.9)), needed: r2(o.cFull * o.on) },
      PLVmedian: r2(pct(val('PLV'), 0.5)),
      wobble: { A: r2(pct(val('wobA'), 0.5)), B: r2(pct(val('wobB'), 0.5)), needed: o.minWobble },
      breathHits: { A: hit('A'), B: hit('B'), breaths: run.breaths.length, both: run.breaths.length ? r2(run.breaths.filter((x) => x.A && x.B).length / run.breaths.length) : null },
      breathLagMedianMs: pct(lags, 0.5),
      beatQuality: { A: r2(qual('A')), B: r2(qual('B')) },
      dropouts: run.events.filter((e) => e.type === 'lost').length,
      guideRates: [...new Set(run.events.filter((e) => e.type === 'guide' && e.on).map((e) => e.rate))],
      share,
      main,
      verdict: LABEL[main],
      advice: ADVICE[main],
    };
  }

  // Replay the run's beats through the meter with other settings: would they
  // have reached sync? Same liveness rule as the display (beat in the last 3 s).
  const VARIANTS = [
    ['as run', {}],
    ['cFull 0.6', { cFull: 0.6 }],
    ['cFull 0.5', { cFull: 0.5 }],
    ['on 0.75 / off 0.65', { on: 0.75, off: 0.65 }],
    ['minWobble 0.4', { minWobble: 0.4 }],
    ['window 20 s', { windowMs: 20000 }],
    ['rate bonus 0.2', { wRate: 0.2 }],
    ['cFull 0.6 + on 0.8', { cFull: 0.6, on: 0.8, off: 0.7 }],
  ];
  function replay(run, extra) {
    const opts = { ...run.meta.settings, ...extra };
    const m = new Bond.BondMeter(opts);
    const evs = [];
    for (const k of ['A', 'B']) for (const b of run.beats[k]) evs.push([b[0], k]);
    evs.sort((a, b) => a[0] - b[0]);
    if (!evs.length) return { maxBond: 0, inSyncSeconds: 0 };
    const last = { A: -1e12, B: -1e12 };
    let i = 0, max = 0, sync = 0;
    for (let t = evs[0][0]; t <= evs[evs.length - 1][0]; t += 250) {
      while (i < evs.length && evs[i][0] <= t) { last[evs[i][1]] = evs[i][0]; m.beat(evs[i][1], evs[i][0]); i++; }
      m.tick(t - last.A < 3000, t - last.B < 3000);
      max = Math.max(max, m.bond);
      if (m.flooded) sync += 0.25;
    }
    return { maxBond: r2(max), inSyncSeconds: Math.round(sync) };
  }
  function whatIf(run) {
    return VARIANTS.map(([name, o]) => ({ name, settings: o, ...replay(run, o) }));
  }

  class Recorder {
    constructor(settings, extraMeta = {}) {
      this.run = {
        version: 1,
        id: new Date().toISOString().replace(/[:.]/g, '-'),
        meta: { startedAt: new Date().toISOString(), settings, ...extraMeta },
        samples: [], beats: { A: [], B: [] }, breaths: [], events: [],
        feedback: { feltInSync: null, notes: '' },
      };
      this.t0 = Date.now();
    }
    rel() { return Math.round((Date.now() - this.t0) / 1000); }
    beat(k, t, bpm, q, estimated = false) {
      const entry = [Math.round(t), r2(bpm), estimated ? null : r2(q)];
      if (estimated) entry.push('healthkit-estimated');
      this.run.beats[k].push(entry);
    }
    breath(cycle, A, B) {
      this.run.breaths.push({ t: this.rel(), cycle, A: A ? A.good : null, B: B ? B.good : null,
        corrA: A ? r2(A.corr) : null, corrB: B ? r2(B.corr) : null, swingA: A ? r2(A.swing) : null, swingB: B ? r2(B.swing) : null,
        lagA: A ? A.lag : null, lagB: B ? B.lag : null });
    }
    event(type, data = {}) { this.run.events.push({ t: this.rel(), type, ...data }); }
    sample(s) { this.run.samples.push({ t: this.rel(), ...s }); }
    finish(why) {
      this.run.meta.endedAt = new Date().toISOString();
      this.run.meta.endReason = why;
      this.run.summary = summarise(this.run);
      this.run.whatIf = whatIf(this.run);
      return this.run;
    }
  }

  // one row per run, for a spreadsheet
  const CSV_COLS = ['id', 'startedAt', 'seconds', 'bothLiveSeconds', 'maxBond', 'inSyncSeconds', 'verdict', 'rateGapMedian', 'C_median', 'C_p90', 'C_needed',
    'PLVmedian', 'wobbleA', 'wobbleB', 'hitA', 'hitB', 'hitBoth', 'breaths', 'lagMs', 'qualityA', 'qualityB', 'dropouts', 'guideRates', 'feltInSync', 'notes'];
  function csvRow(run) {
    const s = run.summary || summarise(run);
    const v = [run.id, run.meta.startedAt, s.seconds, s.bothLiveSeconds, s.maxBond, s.inSyncSeconds, s.verdict, s.rateGapMedian, s.C.median, s.C.p90, s.C.needed,
      s.PLVmedian, s.wobble.A, s.wobble.B, s.breathHits.A, s.breathHits.B, s.breathHits.both, s.breathHits.breaths, s.breathLagMedianMs, s.beatQuality.A, s.beatQuality.B,
      s.dropouts, s.guideRates.join(' '), run.feedback.feltInSync, run.feedback.notes];
    for (const w of run.whatIf || []) v.push(w.maxBond);
    return v.map((x) => { const t = x === null || x === undefined ? '' : String(x); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }).join(',');
  }
  function toCSV(runs) {
    const head = CSV_COLS.concat(VARIANTS.map(([n]) => 'maxBond if ' + n)).join(',');
    return [head, ...runs.map(csvRow)].join('\n') + '\n';
  }

  const api = { Recorder, summarise, whatIf, replay, reason, toCSV, VARIANTS, LABEL, ADVICE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RunLog = api;
})(typeof window !== 'undefined' ? window : globalThis);
