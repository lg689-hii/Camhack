// display.js — the big screen: two hearts pumping on real beats, and the bond.
// Add ?sim=1 to the URL to fake two players (no phones needed) for testing.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const P = {
    A: { beats: [], bpm: null, quality: 0, finger: false, present: false, lastBeat: 0 },
    B: { beats: [], bpm: null, quality: 0, finger: false, present: false, lastBeat: 0 },
  };
  let bond = 0;
  let last = { R: null, PLV: null, raw: null };
  let flooded = false;

  // Net gives us a clock synced to the server, so beat times from both
  // phones (already converted to server time) are directly comparable
  const net = Net({ type: 'hello', role: 'display' }, onMessage);

  function onMessage(m) {
    if (m.type === 'presence') { P.A.present = m.A; P.B.present = m.B; render(); return; }
    const p = P[m.player];
    if (!p) return;
    if (m.type === 'status') {
      p.finger = m.finger; p.quality = m.quality; if (m.bpm) p.bpm = m.bpm;
      render();
    }
    if (m.type === 'beat') onBeat(m.player, m.t, m.bpm, m.quality);
  }

  function onBeat(who, t, bpm, quality) {
    const p = P[who];
    p.beats.push(t); if (p.beats.length > 20) p.beats.shift();
    p.bpm = bpm; p.quality = quality; p.lastBeat = performance.now();
    pulse(who);
    updateBond();
    render();
  }

  function pulse(who) {
    const h = $('heart' + who);
    h.classList.remove('idle');
    h.classList.add('beat');
    setTimeout(() => h.classList.remove('beat'), 140);
  }

  function updateBond() {
    const r = Bond.computeBond(P.A.beats, P.B.beats);
    if (r.raw === null) return;
    last = r;
    bond += 0.15 * (r.raw - bond); // rises gradually rather than jumping
  }

  // if either heart goes quiet (finger lifted), the bond fades
  setInterval(() => {
    const now = performance.now();
    for (const k of ['A', 'B']) if (now - P[k].lastBeat > 3000) { P[k].beats = []; $('heart' + k).classList.add('idle'); }
    if (now - P.A.lastBeat > 3000 || now - P.B.lastBeat > 3000) bond *= 0.93;
    render();
  }, 250);

  function render() {
    for (const k of ['A', 'B']) {
      const p = P[k];
      const live = performance.now() - p.lastBeat < 3000;
      $('bpm' + k).textContent = live && p.bpm ? Math.round(p.bpm) : '--';
      $('qr' + k).classList.toggle('hidden', p.present);
      $('status' + k).textContent =
        !p.present ? 'scan to join' :
        !p.finger ? 'place finger on camera' :
        !live ? 'finding pulse…' :
        p.quality < 0.4 ? 'hold still' : '';
    }
    const pct = Math.round(Math.max(0, Math.min(1, bond)) * 100);
    $('bond').textContent = pct + '%';
    $('fill').style.width = pct + '%';
    const f = (x) => (x === null || x === undefined ? '-' : x.toFixed(2));
    $('debug').textContent = `rate match R=${f(last.R)}  phase lock PLV=${f(last.PLV)}  raw=${f(last.raw)}  clock rtt=${net.rtt ?? '-'}ms`;
    // hysteresis so it doesn't flicker around the threshold
    if (!flooded && bond >= 0.9) flooded = true;
    if (flooded && bond < 0.8) flooded = false;
    $('flood').classList.toggle('on', flooded);
  }

  // --- simulation mode: two fake hearts that slowly converge ---
  if (new URLSearchParams(location.search).get('sim')) {
    P.A.present = P.B.present = true; P.A.finger = P.B.finger = true;
    const start = performance.now();
    const sim = { A: { bpm0: 84, next: 0 }, B: { bpm0: 66, next: 300 } };
    setInterval(() => {
      const el = (performance.now() - start) / 1000;
      const mix = Math.min(1, el / 40); // converge over 40 s
      for (const k of ['A', 'B']) {
        const s = sim[k];
        const bpm = s.bpm0 + (74 - s.bpm0) * mix;
        const nowT = net.serverNow();
        if (!s.nextT) s.nextT = nowT + s.next;
        if (nowT >= s.nextT) {
          onBeat(k, s.nextT, bpm, 0.9);
          s.nextT += 60000 / bpm + (Math.random() - 0.5) * 30;
        }
      }
    }, 10);
  }
})();
