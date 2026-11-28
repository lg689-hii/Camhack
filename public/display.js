// display.js — the big screen: two hearts pumping on real beats, and the bond.
//
// URL options (all optional), e.g. display.html?sim=1&sigma=6&cFull=0.8
//   sim=1         two fake players (no phones). Press G and watch them sync.
//   guide=6       start with the breathing guide on, at 6 breaths/min
//   sigma, wR, wP, cFull, minWobble, window (s), breath=0    bond maths, see bond.js
//   rate, on, off, fade                                      meter behaviour, see bond.js
//
// Keys: G guide on/off · [ ] guide slower/faster · M sound · R reset bond
//       N mark a new round in the recording · D debug · F fullscreen
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const sim = !!params.get('sim');

  // ---- bond settings from the URL, so it can be tuned on the day without editing code
  const opts = {};
  for (const k of ['sigma', 'wR', 'wP', 'cFull', 'minWobble', 'rate', 'on', 'off', 'fade']) {
    if (params.has(k)) opts[k] = Number(params.get(k));
  }
  if (params.has('window')) opts.windowMs = Number(params.get('window')) * 1000;
  if (params.get('breath') === '0') opts.useBreath = false;
  const meter = new Bond.BondMeter(opts);

  const P = {
    A: { bpm: null, quality: 0, finger: false, present: false, lastBeat: -1e9 },
    B: { bpm: null, quality: 0, finger: false, present: false, lastBeat: -1e9 },
  };
  let guide = { on: false, rate: Number(params.get('guide')) || 6, t0: 0 };
  let wasFlooded = false;
  let round = 0;
  let showDebug = true;

  // Net gives us a clock synced to the server, so beat times from both
  // phones (already converted to server time) are directly comparable
  let sentInitialGuide = false;
  // QR codes that open the phone page on this same address
  // (made in the browser, so it works on Cloudflare and locally alike)
  for (const k of ['A', 'B']) {
    const q = qrcode(0, 'M');
    q.addData(`${location.origin}/phone?p=${k}`);
    q.make();
    $('qr' + k).innerHTML = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }

  const net = Net({ type: 'hello', role: 'display' }, onMessage, (up) => {
    if (up && params.has('guide') && !sentInitialGuide) { sentInitialGuide = true; setGuide(true, guide.rate); }
  });

  function onMessage(m) {
    if (m.type === 'presence') {
      if (!sim) { P.A.present = m.A; P.B.present = m.B; }
      render(); return;
    }
    if (m.type === 'guide') { guide = m; return; }
    const p = P[m.player];
    if (!p || sim) return;
    if (m.type === 'status') {
      p.finger = m.finger; p.quality = m.quality; if (m.bpm) p.bpm = m.bpm;
      render();
    }
    if (m.type === 'beat') onBeat(m.player, m.t, m.bpm, m.quality);
  }

  function onBeat(who, t, bpm, quality) {
    const p = P[who];
    p.bpm = bpm; p.quality = quality; p.lastBeat = performance.now();
    pulse(who);
    thump(who === 'A' ? -0.7 : 0.7);
    meter.beat(who, t);
    render();
  }

  function pulse(who) {
    const h = $('heart' + who);
    h.classList.remove('idle');
    h.classList.add('beat');
    setTimeout(() => h.classList.remove('beat'), 140);
  }

  const live = (k) => performance.now() - P[k].lastBeat < 3000;

  // if either heart goes quiet (finger lifted), the bond fades
  setInterval(() => {
    for (const k of ['A', 'B']) if (!live(k)) $('heart' + k).classList.add('idle');
    meter.tick(live('A'), live('B'));
    render();
  }, 250);

  function render() {
    for (const k of ['A', 'B']) {
      const p = P[k];
      $('bpm' + k).textContent = live(k) && p.bpm ? Math.round(p.bpm) : '--';
      $('qr' + k).classList.toggle('hidden', p.present);
      $('status' + k).textContent =
        !p.present ? 'scan to join' :
        !p.finger ? 'place finger on camera' :
        !live(k) ? 'finding pulse…' :
        p.quality < 0.4 ? 'hold still' : '';
    }
    const pct = Math.round(Math.max(0, Math.min(1, meter.bond)) * 100);
    $('bond').textContent = pct + '%';
    $('fill').style.width = pct + '%';
    const L = meter.last;
    const both = live('A') && live('B');
    $('fillTempo').style.width = (both && L.tempo !== null ? L.tempo * 100 : 0) + '%';
    $('fillBreath').style.width = (both && L.breath !== null ? L.breath * 100 : 0) + '%';

    const f = (x) => (x === null || x === undefined ? '-' : x.toFixed(2));
    $('debug').textContent =
      `tempo ${f(L.tempo)} = rate match R ${f(L.R)} (${f(L.fA)} vs ${f(L.fB)} bpm), phase lock PLV ${f(L.PLV)}\n` +
      `breath ${f(L.breath)} = heart-rate correlation C ${f(L.C)}   raw ${f(L.raw)}\n` +
      `clock rtt ${net.rtt ?? '-'} ms · guide ${guide.on ? guide.rate + '/min' : 'off'} · sound ${soundOn ? 'on' : 'off'}${sim ? ' · SIM' : ''}`;

    $('flood').classList.toggle('on', meter.flooded);
    if (meter.flooded && !wasFlooded) chime();
    wasFlooded = meter.flooded;
  }

  // ---- breathing guide: a circle that grows on "in" and shrinks on "out".
  // Breathing together makes both heart rates rise and fall together, which
  // is what the "breath" part of the bond measures.
  function setGuide(on, rate) {
    rate = Math.max(3, Math.min(20, rate));
    guide = { on, rate, t0: net.serverNow() }; // the server echoes back its own t0
    net.send({ type: 'guide', on, rate });
  }
  (function animateGuide() {
    const ring = $('breathring');
    ring.classList.toggle('on', guide.on);
    if (guide.on) {
      const ph = breathPhase(guide, net.serverNow());
      ring.style.transform = `scale(${(0.62 + 0.38 * ph.size).toFixed(3)})`;
      $('breathtext').textContent = ph.inhale ? 'breathe in…' : 'breathe out…';
    } else $('breathtext').textContent = '';
    requestAnimationFrame(animateGuide);
  })();

  // ---- sound: a soft "lub-dub" per beat, A on the left speaker, B on the right
  let ac = null, soundOn = false;
  function ensureAudio() {
    if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
  }
  function thump(pan) {
    if (!soundOn || !ac) return;
    const t = ac.currentTime;
    let out = ac.destination;
    if (ac.createStereoPanner) { const p = ac.createStereoPanner(); p.pan.value = pan; p.connect(ac.destination); out = p; }
    for (const [dt, vol] of [[0, 0.8], [0.17, 0.45]]) {           // lub, then a softer dub
      for (const [freq, type, v] of [[80, 'sine', 1], [160, 'triangle', 0.3]]) { // 160 Hz so laptop speakers can play it
        const o = ac.createOscillator(), g = ac.createGain();
        o.type = type;
        o.frequency.setValueAtTime(freq * 1.5, t + dt);
        o.frequency.exponentialRampToValueAtTime(freq, t + dt + 0.07);
        g.gain.setValueAtTime(0.0001, t + dt);
        g.gain.exponentialRampToValueAtTime(vol * v, t + dt + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.22);
        o.connect(g); g.connect(out); o.start(t + dt); o.stop(t + dt + 0.25);
      }
    }
  }
  function chime() {
    if (!soundOn || !ac) return;
    const t = ac.currentTime;
    [261.6, 329.6, 392.0, 523.3].forEach((freq, i) => {
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.12, t + 0.4 + i * 0.15);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 4);
      o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + 4.1);
    });
  }

  // ---- keyboard
  document.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (k === 'g') setGuide(!guide.on, guide.rate);
    else if (k === '[') setGuide(true, guide.rate - 1);
    else if (k === ']') setGuide(true, guide.rate + 1);
    else if (k === 'm') { soundOn = !soundOn; if (soundOn) ensureAudio(); }
    else if (k === 'r') { meter.reset(); wasFlooded = false; }
    else if (k === 'n') { round++; net.send({ type: 'mark', label: `round ${round}` }); meter.reset(); flash(`round ${round}`); }
    else if (k === 'd') { showDebug = !showDebug; $('debug').classList.toggle('hidden', !showDebug); $('hint').style.display = showDebug ? '' : 'none'; }
    else if (k === 'f') { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {}); }
    else return;
    render();
  });
  function flash(text) {
    const h = $('hint'), old = h.textContent;
    h.textContent = text; h.style.opacity = 1;
    setTimeout(() => { h.textContent = old; h.style.opacity = ''; }, 1500);
  }

  // ---- simulation mode: two fake hearts with different resting rates.
  // Each one's heart rate wobbles with its own breathing. With the guide on,
  // their breathing is gradually pulled onto the guide's rhythm (like two
  // people following it), so the "breath" part of the bond rises.
  if (sim) {
    P.A.present = P.B.present = true; P.A.finger = P.B.finger = true;
    const S = {
      A: { base: 64, amp: 5, breathS: 4.3, psi: 0, beatPh: 0 },
      B: { base: 78, amp: 5, breathS: 5.1, psi: 2, beatPh: 0.4 },
    };
    let lastT = net.serverNow();
    setInterval(() => {
      const now = net.serverNow();
      const dt = Math.min(100, now - lastT); lastT = now;
      for (const k of ['A', 'B']) {
        const s = S[k];
        // breathing phase: own rhythm, or pulled towards the guide's phase
        let omega = 2 * Math.PI / (s.breathS * 1000);
        if (guide.on) {
          const period = 60000 / guide.rate;
          const target = 2 * Math.PI * (now - guide.t0) / period;
          omega = 2 * Math.PI / period + 0.0004 * Math.sin(target - s.psi);
        }
        s.psi += omega * dt;
        // heart rate is highest at the end of the in-breath
        const hr = s.base - s.amp * Math.cos(s.psi);
        s.beatPh += (hr / 60000) * dt;
        if (s.beatPh >= 1) {
          s.beatPh -= 1;
          onBeat(k, now + (Math.random() - 0.5) * 30, hr, 0.9);
        }
      }
    }, 10);
  }
})();
