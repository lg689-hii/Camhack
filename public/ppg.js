// ppg.js — turns a stream of (time, brightness) samples from a fingertip
// camera into heartbeats. Works in the browser (window.PPG) and in Node.
//
// Idea: each heartbeat pushes blood into the fingertip, which absorbs a bit
// more light, so the average brightness dips slightly once per beat.
// We remove slow drift, smooth out noise, flip the sign (so beats are peaks),
// and detect peaks with a refractory period.
(function (root) {
  'use strict';

  function median(xs) {
    const s = xs.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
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
      this.reset();
    }

    reset() {
      this.raw = [];        // [{t, v}] last baselineMs of raw samples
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
    }

    // Push one sample. t in ms, v = mean brightness. Returns a beat
    // {t, bpm, quality, ibi} if this sample confirmed a new beat, else null.
    push(t, v) {
      // 1. remove slow drift (finger pressure, exposure changes): fit a
      //    straight line to the last baselineMs and subtract its value now.
      //    (A plain moving average lags behind a drifting signal; a line fit doesn't.)
      this.raw.push({ t, v });
      while (this.raw.length && this.raw[0].t < t - this.baselineMs) this.raw.shift();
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

      const tb = this.slope[m - 2].t;
      // refractory period: ignore anything too soon after the last beat.
      // Once we know the rhythm, "too soon" = 60% of the usual interval,
      // which rejects most noise blips and the second bump in each beat.
      let refractory = this.refractoryMs;
      if (this.ibis.length >= 3) refractory = Math.max(refractory, 0.6 * median(this.ibis.slice(-5)));
      if (this.lastBeat !== null && tb - this.lastBeat < refractory) return null;

      let ibi = null;
      if (this.lastBeat !== null) {
        ibi = tb - this.lastBeat;
        if (ibi >= this.minIbi && ibi <= this.maxIbi) {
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
      return { t: tb, bpm: this.bpm, quality: this.quality, ibi };
    }

    _updateStats() {
      const recent = this.ibis.slice(-5);
      if (recent.length < 2) { this.bpm = null; this.quality = 0; return; }
      const med = median(recent);
      this.bpm = 60000 / med;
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
