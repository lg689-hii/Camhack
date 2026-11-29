// A soft "lub-dub", like a real heartbeat: two low knocks with a falling
// pitch, the second quieter, through a low-pass filter (no click, no beep).
// B's is a little higher than A's, so the two can be told apart.
function playHeartbeatTone(ac, who, output = ac.destination) {
  const t = ac.currentTime;
  const base = who === 'A' ? 1 : 1.25;
  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 420;
  lp.Q.value = 0.5;
  lp.connect(output);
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

const sessionRecordings = {
  heartbeat: '/heartbeat.wav',
  achievement: '/achievement.wav',
  roundComplete: '/warm-success-notification.wav',
};

// The display and phones use the same recordings and session cues.
class SessionSound {
  constructor(ac, track) {
    this.ac = ac;
    this.output = ac.createGain();
    this.output.connect(ac.destination);
    this.ambient = new Ambient(ac, { track, output: this.output });
    this.recordings = {};
    this.heartbeatOutputs = { A: this.output, B: this.output };
    if (ac.createStereoPanner) {
      for (const [player, pan] of [['A', -0.55], ['B', 0.55]]) {
        const panner = ac.createStereoPanner();
        panner.pan.value = pan;
        panner.connect(this.output);
        this.heartbeatOutputs[player] = panner;
      }
    }
    for (const [name, url] of Object.entries(sessionRecordings)) this.loadRecording(name, url);
  }

  async loadRecording(name, url) {
    try {
      const response = await fetch(url);
      if (response.ok) this.recordings[name] = await this.ac.decodeAudioData(await response.arrayBuffer());
    } catch {
      // The synthesized cues remain available while recordings are unavailable.
    }
  }

  playRecording(name, output = this.output) {
    const buffer = this.recordings[name];
    if (!buffer) return false;
    const source = this.ac.createBufferSource();
    source.buffer = buffer;
    source.connect(output);
    source.start();
    return true;
  }

  play(cue) {
    const ac = this.ac, t = ac.currentTime;
    if (cue === 'A' || cue === 'B') {
      const output = this.heartbeatOutputs[cue];
      if (!this.playRecording('heartbeat', output)) playHeartbeatTone(ac, cue, output);
      return;
    }
    if (cue === 'achievement' || cue === 'roundComplete') {
      if (this.playRecording(cue)) return;
      cue = 'chime';
    }
    if (cue === 'bloom') return this.ambient.bloom();
    if (cue === 'breath') return playBreathBell(ac, this.output);
    if (cue !== 'chime' && cue !== 'milestone') return;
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
