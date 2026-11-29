// Each player has a note in an open fifth, with two quiet overtones.
function playHeartbeatTone(ac, who, stereo = false, output = ac.destination) {
  const t = ac.currentTime;
  const pitch = who === 'A' ? 261.63 : 392;
  const envelope = ac.createGain();
  envelope.gain.setValueAtTime(0, t);
  envelope.gain.linearRampToValueAtTime(0.14, t + 0.025);
  envelope.gain.exponentialRampToValueAtTime(0.04, t + 0.22);
  envelope.gain.exponentialRampToValueAtTime(0.0001, t + 0.72);
  const pan = stereo && ac.createStereoPanner?.();
  if (pan) {
    pan.pan.value = who === 'A' ? -0.55 : 0.55;
    envelope.connect(pan);
    pan.connect(output);
  } else {
    envelope.connect(output);
  }
  for (const [harmonic, level] of [[1, 1], [2, 0.24], [3, 0.08]]) {
    const voice = ac.createOscillator();
    const gain = ac.createGain();
    voice.frequency.value = pitch * harmonic;
    gain.gain.value = level;
    voice.connect(gain);
    gain.connect(envelope);
    voice.start(t);
    voice.stop(t + 0.73);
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
    if (!['chime', 'breath', 'milestone'].includes(cue)) return;
    const chord = cue === 'chime';
    const notes = chord ? [261.6, 329.6, 392, 523.3] : [cue === 'breath' ? 880 : 660];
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
