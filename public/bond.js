// bond.js — how "in sync" two hearts are, from their beat timestamps.
// Works in the browser (window.Bond) and in Node.
//
// Mode 'guide' (the default whenever the breathing guide is on) listens ONLY
// for the guide's rhythm in each heart rate. Slow breathing makes the heart
// speed up and slow down strongly with every breath; at 6 breaths/min real
// people swung +-7-17 bpm, far bigger than the measurement noise. We know the
// exact rhythm we asked them to breathe at, so for each person we fit
//
//     HR(t) ~ mean + drift*t + a*cos(2*pi*f*(t - t0)) + b*sin(2*pi*f*(t - t0))
//
// to their last ~20 s of heart rate (f = guide rate, t0 = when the guide
// started). That needs no evenly spaced data, so gaps (finger lifted, beats
// thrown out because the hand moved) just leave holes, and obviously wrong
// points are dropped and the fit redone. From the fit, per person:
//     share  = how much of the heart-rate wobble is the guide's rhythm (0..1)
//     swing  = sqrt(a^2 + b^2), half the rise-and-fall in bpm
//     timing = where in the breath the heart rate peaks (atan2(b, a))
//     follow = clamp(share / shareFull) * clamp((swing - 0.5) / (2.5 - 0.5))
// and for the pair (each heart reacts to the breath with its own delay):
//     agree  = 1 if the timings are within maxLagMs (up to 55 degrees), fading to 0 at 120
//              (half a breath apart = breathing in opposite halves = 0)
//     breath = sqrt(followA * followB) * agree
//   raw = (1 - wRate) * breath + wRate * rate      (wRate is 0 by default: no free points)
//
// In EVERY mode: if the two hearts genuinely beat as one (B's beats land at
// the same point of A's beat, within ~40 ms, for ~16 beats and then 7 s more, e.g. one
// person with a finger on each phone), raw = max(raw, lock). See beatLock.
// Someone not breathing with the guide has little wobble AT the guide's rate,
// so strangers ignoring it don't sync by luck. With the guide off, the score
// falls back to 'classic' below.
//
// Mode 'classic' scores how well the two heart rates MOVE
// TOGETHER, plus a small bonus for heart rates that are similar:
//
//  1. TOGETHER (breath): the heart rates rise and fall TOGETHER. Heart rate goes
//     up on every in-breath and down on every out-breath (respiratory sinus
//     arrhythmia), so two people breathing together get matching wobbles in
//     heart rate even if their resting rates are 10 bpm apart.
//       C      = correlation of the two heart-rate curves over the last ~30 s,
//                at the best offset within ±maxLagMs (each heart reacts to the
//                breath with its own delay, so "parallel" waves may be shifted)
//       breath = clamp(C / cFull, 0, 1)        cFull: the correlation that counts as perfect
//
//  2. SIMILAR (rate): a small bonus when the average heart rates are close.
//       rate   = exp(-|fA - fB| / sigmaRate)   1 = same rate, 0.37 at sigmaRate bpm apart
//
//   raw = (1 - wRate) * breath + wRate * rate
//
//   With wRate = 0.1 and "in sync" at 0.9, a perfect breath match reaches sync
//   at ANY gap in heart rate; similar rates only make it a little easier.
//   R (rate match, sigma) and PLV (beat-to-beat phase lock) are still worked
//   out for the rhythm panel, but they are not part of the score: two separate
//   hearts don't lock beat for beat, and at close rates PLV is high by chance.
//
// Optional mode 'trend'
// (?mode=trend) is stricter and needs BOTH parts:
//
//  1. COMING TOGETHER (conv): are the average heart rates close, or at least
//     closer than when the round started?
//       gap       = |average A - average B| over the last ~20 s (bpm)
//       closeness = exp(-gap / sigmaConv)
//       progress  = how much of the starting gap has been closed (0..1)
//       conv      = 1 - (1 - closeness) * (1 - 0.6 * progress)
//
//  2. MOVING TOGETHER (move): do the heart rates rise and fall at the same
//     time, by a similar PROPORTION? (+5% and +5%, not +5% and +20%)
//       r   = best correlation of the two curves, as % of each person's own
//             average, allowing up to 2 s of lag between them
//       amp = smaller wobble / bigger wobble (both in %)
//       move = clamp(r / moveFull, 0, 1) * sqrt(amp)
//
//   raw = wConv * conv + wMove * move
//   Either part alone tops out around 45-55%, so the "IN SYNC" moment needs both.
(function (root) {
  'use strict';

  const DEFAULTS = {
    wRate: 0,        // raw = (1-wRate)*breath + wRate*rate: share of the score for similar heart rates (off: no free points)
    sigmaRate: 10,   // bpm: how forgiving that bonus is (37% at 10 bpm apart)
    sigma: 4,        // bpm: rate match R for the rhythm panel (not scored)
    wR: 0.6,         // rhythm panel only: tempo = wR*R + wP*PLV
    wP: 0.4,
    windowMs: 30000, // breath: how much heart-rate history to correlate
    minOverlapMs: 10000, // breath: need at least this much shared history
    minWobble: 0.7,  // breath: each heart rate must wobble at least this much (bpm, std)
    cFull: 0.8,      // breath: correlation that counts as 100%
    maxLagMs: 2000,  // breath: the waves may be offset by up to this much (each heart lags its breath differently)
    useBreath: true,
    settle: 0,       // 0..1: eases the phase lock towards 1 (set by display.js over time)
    // ---- mode 'trend' (optional, ?mode=trend): needs the averages close AND moving together ----
    mode: 'classic',
    sigmaConv: 6,    // bpm: averages this far apart still count as fairly close (37%)
    convWindowMs: 20000, // average heart rate over this long
    wConv: 0.45,     // raw = wConv*conv + wMove*move
    wMove: 0.55,
    moveFull: 0.7,   // correlation that counts as moving perfectly together
                     // (maxLagMs above also sets how far one heart may follow the other here)
    gap0: null,      // starting gap (bpm), set by BondMeter once per round
    // ---- mode 'guide' (default): listen for the breathing guide's rhythm ----
    guide: null,     // {on, rate (breaths/min), t0 (server ms)}; set by BondMeter.setGuide
    guideWindowMs: 20000, // fit this much heart rate (at least 2 breaths, see guideWindow)
    guideMinCycles: 1,  // need at least this many breaths of data per person
    shareFull: null, // share of the wobble that counts as fully following (null: cFull - 0.35, by level)
    swingFull: 2.5,  // bpm (half the rise-and-fall) that counts as a full swing...
    swingMin: 0.5,   // ...and this little or less counts as none
    // the two hearts react to the breath with their own delays (real pairs
    // following well were 26-113 degrees apart), so timing up to agreeFullDeg
    // apart counts as together, fading to nothing at agreeZeroDeg
    agreeFullDeg: 55,
    agreeZeroDeg: 120,
    // ---- every mode: hearts that genuinely beat as one (e.g. the same person
    // with a finger on each phone) are in sync, whatever the breathing does ----
    useLock: true,
    lockBeats: 16,   // look at this many recent beats of B (~14 s at 70 bpm)
    lockMinBeats: 12, // ...and need at least this many of them inside an A beat interval to trust it
    lockStartBeats: 6, // BondMeter: from this many, the bond starts building (capped until it is trusted)
    lockEarly: 0.3,  // BondMeter: how high the first few matching beats can lift the bond
    lockCap: 0.8,    // BondMeter: how high the lock can lift the bond before lockHoldMs has passed (below In sync)
    lockFull: 0.96,  // beat-phase lock (resultant length) that counts as one heart (~40 ms spread at 70 bpm)...
    lockZero: 0.88,  // ...and this or less counts as none (~70 ms spread)
    lockDriftZero: 0.4, // gap's von Neumann ratio at or below this = drifting (two hearts)...
    lockDriftFull: 0.7, // ...and from this up = beat-to-beat jitter round a constant delay (one heart)
    lockMaxGap: 3,   // bpm: average rates further apart than this can't be one heart
    lockRate: 0.3,   // BondMeter: how fast the bond rises while the lock counts (per beat; levels use 0.05-0.12)
    lockHoldMs: 7000, // BondMeter: the lock must stay up this long before it counts (strangers only line up for a while)
  };
  DEFAULTS.mode = 'guide';

  function lagOptions(params) {
    if (!params.has('maxLag')) return {};
    const ms = Number(params.get('maxLag')) * 1000;
    return Number.isFinite(ms) && ms >= 0 ? { maxLagMs: ms } : {};
  }

  const MIN_IBI = 333, MAX_IBI = 1500; // 180..40 bpm

  function median(xs) {
    const s = xs.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function rateFromBeats(beats) {
    if (beats.length < 3) return null;
    const ibis = [];
    for (let i = 1; i < beats.length; i++) {
      const d = beats[i] - beats[i - 1];
      if (d >= MIN_IBI && d <= MAX_IBI) ibis.push(d);
    }
    if (ibis.length < 2) return null;
    // trimmed mean of the last 8 intervals: steadier than a median of 5,
    // and dropping the extremes still ignores one bad beat
    const recent = ibis.slice(-8).sort((a, b) => a - b);
    const trimmed = recent.length > 4 ? recent.slice(1, -1) : recent;
    return 60000 / (trimmed.reduce((s, x) => s + x, 0) / trimmed.length);
  }

  // phase of A (0..2pi) at time t, or null if t isn't between two A beats
  function phaseAt(beatsA, t) {
    for (let j = 0; j < beatsA.length - 1; j++) {
      const a0 = beatsA[j], a1 = beatsA[j + 1];
      if (t >= a0 && t < a1) {
        const period = a1 - a0;
        if (period < MIN_IBI || period > MAX_IBI) return null;
        return 2 * Math.PI * (t - a0) / period;
      }
    }
    return null;
  }

  function plv(beatsA, beatsB, maxBeats = 10) {
    const recentB = beatsB.slice(-maxBeats);
    let re = 0, im = 0, n = 0;
    for (const t of recentB) {
      const ph = phaseAt(beatsA, t);
      if (ph === null) continue;
      re += Math.cos(ph); im += Math.sin(ph); n++;
    }
    if (n < 4) return null;
    return Math.hypot(re / n, im / n);
  }

  // Instantaneous heart rate: one point per beat interval, placed at the
  // interval's midpoint. Intervals that are implausible, or far from their
  // neighbours (a missed or doubled beat), are dropped rather than letting
  // one detection error look like a huge heart-rate swing.
  function hrSeries(beats) {
    const ibis = [];
    for (let i = 1; i < beats.length; i++) {
      const d = beats[i] - beats[i - 1];
      ibis.push({ t: (beats[i] + beats[i - 1]) / 2, d });
    }
    const out = [];
    for (let i = 0; i < ibis.length; i++) {
      const { t, d } = ibis[i];
      if (d < MIN_IBI || d > MAX_IBI) continue;
      const near = ibis.slice(Math.max(0, i - 3), i + 4).map((x) => x.d);
      const med = median(near);
      if (Math.abs(d - med) > 0.25 * med) continue;
      out.push({ t, hr: 60000 / d });
    }
    return out;
  }

  // linear interpolation of a {t, hr} series at time t (series sorted by t)
  function interp(series, t, from) {
    let j = from;
    while (j < series.length - 2 && series[j + 1].t <= t) j++;
    const a = series[j], b = series[j + 1];
    const v = a.hr + (b.hr - a.hr) * ((t - a.t) / (b.t - a.t));
    return { v, j };
  }

  function detrend(ys) {
    const n = ys.length;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) { sx += i; sy += ys[i]; sxx += i * i; sxy += i * ys[i]; }
    const den = n * sxx - sx * sx;
    const k = den ? (n * sxy - sx * sy) / den : 0;
    const c = (sy - k * sx) / n;
    return ys.map((y, i) => y - (k * i + c));
  }

  // Correlation of the two heart-rate curves over the shared recent window.
  // Returns {C, wobbleA, wobbleB, spanMs} or null if there isn't enough data.
  function hrCoherence(beatsA, beatsB, opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    const sA = hrSeries(beatsA), sB = hrSeries(beatsB);
    if (sA.length < 4 || sB.length < 4) return null;
    const end = Math.min(sA[sA.length - 1].t, sB[sB.length - 1].t);
    const start = Math.max(sA[0].t, sB[0].t, end - o.windowMs);
    const span = end - start;
    if (span < o.minOverlapMs) return { C: null, wobbleA: null, wobbleB: null, spanMs: span, warming: true };

    const step = 250; // resample both curves onto the same 4 Hz grid
    const ya = [], yb = [];
    let ja = 0, jb = 0;
    for (let t = start; t <= end; t += step) {
      const a = interp(sA, t, ja); ja = a.j; ya.push(a.v);
      const b = interp(sB, t, jb); jb = b.j; yb.push(b.v);
    }
    const da = detrend(ya), db = detrend(yb); // ignore slow drifts, keep the wobbles
    let saa = 0, sbb = 0, sab = 0;
    for (let i = 0; i < da.length; i++) { saa += da[i] * da[i]; sbb += db[i] * db[i]; sab += da[i] * db[i]; }
    const wobbleA = Math.sqrt(saa / da.length), wobbleB = Math.sqrt(sbb / db.length);
    // a flat heart-rate curve has no shape to match: don't award (or deny) anything
    if (wobbleA < o.minWobble || wobbleB < o.minWobble) return { C: null, wobbleA, wobbleB, spanMs: span };
    // same rhythm, maybe shifted: try offsets up to ±maxLagMs and keep the best.
    // The shift is capped at 15% of a breath (1.5 s at 6 breaths/min), so it can only line up waves
    // that are already nearly together (half a breath would turn opposite into same).
    const cross = (d) => { let n = 0; for (let i = 1; i < d.length; i++) if ((d[i - 1] < 0) !== (d[i] < 0)) n++; return n; };
    const breathMs = (2 * span) / Math.max(2, cross(da), cross(db)); // shorter of the two wave lengths
    const K = Math.round(Math.min(o.maxLagMs || 0, 0.15 * breathMs) / step);
    let best = sab / Math.sqrt(saa * sbb), lag = 0;
    for (let k = -K; k <= K; k++) {
      if (k === 0) continue;
      let xa = 0, xb = 0, xab = 0;
      for (let i = Math.max(0, -k); i < da.length && i + k < db.length; i++) {
        xa += da[i] * da[i]; xb += db[i + k] * db[i + k]; xab += da[i] * db[i + k];
      }
      const c = xa && xb ? xab / Math.sqrt(xa * xb) : 0;
      if (c > best) { best = c; lag = k * step; }
    }
    return { C: best, lagMs: lag, wobbleA, wobbleB, spanMs: span };  // lagMs > 0: B's wave comes later
  }

  // solve a small linear system (Gaussian elimination with pivoting)
  function solve(A, y) {
    const n = y.length, M = A.map((row, i) => [...row, y[i]]);
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-12) return null;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
    }
    return M.map((row, i) => row[n] / row[i]);
  }
  // least-squares fit of y = sum(coef_j * basis_j(t)) over points [{t, hr}]
  function lsq(pts, basis) {
    const K = basis.length, A = Array.from({ length: K }, () => new Array(K).fill(0)), y = new Array(K).fill(0);
    for (const p of pts) {
      const f = basis.map((fn) => fn(p.t));
      for (let i = 0; i < K; i++) { y[i] += f[i] * p.hr; for (let j = 0; j < K; j++) A[i][j] += f[i] * f[j]; }
    }
    const c = solve(A, y);
    if (!c) return null;
    const res = pts.map((p) => p.hr - basis.reduce((s, fn, j) => s + c[j] * fn(p.t), 0));
    return { c, res, ss: res.reduce((s, r) => s + r * r, 0) };
  }
  // how much heart-rate history to fit: ~2 breaths, at least guideWindowMs
  const guideWindow = (g, o) => Math.max(o.guideWindowMs, 2 * 60000 / g.rate);
  // Fit ONE person's heart rate to the guide's rhythm (see the top of the file).
  // Returns {share, swing, phase, wobble, spanMs, n} or {spanMs} if not enough yet.
  function guideFit(series, g, o, end) {
    const period = 60000 / g.rate, w = (2 * Math.PI) / period;
    const win = guideWindow(g, o);
    let pts = series.filter((p) => p.t > end - win && p.t <= end);
    const spanMs = pts.length ? pts[pts.length - 1].t - pts[0].t : 0;
    if (pts.length < 8 || spanMs < o.guideMinCycles * period) return { spanMs };
    const mid = (pts[0].t + pts[pts.length - 1].t) / 2, half = Math.max(1, spanMs / 2);
    const base = [() => 1, (t) => (t - mid) / half];
    const wave = [(t) => Math.cos(w * (t - g.t0)), (t) => Math.sin(w * (t - g.t0))];
    let f = lsq(pts, [...base, ...wave]);
    if (!f) return { spanMs };
    // drop obviously wrong points (well outside the fit) and fit again
    const mad = median(f.res.map((r) => Math.abs(r))) || 1e-9;
    const keep = pts.filter((_, i) => Math.abs(f.res[i]) <= Math.max(3, 3.5 * 1.4826 * mad));
    if (keep.length >= 8 && keep.length < pts.length) { pts = keep; f = lsq(pts, [...base, ...wave]) || f; }
    const trend = lsq(pts, base);          // the same data with only mean + drift
    if (!trend || trend.ss <= 0) return { spanMs };
    const share = Math.max(0, 1 - f.ss / trend.ss); // part of the wobble that IS the guide's rhythm
    const [, , a, b] = f.c;
    return { share, swing: Math.hypot(a, b), phase: Math.atan2(b, a), wobble: Math.sqrt(trend.ss / pts.length), spanMs, n: pts.length };
  }
  function computeGuide(beatsA, beatsB, o, out) {
    const g = o.guide;
    const sA = hrSeries(beatsA), sB = hrSeries(beatsB);
    if (sA.length < 4 || sB.length < 4) return out;
    const fa = guideFit(sA, g, o, sA[sA.length - 1].t), fb = guideFit(sB, g, o, sB[sB.length - 1].t);
    out.guideMode = true;
    out.spanMs = Math.min(fa.spanMs || 0, fb.spanMs || 0);
    // a wider "warming up" window than classic: the fit needs ~1 breath each (guideMinCycles)
    out.needMs = o.guideMinCycles * 60000 / g.rate;
    if (fa.share === undefined || fb.share === undefined) { out.raw = o.wRate * out.rate; return out; }
    const shareFull = o.shareFull ?? Math.max(0.35, (o.cFull ?? 0.8) - 0.25);
    const follow = (fit) => Math.min(1, fit.share / shareFull) * Math.max(0, Math.min(1, (fit.swing - o.swingMin) / (o.swingFull - o.swingMin)));
    out.followA = follow(fa); out.followB = follow(fb);
    out.shareA = fa.share; out.shareB = fb.share; out.swingA = fa.swing; out.swingB = fb.swing;
    out.wobbleA = fa.wobble; out.wobbleB = fb.wobble;
    let d = fa.phase - fb.phase; d = Math.atan2(Math.sin(d), Math.cos(d));
    out.phaseDiffDeg = (Math.abs(d) * 180) / Math.PI;
    const period = 60000 / g.rate;
    const fullCreditDeg = Math.max(0, Math.min(o.agreeFullDeg, 360 * o.maxLagMs / period));
    out.agree = Math.max(0, Math.min(1, (o.agreeZeroDeg - out.phaseDiffDeg) / (o.agreeZeroDeg - fullCreditDeg)));
    out.C = Math.cos(d); // "are the waves together?" for the coaching (1 together, -1 opposite)
    out.lagMs = (d / (2 * Math.PI)) * period;
    out.breath = Math.sqrt(out.followA * out.followB) * out.agree;
    const wr = Math.max(0, Math.min(1, o.wRate));
    out.raw = (1 - wr) * out.breath + wr * out.rate;
    return out;
  }

  // average heart rate (bpm) over [start, end], from the cleaned series
  function avgRate(series, start, end) {
    const pts = series.filter((p) => p.t >= start && p.t <= end);
    if (pts.length < 3) return null;
    return pts.reduce((s, p) => s + p.hr, 0) / pts.length;
  }

  // "moving together": both curves resampled at 4 Hz over the shared window,
  // lightly smoothed (beat-to-beat noise out), turned into % of each person's
  // own average (proportional), straight-line drift removed, then correlated
  // at lags of up to maxLagMs either way. Returns null if there isn't enough.
  function trendMove(sA, sB, o) {
    const end = Math.min(sA[sA.length - 1].t, sB[sB.length - 1].t);
    const start = Math.max(sA[0].t, sB[0].t, end - o.windowMs);
    const span = end - start;
    if (span < o.minOverlapMs) return { spanMs: span, warming: true };
    const step = 250, ya = [], yb = [];
    let ja = 0, jb = 0;
    for (let t = start; t <= end; t += step) {
      const a = interp(sA, t, ja); ja = a.j; ya.push(a.v);
      const b = interp(sB, t, jb); jb = b.j; yb.push(b.v);
    }
    const smooth = (y) => y.map((_, i) => { let s = 0, n = 0; for (let k = Math.max(0, i - 3); k <= Math.min(y.length - 1, i + 3); k++) { s += y[k]; n++; } return s / n; });
    const mA = ya.reduce((s, v) => s + v, 0) / ya.length, mB = yb.reduce((s, v) => s + v, 0) / yb.length;
    const pa = detrend(smooth(ya).map((v) => (v / mA - 1) * 100));
    const pb = detrend(smooth(yb).map((v) => (v / mB - 1) * 100));
    const sd = (y) => Math.sqrt(y.reduce((s, v) => s + v * v, 0) / y.length);
    const sdA = sd(pa), sdB = sd(pb);
    // wobble in bpm too, for the display's "breathe deeper" hints
    const wobbleA = sdA * mA / 100, wobbleB = sdB * mB / 100;
    if (wobbleA < o.minWobble || wobbleB < o.minWobble) return { spanMs: span, wobbleA, wobbleB, r: null };
    const maxLag = Math.round(o.maxLagMs / step);
    let best = -1, bestLag = 0;
    for (let L = -maxLag; L <= maxLag; L++) {
      let sab = 0, saa = 0, sbb = 0;
      for (let i = Math.max(0, -L); i < pa.length && i + L < pb.length; i++) {
        if (i + L < 0) continue;
        sab += pa[i] * pb[i + L]; saa += pa[i] * pa[i]; sbb += pb[i + L] * pb[i + L];
      }
      const r = saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
      if (r > best) { best = r; bestLag = L * step; }
    }
    return { spanMs: span, wobbleA, wobbleB, r: best, lagMs: bestLag, amp: Math.min(sdA, sdB) / Math.max(sdA, sdB) };
  }

  function computeTrend(beatsA, beatsB, o, out) {
    const sA = hrSeries(beatsA), sB = hrSeries(beatsB);
    if (sA.length < 4 || sB.length < 4) return out;
    const end = Math.min(sA[sA.length - 1].t, sB[sB.length - 1].t);
    const start = Math.max(sA[0].t, sB[0].t, end - o.convWindowMs);
    const aA = avgRate(sA, start, end), aB = avgRate(sB, start, end);
    if (aA === null || aB === null) return out;
    const gap = Math.abs(aA - aB);
    const closeness = Math.exp(-gap / o.sigmaConv);
    const progress = o.gap0 !== null && o.gap0 > 3 ? Math.max(0, Math.min(1, (o.gap0 - gap) / o.gap0)) : 0;
    const conv = 1 - (1 - closeness) * (1 - 0.6 * progress);
    out.gap = gap; out.avgA = aA; out.avgB = aB; out.progress = progress; out.closeness = closeness;
    out.tempo = conv;
    const mv = trendMove(sA, sB, o);
    out.spanMs = mv.spanMs; out.wobbleA = mv.wobbleA ?? null; out.wobbleB = mv.wobbleB ?? null;
    if (mv.r !== undefined && mv.r !== null) {
      out.C = mv.r; out.lagMs = mv.lagMs; out.amp = mv.amp;
      out.breath = Math.max(0, Math.min(1, mv.r / o.moveFull)) * Math.sqrt(mv.amp);
    }
    out.raw = o.wConv * conv + o.wMove * (out.breath ?? 0);
    return out;
  }

  // Do the two hearts beat AS ONE? For each of B's last lockBeats beats, where
  // in A's beat interval does it land (0..2pi)? Two separate people drift
  // through every phase (at 1 bpm apart, 16 beats already sweep 80 degrees,
  // and their heart rates wander differently), so a tight cluster that keeps up
  // (BondMeter: lockHoldMs) only happens when it is the same pulse, give or take a
  // constant delay (network, camera, the other hand). Returns {lock 0..1, R, n}.
  function beatLock(beatsA, beatsB, o, fA, fB, nBeats = o.lockBeats, minBeats = o.lockMinBeats) {
    if (Math.abs(fA - fB) > o.lockMaxGap) return { lock: 0, R: null, n: 0 };
    // where each B beat lands inside A's beat interval; null if that interval
    // isn't a clean single beat (a missed or doubled A beat)
    const recentB = beatsB.slice(-nBeats);
    const from = Math.max(0, beatsA.findIndex((t) => t >= recentB[0] - 3 * MAX_IBI));
    const A = beatsA.slice(from), ibi = A.slice(1).map((t, i) => t - A[i]);
    const ph = [];
    let j = 0;
    for (const t of recentB) {
      while (j < A.length - 2 && A[j + 1] <= t) j++;
      const d = ibi[j];
      if (!(t >= A[j] && t < A[j + 1]) || d < MIN_IBI || d > MAX_IBI) { ph.push(null); continue; }
      const med = median(ibi.slice(Math.max(0, j - 3), j + 4));
      ph.push(Math.abs(d - med) > 0.25 * med ? null : (2 * Math.PI * (t - A[j])) / d);
    }
    const ok = ph.filter((p) => p !== null), n = ok.length;
    if (n < minBeats) return { lock: 0, R: null, n };
    const re = ok.reduce((s, p) => s + Math.cos(p), 0) / n, im = ok.reduce((s, p) => s + Math.sin(p), 0) / n;
    const R = Math.hypot(re, im), mean = Math.atan2(im, re);
    // One heart: the gap between the phones is a constant delay plus jitter,
    // so it jumps about from beat to beat. Two hearts that happen to sit close
    // drift: their gap wanders slowly. Von Neumann ratio of the gaps:
    // (mean squared step) / (2 * variance) is ~1 for jitter, well below for drift.
    const dev = ph.map((p) => (p === null ? null : Math.atan2(Math.sin(p - mean), Math.cos(p - mean))));
    let ss = 0, m = 0, step = 0, steps = 0;
    for (const d of dev) if (d !== null) { m += d / n; }
    for (const d of dev) if (d !== null) ss += (d - m) * (d - m);
    for (let i = 1; i < dev.length; i++) if (dev[i] !== null && dev[i - 1] !== null) { step += (dev[i] - dev[i - 1]) ** 2; steps++; }
    const jitter = steps >= n / 2 && ss > 0 ? (step / steps) / (2 * ss / n) : 0;
    const tight = Math.max(0, Math.min(1, (R - o.lockZero) / (o.lockFull - o.lockZero)));
    const white = Math.max(0, Math.min(1, (jitter - o.lockDriftZero) / (o.lockDriftFull - o.lockDriftZero)));
    // a cluster so tight it can't have drifted far either way counts in full
    return { lock: R >= 0.995 ? tight : tight * white, R, n, jitter };
  }

  function computeBond(beatsA, beatsB, opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    const out = computeBondInner(beatsA, beatsB, o);
    if (!o.useLock || out.fA === null || out.fB === null) return out;
    const L = beatLock(beatsA, beatsB, o, out.fA, out.fB, o.lockBeats, Math.min(o.lockMinBeats, o.lockStartBeats ?? o.lockMinBeats));
    out.rawBase = out.raw; // the score without the lock
    out.lock = L.lock; out.lockR = L.R; out.lockJitter = L.jitter ?? null; out.lockN = L.n;
    // the same heartbeat on both phones is in sync, breathing or not
    if (L.lock > 0 && (out.raw === null || L.lock > out.raw)) { out.raw = L.lock; out.locked = true; }
    return out;
  }

  function computeBondInner(beatsA, beatsB, o) {
    const fA = rateFromBeats(beatsA), fB = rateFromBeats(beatsB);
    const out = { raw: null, R: null, PLV: null, C: null, tempo: null, breath: null, fA, fB, spanMs: 0, wobbleA: null, wobbleB: null };
    if (fA === null || fB === null) return out;
    out.R = Math.exp(-Math.abs(fA - fB) / o.sigma);
    out.PLV = plv(beatsA, beatsB);
    out.ph0 = out.PLV; // measured value, before settling
    if (o.settle > 0) { const p0 = out.PLV ?? 0; out.PLV = p0 + (1 - p0) * Math.min(1, o.settle); }
    out.mode = o.mode;
    out.rate = Math.exp(-Math.abs(fA - fB) / o.sigmaRate);
    if (o.mode === 'guide') {
      // with the guide on, listen for its rhythm; otherwise score the classic way
      if (o.guide && o.guide.on && o.guide.rate > 0) return computeGuide(beatsA, beatsB, o, out);
      out.mode = 'classic';
    } else if (o.mode !== 'classic') {
      // keep R/PLV for the display's rhythm picture, but score the trend way
      return computeTrend(beatsA, beatsB, o, out);
    }
    // rhythm panel picture only (not scored)
    out.tempo = out.PLV === null ? o.wR * out.R : o.wR * out.R + o.wP * out.PLV;
    if (o.useBreath) {
      const coh = hrCoherence(beatsA, beatsB, o);
      if (coh) { out.spanMs = coh.spanMs; out.wobbleA = coh.wobbleA; out.wobbleB = coh.wobbleB; out.lagMs = coh.lagMs ?? null; }
      if (coh && coh.C !== null) {
        out.C = coh.C;
        out.breath = Math.max(0, Math.min(1, coh.C / o.cFull));
      }
    }
    const w = Math.max(0, Math.min(1, o.wRate));
    out.raw = (1 - w) * (out.breath ?? 0) + w * out.rate;
    return out;
  }

  // Did one person's heart follow ONE breath of the guide? Heart rate should
  // rise during the in-breath and fall during the out-breath, peaking around
  // the end of the in-breath (a second or two later in real people).
  // start = server time that breath cycle began, period = its length (ms).
  // Returns {good, corr, swing, lag} or null if there aren't enough beats.
  // This is instant feedback for the players, every breath; the bond itself
  // still comes from computeBond.
  function breathFollow(beats, start, period, opts = {}) {
    const minCorr = opts.minCorr ?? 0.5;   // how well the curve must match the guide's shape
    const minSwing = opts.minSwing ?? 2;   // bpm, top to bottom, within the breath
    const lags = opts.lags ?? [0, 500, 1000, 1500, 2000];
    const s = hrSeries(beats);
    if (s.length < 4) return null;
    let best = null;
    for (const lag of lags) {
      const a = start + lag, b = start + period + lag;
      if (s[0].t > a + 1000 || s[s.length - 1].t < b - 1000) continue; // not covered by beats
      const ys = [], ws = [];
      let j = 0;
      for (let t = a; t <= b; t += 250) {
        const tt = Math.max(s[0].t, Math.min(s[s.length - 1].t, t));
        const r = interp(s, tt, j); j = r.j; ys.push(r.v);
        ws.push(-Math.cos(2 * Math.PI * (t - a) / period)); // highest at the end of the in-breath
      }
      const d = detrend(ys);
      const mw = ws.reduce((x, y) => x + y, 0) / ws.length;
      let sdd = 0, sww = 0, sdw = 0;
      for (let i = 0; i < d.length; i++) { const w = ws[i] - mw; sdd += d[i] * d[i]; sww += w * w; sdw += d[i] * w; }
      const corr = sdd > 0 ? sdw / Math.sqrt(sdd * sww) : 0;
      const swing = Math.max(...d) - Math.min(...d);
      if (!best || corr > best.corr) best = { corr, swing, lag };
    }
    if (!best) return null;
    best.good = best.corr >= minCorr && best.swing >= minSwing;
    return best;
  }

  // The meter the players see. It follows the raw score smoothly, fades when
  // a heart goes quiet, and has hysteresis on the "IN SYNC" moment so it
  // doesn't flicker around the threshold. Shared by the display and the
  // offline analysis tool, so both behave identically.
  // Difficulty: how high the bond must get, how fast it can rise, and how long
  // it must stay "in sync" before the round is won (holdMs).
  const LEVELS = {
    // timed with the guide scoring: pairs who follow the guide from the start
    // win in about 40 s (Gentle), 1 min (Normal), 1 min 15 (Deep); the hold is
    // 10 s (one breath) at every level
    gentle: { label: 'Gentle', on: 0.85, off: 0.75, rate: 0.12, holdMs: 10000, cFull: 0.75 },
    normal: { label: 'Normal', on: 0.9, off: 0.8, rate: 0.06, holdMs: 10000, cFull: 0.8 },
    deep:   { label: 'Deep',   on: 0.9, off: 0.82, rate: 0.05, holdMs: 10000, cFull: 0.85 },
  };
  const levelOpts = (name) => { const l = LEVELS[name] || LEVELS.normal; const { label, ...o } = l; return o; };

  // The meter the players see. It follows the raw score smoothly, fades when
  // a heart goes quiet, and has hysteresis on the "IN SYNC" moment so it
  // doesn't flicker around the threshold. Shared by the display, the phones
  // and the offline analysis tool, so all behave identically.
  //
  // Hold to win: once in sync, the pair must STAY in sync for holdMs (the ring
  // around the merged heart fills). Dropping out drains the ring twice as fast
  // as it filled; `won` turns true when it is full. holdMs 0 = win on reaching sync.
  class BondMeter {
    constructor(opts = {}) {
      this.opts = { ...DEFAULTS, ...opts };
      this.rate = opts.rate ?? 0.1;    // fraction of the way to raw, per beat
      this.on = opts.on ?? 0.9;        // flood turns on at this bond
      this.off = opts.off ?? 0.8;      // ... and off below this one
      this.fade = opts.fade ?? 0.93;   // per 250 ms while a heart is quiet
      this.holdMs = opts.holdMs ?? 8000;
      // the last graceMs of the hold can't be lost: once that close, the ring
      // fills to the end and the round is won whatever the bond does
      this.graceMs = opts.graceMs ?? 3000;
      this.keepMs = Math.max(40000, this.opts.windowMs + 10000);
      this.reset();
    }
    // switch difficulty mid-session (keeps the beats and the bond)
    setLevel(name) {
      const o = levelOpts(name);
      this.rate = o.rate; this.on = o.on; this.off = o.off; this.holdMs = o.holdMs;
      this.opts.cFull = o.cFull;
      this.level = LEVELS[name] ? name : 'normal';
    }
    reset() {
      this.beats = { A: [], B: [] };
      this.bond = 0;
      this.flooded = false;
      this.held = 0;    // ms spent in sync towards holdMs
      this.won = false;
      this.frozen = false;
      this.lockSince = null; // when the beat lock last came up (see beat)
      this.gap0 = null; // trend mode: gap between the average heart rates at the start of the round
      this.last = { raw: null, R: null, PLV: null, C: null, tempo: null, breath: null, spanMs: 0, wobbleA: null, wobbleB: null };
    }
    // carry on after a pause (a phone dropped out): the old beats are stale, so
    // start the heart-rate history again, but keep the bond and the hold where
    // they were until there is enough new history to score
    resume() { this.beats = { A: [], B: [] }; this.frozen = true; }
    get safe() { return this.holdMs > 0 && this.held > 0 && this.held >= this.holdMs - this.graceMs; }
    get hold() { return this.holdMs > 0 ? Math.min(1, this.held / this.holdMs) : (this.flooded ? 1 : 0); }
    // the breathing guide {on, rate, t0 (server ms)}: mode 'guide' listens for it
    setGuide(g) { this.opts.guide = g && g.on ? { on: true, rate: Number(g.rate) || 6, t0: g.t0 } : null; }
    // t is a beat time in the shared (server) clock. bad = the finger moved
    // just then: the beat isn't scored (the picture still beats)
    beat(who, t, bad = false) {
      if (bad) { this._flood(); return this.last; }
      const b = this.beats[who];
      b.push(t);
      while (b.length && b[0] < t - this.keepMs) b.shift();
      const r = computeBond(this.beats.A, this.beats.B, { ...this.opts, gap0: this.gap0 });
      // one heart on both phones stays locked for good; two people who happen
      // to line up drift apart again, so the lock only counts once it has held
      // The lock builds up instead of jumping: from lockStartBeats matching beats
      // the bond starts rising, up to lockCap (short of In sync) once lockMinBeats
      // match and while lockHoldMs runs; after that the lock counts in full.
      if (r.lock !== undefined) {
        const o = this.opts, full = (r.lockN || 0) >= o.lockMinBeats;
        if (full && r.lock >= 0.5) { if (this.lockSince === null) this.lockSince = t; } else if (r.lock < 0.5) this.lockSince = null;
        let allow = 0;
        if (r.lock >= 0.5) {
          const start = Math.min(o.lockMinBeats, o.lockStartBeats ?? o.lockMinBeats);
          const ev = Math.max(0, Math.min(1, ((r.lockN || 0) - start + 1) / (o.lockMinBeats - start + 1)));
          const prog = this.lockSince === null ? 0 : Math.min(1, (t - this.lockSince) / Math.max(1, o.lockHoldMs || 0));
          // early (fewer than lockMinBeats): a small, visible start (up to lockEarly);
          // trusted beats: up to lockCap while lockHoldMs runs; then in full
          const early = o.lockEarly ?? 0.3, cap = o.lockCap ?? 0.8;
          allow = r.lock * (prog >= 1 ? 1 : !full ? early * (0.4 + 0.6 * ev) : early + (cap - early) * prog);
        }
        r.lockTrusted = r.lock >= 0.5 && this.lockSince !== null && t - this.lockSince >= (o.lockHoldMs || 0);
        if (allow > 0 && (r.rawBase === null || allow > r.rawBase)) { r.raw = allow; r.locked = true; } else { r.raw = r.rawBase; r.locked = false; }
      }
      // trend mode: the starting gap is the first one measured on a full window
      if (this.gap0 === null && r.gap !== undefined && (r.spanMs || 0) >= this.opts.convWindowMs * 0.75) this.gap0 = r.gap;
      // after a pause: hold the bond where it was until the breath score is back
      if (this.frozen && (r.breath !== null || r.lockTrusted)) this.frozen = false;
      if (r.raw !== null) {
        this.last = r;
        // rises gradually, falls twice as fast: a slip shows straight away
        // one heart on both phones (the lock counts): no slow build-up, it IS in sync
        const up = r.locked ? Math.max(this.rate, this.opts.lockRate || 0) : this.rate;
        if (!this.frozen) this.bond += (r.raw < this.bond ? 2 * this.rate : up) * (r.raw - this.bond);
      }
      this._flood();
      return r;
    }
    // call every dtMs (250 ms) with whether each heart is live
    tick(liveA, liveB, dtMs = 250) {
      if (!liveA) this.beats.A = [];
      if (!liveB) this.beats.B = [];
      if (!liveA || !liveB) this.bond *= this.fade;
      this._flood();
      if (this.won) return;
      if (this.flooded || this.safe) this.held += dtMs;
      else this.held = Math.max(0, this.held - 2 * dtMs);
      if (this.holdMs <= 0 ? this.flooded : this.held >= this.holdMs) this.won = true;
    }
    _flood() {
      if (!this.flooded && this.bond >= this.on) this.flooded = true;
      if (this.flooded && this.bond < this.off && !this.safe) this.flooded = false; // (not in the last graceMs of the hold)
    }
  }

  // Why is the bond dropping (or stuck)? Returns { who, key, text } or null.
  // In: per player { live, finger, moved, quality, followed (last breath: true/false/null),
  // wobble }, plus the meter's last result (C) and minWobble. Ordered by what
  // matters most: no pulse, then a moving finger, a weak signal, a flat heart
  // rate, someone off the breathing rhythm, and finally both drifting apart.
  // names: how to say each person, e.g. { A: { s: 'You', p: 'Your' }, B: { s: 'Your partner', p: "Your partner's" } }
  function explainDrop(p, L = {}, minWobble = 0.7, names) {
    const ks = ['A', 'B'];
    const n = (k) => (names && names[k]) || { s: k, p: k + "'s" };
    for (const k of ks) if (!p[k].finger) return { who: k, key: 'finger', text: `${n(k).p} finger came off the camera` };
    for (const k of ks) if (p[k].moved) return { who: k, key: 'moved', text: `${n(k).p} finger moved` };
    for (const k of ks) if (!p[k].live) return { who: k, key: 'lost', text: `${n(k).p} pulse dropped out for a moment` };
    for (const k of ks) if (p[k].quality !== undefined && p[k].quality !== null && p[k].quality < 0.4) return { who: k, key: 'weak', text: `${n(k).p} signal is weak` };
    for (const k of ks) if (p[k].wobble !== null && p[k].wobble !== undefined && p[k].wobble < minWobble) return { who: k, key: 'flat', text: `${n(k).p} breathing doesn't show in the heartbeat yet` };
    const off = ks.filter((k) => p[k].followed === false);
    if (off.length === 1) return { who: off[0], key: 'rhythm', text: `${n(off[0]).s} drifted out of the breathing rhythm` };
    if (off.length === 2) return { who: null, key: 'rhythm', text: 'You both drifted out of the breathing rhythm' };
    if (L.C !== null && L.C !== undefined && L.C < 0.5) return { who: null, key: 'apart', text: 'Your heart-rate waves drifted apart' };
    return null;
  }
  // what to do about it, for the person concerned (or both)
  const DROP_TIPS = {
    finger: 'Rest the fingertip back over the camera and torch.',
    moved: 'Hold the phone with your forearm resting on the table, fingertip light on the lens.',
    lost: 'Keep the finger where it was: it comes back in a moment.',
    weak: 'Press a little more gently, and keep the torch covered.',
    flat: 'Breathe slower and deeper, all the way in and out.',
    rhythm: 'Follow the circle: in as it grows, out as it shrinks.',
    apart: 'Breathe with the circle together, slow and deep.',
  };

  const api = { computeBond, beatLock, guideFit, trendMove, rateFromBeats, phaseAt, plv, hrSeries, hrCoherence, breathFollow, BondMeter, LEVELS, levelOpts, lagOptions, explainDrop, DROP_TIPS, DEFAULTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Bond = api;
})(typeof window !== 'undefined' ? window : globalThis);
