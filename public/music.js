// music.js — a generated, meditative soundscape for the big screen.
// Nothing is a recording: everything is synthesised with Web Audio, so it fits
// any breathing speed and needs no licence.
//
// It follows the breathing guide: on each in-breath the pad opens up (brighter,
// a little louder, the chord rises) and a soft "wave" of filtered noise rolls in;
// on the out-breath it settles back down. A high shimmer grows with the bond,
// and reaching "in sync" plays a slow bell bloom.
//
//   const m = new Ambient(audioContext);
//   m.start();  m.stop();
//   m.update({ guideOn, size, inhale, bond });   // every animation frame
//   m.bloom();                                   // when the hearts reach sync
//
// Optional: display?track=myfile.mp3 plays that file (from public/) on a loop
// instead of the generated pad, still swelling with the breath.
(function (root) {
  'use strict';

  // D major, sus colours: calm, no tension to resolve
  const N = { D2: 73.42, A2: 110.0, D3: 146.83, E3: 164.81, Fs3: 185.0, A3: 220.0, B3: 246.94,
    D4: 293.66, E4: 329.63, Fs4: 369.99, A4: 440.0, D5: 587.33, Fs5: 739.99, A5: 880.0, D6: 1174.66 };
  const IN_CHORD = [N.A3, N.D4, N.E4, N.A4];   // in-breath: lifts
  const OUT_CHORD = [N.Fs3, N.A3, N.D4, N.Fs4]; // out-breath: settles

  function impulse(ac, seconds = 5, decay = 2.6) {
    const len = Math.floor(ac.sampleRate * seconds), buf = ac.createBuffer(2, len, ac.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
  }
  function noiseBuffer(ac, seconds = 4) {
    const len = Math.floor(ac.sampleRate * seconds), buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0; // pinkish noise: softer than white, like sea or breath
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + w * 0.029; b1 = 0.985 * b1 + w * 0.032; b2 = 0.95 * b2 + w * 0.048;
      d[i] = (b0 + b1 + b2 + w * 0.02) * 0.9;
    }
    return buf;
  }

  class Ambient {
    constructor(ac, opts = {}) {
      this.ac = ac;
      this.output = opts.output || ac.destination;
      this.track = opts.track || null;
      this.on = false;
      this.nodes = null;
    }

    _build() {
      const ac = this.ac, t = ac.currentTime;
      const n = { all: [] };
      const keep = (node) => { n.all.push(node); return node; };
      n.master = keep(ac.createGain()); n.master.gain.value = 0.0001;
      const comp = keep(ac.createDynamicsCompressor());
      comp.threshold.value = -8; comp.ratio.value = 4; // only catches peaks (the bloom), so the breath swell isn't flattened
      n.master.connect(comp); comp.connect(this.output);
      n.reverb = keep(ac.createConvolver()); n.reverb.buffer = impulse(ac);
      const wet = keep(ac.createGain()); wet.gain.value = 0.55;
      n.reverb.connect(wet); wet.connect(n.master);
      const bus = (dry) => { const g = keep(ac.createGain()); g.connect(n.master); const s = keep(ac.createGain()); s.gain.value = dry; g.connect(s); s.connect(n.reverb); return g; };

      // 1. the drone: low D and A, always there, very slowly breathing on its own
      n.drone = bus(0.6); n.drone.gain.value = 0.06;
      const droneLP = keep(ac.createBiquadFilter()); droneLP.type = 'lowpass'; droneLP.frequency.value = 500;
      droneLP.connect(n.drone);
      for (const [f, type, v] of [[N.D2, 'sine', 1], [N.A2, 'triangle', 0.36], [N.D3, 'sine', 0.32]]) {
        for (const det of [0]) { // no detune: two detuned copies of a low note beat (swell) on their own clock
          const o = keep(ac.createOscillator()), g = keep(ac.createGain());
          o.type = type; o.frequency.value = f; o.detune.value = det; g.gain.value = v;
          o.connect(g); g.connect(droneLP); o.start(t);
        }
      }

      // 2. the breathing pad: two chords cross-fading with the breath, through a filter that opens on the in-breath
      n.padLP = keep(ac.createBiquadFilter()); n.padLP.type = 'lowpass'; n.padLP.frequency.value = 600; n.padLP.Q.value = 0.6;
      n.pad = bus(0.9); n.pad.gain.value = 0.0001;
      n.padLP.connect(n.pad);
      n.chordIn = keep(ac.createGain()); n.chordOut = keep(ac.createGain());
      n.chordIn.gain.value = 0; n.chordOut.gain.value = 1;
      n.chordIn.connect(n.padLP); n.chordOut.connect(n.padLP);
      for (const [chord, dest] of [[IN_CHORD, n.chordIn], [OUT_CHORD, n.chordOut]]) {
        chord.forEach((f) => {
          for (const det of [-7, 6]) {
            const o = keep(ac.createOscillator()), g = keep(ac.createGain());
            o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = det; // same tuning in both chords: no beating while they cross-fade
            g.gain.value = 0.045;
            o.connect(g); g.connect(dest); o.start(t);
          }
        });
      }
      if (this.track) this._loadTrack(n, bus);

      // 3. the wave: soft noise that rolls in on the in-breath and out on the out-breath
      const src = keep(ac.createBufferSource()); src.buffer = noiseBuffer(ac); src.loop = true;
      n.waveBP = keep(ac.createBiquadFilter()); n.waveBP.type = 'bandpass'; n.waveBP.frequency.value = 500; n.waveBP.Q.value = 0.7;
      n.wave = bus(0.5); n.wave.gain.value = 0.0001;
      src.connect(n.waveBP); n.waveBP.connect(n.wave); src.start(t);

      // 4. the shimmer: high, quiet, slowly trembling; grows with the bond
      n.shimmer = bus(0.9); n.shimmer.gain.value = 0.0001;
      const trem = keep(ac.createOscillator()), tremAmt = keep(ac.createGain()), tremBase = keep(ac.createGain());
      trem.frequency.value = 0.23; tremAmt.gain.value = 0.2; tremBase.gain.value = 0.8;
      trem.connect(tremAmt); tremAmt.connect(tremBase.gain); tremBase.connect(n.shimmer); trem.start(t);
      for (const [f, det] of [[N.D5, -3], [N.A5, 4], [N.Fs5, 0]]) {
        const o = keep(ac.createOscillator()), g = keep(ac.createGain());
        o.type = 'sine'; o.frequency.value = f; o.detune.value = det; g.gain.value = 0.05;
        o.connect(g); g.connect(tremBase); o.start(t);
      }
      return n;
    }

    _loadTrack(n, bus) {
      fetch(this.track).then((r) => r.arrayBuffer()).then((b) => this.ac.decodeAudioData(b)).then((buf) => {
        if (this.nodes !== n) return;
        const s = this.ac.createBufferSource(); s.buffer = buf; s.loop = true;
        n.all.push(s);
        s.connect(n.padLP); s.start();
        n.chordIn.gain.value = n.chordOut.gain.value = 0; // the track replaces the generated chords
        n.trackOn = true;
      }).catch(() => {}); // no such file: keep the generated pad
    }

    start() {
      if (this.on) return;
      this.on = true;
      if (!this.nodes) this.nodes = this._build();
      const g = this.nodes.master.gain, t = this.ac.currentTime;
      g.cancelScheduledValues(t); g.setValueAtTime(Math.max(0.0001, g.value), t);
      g.exponentialRampToValueAtTime(0.9, t + 4); // fade in over a few seconds
    }

    stop() {
      if (!this.on) return;
      this.on = false;
      const n = this.nodes, t = this.ac.currentTime, g = n.master.gain;
      g.cancelScheduledValues(t); g.setValueAtTime(Math.max(0.0001, g.value), t);
      g.exponentialRampToValueAtTime(0.0001, t + 2.5);
      setTimeout(() => {
        if (this.on || this.nodes !== n) return;
        for (const x of n.all) { try { x.stop && x.stop(); } catch {} try { x.disconnect(); } catch {} }
        this.nodes = null;
      }, 2800);
    }

    // size: 0 (empty) .. 1 (full) from the guide; bond 0..1
    update({ guideOn, size, inhale, bond }) {
      const n = this.nodes;
      if (!this.on || !n) return;
      const t = this.ac.currentTime, glide = 0.25;
      // without the guide, breathe on its own very slowly (one swell per 12 s)
      const s = guideOn ? size : 0.5 - 0.5 * Math.cos(2 * Math.PI * (t % 12) / 12);
      const up = guideOn ? inhale : (t % 12) < 6;
      n.padLP.frequency.setTargetAtTime(380 + 1500 * s * s, t, glide);
      n.pad.gain.setTargetAtTime(0.06 + 0.4 * s, t, glide);
      if (!n.trackOn) {
        // rise into the open chord while breathing in, settle into the warm one breathing out
        n.chordIn.gain.setTargetAtTime(up ? 1 : 0, t, up ? 1.2 : 1.6);
        n.chordOut.gain.setTargetAtTime(up ? 0 : 1, t, up ? 1.2 : 1.6);
      }
      n.wave.gain.setTargetAtTime(0.01 + 0.18 * s, t, glide);
      n.waveBP.frequency.setTargetAtTime(300 + 900 * s, t, glide);
      const b = Math.max(0, Math.min(1, bond || 0));
      n.shimmer.gain.setTargetAtTime(0.0001 + 0.18 * b * b, t, 1.5);
    }

    // the hearts reached sync: a slow, warm bell arpeggio
    bloom() {
      const n = this.nodes;
      if (!this.on || !n) return;
      const ac = this.ac, t = ac.currentTime;
      [N.D5, N.Fs5, N.A5, N.D6].forEach((f, i) => {
        for (const [mult, v] of [[1, 0.1], [2.76, 0.025], [5.4, 0.01]]) { // bell-like partials
          const o = ac.createOscillator(), g = ac.createGain();
          o.type = 'sine'; o.frequency.value = f * mult;
          const at = t + i * 0.45;
          g.gain.setValueAtTime(0.0001, at);
          g.gain.exponentialRampToValueAtTime(v, at + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, at + 5 / mult);
          o.connect(g); g.connect(n.master);
          const s = ac.createGain(); s.gain.value = 1.2; g.connect(s); s.connect(n.reverb);
          o.start(at); o.stop(at + 5.2);
        }
      });
    }
  }

  root.Ambient = Ambient;
})(window);
