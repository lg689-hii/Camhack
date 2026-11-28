// display.js — the big screen: two hearts pumping on real beats, and the bond.
//
// URL options (all optional), e.g. display.html?sim=1&sigma=6&cFull=0.8
//   sim=1         two fake players (no phones). Press G and watch them sync.
//   guide=6       start with the breathing guide on, at 6 breaths/min
//   sigma, wR, wP, cFull, minWobble, window (s), breath=0    bond maths, see bond.js
//   rate, on, off, fade                                      meter behaviour, see bond.js
//   minCorr, minSwing   when one breath counts as "followed" (the green dots)
//   autoguide=0   don't start the breathing guide by itself when both fingers are on
//   debug=1       show the numbers (also key D)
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
  let showDebug = params.get('debug') === '1';
  const followOpts = {};
  for (const k of ['minCorr', 'minSwing']) if (params.has(k)) followOpts[k] = Number(params.get(k));
  const autoGuide = params.get('autoguide') !== '0';
  let guideTurnedOff = false; // someone pressed G to switch it off: don't switch it back on
  let bothLiveSince = null;

  // per-breath feedback: for each finished breath of the guide, did each
  // person's heart follow it? (see Bond.breathFollow)
  const breaths = { A: [], B: [] };   // last results, true/false
  let evalCycle = null;               // next guide cycle to judge
  let lastTogether = 0;               // how many of the last breaths both followed
  let lastResult = { A: null, B: null };

  // milestones on the meter
  const MILESTONES = [[0.25, 'closer'], [0.5, 'halfway'], [0.75, 'almost']];
  const reached = new Set();
  const meterEl = $('meter');
  for (const [v, name] of MILESTONES.concat([[meter.on, 'in sync']])) {
    const t = document.createElement('div');
    t.className = 'tick'; t.style.left = (v * 100) + '%'; t.dataset.v = v;
    t.innerHTML = `<span>${name}</span>`;
    meterEl.appendChild(t);
  }
  $('debug').classList.toggle('hidden', !showDebug);
  $('parts').classList.toggle('hidden', !showDebug);
  $('hint').style.display = showDebug ? '' : 'none';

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
    if (m.type === 'guide') { if (m.t0 !== guide.t0 || m.on !== guide.on) evalCycle = null; guide = m; return; }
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
    const both = live('A') && live('B');
    bothLiveSince = both ? (bothLiveSince ?? performance.now()) : null;
    // start the guide by itself once both hearts have been steady for 3 s
    if (autoGuide && !guide.on && !guideTurnedOff && both && performance.now() - bothLiveSince > 3000) setGuide(true, guide.rate);
    judgeBreaths();
    render();
    sendCoach();
  }, 250);

  // after each breath of the guide (plus a few seconds, since the heart lags
  // the breath), check whether each person's heart rate followed it
  function judgeBreaths() {
    if (!guide.on) { evalCycle = null; return; }
    const period = 60000 / guide.rate;
    const now = net.serverNow();
    const current = Math.floor((now - guide.t0) / period);
    if (evalCycle === null) evalCycle = current; // start with the breath that's under way
    const start = guide.t0 + evalCycle * period;
    if (now < start + period + 3000) return;
    const res = {};
    for (const k of ['A', 'B']) {
      const r = live(k) ? Bond.breathFollow(meter.beats[k], start, period, followOpts) : null;
      res[k] = r;
      if (r) {
        breaths[k].push(r.good);
        if (breaths[k].length > 6) breaths[k].shift();
        if (r.good) popUp(k);
      }
      lastResult[k] = r ? r.good : null;
    }
    if (res.A && res.B && res.A.good && res.B.good) { lastTogether++; if (soundOn) ding(); } else lastTogether = 0;
    evalCycle++;
  }
  function popUp(k) {
    const el = $('pop' + k);
    el.textContent = '✓ nice breath';
    el.classList.add('on');
    setTimeout(() => el.classList.remove('on'), 2200);
  }

  // what to tell the players right now: one line for the big screen and one
  // for each phone. Also says WHY the bond isn't moving.
  function coach() {
    const pct = Math.round(Math.max(0, Math.min(1, meter.bond)) * 100);
    const L = meter.last;
    const lv = { A: live('A'), B: live('B') };
    const per = { A: '', B: '' };
    let main, sub = '', stage;
    const minSpan = meter.opts.minOverlapMs;
    if (!P.A.present || !P.B.present) {
      stage = 0;
      const missing = ['A', 'B'].filter((k) => !P[k].present);
      main = missing.length === 2 ? 'Two players: scan a QR code each with your phone' : `Waiting for player ${missing[0]}: scan the QR code`;
      for (const k of ['A', 'B']) per[k] = P[k].present ? 'Waiting for the other player to join' : '';
    } else if (!lv.A || !lv.B) {
      stage = 1;
      const missing = ['A', 'B'].filter((k) => !lv[k]);
      main = missing.length === 2 ? 'Both: rest a fingertip on the back camera' : `Player ${missing[0]}: rest a fingertip on the back camera`;
      sub = 'Hold still. Your heart appears when we find your pulse.';
      for (const k of ['A', 'B']) per[k] = lv[k] ? 'Got your pulse ✓ Waiting for the other player' : 'Keep your finger still on the camera';
    } else if (!guide.on) {
      stage = 2;
      main = 'Get ready to breathe together…';
      sub = 'The breathing circle starts in a moment (or press G).';
      per.A = per.B = 'Get ready to breathe with the circle';
    } else if (meter.flooded) {
      stage = 3;
      main = 'IN SYNC ❤ Your hearts are moving together';
      sub = 'Keep breathing together to stay here.';
      per.A = per.B = 'IN SYNC ❤ Keep breathing together';
    } else if (L.breath === null && (L.spanMs || 0) < minSpan) {
      stage = 2;
      const left = Math.max(1, Math.ceil((minSpan - (L.spanMs || 0)) / 1000));
      main = 'Breathe in as the circle grows, out as it shrinks';
      sub = `Tuning in to your breathing… ${left} s`;
      per.A = per.B = 'Breathe in as it grows, out as it shrinks. Slow and deep.';
    } else {
      stage = 2;
      const flat = ['A', 'B'].filter((k) => { const w = k === 'A' ? L.wobbleA : L.wobbleB; return w !== null && w < meter.opts.minWobble; });
      const good = ['A', 'B'].filter((k) => lastResult[k] === true);
      if (flat.length) {
        main = flat.length === 2 ? 'Breathe a little slower and deeper, both of you' : `Player ${flat[0]}: breathe a little slower and deeper`;
        sub = 'We can\'t feel the breath in your heartbeat yet.';
      } else if (lastTogether >= 2) {
        main = 'Together! Keep going, the bond is growing';
      } else if (good.length === 2) {
        main = 'Both hearts followed that breath ✓';
      } else if (good.length === 1) {
        const other = good[0] === 'A' ? 'B' : 'A';
        main = `${good[0]} is following the circle. ${other}: breathe with it, slow and deep`;
      } else {
        main = 'Follow the circle together: in as it grows, out as it shrinks';
        sub = 'Each green dot is a breath your heart followed.';
      }
      for (const k of ['A', 'B']) {
        per[k] = flat.includes(k) ? 'Breathe a little slower and deeper' :
          lastResult[k] === true ? '✓ Your heart followed that breath' :
          lastResult[k] === false ? 'Follow the circle: in as it grows, out as it shrinks' :
          'Breathe with the circle, slow and deep';
      }
    }
    return { stage, main, sub, per, pct };
  }

  let lastCoachSent = '', lastCoachAt = 0;
  function sendCoach() {
    const c = coach();
    const msg = { type: 'coach', bond: c.pct, stage: c.stage, flooded: meter.flooded,
      A: { text: c.per.A, breaths: breaths.A }, B: { text: c.per.B, breaths: breaths.B } };
    const s = JSON.stringify(msg);
    if (s === lastCoachSent && performance.now() - lastCoachAt < 2000) return;
    lastCoachSent = s; lastCoachAt = performance.now();
    net.send(msg);
  }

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
    const c = coach();
    const pct = c.pct;
    $('bond').textContent = pct + '%';
    $('fill').style.width = pct + '%';
    document.documentElement.style.setProperty('--pull', Math.max(0, Math.min(1, meter.bond)).toFixed(3));
    $('coach').innerHTML = esc(c.main) + (c.sub ? `<small>${esc(c.sub)}</small>` : '');
    $('step1').className = c.stage >= 2 ? 'done' : 'now';
    $('step2').className = c.stage === 3 ? 'done' : c.stage === 2 ? 'now' : '';
    $('step3').className = c.stage === 3 ? 'done' : '';
    const warming = c.stage === 2 && guide.on && meter.last.breath === null && (meter.last.spanMs || 0) < meter.opts.minOverlapMs;
    $('warm').classList.toggle('on', warming);
    $('warmfill').style.width = (Math.min(1, (meter.last.spanMs || 0) / meter.opts.minOverlapMs) * 100) + '%';
    for (const k of ['A', 'B']) {
      $('dots' + k).innerHTML = breaths[k].map((g) => `<i class="${g ? 'good' : 'miss'}"></i>`).join('');
    }
    // milestones: celebrate each one once per round
    for (const [v, name] of MILESTONES) {
      if (meter.bond >= v && !reached.has(v)) { reached.add(v); milestone(v === 0.25 ? 'Getting closer…' : v === 0.5 ? 'Halfway there!' : 'Almost there!'); }
    }
    for (const t of meterEl.querySelectorAll('.tick')) t.classList.toggle('reached', meter.bond >= Number(t.dataset.v));
    const L = meter.last;
    const both = live('A') && live('B');
    $('fillTempo').style.width = (both && L.tempo !== null ? L.tempo * 100 : 0) + '%';
    $('fillBreath').style.width = (both && L.breath !== null ? L.breath * 100 : 0) + '%';

    const f = (x) => (x === null || x === undefined ? '-' : x.toFixed(2));
    $('debug').textContent =
      `tempo ${f(L.tempo)} = rate match R ${f(L.R)} (${f(L.fA)} vs ${f(L.fB)} bpm), phase lock PLV ${f(L.PLV)}\n` +
      `breath ${f(L.breath)} = heart-rate correlation C ${f(L.C)}   raw ${f(L.raw)}   shared ${((L.spanMs || 0) / 1000).toFixed(0)} s, wobble ${f(L.wobbleA)} / ${f(L.wobbleB)} bpm\n` +
      `clock rtt ${net.rtt ?? '-'} ms · guide ${guide.on ? guide.rate + '/min' : 'off'} · sound ${soundOn ? 'on' : 'off'}${sim ? ' · SIM' : ''}`;

    $('flood').classList.toggle('on', meter.flooded);
    if (meter.flooded && !wasFlooded) chime();
    wasFlooded = meter.flooded;
  }

  function esc(t) { return String(t).replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch])); }
  let msTimer = null;
  function milestone(text) {
    const el = $('milestone');
    el.textContent = text; el.classList.add('on');
    clearTimeout(msTimer); msTimer = setTimeout(() => el.classList.remove('on'), 2500);
    if (soundOn) ding(660);
  }
  function resetRound() {
    meter.reset(); wasFlooded = false; reached.clear();
    breaths.A = []; breaths.B = []; lastTogether = 0; lastResult = { A: null, B: null };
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
  function ding(freq = 880) {
    if (!soundOn || !ac) return;
    const t = ac.currentTime;
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.08, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.8);
    o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + 0.85);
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
    if (k === 'g') { guideTurnedOff = guide.on; setGuide(!guide.on, guide.rate); }
    else if (k === '[') setGuide(true, guide.rate - 1);
    else if (k === ']') setGuide(true, guide.rate + 1);
    else if (k === 'm') { soundOn = !soundOn; if (soundOn) ensureAudio(); }
    else if (k === 'r') resetRound();
    else if (k === 'n') { round++; net.send({ type: 'mark', label: `round ${round}` }); resetRound(); flash(`round ${round}`); }
    else if (k === 'd') { showDebug = !showDebug; $('debug').classList.toggle('hidden', !showDebug); $('parts').classList.toggle('hidden', !showDebug); $('hint').style.display = showDebug ? '' : 'none'; }
    else if (k === 'f') { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {}); }
    else return;
    render();
  });
  function flash(text) {
    const h = $('hint'), old = h.textContent;
    h.textContent = text; h.style.opacity = 1;
    const shown = h.style.display;
    h.style.display = '';
    setTimeout(() => { h.textContent = old; h.style.opacity = ''; h.style.display = shown; }, 1500);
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
