// Each player has a note in an open fifth, with two quiet overtones.
function playHeartbeatTone(ac, who, stereo = false) {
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
    pan.connect(ac.destination);
  } else {
    envelope.connect(ac.destination);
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
