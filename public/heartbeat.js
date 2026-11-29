// A soft "lub-dub", like a real heartbeat: two low knocks with a falling
// pitch, the second quieter, through a low-pass filter (no click, no beep).
// B's is a little higher than A's, so the two can be told apart.
function playHeartbeatTone(ac, who, stereo = false, output = ac.destination) {
  const t = ac.currentTime;
  const base = who === 'A' ? 1 : 1.25;
  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 420;
  lp.Q.value = 0.5;
  const pan = stereo && ac.createStereoPanner?.();
  if (pan) {
    pan.pan.value = who === 'A' ? -0.55 : 0.55;
    lp.connect(pan);
    pan.connect(output);
  } else {
    lp.connect(output);
  }
  // [delay s, volume, start Hz, end Hz]: "lub", then the softer "dub"
  for (const [dt, vol, f0, f1] of [[0, 0.32, 150, 70], [0.17, 0.2, 130, 65]]) {
    const knock = ac.createOscillator();
    const gain = ac.createGain();
    knock.type = 'sine';
    knock.frequency.setValueAtTime(f0 * base, t + dt);
    knock.frequency.exponentialRampToValueAtTime(f1 * base, t + dt + 0.12);
    gain.gain.setValueAtTime(0.0001, t + dt);
    gain.gain.exponentialRampToValueAtTime(vol, t + dt + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.2);
    knock.connect(gain);
    gain.connect(lp);
    knock.start(t + dt);
    knock.stop(t + dt + 0.22);
  }
}

// "You both followed that breath": a quiet, low bell that fades slowly
function playBreathBell(ac, output = ac.destination) {
  const t = ac.currentTime;
  for (const [hz, vol] of [[329.63, 0.07], [659.3, 0.015]]) {
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.value = hz;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.15);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 2.2);
    o.connect(g); g.connect(output); o.start(t); o.stop(t + 2.3);
  }
}

// The display and the paired phones play the same mix through a switchable output.
class SessionSound {
  constructor(ac, track) {
    this.ac = ac;
    this.output = ac.createGain();
    this.output.connect(ac.destination);
    this.ambient = new Ambient(ac, { track, output: this.output });
  }

  play(cue) {
    const ac = this.ac, t = ac.currentTime;
    if (cue === 'A' || cue === 'B') return playHeartbeatTone(ac, cue, true, this.output);
    if (cue === 'bloom') return this.ambient.bloom();
    if (cue === 'breath') return playBreathBell(ac, this.output);
    if (!['chime', 'breath', 'milestone'].includes(cue)) return;
    const chord = cue === 'chime';
    const notes = chord ? [261.6, 329.6, 392, 523.3] : [660];
    notes.forEach((hz, i) => {
      const o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = hz;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(chord ? 0.12 : 0.08, t + (chord ? 0.4 + i * 0.15 : 0.02));
      g.gain.exponentialRampToValueAtTime(0.0001, t + (chord ? 4 : 0.8));
      o.connect(g); g.connect(this.output); o.start(t); o.stop(t + (chord ? 4.1 : 0.85));
    });
  }

  close() {
    this.output.disconnect();
    this.ambient.stop();
  }
}
