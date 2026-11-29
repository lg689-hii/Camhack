// Render from the same delayed server clock for both players. The buffer
// absorbs detector confirmation and relay jitter without shifting either beat train.
window.FilamentView = class FilamentView {
  constructor(canvas, hearts) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.hearts = hearts;
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    this.reset();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  reset() {
    this.strands = {
      A: this.newStrand([255, 158, 85]),
      B: this.newStrand([255, 112, 158]),
    };
    this.reach = .30;
  }

  newStrand(colour) {
    return { colour, pulses: [], beats: [], rates: [], until: 0, presence: 0, swell: 0 };
  }

  resize() {
    const { canvas, ctx, hearts } = this;
    this.width = canvas.clientWidth;
    this.height = canvas.clientHeight;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(this.width * dpr);
    canvas.height = Math.round(this.height * dpr);
    ctx.scale(dpr, dpr);
    const css = getComputedStyle(canvas);
    const inset = parseFloat(css.getPropertyValue('--side-inset')) / 100 * this.width;
    const intoHeart = hearts.A.offsetWidth * .22;
    this.left = inset + intoHeart;
    this.right = this.width - this.left;
    this.y = parseFloat(css.getPropertyValue('--heart-y')) / 100 * this.height;
    this.unit = Math.min(1.5, Math.max(.65, this.width / 1050));
  }

  beat(who, time) {
    const strand = this.strands[who];
    strand.pulses.push(time);
    strand.until = performance.now() + 3000;
    const beats = strand.beats;
    // A clock correction or a dropped/restarted signal must not turn a bad
    // interval into a visible surge in heart rate.
    const last = beats.at(-1);
    if (last !== undefined) {
      if (time <= last) return;
      if (time - last > 3000) beats.length = 0;
    }
    beats.push(time);
    while (beats[0] < time - 18000) beats.shift();
    strand.rates = Bond.hrSeries(beats);
  }

  stop(who) {
    const strand = this.strands[who];
    strand.until = 0;
    strand.beats.length = 0;
    strand.rates = [];
  }

  draw(serverNow, frame, score, won) {
    const dt = Math.min(50, frame - (this.frame ?? frame));
    this.frame = frame;
    const playhead = serverNow - 320;
    const pulseMs = 530;
    const reach = won ? 1 : .30 + .195 * score;
    this.reach += (reach - this.reach) * (1 - Math.exp(-dt / 210));
    const { ctx, width, height } = this;
    ctx.clearRect(0, 0, width, height);

    for (const who of ['A', 'B']) {
      const strand = this.strands[who];
      strand.pulses = strand.pulses.filter(t => t > playhead - pulseMs);
      const pulses = strand.pulses.filter(t => t <= playhead).map(t => playhead - t);
      const active = frame < strand.until && strand.beats[0] <= playhead;
      if (active) strand.presence = 1;
      else strand.presence *= Math.exp(-dt / 470);
      if (strand.presence < .005) strand.presence = 0;
      const swell = active ? this.relativeRate(strand.rates, playhead - 1650) : 0;
      strand.swell += (swell - strand.swell) * (1 - Math.exp(-dt / 240));
      const impulse = Math.max(0, 1 - Math.min(...pulses) / 185);
      const heart = this.hearts[who];
      const intensity = impulse * strand.presence;
      heart.style.setProperty('--heart-level', (.31 + .69 * strand.presence).toFixed(3));
      heart.style.setProperty('--beat-scale', (1 + (this.reducedMotion.matches ? 0 : .12 * intensity)).toFixed(3));
      heart.style.setProperty('--beat-light', (1 + .63 * intensity).toFixed(3));
      this.drawStrand(who, strand, pulses, pulseMs, won);
    }
  }

  // Compare each instantaneous rate with its own recent time-weighted mean.
  // Sample both curves at the same moment, with time for the next beat to land.
  relativeRate(rates, time) {
    if (rates.length < 3 || time < rates[0].t) return 0;
    const start = time - 12000;
    let sum = 0, duration = 0, current = rates[0].hr;
    for (let i = 1; i < rates.length; i++) {
      const a = rates[i - 1], b = rates[i];
      const lo = Math.max(start, a.t), hi = Math.min(time, b.t);
      if (hi <= lo) continue;
      const at = t => a.hr + (b.hr - a.hr) * ((t - a.t) / (b.t - a.t));
      sum += (at(lo) + at(hi)) * .5 * (hi - lo);
      duration += hi - lo;
      current = at(hi);
      if (hi === time) break;
    }
    const held = Math.min(12000, Math.max(0, time - rates.at(-1).t));
    sum += current * held;
    duration += held;
    return duration >= 2200 ? Math.max(-1, Math.min(1, (current - sum / duration) / 4)) : 0;
  }

  drawStrand(who, strand, pulses, pulseMs, won) {
    const { ctx, unit, left, right, y, reach } = this;
    const direction = who === 'A' ? 1 : -1;
    // Each side reaches most of the way to centre by itself. Bond lights the
    // remaining distance, then the full ribbon carries both pulse trains.
    const distance = (right - left) * reach;
    const x0 = who === 'A' ? left : right;
    const x1 = x0 + direction * distance;
    const envelope = this.reducedMotion.matches ? 0 : strand.swell;
    const spread = unit * (13 + 10 * envelope);
    const bow = unit * (14 + 35 * envelope);
    const rgb = strand.colour.join(',');
    const level = strand.presence;
    const glow = ctx.createLinearGradient(x0, y, x1, y);
    glow.addColorStop(0, `rgba(${rgb},${.32 + .66 * level})`);
    glow.addColorStop(.74, `rgba(${rgb},${.14 + (.54 + .22 * reach) * level})`);
    glow.addColorStop(1, `rgba(${rgb},${.03 + (won ? .73 : .2 * reach) * level})`);

    const point = (u, lane) => {
      const s = Math.sin(Math.PI * u);
      return [x0 + direction * distance * u, y - direction * s * (bow + lane * spread)];
    };
    const trace = (lane, from = 0, to = 1) => {
      ctx.beginPath();
      ctx.moveTo(...point(from, lane));
      for (let i = 1; i <= 24; i++) ctx.lineTo(...point(from + (to - from) * i / 24, lane));
    };
    ctx.lineCap = 'round';
    ctx.strokeStyle = glow;
    const weight = .75 + .27 * envelope;
    for (const lane of [-1, -.5, 0, .5, 1]) {
      trace(lane);
      ctx.globalAlpha = lane === 0 ? 1 : .42 + .34 * level;
      ctx.lineWidth = unit * weight * (lane === 0 ? 3.7 : 1.65);
      if (lane === 0 && level > .04) {
        ctx.shadowColor = `rgb(${rgb})`;
        ctx.shadowBlur = unit * (12 + 15 * reach);
      }
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    for (const age of pulses) {
      const u = age / pulseMs;
      const from = Math.max(0, u - .19);
      const to = Math.min(1, u + .032);
      const tail = x0 + direction * distance * from;
      const head = x0 + direction * distance * to;
      const ripple = ctx.createLinearGradient(tail, y, head, y);
      ripple.addColorStop(0, `rgba(${rgb},0)`);
      ripple.addColorStop(.64, `rgba(${rgb},.8)`);
      ripple.addColorStop(1, '#fff5df');
      ctx.strokeStyle = ripple;
      ctx.globalAlpha = level * Math.min(1, (1 - u) * 8);
      ctx.shadowColor = `rgb(${rgb})`;
      ctx.shadowBlur = 15 * unit;
      for (const lane of [-.8, 0, .8]) {
        trace(lane, from, to);
        ctx.lineWidth = unit * (lane === 0 ? 6 : 3);
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
    }
    ctx.globalAlpha = 1;
  }
};
