// ppg.js — turns a stream of (time, brightness) samples from a fingertip
// camera into heartbeats. Works in the browser (window.PPG) and in Node.
//
// Idea: each heartbeat pushes blood into the fingertip, which absorbs a bit
// more light, so the average brightness dips slightly once per beat.
// We remove slow drift, smooth out noise, flip the sign (so beats are peaks),
// and detect peaks with a refractory period.
//
// Two outputs, for two jobs:
//   beats  - one timestamp per heartbeat, timed to a fraction of a frame
//            (drives the pumping hearts and the bond maths)
//   bpm    - the rate to SHOW: taken from the rhythm of the last 6 s
//            (autocorrelation), which is far steadier than beat-by-beat
//            counting. Falls back to beat intervals until there's enough signal.
(function (root) {
  'use strict';

  function median(xs) {
    const s = xs.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // least-squares cubic through x[0..n-1]; returns the fitted values
  function cubicFit(x) {
    const n = x.length, K = 4;
    const A = Array.from({ length: K }, () => new Array(K + 1).fill(0));
    for (let i = 0; i < n; i++) {
      const u = (2 * i) / (n - 1) - 1, p = [1, u, u * u, u * u * u];
      for (let r = 0; r < K; r++) { for (let c = 0; c < K; c++) A[r][c] += p[r] * p[c]; A[r][K] += p[r] * x[i]; }
    }
    for (let c = 0; c < K; c++) { // Gaussian elimination
      let piv = c; for (let r = c + 1; r < K; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
      [A[c], A[piv]] = [A[piv], A[c]];
      for (let r = 0; r < K; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k <= K; k++) A[r][k] -= f * A[c][k]; }
    }
    const coef = A.map((row, r) => row[K] / row[r]);
    return x.map((_, i) => { const u = (2 * i) / (n - 1) - 1; return coef[0] + coef[1] * u + coef[2] * u * u + coef[3] * u * u * u; });
  }

  // Gaussian smoothing (sigma in samples), edges handled by renormalising
  function gaussSmooth(x, sigma) {
    const R = Math.ceil(3 * sigma), k = [];
    for (let j = -R; j <= R; j++) k.push(Math.exp(-(j * j) / (2 * sigma * sigma)));
    return x.map((_, i) => {
      let s = 0, w = 0;
      for (let j = -R; j <= R; j++) { const q = i + j; if (q >= 0 && q < x.length) { s += k[j + R] * x[q]; w += k[j + R]; } }
      return s / w;
    });
  }

  class PPGDetector {
    constructor(opts = {}) {
      this.baselineMs = opts.baselineMs ?? 1500;   // drift-removal window
      this.smoothMs = opts.smoothMs ?? 120;        // noise-smoothing window
      this.refractoryMs = opts.refractoryMs ?? 330; // max ~180 bpm
      this.minIbi = opts.minIbi ?? 333;            // 180 bpm
      this.maxIbi = opts.maxIbi ?? 1500;           // 40 bpm
      // smallest pulse we believe, as peak-to-peak brightness of the cleaned
      // signal (0..255 scale). Below this it's camera noise, not a heartbeat:
      // a still picture otherwise produces perfectly regular fake "beats".
      this.minAmp = opts.minAmp ?? 0.08;
      // ignore beats in the first moments after the finger goes on: the
      // finger is still settling and the signal swings wildly
      this.warmupMs = opts.warmupMs ?? 2500;
      this.rhythmWinMs = opts.rhythmWinMs ?? 6000;
      this.reset();
    }

    reset() {
      this.raw = [];        // [{t, v}] last baselineMs of raw samples
      this.rawLong = [];    // [{t, v}] last ~6 s of raw samples, for the rhythm rate
      this.hp = [];         // [{t, v}] drift-removed samples, for smoothing
      this.hp2 = [];        // [{t, v}] once-smoothed samples
      this.sig = [];        // [{t, v}] cleaned signal (last ~6 s), for plotting
      this.slope = [];      // [{t, v}] slope of the cleaned signal, for beat detection
      this.lastBeat = null;
      this.ibis = [];
      this.beats = [];
      this.bpm = null;
      this.quality = 0;
      this.amp = 0;         // peak-to-peak of the cleaned signal over the last 3 s
      this.firstT = null;   // time of the first sample since reset
      this.ibiBpm = null;   // rate from beat intervals (median of the last 5)
      this.rhythmBpm = null; // rate from the rhythm of the last 6 s
      this.rhythmStrength = 0; // 0..1: how strongly the signal repeats
      this.lastRhythmT = 0;
      this.shownBpm = null;  // the rate actually shown, after the jump guard
      this.candidateBpm = null; // first estimate, waiting for a second to agree
      this.pendingBpm = null; // a big jump we're waiting to confirm
      this.lastT = 0;
    }

    // Push one sample. t in ms, v = mean brightness. Returns a beat
    // {t, bpm, quality, ibi, filled} if this sample confirmed a new beat, else
    // null. If `filled` is set, a missed beat at that time was filled in:
    // treat it as a beat that happened just before this one.
    push(t, v) {
      if (this.firstT === null) this.firstT = t;
      this.lastT = t;
      // 1. remove slow drift (finger pressure, exposure changes): fit a
      //    straight line to the last baselineMs and subtract its value now.
      //    (A plain moving average lags behind a drifting signal; a line fit doesn't.)
      this.raw.push({ t, v });
      while (this.raw.length && this.raw[0].t < t - this.baselineMs) this.raw.shift();
      this.rawLong.push({ t, v });
      while (this.rawLong.length && this.rawLong[0].t < t - this.rhythmWinMs - 200) this.rawLong.shift();
      let st = 0, sv = 0, stt = 0, stv = 0;
      const N = this.raw.length;
      for (const s of this.raw) { const x = s.t - t; st += x; sv += s.v; stt += x * x; stv += x * s.v; }
      const den = N * stt - st * st;
      const slope = den !== 0 ? (N * stv - st * sv) / den : 0;
      const trendNow = (sv - slope * st) / N; // line evaluated at x = 0 (now)
      const hpVal = -(v - trendNow); // flipped: more blood = darker = positive peak

      // 2. smooth: mean of the last smoothMs of drift-removed samples
      this.hp.push({ t, v: hpVal });
      while (this.hp.length && this.hp[0].t < t - this.smoothMs) this.hp.shift();
      let sm1 = 0;
      for (const s of this.hp) sm1 += s.v;
      sm1 /= this.hp.length;
      // smooth a second time (two box filters = a triangle filter, which
      // lets far less high-frequency noise through than one box filter)
      this.hp2.push({ t, v: sm1 });
      while (this.hp2.length && this.hp2[0].t < t - this.smoothMs) this.hp2.shift();
      let sm = 0;
      for (const s of this.hp2) sm += s.v;
      sm /= this.hp2.length;

      this.sig.push({ t, v: sm });
      while (this.sig.length && this.sig[0].t < t - 6000) this.sig.shift();

      let lo = Infinity, hi = -Infinity;
      for (let i = this.sig.length - 1; i >= 0 && this.sig[i].t >= t - 3000; i--) {
        const x = this.sig[i].v; if (x < lo) lo = x; if (x > hi) hi = x;
      }
      this.amp = hi - lo;

      // the displayed rate: re-estimate from the rhythm twice a second
      if (t - this.lastRhythmT >= 500) { this.lastRhythmT = t; this._updateRhythm(t); this._chooseBpm(); }

      // need a little history before trusting anything
      if (this.raw.length < 10 || this.sig.length < 4) return null;

      // 3. slope of the signal. A beat is the moment the fingertip darkens
      //    FASTEST (blood rushing in). Using the slope instead of the level
      //    ignores leftover drift and the smaller second bump in each beat.
      const n = this.sig.length;
      const slopeVal = (this.sig[n - 1].v - this.sig[n - 3].v) / (this.sig[n - 1].t - this.sig[n - 3].t);
      this.slope.push({ t: this.sig[n - 2].t, v: slopeVal });
      while (this.slope.length && this.slope[0].t < t - 3000) this.slope.shift();
      const m = this.slope.length;
      if (m < 3) return null;

      // 4. peak of the slope, on the sample before last (we need its neighbour)
      const a = this.slope[m - 3].v, b = this.slope[m - 2].v, c = this.slope[m - 1].v;
      if (!(b > a && b >= c && b > 0)) return null;

      // adaptive threshold: half of the biggest slope seen in the last 2.5 s
      let max = 0;
      for (const s of this.slope) if (s.t >= t - 2500 && s.v > max) max = s.v;
      if (b < 0.5 * max) return null;
      if (this.amp < this.minAmp) return null; // too weak to be a real pulse

      if (this.slope[m - 2].t - this.firstT < this.warmupMs) return null; // finger still settling

      // sub-frame timing: fit a parabola through the 3 slope samples around
      // the peak and take its top. Frames are ~33 ms apart, so taking the
      // frame's own time jitters each beat by up to +-17 ms (a few bpm).
      const curv = a - 2 * b + c;
      const shift = curv < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / curv)) : 0;
      const tb = this.slope[m - 2].t + shift * (this.slope[m - 1].t - this.slope[m - 3].t) / 2;
      // refractory period: ignore anything too soon after the last beat.
      // Once we know the rhythm, "too soon" = 60% of the usual interval,
      // which rejects most noise blips and the second bump in each beat.
      let refractory = this.refractoryMs;
      if (this.ibis.length >= 3) refractory = Math.max(refractory, 0.6 * median(this.ibis.slice(-5)));
      if (this.lastBeat !== null && tb - this.lastBeat < refractory) return null;

      let ibi = null, filled = null;
      if (this.lastBeat !== null) {
        ibi = tb - this.lastBeat;
        // spike repair: an interval about twice the usual one is a missed
        // beat. Fill it in halfway, so the beat stream (and the breath maths
        // that reads it) doesn't see a fake sudden drop in heart rate.
        const usual = this.ibis.length >= 3 ? median(this.ibis.slice(-5)) : null;
        if (usual && ibi / usual > 1.7 && ibi / usual < 2.3) {
          filled = this.lastBeat + ibi / 2;
          this.beats.push(filled);
          this.ibis.push(ibi / 2, ibi / 2);
          while (this.ibis.length > 8) this.ibis.shift();
          ibi = ibi / 2;
        } else if (ibi >= this.minIbi && ibi <= this.maxIbi) {
          this.ibis.push(ibi);
          if (this.ibis.length > 8) this.ibis.shift();
        } else if (ibi > this.maxIbi) {
          // long gap (lost signal): start counting intervals again
          this.ibis = [];
          ibi = null;
        }
      }
      this.lastBeat = tb;
      this.beats.push(tb);
      if (this.beats.length > 20) this.beats.shift();

      this._updateStats();
      // `filled`: time of a missed beat we filled in just before this one (or null)
      return { t: tb, bpm: this.bpm, quality: this.quality, ibi, filled };
    }

    // Autocorrelation: compare the last 6 s of signal with time-shifted copies
    // of itself. The shift where it lines up best is one heartbeat. A single
    // missed or extra beat barely changes the answer.
    _updateRhythm(t) {
      this.rhythmBpm = null; this.rhythmStrength = 0;
      // Work from the RAW samples, cleaned here with filters that look both
      // ways in time. (The live-cleaned signal's drift removal slightly
      // amplifies noise around 0.9 Hz, which at 105-110 bpm is exactly half
      // the heart rate and fakes a "repeats every 2 beats" pattern.)
      const sig = this.rawLong.filter((p) => p.t >= t - this.rhythmWinMs);
      if (sig.length < 20 || sig[sig.length - 1].t - sig[0].t < 4000) return;
      if (sig[0].t - this.firstT < this.warmupMs - 500 && t - this.firstT < this.warmupMs + 4000) return; // settling junk still in the window
      // resample onto an even 30 Hz grid
      const fs = 30, t0 = sig[0].t, n = Math.floor(((sig[sig.length - 1].t - t0) / 1000) * fs);
      const x = new Array(n);
      for (let i = 0, j = 0; i < n; i++) {
        const ti = t0 + (i * 1000) / fs;
        while (j < sig.length - 2 && sig[j + 1].t < ti) j++;
        const p = sig[j], q = sig[j + 1];
        const u = q.t === p.t ? 0 : (ti - p.t) / (q.t - p.t);
        x[i] = p.v + u * (q.v - p.v);
      }
      // remove slow drift across the window (fit and subtract a smooth cubic
      // curve): leftover drift otherwise makes the rate read a little high
      const trend = cubicFit(x);
      for (let i = 0; i < n; i++) x[i] -= trend[i];
      // then remove anything slower than ~0.5 Hz (a smooth Gaussian high-pass:
      // unlike a moving average it can't wipe out any particular heart rate).
      // Without this, slow wander buries the one-beat match and the two-beat
      // match wins, which shows up as the rate halving.
      const slow = gaussSmooth(x, 0.4 * fs);
      for (let i = 0; i < n; i++) x[i] -= slow[i];
      // and smooth away frame-to-frame noise (sigma 60 ms keeps the beat shape)
      const sm = gaussSmooth(x, 0.06 * fs);
      let e0 = 0; for (let i = 0; i < n; i++) { x[i] = -sm[i]; e0 += x[i] * x[i]; }
      if (e0 <= 0) return;
      // search 45-180 bpm. (Below 45 is very rare for someone sitting down,
      // and slow drift on a weak signal masquerades as a rhythm down there.)
      const lagMin = Math.round(0.33 * fs), lagMax = Math.min(Math.round(1.333 * fs), n - 10);
      // average over the overlapping part only (dividing every shift by the
      // same total would favour short shifts and read the rate too high)
      const ac = [];
      for (let L = 0; L <= lagMax + 1; L++) { let s = 0; for (let i = 0; i + L < n; i++) s += x[i] * x[i + L]; ac.push((s / (n - L)) / (e0 / n)); }
      let best = -1, bestV = -Infinity;
      for (let L = lagMin; L <= lagMax; L++) if (ac[L] > bestV) { bestV = ac[L]; best = L; }
      if (best < 0) return;
      // The best match might be TWO or THREE beats (reading half/third the
      // rate): a signal that repeats every beat also repeats every 2 beats,
      // and at fast heart rates the 2-beat match can score slightly higher.
      // So if there's a clear match at 1/3 or 1/2 of that shift, use it.
      for (const k of [3, 2]) {
        const c0 = Math.round(best / k);
        if (c0 < lagMin) continue;
        let cb = -1, cv0 = -Infinity;
        const w = Math.max(2, Math.round(0.1 * c0)); // search +-10% around it
        for (let L = Math.max(lagMin, c0 - w); L <= Math.min(lagMax, c0 + w); L++) if (ac[L] > cv0) { cv0 = ac[L]; cb = L; }
        const isPeak = cb > 0 && ac[cb] >= ac[cb - 1] && ac[cb] >= ac[cb + 1];
        if (isPeak && cv0 > 0.5 * bestV && cv0 > 0.1) { best = cb; bestV = cv0; break; }
      }
      // A real rhythm shows up as a PEAK in the match score. If the best
      // score sits at the very edge of the range (slowest/fastest allowed),
      // the signal is just drifting, not repeating: no answer. (Before this,
      // a drifting signal read as exactly 40 bpm, the slowest allowed.)
      if (best <= lagMin || best >= lagMax || !(ac[best] > ac[best - 1] && ac[best] >= ac[best + 1])) return;
      // ...and a real heartbeat makes the score dip clearly BETWEEN beats
      // (half a beat out of step = a poor match) before peaking again; slow
      // drift only gives gentle bumps. Require a clear dip (prominence).
      let dip = Infinity;
      for (let L = 1; L < best; L++) dip = Math.min(dip, ac[L]);
      if (ac[best] - dip < 0.3) return;
      const pa = ac[best - 1], pb = ac[best], pc = ac[best + 1];
      const cv = pa - 2 * pb + pc;
      const sh = cv < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (pa - pc) / cv)) : 0;
      this.rhythmBpm = (60 * fs) / (best + sh);
      this.rhythmStrength = Math.max(0, pb);
    }

    // Which rate to show:
    //  1. the rhythm rate when the signal clearly repeats, else beat intervals
    //     (halving is prevented inside _updateRhythm; an extra cross-check
    //     against beat intervals was tried and made things worse, because
    //     beat counting double-counts more often than the rhythm halves)
    //  2. jump guard: a sudden change of more than 20% is only shown once it
    //     has lasted 3 s (real heart rates don't jump like that; glitches do)
    _chooseBpm() {
      let c = null, fresh = false; // fresh = a new measurement, not a held value
      const now0 = this.lastT;
      // slow readings (< 55 bpm) need a clearer rhythm before they're believed
      const needStrength = this.rhythmBpm && this.rhythmBpm < 55 ? 0.4 : 0.25;
      if (this.rhythmBpm && this.rhythmStrength >= needStrength && this.amp >= this.minAmp) {
        c = this.rhythmBpm; fresh = true; this.rhythmGoodAt = now0;
      } else if (this.shownBpm && now0 - (this.rhythmGoodAt || 0) < 3000) {
        c = this.shownBpm; // brief weak patch (< 3 s): hold the last good rhythm reading
      } else if (this.ibiBpm && this.ibiBpm >= 45 && this.quality > (this.ibiBpm < 55 ? 0.6 : 0.4)) { c = this.ibiBpm; fresh = true; } // no rhythm yet / for a while (same 45 bpm floor)
      const now = this.lastT;
      if (c === null) {
        // nothing to go on right now: keep showing the last rate for up to 3 s
        // (brief dropouts are common), then blank it
        if (this.shownBpm && now - (this.shownAt || 0) < 2000) { this.bpm = this.shownBpm; return; }
        this.bpm = this.shownBpm = null; this.pendingBpm = null; return;
      }
      this.shownAt = now;
      if (this.shownBpm && now - (this.confirmedAt || 0) > 6000) {
        // nothing has agreed with the shown number for 6 s: it's stale, start over
        this.shownBpm = null; this.pendingBpm = null;
      }
      if (!this.shownBpm) {
        // nothing shown yet: only start showing once two fresh estimates in a
        // row agree (within 10%), so one stray estimate is never shown or held
        if (!fresh) { this.bpm = null; return; }
        if (this.candidateBpm && Math.abs(c / this.candidateBpm - 1) <= 0.1) {
          this.shownBpm = c; this.confirmedAt = now; this.candidateBpm = null; this.pendingBpm = null;
        } else this.candidateBpm = c;
      } else if (Math.abs(c / this.shownBpm - 1) <= 0.2) {
        if (fresh) this.confirmedAt = now; // a new measurement agrees with what's shown
        this.shownBpm = c; this.pendingBpm = null;
      } else if (!this.pendingBpm || Math.abs(c / this.pendingBpm.bpm - 1) > 0.15) {
        this.pendingBpm = { bpm: c, since: now }; // a big jump: wait and see
      } else if (now - this.pendingBpm.since >= 3000) {
        this.shownBpm = c; this.pendingBpm = null; // it lasted: it's real
      }
      this.bpm = this.shownBpm;
    }

    _updateStats() {
      const recent = this.ibis.slice(-5);
      if (recent.length < 2) { this.ibiBpm = null; this._chooseBpm(); this.quality = 0; return; }
      const med = median(recent);
      this.ibiBpm = 60000 / med;
      this._chooseBpm();
      // quality: how regular the recent intervals are (coefficient of variation)
      // robust spread (median absolute deviation) so one bad beat doesn't zero it
      const mad = median(recent.map((x) => Math.abs(x - med)));
      const cv = (1.4826 * mad) / med;
      const regular = Math.max(0, Math.min(1, 1 - cv / 0.2));
      const enough = Math.min(1, recent.length / 4);
      this.quality = regular * enough;
    }
  }

  const api = { PPGDetector, median };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PPG = api;
})(typeof window !== 'undefined' ? window : globalThis);
