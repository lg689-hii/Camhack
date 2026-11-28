// lab-algos.js — offline analysis of a fingertip-camera recording, used by the
// one-phone test page (lab.html). Pure functions, runs in the browser
// (window.LabAlgos) and in Node (for tests).
//
// A recording is a list of frames: [t_ms, r, g, b, coverage, satR, satG]
//   r,g,b      mean brightness of the frame (0..255)
//   coverage   fraction of pixels that look like lit fingertip (0..1)
//   satR/satG  fraction of pixels at 250+ in red / green (clipped = useless)
(function (root) {
  'use strict';
  const PPGmod = (typeof module !== 'undefined' && module.exports) ? require('./ppg.js') : root.PPG;

  const CH = { r: 1, g: 2, b: 3 };
  const median = (xs) => { if (!xs.length) return null; const s = xs.slice().sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const mean = (xs) => xs.reduce((s, x) => s + x, 0) / (xs.length || 1);
  const sd = (xs) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))); };

  // ---- 1. camera timing: is the phone delivering steady frames? ----
  function frameTiming(frames) {
    const dts = [];
    for (let i = 1; i < frames.length; i++) dts.push(frames[i][0] - frames[i - 1][0]);
    const med = median(dts) || 33;
    return {
      fps: 1000 / med,
      jitterMs: sd(dts),
      gaps: dts.filter((d) => d > 2.2 * med).length, // dropped frames
      seconds: frames.length ? (frames[frames.length - 1][0] - frames[0][0]) / 1000 : 0,
    };
  }

  // ---- 2. resample one colour channel onto an even time grid ----
  function resample(frames, ch, fs = 30) {
    const idx = CH[ch];
    const t0 = frames[0][0], t1 = frames[frames.length - 1][0];
    const n = Math.floor(((t1 - t0) / 1000) * fs);
    const x = new Array(n);
    let j = 0;
    for (let i = 0; i < n; i++) {
      const t = t0 + (i * 1000) / fs;
      while (j < frames.length - 2 && frames[j + 1][0] < t) j++;
      const a = frames[j], b = frames[j + 1];
      const u = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
      x[i] = a[idx] + u * (b[idx] - a[idx]);
    }
    return { fs, t0, x };
  }

  // centred moving average (offline, so we can look both ways: no lag)
  function movAvg(x, w) {
    const h = Math.max(1, Math.floor(w / 2)), out = new Array(x.length);
    let s = 0, n = 0, lo = 0, hi = -1;
    for (let i = 0; i < x.length; i++) {
      while (hi < Math.min(x.length - 1, i + h)) { s += x[++hi]; n++; }
      while (lo < i - h) { s -= x[lo++]; n--; }
      out[i] = s / n;
    }
    return out;
  }

  // keep only the heart-rate band: remove drift (1.5 s) and smooth (2 x 120 ms)
  function clean(x, fs) {
    const base = movAvg(x, Math.round(1.5 * fs));
    const hp = x.map((v, i) => -(v - base[i])); // flipped: blood in = peak
    const w = Math.max(1, Math.round(0.12 * fs));
    return movAvg(movAvg(hp, w), w);
  }

  // ---- 3. spectrum: how much of the signal is a steady heartbeat? ----
  // Power at each frequency between 0.7 and 3.5 Hz (42-210 bpm). A good pulse
  // is one tall, narrow peak. SNR = power near the peak vs the average power
  // elsewhere in the band, in decibels (10 dB = peak 10x stronger).
  // Welch's method: average the spectra of overlapping 10 s pieces. Random
  // noise averages out to a flat floor; a real heartbeat keeps its peak.
  function spectrum(y, fs, fmin = 0.7, fmax = 3.5, df = 0.01) {
    const seg = Math.min(y.length, Math.round(10 * fs)), hop = Math.max(1, Math.round(seg / 2));
    const win = Array.from({ length: seg }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (seg - 1))); // Hann
    const freqs = [];
    for (let f = fmin; f <= fmax + 1e-9; f += df) freqs.push(f);
    const power = new Array(freqs.length).fill(0);
    let nSeg = 0;
    for (let s0 = 0; s0 + seg <= y.length; s0 += hop) {
      nSeg++;
      for (let fi = 0; fi < freqs.length; fi++) {
        const k = (2 * Math.PI * freqs[fi]) / fs;
        let re = 0, im = 0;
        for (let i = 0; i < seg; i++) { const v = y[s0 + i] * win[i]; re += v * Math.cos(k * i); im -= v * Math.sin(k * i); }
        power[fi] += re * re + im * im;
      }
    }
    for (let fi = 0; fi < power.length; fi++) power[fi] /= Math.max(1, nSeg);
    let pi = 0;
    for (let i = 1; i < power.length; i++) if (power[i] > power[pi]) pi = i;
    const fPeak = freqs[pi];
    let inPk = 0, nIn = 0; const floor = [];
    for (let i = 0; i < freqs.length; i++) {
      const d = Math.abs(freqs[i] - fPeak), d2 = Math.abs(freqs[i] - 2 * fPeak);
      if (d <= 0.08) { inPk += power[i]; nIn++; } else if (d > 0.2 && d2 > 0.2) floor.push(power[i]);
    }
    // noise floor = median power away from the peak (one stray bump can't inflate it)
    const snrDb = 10 * Math.log10((inPk / Math.max(1, nIn)) / Math.max(1e-12, median(floor) || 1e-12));
    return { freqs, power, bpm: fPeak * 60, snrDb };
  }

  // ---- 4. rhythm-based rate: autocorrelation over a sliding window ----
  // Compare the signal with time-shifted copies of itself; the shift where it
  // matches best is one heartbeat. A single missed or extra beat barely moves it.
  function autocorrRate(y, fs, winS = 6, stepS = 1) {
    const out = [], W = Math.round(winS * fs), S = Math.round(stepS * fs);
    const lagMin = Math.round(0.33 * fs), lagMax = Math.round(1.5 * fs);
    for (let s = 0; s + W <= y.length; s += S) {
      const seg = y.slice(s, s + W), m = mean(seg);
      const z = seg.map((v) => v - m);
      const e0 = z.reduce((a, v) => a + v * v, 0) || 1;
      const ac = [];
      for (let L = 0; L <= lagMax + 1; L++) { let a = 0; for (let i = 0; i + L < W; i++) a += z[i] * z[i + L]; ac.push(a / e0); }
      let best = lagMin;
      for (let L = lagMin; L <= lagMax; L++) if (ac[L] > ac[best]) best = L;
      // refine between samples with a parabola through the 3 points around the max
      const a = ac[best - 1], b = ac[best], c = ac[best + 1];
      const shift = (a - 2 * b + c) !== 0 ? 0.5 * (a - c) / (a - 2 * b + c) : 0;
      out.push({ t: (s + W / 2) / fs, bpm: (60 * fs) / (best + shift), strength: b });
    }
    return out;
  }

  // ---- 5. beats from the same detector the phone page uses ----
  function detectBeats(frames, ch, opts) {
    const det = new PPGmod.PPGDetector(opts);
    const idx = CH[ch], beats = [];
    for (const f of frames) {
      const b = det.push(f[0], f[idx]);
      if (!b) continue;
      if (b.filled) beats.push({ t: b.filled, bpm: b.bpm, quality: b.quality, filled: true });
      beats.push(b);
    }
    return beats;
  }

  // ---- 6. spike repair (artifact correction) ----
  // Each new interval is compared with the median of the last 7 accepted ones:
  //   within ±30%       -> keep            (real heart-rate changes are slower)
  //   about 2x (1.7-2.3) -> missed beat: split into two
  //   much shorter, and adding the next interval gives about 1x -> extra beat: merge
  //   anything else     -> reject
  // Recovery: if 3 rejected intervals in a row agree with each other (±15%),
  // the heart really did change rate (or we started wrong): accept the new rate.
  function correctIBIs(beatTimes, opts = {}) {
    const tol = opts.tol ?? 0.3;
    const raw = [];
    for (let i = 1; i < beatTimes.length; i++) raw.push({ t: beatTimes[i], ibi: beatTimes[i] - beatTimes[i - 1] });
    const accepted = [], log = [];
    let pending = [];
    const ref = () => median(accepted.slice(-7).map((a) => a.ibi));
    for (let i = 0; i < raw.length; i++) {
      const { t, ibi } = raw[i];
      if (ibi < 250 || ibi > 2500) { log.push({ t, ibi, action: 'reject' }); continue; }
      if (accepted.length < 3) { accepted.push({ t, ibi }); log.push({ t, ibi, action: 'ok' }); continue; }
      const m = ref(), r = ibi / m;
      if (r > 1 - tol && r < 1 + tol) { accepted.push({ t, ibi }); log.push({ t, ibi, action: 'ok' }); pending = []; continue; }
      if (r >= 1.7 && r <= 2.3) {
        accepted.push({ t: t - ibi / 2, ibi: ibi / 2 }, { t, ibi: ibi / 2 });
        log.push({ t, ibi, action: 'split' }); pending = []; continue;
      }
      if (r < 0.7 && i + 1 < raw.length) {
        const sum = ibi + raw[i + 1].ibi;
        if (sum / m > 1 - tol && sum / m < 1 + tol) {
          accepted.push({ t: raw[i + 1].t, ibi: sum });
          log.push({ t, ibi, action: 'merge' }); i++; pending = []; continue;
        }
      }
      log.push({ t, ibi, action: 'reject' });
      pending.push({ t, ibi });
      if (pending.length >= 3) {
        const last = pending.slice(-3), pm = median(last.map((p) => p.ibi));
        if (last.every((p) => Math.abs(p.ibi / pm - 1) < 0.15)) {
          for (const p of last) accepted.push(p);
          log.push({ t, ibi, action: 'recover' });
          pending = [];
        }
      }
    }
    accepted.sort((a, b) => a.t - b.t);
    return { accepted, log };
  }

  // bpm over time from intervals: median of the last 5
  function bpmSeries(ibis) {
    const out = [];
    for (let i = 0; i < ibis.length; i++) {
      const w = ibis.slice(Math.max(0, i - 4), i + 1).map((x) => x.ibi);
      if (w.length >= 3) out.push({ t: ibis[i].t, bpm: 60000 / median(w) });
    }
    return out;
  }

  function steadiness(series) {
    const b = series.map((s) => s.bpm);
    if (b.length < 3) return { median: null, sd: null, maxJump: null, n: b.length };
    let maxJump = 0;
    for (let i = 1; i < b.length; i++) maxJump = Math.max(maxJump, Math.abs(b[i] - b[i - 1]));
    return { median: median(b), sd: sd(b), maxJump, n: b.length };
  }

  // ---- 7. what the camera saw: finger placement, clipping, movement ----
  function sceneChecks(frames) {
    const cov = frames.map((f) => f[4]);
    const jumps = [];
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1][1] + frames[i - 1][2], b = frames[i][1] + frames[i][2];
      if (Math.abs(b - a) > 0.03 * a) {
        if (!jumps.length || frames[i][0] - jumps[jumps.length - 1] > 500) jumps.push(frames[i][0]);
      }
    }
    return {
      coverage: mean(cov),
      badCoverage: cov.filter((c) => c < 0.8).length / (cov.length || 1),
      satR: mean(frames.map((f) => f[5])),
      satG: mean(frames.map((f) => f[6])),
      brightness: mean(frames.map((f) => (f[1] + f[2] + f[3]) / 3)),
      jumps, // times of sudden brightness changes (movement or exposure)
    };
  }

  // pulse size as % of brightness, per channel (how visible the heartbeat is)
  function pulsePct(raw, y) {
    return (2.83 * sd(y.slice(Math.round(y.length * 0.1)))) / Math.max(1, mean(raw)) * 100;
  }

  // ---- 8. everything together, plus a plain-English verdict ----
  function analyse(frames, opts = {}) {
    const timing = frameTiming(frames);
    const scene = sceneChecks(frames);
    const ch = {};
    for (const c of ['r', 'g', 'b']) {
      const { fs, x } = resample(frames, c, 30);
      const y = clean(x, fs);
      // spectrum on the drift-removed but UNsmoothed signal: smoothing would
      // tilt the noise floor and make random noise look like a peak
      const base = movAvg(x, Math.round(3 * fs));
      const sp = spectrum(x.map((v, i) => v - base[i]), fs);
      ch[c] = { y, fs, spectrum: sp, snrDb: sp.snrDb, spectralBpm: sp.bpm, pulsePct: pulsePct(x, y) };
    }
    // best channel = clearest heartbeat peak (blue is rarely useful but shown)
    const best = ['g', 'r'].reduce((a, c) => (ch[c].snrDb > ch[a].snrDb ? c : a), 'g');
    const beats = detectBeats(frames, best);
    const beatTimes = beats.map((b) => b.t);
    const rawIbis = [];
    for (let i = 1; i < beatTimes.length; i++) rawIbis.push({ t: beatTimes[i], ibi: beatTimes[i] - beatTimes[i - 1] });
    const corr = correctIBIs(beatTimes);
    const ac = autocorrRate(ch[best].y, 30);
    const methods = {
      current: { label: 'Detector: the number the phone shows', series: beats.filter((b) => b.bpm).map((b) => ({ t: b.t, bpm: b.bpm })) },
      repaired: { label: 'Beat-by-beat intervals (+ extra repair)', series: bpmSeries(corr.accepted) },
      rhythm: { label: 'Rhythm-based (autocorrelation, 6 s window)', series: ac.map((a) => ({ t: frames[0][0] + a.t * 1000, bpm: a.bpm })) },
    };
    for (const k in methods) methods[k].stats = steadiness(methods[k].series.filter((s) => s.t - frames[0][0] > 6000));
    const actions = corr.log.reduce((m, l) => { m[l.action] = (m[l.action] || 0) + 1; return m; }, {});

    const ref = opts.referenceBpm || null;
    const v = verdict({ timing, scene, ch, best, methods, actions, ref, nIbis: rawIbis.length });
    return { timing, scene, ch, best, beats, rawIbis, corr, actions, methods, ref, verdict: v };
  }

  function verdict({ timing, scene, ch, best, methods, actions, ref, nIbis }) {
    const problems = [], good = [];
    const snr = ch[best].snrDb, specBpm = ch[best].spectralBpm;

    if (timing.fps < 20) problems.push(`Camera only delivers ${timing.fps.toFixed(0)} frames/s (want ~30). Timing of each beat is coarse.`);
    else good.push(`Camera: ${timing.fps.toFixed(0)} frames/s, timing jitter ${timing.jitterMs.toFixed(0)} ms.`);
    if (timing.gaps > 5) problems.push(`${timing.gaps} dropped-frame gaps: the phone is struggling (close other apps, low-power mode off).`);
    if (scene.badCoverage > 0.15) problems.push(`Finger didn't fully cover the lens ${(scene.badCoverage * 100).toFixed(0)}% of the time.`);
    if (scene.satR > 0.5) problems.push(`Red channel clipped (${(scene.satR * 100).toFixed(0)}% of pixels at max): too much light, the pulse is invisible in red.${scene.satG < 0.2 ? ' Green is fine, so it uses green.' : ''}`);
    if (scene.brightness < 25) problems.push('Very dark picture: pressing too hard (blood squeezed out) or no light behind the finger.');
    const jumpsPerMin = scene.jumps.length / Math.max(0.5, timing.seconds / 60);
    if (jumpsPerMin > 6) problems.push(`${scene.jumps.length} sudden brightness jumps: finger movement or the camera re-adjusting exposure.`);

    let headline;
    const rawOk = snr >= 8; // random noise scores up to ~6 dB, so 8+ means a real pulse
    if (ref && Math.abs(specBpm - ref) > 12 && Math.abs(specBpm - 2 * ref) > 12) {
      problems.push(`The regular rhythm in the signal (${specBpm.toFixed(0)} bpm) doesn't match your count (${ref}). It may not be your pulse: e.g. flickering room light, or movement in a rhythm.`);
    }
    if (scene.badCoverage > 0.5) {
      return { headline: 'NO FINGER: the lens wasn\'t covered for most of the test, so the numbers below mean nothing. Cover the camera and torch fully and run again.', problems, notes: good, level: 'bad' };
    }
    const cur = methods.current.stats, rep = methods.repaired.stats, rhy = methods.rhythm.stats;
    const jumpy = cur.sd === null || cur.sd > 3 || cur.maxJump > 8; // what you'd notice on screen
    if (!rawOk) {
      headline = `SENSING PROBLEM: the heartbeat is barely visible in the raw camera signal (clarity ${snr.toFixed(1)} dB; want 8+). No detector can fix this: fix the light/finger/lens first, or use the native app / a clip-on sensor.`;
    } else if (jumpy) {
      headline = `DETECTOR PROBLEM: the raw signal is clear (clarity ${snr.toFixed(1)} dB, rhythm says ~${specBpm.toFixed(0)} bpm), but the beat-by-beat detector is unsteady. Fixable in software.`;
      if (rep.sd !== null && rep.sd < cur.sd * 0.7) good.push(`Spike repair cuts the wobble from ±${cur.sd.toFixed(1)} to ±${rep.sd.toFixed(1)} bpm.`);
      if (rhy.sd !== null && rhy.sd < cur.sd * 0.7) good.push(`Rhythm-based rate is steadier still: ±${rhy.sd.toFixed(1)} bpm.`);
    } else {
      headline = `GOOD: clear signal (clarity ${snr.toFixed(1)} dB) and a steady reading (±${cur.sd.toFixed(1)} bpm around ${cur.median.toFixed(0)}).`;
    }
    const fixedCount = (actions.split || 0) + (actions.merge || 0) + (actions.reject || 0);
    if (nIbis) good.push(`Spike repair changed ${fixedCount} of ${nIbis} beat intervals (${actions.split || 0} missed beats, ${actions.merge || 0} extra beats, ${actions.reject || 0} thrown out).`);
    if (ref) {
      const errs = [['current', cur.median], ['repaired', rep.median], ['rhythm', rhy.median], ['spectrum', specBpm]]
        .filter(([, b]) => b).map(([k, b]) => `${k} ${b.toFixed(0)} (${b - ref >= 0 ? '+' : ''}${(b - ref).toFixed(0)})`);
      good.push(`Against your counted ${ref} bpm: ${errs.join(', ')}.`);
    }
    return { headline, problems, notes: good, level: !rawOk ? 'bad' : jumpy ? 'warn' : 'good' };
  }

  const api = { analyse, frameTiming, resample, clean, spectrum, autocorrRate, correctIBIs, bpmSeries, steadiness, sceneChecks, median };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LabAlgos = api;
})(typeof window !== 'undefined' ? window : globalThis);
