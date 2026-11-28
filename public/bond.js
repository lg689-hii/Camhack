// bond.js — how "in sync" two hearts are, from their beat timestamps.
// Works in the browser (window.Bond) and in Node.
//
//   R   = exp(-|f1 - f2| / sigma)            rate match (bpm), 1 = same rate, sigma = 4 bpm
//   PLV = | mean_k exp(i * phiA(tB_k)) |     phase locking: at each of B's
//         beats, where is A within its own beat cycle (0..2pi)? If that stays
//         constant, PLV -> 1; if it wanders, PLV -> 0.
//   raw = wR * R + wP * PLV
(function (root) {
  'use strict';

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
      if (d >= 333 && d <= 1500) ibis.push(d);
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
        if (period < 333 || period > 1500) return null;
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

  function computeBond(beatsA, beatsB, opts = {}) {
    const sigma = opts.sigma ?? 4;
    const wR = opts.wR ?? 0.6, wP = opts.wP ?? 0.4;
    const fA = rateFromBeats(beatsA), fB = rateFromBeats(beatsB);
    if (fA === null || fB === null) return { raw: null, R: null, PLV: null, fA, fB };
    const R = Math.exp(-Math.abs(fA - fB) / sigma);
    const P = plv(beatsA, beatsB);
    const raw = P === null ? R * wR : wR * R + wP * P;
    return { raw, R, PLV: P, fA, fB };
  }

  const api = { computeBond, rateFromBeats, phaseAt, plv };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Bond = api;
})(typeof window !== 'undefined' ? window : globalThis);
