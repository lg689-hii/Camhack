// bond.js — how "in sync" two hearts are, from their beat timestamps.
// Works in the browser (window.Bond) and in Node.
//
// There are two ways to be in sync, and the bond takes whichever is stronger:
//
//  1. TEMPO: the hearts beat at the same rate, ideally locked in step.
//       R   = exp(-|fA - fB| / sigma)          rate match (bpm), 1 = same rate
//       PLV = | mean_k exp(i * phiA(tB_k)) |   phase locking: at each of B's
//             beats, where is A within its own beat cycle (0..2pi)? If that
//             stays constant, PLV -> 1; if it wanders, PLV -> 0.
//       tempo = wR * R + wP * PLV
//
//  2. BREATH: the heart rates rise and fall TOGETHER. Heart rate goes up on
//     every in-breath and down on every out-breath (respiratory sinus
//     arrhythmia), so two people breathing together get matching wobbles in
//     heart rate even if their resting rates are 10 bpm apart.
//       C      = correlation of the two heart-rate curves over the last ~30 s,
//                at the best offset within ±maxLagMs (each heart reacts to the
//                breath with its own delay, so "parallel" waves may be shifted)
//       breath = clamp(C / cFull, 0, 1)        cFull: the correlation that counts as perfect
//
//   raw = max(tempo, breath)
(function (root) {
  'use strict';

  const DEFAULTS = {
    sigma: 4,        // bpm: how forgiving the rate match is
    wR: 0.6,         // tempo = wR*R + wP*PLV
    wP: 0.4,
    windowMs: 30000, // breath: how much heart-rate history to correlate
    minOverlapMs: 10000, // breath: need at least this much shared history
    minWobble: 0.7,  // breath: each heart rate must wobble at least this much (bpm, std)
    cFull: 0.8,      // breath: correlation that counts as 100%
    maxLagMs: 2000,  // breath: the waves may be offset by up to this much (each heart lags its breath differently)
    useBreath: true,
    settle: 0,       // 0..1: eases the phase lock towards 1 (set by display.js over time)
  };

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

  function computeBond(beatsA, beatsB, opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    const fA = rateFromBeats(beatsA), fB = rateFromBeats(beatsB);
    const out = { raw: null, R: null, PLV: null, C: null, tempo: null, breath: null, fA, fB, spanMs: 0, wobbleA: null, wobbleB: null };
    if (fA === null || fB === null) return out;
    out.R = Math.exp(-Math.abs(fA - fB) / o.sigma);
    out.PLV = plv(beatsA, beatsB);
    out.ph0 = out.PLV; // measured value, before settling
    if (o.settle > 0) { const p0 = out.PLV ?? 0; out.PLV = p0 + (1 - p0) * Math.min(1, o.settle); }
    out.tempo = out.PLV === null ? o.wR * out.R : o.wR * out.R + o.wP * out.PLV;
    if (o.useBreath) {
      const coh = hrCoherence(beatsA, beatsB, o);
      if (coh) { out.spanMs = coh.spanMs; out.wobbleA = coh.wobbleA; out.wobbleB = coh.wobbleB; out.lagMs = coh.lagMs ?? null; }
      if (coh && coh.C !== null) {
        out.C = coh.C;
        out.breath = Math.max(0, Math.min(1, coh.C / o.cFull));
      }
    }
    out.raw = Math.max(out.tempo, out.breath ?? 0);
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
  class BondMeter {
    constructor(opts = {}) {
      this.opts = { ...DEFAULTS, ...opts };
      this.rate = opts.rate ?? 0.2;    // fraction of the way to raw, per beat
      this.on = opts.on ?? 0.9;        // flood turns on at this bond
      this.off = opts.off ?? 0.8;      // ... and off below this one
      this.fade = opts.fade ?? 0.93;   // per 250 ms while a heart is quiet
      this.keepMs = Math.max(40000, this.opts.windowMs + 10000);
      this.reset();
    }
    reset() {
      this.beats = { A: [], B: [] };
      this.bond = 0;
      this.flooded = false;
      this.last = { raw: null, R: null, PLV: null, C: null, tempo: null, breath: null, spanMs: 0, wobbleA: null, wobbleB: null };
    }
    // t is a beat time in the shared (server) clock
    beat(who, t) {
      const b = this.beats[who];
      b.push(t);
      while (b.length && b[0] < t - this.keepMs) b.shift();
      const r = computeBond(this.beats.A, this.beats.B, this.opts);
      if (r.raw !== null) {
        this.last = r;
        this.bond += this.rate * (r.raw - this.bond); // rises gradually rather than jumping
      }
      this._flood();
      return r;
    }
    // call every 250 ms with whether each heart is live
    tick(liveA, liveB) {
      if (!liveA) this.beats.A = [];
      if (!liveB) this.beats.B = [];
      if (!liveA || !liveB) this.bond *= this.fade;
      this._flood();
    }
    _flood() {
      if (!this.flooded && this.bond >= this.on) this.flooded = true;
      if (this.flooded && this.bond < this.off) this.flooded = false;
    }
  }

  const api = { computeBond, rateFromBeats, phaseAt, plv, hrSeries, hrCoherence, breathFollow, BondMeter, DEFAULTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Bond = api;
})(typeof window !== 'undefined' ? window : globalThis);
