// display.js — the big screen: two hearts pumping on real beats, and the bond.
//
// URL options (all optional), e.g. display.html?sim=1&sigma=6&cFull=0.8
//   sim=1         isolated waiting, first beats and full reveal scenes
//   scene=first|reveal   open a simulated scene directly
//   guide=6       start with the breathing guide on, at 6 breaths/min
//   sigma, wR, wP, cFull, minWobble, window (s), breath=0    bond maths, see bond.js
//   rate, on, off, fade                                      meter behaviour, see bond.js
//   minCorr, minSwing   when one breath counts as "followed" (the green dots)
//   autoguide=0   don't start the breathing guide by itself when both fingers are on
//   presenter=1   open presenter controls (also P)
//   debug=1       open presenter with debug numbers (also D)
//   rhythm=0      hide rhythm graphs in presenter controls (also T)
//
// Keys: G guide on/off · [ ] guide slower/faster · M sound · R reset bond · T rhythm panel
//       N mark a new round in the recording · D debug · F fullscreen
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const sim = !!params.get('sim');
  const players = ['A', 'B'];
  const freshPlayer = () => ({ bpm: null, quality: 0, finger: false, present: false, lastBeat: -Infinity, lastScoredBeat: -Infinity });
  const visual = new FilamentView($('filaments'), { A: $('heartA'), B: $('heartB') });
  const revealDelay = 1750;

  // ---- bond settings from the URL, so it can be tuned on the day without editing code
  const opts = {};
  for (const k of ['sigma', 'wR', 'wP', 'cFull', 'minWobble', 'rate', 'on', 'off', 'fade']) {
    if (params.has(k)) opts[k] = Number(params.get(k));
  }
  if (params.has('window')) opts.windowMs = Number(params.get('window')) * 1000;
  if (params.get('breath') === '0') opts.useBreath = false;
  const meter = new Bond.BondMeter(opts);

  const P = { A: freshPlayer(), B: freshPlayer() };
  let guide = { on: false, rate: Number(params.get('guide')) || 6, t0: 0 };
  let wonAt = null;
  let round = 0;
  let presenterOpen = params.get('presenter') === '1' || params.get('debug') === '1';
  let showDebug = params.get('debug') !== '0';
  let showRhythm = params.get('rhythm') !== '0';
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

  // Net gives us a clock synced to the server, so beat times from both
  // phones (already converted to server time) are directly comparable
  let sentInitialGuide = false;
  // QR codes that open the phone page on this same address
  // (made in the browser, so it works on Cloudflare and locally alike)
  for (const k of players) {
    if (sim) continue;
    const q = qrcode(0, 'M');
    q.addData(`${location.origin}/phone?p=${k}`);
    q.make();
    $('qr' + k).innerHTML = q.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
  }

  // A preview uses its own clock and cannot change a paired session.
  const net = sim ? { serverNow: Date.now, send() {} } : Net({ type: 'hello', role: 'display' }, onMessage, (up) => {
    if (up && params.has('guide') && !sentInitialGuide) { sentInitialGuide = true; setGuide(true, guide.rate); }
  });

  function onMessage(m) {
    if (m.type === 'presence') {
      for (const k of players) {
        if (P[k].present && !m[k]) {
          visual.stop(k);
          P[k].finger = false;
        }
        P[k].present = m[k];
      }
    } else if (m.type === 'guide') {
      if (m.t0 !== guide.t0 || m.on !== guide.on) evalCycle = null;
      guide = m;
    } else if (players.includes(m.player)) {
      const p = P[m.player];
      if (m.type === 'status') {
        if (p.finger && !m.finger) visual.stop(m.player);
        p.finger = m.finger;
        p.quality = m.quality;
        if (m.bpm) p.bpm = m.bpm;
      } else if (m.type === 'beat') {
        onBeat(m.player, m.t, m.bpm, m.quality);
        return;
      }
    }
    render();
  }

  function onBeat(who, t, bpm, quality) {
    if (!Number.isFinite(t)) return;
    const p = P[who];
    p.finger = true;
    p.lastBeat = performance.now();
    p.bpm = bpm;
    p.quality = quality;
    visual.beat(who, t);
    thump(who === 'A' ? -0.7 : 0.7);
    // The first detections light the strand before enough intervals exist
    // for BPM. Those detections were never inputs to the bond calculation.
    if (bpm !== null) {
      p.lastScoredBeat = p.lastBeat;
      meter.beat(who, t);
    }
    render();
  }

  const live = k => performance.now() - P[k].lastBeat < 3000;
  const visiblePulse = k => live(k) && P[k].finger && P[k].present;

  setInterval(() => {
    const now = performance.now();
    meter.tick(now - P.A.lastScoredBeat < 3000, now - P.B.lastScoredBeat < 3000);
    const both = visiblePulse('A') && visiblePulse('B');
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
      }
      lastResult[k] = r ? r.good : null;
    }
    if (res.A && res.B && res.A.good && res.B.good) { lastTogether++; if (soundOn) ding(); } else lastTogether = 0;
    evalCycle++;
  }
  const bondPercent = () => Math.round(Math.max(0, Math.min(1, meter.bond)) * 100);

  // Coaching and score context for the phones and presenter.
  function coach() {
    const L = meter.last;
    const lv = { A: live('A'), B: live('B') };
    const per = { A: '', B: '' };
    let main, sub = '', stage;
    const minSpan = meter.opts.minOverlapMs;
    if (!P.A.present || !P.B.present) {
      stage = 0;
      const missing = ['A', 'B'].filter((k) => !P[k].present);
      main = missing.length === 2 ? 'Scan one code per person to begin.' : `Waiting for player ${missing[0]}: scan the QR code`;
      for (const k of ['A', 'B']) per[k] = P[k].present ? 'Waiting for the other player to join' : '';
    } else if (!lv.A || !lv.B) {
      stage = 1;
      const missing = ['A', 'B'].filter((k) => !lv[k]);
      main = missing.length === 2 ? 'Both: rest a fingertip on the back camera' : `Player ${missing[0]}: rest a fingertip on the back camera`;
      sub = 'Hold still. Your heart will move with your pulse.';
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
    return { stage, main, sub, per };
  }

  let lastCoachSent = '', lastCoachAt = 0;
  function sendCoach() {
    const c = coach();
    const msg = { type: 'coach', bond: bondPercent(), stage: c.stage, flooded: meter.flooded,
      A: { text: c.per.A, breaths: breaths.A }, B: { text: c.per.B, breaths: breaths.B } };
    const s = JSON.stringify(msg);
    if (s === lastCoachSent && performance.now() - lastCoachAt < 2000) return;
    lastCoachSent = s; lastCoachAt = performance.now();
    net.send(msg);
  }

  function render() {
    for (const k of players) {
      const p = P[k];
      const pulse = visiblePulse(k);
      $('reading' + k).hidden = !pulse || !p.bpm;
      $('bpm' + k).textContent = p.bpm ? Math.round(p.bpm) : '';
      $('join' + k).hidden = sim || p.present;
      $('status' + k).hidden = !p.present;
      $('status' + k).textContent = !p.finger ? 'Touch the camera lens' :
        !pulse ? 'Finding your pulse…' : p.bpm && p.quality < .4 ? 'Hold still' : '';
      $('dots' + k).innerHTML = breaths[k].map(g => `<i class="${g ? 'good' : 'miss'}"></i>`).join('');
    }
    const joined = P.A.present && P.B.present;
    const both = visiblePulse('A') && visiblePulse('B');
    const cue = both && guide.on;
    $('breathCue').hidden = !cue;
    $('instruction').hidden = cue;
    $('instruction').textContent = !joined ?
      (sim ? (P.A.present ? 'Waiting for Player B' : 'Waiting for two players') : 'Scan one code per player') :
      !both ? 'Rest a fingertip on the camera' : !meter.flooded ? 'Breathe together' : '';
    document.querySelector('.understage').classList.toggle('has-joins', !sim && !joined);

    if (meter.flooded && wonAt === null) {
      wonAt = performance.now();
      chime();
    } else if (!meter.flooded) {
      wonAt = null;
    }
    document.body.classList.toggle('has-win', meter.flooded);
    $('bond').textContent = bondPercent() + '%';
    if (presenterOpen) renderPresenter(both);
  }

  function renderPresenter(both) {
    $('guideToggle').setAttribute('aria-pressed', guide.on);
    $('soundToggle').setAttribute('aria-pressed', soundOn);
    const c = coach();
    const revealing = wonAt !== null && performance.now() - wonAt < revealDelay;
    $('coach').innerHTML = revealing ? 'Keep breathing together' : esc(c.main) + (c.sub ? `<small>${esc(c.sub)}</small>` : '');
    const L = meter.last;
    $('fillTempo').value = both ? L.tempo ?? 0 : 0;
    $('fillBreath').value = both ? L.breath ?? 0 : 0;
    const f = x => x == null ? '-' : x.toFixed(2);
    $('debug').textContent =
      `tempo ${f(L.tempo)} = rate match R ${f(L.R)} (${f(L.fA)} vs ${f(L.fB)} bpm), phase lock PLV ${f(L.PLV)}\n` +
      `breath ${f(L.breath)} = heart-rate correlation C ${f(L.C)} · raw ${f(L.raw)} · shared ${((L.spanMs || 0) / 1000).toFixed(0)} s · wobble ${f(L.wobbleA)} / ${f(L.wobbleB)} bpm\n` +
      `clock RTT ${net.rtt ?? '-'} ms · guide ${guide.on ? guide.rate + '/min' : 'off'} · audio ${soundOn ? 'on' : 'off'}${sim ? ' · SIMULATED' : ''}`;
  }

  function esc(t) { return String(t).replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch])); }

  function resetRound() {
    meter.reset();
    wonAt = null;
    breaths.A = []; breaths.B = []; lastTogether = 0; lastResult = { A: null, B: null };
    evalCycle = null;
  }

  // ---- breathing guide: a circle that grows on "in" and shrinks on "out".
  // Breathing together makes both heart rates rise and fall together, which
  // is what the "breath" part of the bond measures.
  function setGuide(on, rate) {
    rate = Math.max(3, Math.min(20, rate));
    guide = { on, rate, t0: net.serverNow() }; // the server echoes back its own t0
    net.send({ type: 'guide', on, rate });
  }
  requestAnimationFrame(function animate(frame) {
    const now = net.serverNow();
    const progress = meter.on > 0 ? Math.max(0, Math.min(1, meter.bond / meter.on)) : 0;
    visual.draw(now, frame, progress, meter.flooded);
    $('flood').hidden = wonAt === null || frame - wonAt < revealDelay || visual.reach < .985;
    if (!$('breathCue').hidden) {
      const ph = breathPhase(guide, now);
      $('breathring').style.transform = visual.reducedMotion.matches ? '' : `scale(${(.71 + .29 * ph.size).toFixed(3)})`;
      const text = ph.inhale ? 'Breathe in' : 'Breathe out';
      if ($('breathtext').textContent !== text) $('breathtext').textContent = text;
    }
    if (presenterOpen && showRhythm) { drawLanes(now); drawRate(); drawDial(); }
    requestAnimationFrame(animate);
  });

  // ---- rhythm panel: the TEMPO half of the bond as pictures.
  //  * beat lanes: A's and B's beats on a shared timeline (spacing = speed,
  //    lining up = in step)
  //  * speed ruler: both heart rates on one scale, the gap between them = R
  //  * phase dial: A's heartbeat is one lap of the dial (A beats at the top).
  //    Each of B's recent beats is a dot where A was in its lap at that moment.
  //    Dots bunched together = locked in step (PLV high); spread out = drifting.
  const COL = { A: '#ff4f81', B: '#b18cff', ok: '#4cd18a', grid: 'rgba(255,255,255,0.12)', text: 'rgba(255,255,255,0.6)' };
  function canvasCtx(id) {
    const c = $(id), r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, r.width, r.height);
    return { ctx, W: r.width, H: r.height };
  }
  function heartDot(ctx, x, y, r, color, alpha) {
    ctx.globalAlpha = alpha; ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.fill(); ctx.globalAlpha = 1;
  }
  function drawLanes(now) {
    const { ctx, W, H } = canvasCtx('lanes');
    const span = 6000, x = (t) => 28 + (W - 36) * (1 - (now - t) / span);
    const y = { A: H * 0.28, B: H * 0.74 };
    ctx.font = '13px system-ui'; ctx.textBaseline = 'middle';
    for (const k of ['A', 'B']) {
      ctx.strokeStyle = COL.grid; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(28, y[k]); ctx.lineTo(W - 8, y[k]); ctx.stroke();
      ctx.fillStyle = COL[k]; ctx.fillText(k, 6, y[k]);
    }
    const A = meter.beats.A.filter((t) => t > now - span), B = meter.beats.B.filter((t) => t > now - span);
    // beats that land together (within 80 ms): join them with a green line
    for (const ta of A) {
      const tb = B.find((t) => Math.abs(t - ta) < 80);
      if (tb === undefined) continue;
      ctx.strokeStyle = COL.ok; ctx.lineWidth = 3; ctx.globalAlpha = 0.85;
      ctx.beginPath(); ctx.moveTo(x(ta), y.A); ctx.lineTo(x(tb), y.B); ctx.stroke(); ctx.globalAlpha = 1;
    }
    for (const [k, ts] of [['A', A], ['B', B]]) {
      for (const t of ts) {
        const age = (now - t) / span;
        heartDot(ctx, x(t), y[k], age < 0.05 ? 9 : 6, COL[k], 1 - 0.6 * age);
      }
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(W - 8, 2); ctx.lineTo(W - 8, H - 2); ctx.stroke(); // "now"
  }
  function drawRate() {
    const { ctx, W, H } = canvasCtx('rate');
    const L = meter.last, fA = L.fA, fB = L.fB;
    const lo = 50, hi = 110, x = (b) => 10 + (W - 20) * (Math.max(lo, Math.min(hi, b)) - lo) / (hi - lo);
    const yR = H * 0.45;
    ctx.strokeStyle = COL.grid; ctx.lineWidth = 4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(10, yR); ctx.lineTo(W - 10, yR); ctx.stroke();
    ctx.font = '12px system-ui'; ctx.fillStyle = COL.text; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (const b of [60, 80, 100]) ctx.fillText(b, x(b), yR + 12);
    if (fA == null || fB == null) { $('rateVal').textContent = '–'; return; }
    // the gap between the two rates: green when close, fading to grey
    const R = L.R ?? 0;
    ctx.strokeStyle = `rgba(76,209,138,${0.25 + 0.75 * R})`; ctx.lineWidth = 8;
    ctx.beginPath(); ctx.moveTo(x(fA), yR); ctx.lineTo(x(fB), yR); ctx.stroke();
    ctx.textBaseline = 'bottom'; ctx.font = 'bold 13px system-ui';
    const close = Math.abs(x(fA) - x(fB)) < 50;
    for (const [k, f] of [['A', fA], ['B', fB]]) {
      heartDot(ctx, x(f), yR, 9, COL[k], 1);
      if (close) continue;
      ctx.fillStyle = COL[k];
      ctx.fillText(`${k} ${Math.round(f)}`, x(f), yR - 12);
    }
    if (close) { ctx.fillStyle = '#fff'; ctx.fillText(`A ${Math.round(fA)} · B ${Math.round(fB)}`, (x(fA) + x(fB)) / 2, yR - 12); }
    const gap = Math.abs(fA - fB);
    ctx.fillStyle = COL.text; ctx.font = '13px system-ui'; ctx.textBaseline = 'bottom';
    ctx.fillText(gap < 1 ? 'same speed' : `${Math.round(gap)} bpm apart`, W / 2, H);
    $('rateVal').textContent = Math.round(R * 100) + '%';
  }
  function drawDial() {
    const { ctx, W, H } = canvasCtx('dial');
    const cx = W / 2, cy = H / 2 + 2, r = Math.min(W, H) / 2 - 10;
    ctx.strokeStyle = COL.grid; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, 2 * Math.PI); ctx.stroke();
    // A beats at the top of the dial
    heartDot(ctx, cx, cy - r, 6, COL.A, 1);
    ctx.font = '11px system-ui'; ctx.fillStyle = COL.A; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText('A beats', cx + 10, cy - r);
    const B = meter.beats.B.slice(-10);
    const pts = [];
    for (const t of B) { const ph = Bond.phaseAt(meter.beats.A, t); if (ph !== null) pts.push(ph); }
    pts.forEach((ph, i) => {
      const a = ph - Math.PI / 2; // 0 = top, clockwise
      heartDot(ctx, cx + r * Math.cos(a), cy + r * Math.sin(a), i === pts.length - 1 ? 7 : 5, COL.B, 0.35 + 0.65 * (i + 1) / pts.length);
    });
    const plv = meter.last.PLV;
    if (pts.length >= 4 && plv !== null) {
      let re = 0, im = 0;
      for (const ph of pts) { re += Math.cos(ph - Math.PI / 2); im += Math.sin(ph - Math.PI / 2); }
      const len = Math.hypot(re, im) / pts.length, a = Math.atan2(im, re);
      ctx.strokeStyle = len > 0.7 ? COL.ok : 'rgba(255,255,255,0.6)'; ctx.lineWidth = 4; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + r * len * Math.cos(a), cy + r * len * Math.sin(a)); ctx.stroke();
      $('phaseVal').textContent = Math.round(plv * 100) + '%';
    } else $('phaseVal').textContent = '–';
    ctx.textAlign = 'right'; ctx.fillStyle = COL.text; ctx.font = '11px system-ui'; ctx.textBaseline = 'bottom';
    ctx.fillText('B\'s beats', W - 2, H);
    ctx.fillStyle = COL.B; ctx.fillRect(W - 62, H - 9, 6, 6);
  }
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

  function toggleGuide() {
    guideTurnedOff = guide.on;
    setGuide(!guide.on, guide.rate);
    render();
  }
  function toggleSound() {
    soundOn = !soundOn;
    if (soundOn) ensureAudio();
    render();
  }
  function updatePresenter() {
    $('presenter').hidden = !presenterOpen;
    $('presenterToggle').setAttribute('aria-expanded', presenterOpen);
    $('rhythm').hidden = !showRhythm;
    $('rhythmToggle').setAttribute('aria-pressed', showRhythm);
    $('diagnostics').hidden = !showDebug;
    $('debugToggle').setAttribute('aria-pressed', showDebug);
    render();
  }
  function togglePresenter() { presenterOpen = !presenterOpen; updatePresenter(); }
  function toggleRhythm() { showRhythm = !showRhythm; updatePresenter(); }
  function toggleDebug() { showDebug = !showDebug; updatePresenter(); }
  function fullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  }
  $('presenterToggle').addEventListener('click', togglePresenter);
  $('presenterClose').addEventListener('click', () => { togglePresenter(); $('presenterToggle').focus(); });
  $('rhythmToggle').addEventListener('click', toggleRhythm);
  $('debugToggle').addEventListener('click', toggleDebug);
  $('fullscreen').addEventListener('click', fullscreen);
  $('guideToggle').addEventListener('click', toggleGuide);
  $('soundToggle').addEventListener('click', toggleSound);

  // ---- keyboard
  document.addEventListener('keydown', e => {
    if (e.altKey || e.metaKey || e.ctrlKey || e.repeat) return;
    const k = e.key.toLowerCase();
    if (k === 'p') togglePresenter();
    else if (k === 'escape' && presenterOpen) { togglePresenter(); $('presenterToggle').focus(); }
    else if (k === 'g') toggleGuide();
    else if (k === '[') setGuide(true, guide.rate - 1);
    else if (k === ']') setGuide(true, guide.rate + 1);
    else if (k === 'm') toggleSound();
    else if (k === 'r') resetRound();
    else if (k === 'n') { round++; net.send({ type: 'mark', label: `round ${round}` }); resetRound(); flash(`Round ${round}`); }
    else if (k === 'd') {
      if (presenterOpen) toggleDebug(); else { showDebug = presenterOpen = true; updatePresenter(); }
    } else if (k === 't') {
      if (presenterOpen) toggleRhythm(); else { showRhythm = presenterOpen = true; updatePresenter(); }
    } else if (k === 'f') fullscreen();
    else return;
    render();
  });

  let flashTimer;
  function flash(text) {
    const hint = $('hint');
    hint.textContent = text;
    hint.hidden = false;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { hint.hidden = true; }, 1500);
  }

  // All preview scenes feed the same beat handler and score as the live session.
  // The reveal uses a shared breathing rhythm with resting rates 15 BPM apart.
  if (sim) {
    document.body.classList.add('is-preview');
    $('sessionMode').textContent = 'Simulated preview';
    $('demo').textContent = 'Live session';
    $('demo').href = location.pathname;
    $('previewScenes').hidden = false;
    const sceneButtons = [...document.querySelectorAll('[data-scene]')];
    const drop = $('dropSignal');
    let sceneStart, scene;
    let schedule;
    let dropped = false;
    function startScene(name) {
      scene = name;
      sceneStart = net.serverNow();
      resetRound();
      visual.reset();
      for (const k of players) P[k] = freshPlayer();
      bothLiveSince = null;
      guideTurnedOff = false;
      setGuide(scene === 'reveal' || params.has('guide'), guide.rate);
      schedule = scene === 'waiting' ? null : {
        A: { base: 64, join: 100, next: scene === 'first' ? 1100 : 450, period: 4300, beats: 0 },
        B: { base: 79, join: scene === 'first' ? 4250 : 100, next: scene === 'first' ? 5700 : 770, period: 5100, beats: 0 },
      };
      dropped = false;
      drop.disabled = true;
      drop.setAttribute('aria-pressed', false);
      drop.textContent = 'Drop B signal';
      for (const button of sceneButtons) button.setAttribute('aria-pressed', button.dataset.scene === scene);
      render();
    }
    for (const button of sceneButtons) button.addEventListener('click', () => startScene(button.dataset.scene));
    drop.addEventListener('click', () => {
      dropped = !dropped;
      drop.setAttribute('aria-pressed', dropped);
      drop.textContent = dropped ? 'Restore B signal' : 'Drop B signal';
      if (dropped) {
        P.B.finger = false;
        visual.stop('B');
      } else {
        schedule.B.next = net.serverNow() - sceneStart + 600;
        schedule.B.beats = 0;
      }
      render();
    });
    const requested = params.get('scene');
    startScene(requested === 'first' || requested === 'reveal' ? requested : 'waiting');
    setInterval(() => {
      if (!schedule) return;
      const elapsed = net.serverNow() - sceneStart;
      for (const k of players) {
        const s = schedule[k];
        const p = P[k];
        if (elapsed < s.join || (k === 'B' && dropped)) continue;
        if (!p.present) { p.present = true; p.finger = true; render(); }
        if (elapsed < s.next) continue;
        const period = scene === 'reveal' ? 10000 : s.period;
        const bpm = s.base - 5 * Math.cos(2 * Math.PI * (s.next - 1000) / period);
        onBeat(k, sceneStart + s.next, s.beats >= 2 ? bpm : null, .9);
        s.next += 60000 / bpm;
        if (s.next < elapsed) s.next = elapsed + 60000 / bpm;
        s.beats++;
        if (k === 'B') drop.disabled = false;
      }
    }, 15);
  }
  updatePresenter();
})();
