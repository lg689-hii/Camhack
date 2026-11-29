// hearts-fx.js — how the hearts move, shared by the big screen and the phones.
//
// 1. HeartClock: when each heart's picture beats.
//    Two people almost never have the same heart rate (64 and 78 bpm, say), so
//    if each picture just jumped on its own real beats, two "synced" hearts
//    would still look out of step. Instead each picture follows a smooth
//    oscillator (a phase 0..1, one lap per beat):
//      * pulled towards its own real beats (how far into the beat we are),
//        so at the start every heart shows its own pulse;
//      * and, as the bond grows, pulled towards a shared "conductor" that runs
//        at the average of the two rates (Kuramoto-style coupling).
//    With weight w = 0 the pictures beat exactly with the real hearts; at
//    w = 1 both run on the conductor and beat as one. In between they drift
//    together smoothly, with no jumps or skipped beats. The bpm numbers on
//    screen are always the real ones.
//    Because the phase is predicted, the picture beats when the next beat is
//    due, so it doesn't lag behind the network either.
//
// 2. HeartFX: a canvas behind the hearts with glow, light threads between the
//    two hearts, sparks that travel from one heart to the other on every beat,
//    ripples, and the merge: a burst of light and a shockwave when the two
//    hearts become one.
//
// Works in the browser (window.HeartClock, window.HeartFX) and in Node (tests).
(function (root) {
  'use strict';
  const TAU = Math.PI * 2;
  const wrap = (x) => x - Math.round(x);         // -0.5..0.5 (shortest way round)
  const mod1 = (x) => x - Math.floor(x);
  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

  // ---------------------------------------------------------------- clock
  class HeartClock {
    constructor(opts = {}) {
      this.opts = Object.assign({
        anchor: 7,      // 1/s: how hard each picture follows its own real beats
        couple: 5,      // 1/s: how hard it follows the shared conductor (times w)
        conductor: 1.5, // 1/s: how hard the conductor follows the two hearts
        liveMs: 3000,   // no beat for this long = heart not live
        wEase: 1200,    // ms: how quickly w follows its target
      }, opts);
      this.h = { A: this._heart(), B: this._heart() };
      this.c = 0;            // conductor phase
      this.w = 0;            // current coupling weight
      this.last = null;
      this.onBeat = null;    // (k) => {} when a picture beats
    }
    _heart() { return { beats: [], f: 1 / 850, phi: 0, amp: 0, started: false }; }
    reset() { this.h = { A: this._heart(), B: this._heart() }; this.w = 0; this.last = null; }

    // a real beat of heart k, at local time t (ms, performance.now() clock)
    beat(k, t) {
      const h = this.h[k];
      if (h.beats.length && t <= h.beats[h.beats.length - 1] + 250) return; // doubled
      h.beats.push(t);
      if (h.beats.length > 7) h.beats.shift();
      const ibis = [];
      for (let i = 1; i < h.beats.length; i++) { const d = h.beats[i] - h.beats[i - 1]; if (d > 333 && d < 1500) ibis.push(d); }
      if (ibis.length) {
        const s = ibis.slice(-4).sort((a, b) => a - b);
        const med = s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
        h.f = 1 / med;
      }
      if (!h.started) { h.started = true; h.init = true; }
    }
    live(k, now) {
      const b = this.h[k].beats;
      return b.length > 0 && now - b[b.length - 1] < this.opts.liveMs;
    }
    // where heart k's real beat cycle is right now (0 = beat)
    _real(h, now) { return mod1((now - h.beats[h.beats.length - 1]) * h.f); }

    // advance to time `now`; target = how strongly the hearts should move as one (0..1)
    step(now, target = 0) {
      const o = this.opts;
      const dt = this.last === null ? 16 : Math.max(0, Math.min(100, now - this.last));
      this.last = now;
      this.w += (clamp01(target) - this.w) * Math.min(1, dt / o.wEase);
      const ks = ['A', 'B'].filter((k) => this.live(k, now));
      // the conductor runs at the average rate and gently follows the live hearts
      const fc = ks.length ? ks.reduce((s, k) => s + this.h[k].f, 0) / ks.length : 1 / 900;
      if (ks.length) {
        let re = 0, im = 0;
        for (const k of ks) { re += Math.cos(TAU * this.h[k].phi); im += Math.sin(TAU * this.h[k].phi); }
        // follow the hearts' average only while they aren't yet moving as one
        const pull = (1 - 0.7 * this.w) * o.conductor / 1000;
        if (Math.hypot(re, im) > 0.2) this.c += pull * dt * Math.sin(Math.atan2(im, re) - TAU * this.c) / TAU;
      }
      this.c = mod1(this.c + fc * dt);

      for (const k of ['A', 'B']) {
        const h = this.h[k];
        const live = ks.includes(k);
        h.amp += ((live ? 1 : 0) - h.amp) * Math.min(1, dt / (live ? 400 : 900));
        if (!h.started) continue;
        if (h.init) { h.init = false; h.phi = this._real(h, now); }
        const w = this.w;
        const f = h.f + w * (fc - h.f); // its own rate, blending into the shared one
        let d = f * dt;
        if (live) d += (1 - w) * (o.anchor / 1000) * dt * Math.sin(TAU * wrap(this._real(h, now) - h.phi)) / TAU;
        d += w * (o.couple / 1000) * dt * Math.sin(TAU * wrap(this.c - h.phi)) / TAU;
        d = Math.max(0.25 * h.f * dt, d); // never run backwards
        const before = h.phi;
        h.phi = mod1(h.phi + d);
        if (h.phi < before && live && this.onBeat) this.onBeat(k);
      }
    }

    // how big the picture is right now: a sharp "lub" and a softer "dub" (0..~1)
    env(k) {
      const h = this.h[k];
      if (!h.started) return 0;
      const p = h.phi;
      const g = (x, m, s) => Math.exp(-((x - m) * (x - m)) / (2 * s * s));
      const lub = g(p, 0.035, 0.03) + g(p - 1, 0.035, 0.03);
      const dub = 0.42 * g(p, 0.2, 0.04);
      return Math.min(1, lub + dub) * h.amp;
    }
    phase(k) { return this.h[k].phi; }
    bpm(k) { return 60000 * this.h[k].f; }
    // 1 = the two pictures beat at exactly the same moment
    together() { return 1 - 2 * Math.abs(wrap(this.h.A.phi - this.h.B.phi)); }
    // how strongly the hearts should look as one, from the bond (0..1)
    // (kept small until the bond is really high: below ~40% each picture beats
    // with its own real heart, and even close to sync it only leans halfway)
    static weight(bond, synced) { return synced ? 1 : 0.5 * smooth(0.4, 0.9, bond); }
  }

  // ---------------------------------------------------------------- colours
  // each heart colour has a partner colour for heart B; when the hearts merge
  // B turns into A's colour
  const COLOURS = { amber: '#efad67', rose: '#e58ea0', lilac: '#b59ae5', aqua: '#87c9d1', sage: '#9ec6a1' };
  const NEXT = { amber: 'rose', rose: 'lilac', lilac: 'aqua', aqua: 'sage', sage: 'amber' };
  function palette(name) {
    if (!COLOURS[name]) name = 'amber';
    return { A: COLOURS[name], B: COLOURS[NEXT[name]] };
  }
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const rgba = (hex, a) => { const [r, g, b] = rgb(hex); return `rgba(${r},${g},${b},${clamp01(a).toFixed(3)})`; };
  const mix = (h1, h2, t) => { const a = rgb(h1), b = rgb(h2); return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, '0')).join(''); };

  // ---------------------------------------------------------------- effects
  class HeartFX {
    constructor(canvas, opts = {}) {
      this.cv = canvas;
      this.ctx = canvas.getContext('2d');
      this.colors = opts.colors || palette('amber');
      this.beatRipples = opts.beatRipples !== false;
      this.calm = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
      this.sparks = [];   // travelling from one heart to the other
      this.ripples = [];
      this.parts = [];    // burst particles
      this.waves = [];    // shockwaves
      this.flash = 0;
      this.mergeGlow = 0;
      this.motes = [];
      this.W = 0; this.H = 0;
      this.t = 0;
      this.state = null;
    }
    setColors(c) { this.colors = c; }
    _size() {
      const r = this.cv.getBoundingClientRect(), dpr = Math.min(2, (typeof devicePixelRatio !== 'undefined' && devicePixelRatio) || 1);
      const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
      if (this.cv.width !== w || this.cv.height !== h) { this.cv.width = w; this.cv.height = h; }
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (this.W !== r.width || this.H !== r.height) {
        this.W = r.width; this.H = r.height;
        this.motes = [];
        const n = this.calm ? 0 : Math.round(Math.min(70, (r.width * r.height) / 9000));
        for (let i = 0; i < n; i++) this.motes.push({ x: Math.random() * r.width, y: Math.random() * r.height, s: 0.4 + Math.random() * 1.4, ph: Math.random() * TAU, v: 0.2 + Math.random() * 0.6 });
      }
      this.rect = r;
    }

    // a picture beat: a spark leaves heart k for the other heart, and a ripple
    beat(k) {
      if (!this.state) return;
      const s = this.state;
      const bond = s.bond || 0;
      if (this.beatRipples) {
        this.ripples.push(s.merged ? { k: 'M', t0: this.t, max: 2.1 } : { k, t0: this.t, max: 1.55 + 0.3 * bond });
      }
      if (!s.merged && s.A.live > 0.5 && s.B.live > 0.5 && !this.calm) this.sparks.push({ from: k, t0: this.t, dur: 950 - 250 * bond });
    }

    // the moment the two hearts touch
    burst(x, y) {
      this.flash = 1;
      if (this.calm) return;
      const { A, B } = this.colors;
      const scale = Math.min(this.W, this.H);
      for (let i = 0; i < 260; i++) {
        const a = Math.random() * TAU, sp = (0.15 + Math.random() * Math.random() * 1.1) * scale / 900;
        this.parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 0.02 * scale / 900, life: 1400 + Math.random() * 2400, t0: this.t,
          r: 0.8 + Math.random() * 2.4, c: Math.random() < 0.15 ? '#fff6e8' : Math.random() < 0.5 ? A : B });
      }
      for (let i = 0; i < 3; i++) this.waves.push({ x, y, t0: this.t + i * 160, dur: 1500 + i * 400, max: scale * (0.5 + 0.22 * i) });
    }

    // point on light thread i between the hearts, s = 0 at A, 1 at B
    _thread(s, i, n, a, b, amp, time) {
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len, ny = dx / len;
      const env = Math.sin(Math.PI * s);
      const off = amp * env * Math.sin(TAU * (s * 1.5 - time * 0.00022) + (i * TAU) / n);
      return [a.x + dx * s + nx * off, a.y + dy * s + ny * off];
    }

    // draw one frame. st = { A:{x,y,r,env,live}, B:{...}, bond 0..1, breath 0..1,
    //   guideOn, together 0..1, merged (bool), mergeX, mergeY } in canvas pixels
    frame(now, st) {
      this._size();
      const dt = this.state ? Math.min(60, now - this.t) : 16;
      this.t = now;
      this.state = st;
      const ctx = this.ctx, W = this.W, H = this.H;
      const { A: cA, B: cB } = this.colors;
      const bond = clamp01(st.bond || 0), br = st.guideOn ? st.breath : 0.5;
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';

      const a = st.A, b = st.B;
      const mid = { x: st.merged ? st.mergeX : (a.x + b.x) / 2, y: st.merged ? st.mergeY : (a.y + b.y) / 2 };
      this.mergeGlow += ((st.merged ? 1 : 0) - this.mergeGlow) * Math.min(1, dt / 1400);

      // ---- dust in the air: drifts up slowly, swirls round the hearts once they're one
      for (const m of this.motes) {
        m.ph += dt * 0.0012 * m.v;
        if (this.mergeGlow > 0.05) {
          const dx = m.x - mid.x, dy = m.y - mid.y, d = Math.hypot(dx, dy) || 1;
          const sp = this.mergeGlow * 0.035 * m.v * dt;
          m.x += (-dy / d) * sp; m.y += (dx / d) * sp;
        }
        m.y -= dt * 0.006 * m.v;
        if (m.y < -4) { m.y = H + 4; m.x = Math.random() * W; }
        if (m.x < -4) m.x = W + 4; if (m.x > W + 4) m.x = -4;
        const tw = 0.35 + 0.35 * Math.sin(m.ph) + 0.3 * br;
        ctx.fillStyle = `rgba(255,240,220,${(0.05 + 0.14 * tw * (0.4 + bond)).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(m.x, m.y, m.s, 0, TAU); ctx.fill();
      }

      // ---- a soft glow behind each heart, swelling with its beat and the breath
      const glow = (x, y, r, col, alpha) => {
        if (alpha <= 0.002) return;
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, rgba(col, alpha)); g.addColorStop(0.45, rgba(col, alpha * 0.35)); g.addColorStop(1, rgba(col, 0));
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
      };
      const unite = this.mergeGlow;
      for (const [h, col] of [[a, cA], [b, cB]]) {
        glow(h.x, h.y, h.r * (1.9 + 0.35 * br + 0.5 * h.env), col, (0.07 + 0.2 * h.env + 0.06 * br) * h.live * (1 - 0.6 * unite));
      }
      if (unite > 0.01) {
        const e = Math.max(a.env, b.env);
        const R = Math.min(W, H) * (0.36 + 0.06 * br + 0.06 * e);
        glow(mid.x, mid.y, R, mix(cA, cB, 0.5), unite * (0.22 + 0.22 * e));
        glow(mid.x, mid.y, R * 0.55, '#fff3e2', unite * (0.08 + 0.18 * e));
      }

      // ---- light threads between the hearts: loose and faint while apart,
      // drawn tight and bright as the bond grows
      const both = Math.min(a.live, b.live);
      if (both > 0.02 && unite < 0.98) {
        const n = 3, steps = 48;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const amp = Math.min(len * 0.22, (a.r + b.r) * 0.32) * (1 - 0.72 * bond) * (0.75 + 0.5 * br);
        const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
        grad.addColorStop(0, rgba(cA, 1)); grad.addColorStop(1, rgba(cB, 1));
        ctx.strokeStyle = grad; ctx.lineCap = 'round';
        const vis = both * (1 - unite);
        for (let i = 0; i < n; i++) {
          ctx.globalAlpha = vis * (0.12 + 0.42 * bond) * (0.75 + 0.25 * Math.sin(now * 0.0015 + i * 2));
          ctx.lineWidth = 1 + 1.4 * bond;
          ctx.beginPath();
          for (let j = 0; j <= steps; j++) {
            const [x, y] = this._thread(j / steps, i, n, a, b, amp, now);
            j ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
          }
          ctx.stroke();
        }
        // the bright core appears as they come together
        if (bond > 0.3) {
          ctx.globalAlpha = vis * smooth(0.3, 0.9, bond) * (0.35 + 0.3 * (st.together || 0));
          ctx.lineWidth = 2.5 + 3 * bond;
          ctx.shadowColor = mix(cA, cB, 0.5); ctx.shadowBlur = 14;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          ctx.shadowBlur = 0;
        }
        ctx.globalAlpha = 1;

        // ---- sparks: each beat sends a spark along the thread to the other
        // heart. When two sparks meet in the middle, a flash.
        const keep = [];
        for (const s of this.sparks) {
          const p = (now - s.t0) / s.dur;
          if (p >= 1) continue;
          keep.push(s);
          const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
          const sPos = s.from === 'A' ? e : 1 - e;
          const col = s.from === 'A' ? cA : cB;
          for (let tail = 0; tail < 6; tail++) {
            const sp = s.from === 'A' ? Math.max(0, sPos - tail * 0.018) : Math.min(1, sPos + tail * 0.018);
            const [x, y] = this._thread(sp, 0, 3, a, b, amp, now);
            const al = vis * (1 - tail / 6) * Math.sin(Math.PI * p) * (0.5 + 0.5 * bond);
            glow(x, y, 9 - tail, col, al * 0.9);
          }
        }
        this.sparks = keep;
        // meeting sparks
        const fromA = this.sparks.filter((s) => s.from === 'A'), fromB = this.sparks.filter((s) => s.from === 'B');
        for (const sa of fromA) for (const sb of fromB) {
          const pa = (now - sa.t0) / sa.dur, pb = (now - sb.t0) / sb.dur;
          if (Math.abs(pa - pb) < 0.12 && pa > 0.42 && pa < 0.62) {
            glow(mid.x, mid.y, 26 + 40 * bond, '#fff6ea', vis * (0.25 + 0.45 * bond) * (1 - Math.abs(pa - 0.52) / 0.1));
          }
        }
      } else this.sparks = [];

      // ---- ripples: a ring leaves each heart on its beat
      const rk = [];
      for (const r of this.ripples) {
        const p = (now - r.t0) / 1300;
        if (p >= 1) continue;
        rk.push(r);
        const h = r.k === 'M' ? { x: mid.x, y: mid.y, r: (a.r + b.r) / 2 } : r.k === 'A' ? a : b;
        const col = r.k === 'M' ? mix(cA, cB, 0.5) : r.k === 'A' ? cA : cB;
        const rad = h.r * (0.7 + (r.max - 0.7) * (1 - Math.pow(1 - p, 3)));
        ctx.strokeStyle = rgba(col, (1 - p) * (r.k === 'M' ? 0.3 : 0.26) * (r.k === 'M' ? 1 : (r.k === 'A' ? a.live : b.live)));
        ctx.lineWidth = 1.5 + 2 * (1 - p);
        ctx.beginPath(); ctx.arc(h.x, h.y, rad, 0, TAU); ctx.stroke();
      }
      this.ripples = rk.slice(-12);

      // ---- the merge: shockwaves, a flash and a burst of light
      const wk = [];
      for (const w of this.waves) {
        const p = (now - w.t0) / w.dur;
        if (p < 0) { wk.push(w); continue; }
        if (p >= 1) continue;
        wk.push(w);
        const rad = w.max * (1 - Math.pow(1 - p, 3));
        ctx.strokeStyle = `rgba(255,236,214,${((1 - p) * 0.6).toFixed(3)})`;
        ctx.lineWidth = 2 + 10 * (1 - p);
        ctx.beginPath(); ctx.arc(w.x, w.y, rad, 0, TAU); ctx.stroke();
      }
      this.waves = wk;
      if (this.flash > 0.01) {
        glow(mid.x, mid.y, Math.min(W, H) * (0.3 + 0.5 * (1 - this.flash)), '#fffaf2', this.flash * 0.9);
        this.flash *= Math.pow(0.5, dt / 260);
      }
      const pk = [];
      for (const q of this.parts) {
        const age = now - q.t0;
        if (age > q.life) continue;
        pk.push(q);
        q.vx *= Math.pow(0.5, dt / 900); q.vy *= Math.pow(0.5, dt / 900);
        q.vy -= 0.000008 * dt; // light rises
        q.x += q.vx * dt; q.y += q.vy * dt;
        const al = 1 - age / q.life;
        ctx.fillStyle = rgba(q.c, al * 0.9);
        ctx.beginPath(); ctx.arc(q.x, q.y, q.r * (0.6 + 0.4 * al), 0, TAU); ctx.fill();
      }
      this.parts = pk;

      // ---- once they're one: light orbiting the merged heart
      if (unite > 0.05 && !this.calm) {
        const R = (a.r + b.r) / 2;
        for (let i = 0; i < 18; i++) {
          const ang = now * 0.00035 * (i % 2 ? 1 : -0.7) + (i * TAU) / 18;
          const rr = R * (1.25 + 0.18 * Math.sin(now * 0.001 + i) + 0.12 * br);
          const x = mid.x + Math.cos(ang) * rr, y = mid.y + Math.sin(ang) * rr * 0.92;
          glow(x, y, 6, i % 2 ? cA : cB, unite * 0.55);
        }
      }
      ctx.globalCompositeOperation = 'source-over';
    }
  }

  // ---------------------------------------------------------------- cardiogram
  // A glowing heart-monitor trace, just for the look: each REAL beat (the
  // timestamps the phones sent) is drawn as a full ECG complex (P wave, sharp
  // QRS spike, T wave), scrolling right to left over the last spanMs, with a
  // bright tip at "now". By default both hearts share one baseline; with
  // { split: true } each heart gets its own trace side by side (the first row
  // in the left half, the second in the right). Not part of any score.
  // rows: [{ beats: [server ms], color: '#rrggbb' }], now: server ms
  function blip(dt) { // dt = ms since the R peak; about -0.4..1
    if (dt < -260 || dt > 480) return 0;
    const g = (m, w) => Math.exp(-((dt - m) * (dt - m)) / (2 * w * w));
    return 0.13 * g(-170, 32)   // P
         - 0.16 * g(-28, 7)     // Q
         + 1.0 * g(0, 8)        // R
         - 0.38 * g(24, 9)      // S
         + 0.27 * g(270, 58);   // T
  }
  function drawBeatLine(canvas, now, rows, spanMs = 5000, opts = {}) {
    if (!canvas) return;
    const rr = canvas.getBoundingClientRect(), dpr = Math.min(2, root.devicePixelRatio || 1);
    const w = Math.round(rr.width * dpr), h = Math.round(rr.height * dpr);
    if (!w || !h) return;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = rr.width, H = rr.height;
    ctx.clearRect(0, 0, W, H);
    const x0 = now - spanMs;
    const base = H * 0.64, amp = H * 0.56;
    // each row's lane: the whole width, or its own half (with a gap between)
    const gap = opts.split ? Math.min(48, W * 0.06) : 0;
    const lane = (i) => (opts.split ? { L: i ? W / 2 + gap / 2 : 0, w: W / 2 - gap / 2 } : { L: 0, w: W });
    // faint monitor grid
    ctx.strokeStyle = 'rgba(239,236,225,0.05)'; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < (opts.split ? 2 : 1); i++) {
      const { L, w: lw } = lane(i);
      for (let x = L + lw - 0.5; x > L; x -= 24) { ctx.moveTo(Math.round(x) + 0.5, 0); ctx.lineTo(Math.round(x) + 0.5, H); }
      ctx.moveTo(L, Math.round(base) + 0.5); ctx.lineTo(L + lw, Math.round(base) + 0.5);
    }
    ctx.stroke();
    ctx.globalCompositeOperation = 'lighter';
    rows.forEach((row, ri) => {
      const { L, w: lw } = lane(ri);
      const step = Math.max(1.5, Math.min(3, spanMs / lw / 2)); // fine enough to catch each sharp spike
      const bs = row.beats.filter((t) => t > x0 - 600 && t <= now + 300);
      const pts = [];
      let j = 0;
      for (let t = x0; t <= now; t += step) {
        while (j < bs.length - 1 && bs[j + 1] - t < 260) j++;
        let v = 0;
        for (let q = Math.max(0, j - 1); q <= Math.min(bs.length - 1, j + 1); q++) v += blip(t - bs[q]);
        pts.push([L + (lw * (t - x0)) / spanMs, base - v * amp]);
      }
      if (pts.length < 2) return;
      const trail = (a) => {
        const g = ctx.createLinearGradient(L, 0, L + lw, 0);
        g.addColorStop(0, hexAlpha(row.color, 0)); g.addColorStop(0.35, hexAlpha(row.color, 0.45 * a)); g.addColorStop(1, hexAlpha(row.color, a));
        return g;
      };
      const path = () => { ctx.beginPath(); pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); };
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // wide soft glow, then the bright line
      path(); ctx.strokeStyle = trail(0.22); ctx.lineWidth = 6; ctx.stroke();
      path(); ctx.strokeStyle = trail(1); ctx.lineWidth = 1.8;
      ctx.shadowColor = row.color; ctx.shadowBlur = 10; ctx.stroke(); ctx.shadowBlur = 0;
      // the tip: flares on each new beat
      const last = bs.filter((t) => t <= now).pop();
      const fresh = last === undefined ? 0 : Math.max(0, 1 - (now - last) / 500);
      const [ex, ey] = pts[pts.length - 1];
      const halo = ctx.createRadialGradient(ex, ey, 0, ex, ey, 10 + 14 * fresh);
      halo.addColorStop(0, hexAlpha(row.color, 0.55 + 0.45 * fresh)); halo.addColorStop(1, hexAlpha(row.color, 0));
      ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(ex, ey, 10 + 14 * fresh, 0, TAU); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(ex, ey, 1.8 + 1.2 * fresh, 0, TAU); ctx.fill();
    });
    ctx.globalCompositeOperation = 'source-over';
  }
  function hexAlpha(hex, a) {
    const n = parseInt(String(hex).replace('#', '').slice(0, 6), 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
  }

  const api = { HeartClock, HeartFX, palette, COLOURS, NEXT, smooth, drawBeatLine, blip };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.HeartClock = HeartClock; root.HeartFX = HeartFX; root.HeartPalette = palette; root.HeartsFX = api; root.drawBeatLine = drawBeatLine; }
})(typeof window !== 'undefined' ? window : globalThis);
