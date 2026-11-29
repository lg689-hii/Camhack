// display.js — the big screen: two hearts pumping on real beats, and the bond.
//
// URL options (all optional), e.g. display.html?sim=1&sigma=6&cFull=0.8
//   sim=1         two fake players (no phones). Press G and watch them sync.
//   guide=6       start with the breathing guide on, at 6 breaths/min
//   wRate, sigmaRate, cFull, minWobble, window (s), maxLag (s)  bond maths, see bond.js
//   pl=1          ease the rhythm panel's phase lock into step (off by default)
//   rate, on, off, fade                                      meter behaviour, see bond.js
//   minCorr, minSwing   when one breath counts as "followed" (the green dots)
//   autoguide=0   don't start the breathing guide by itself when both fingers are on
//   track=x.mp3   music (key B) plays this file from public/ on a loop instead of the generated pad
//   debug=1       show the numbers (also key D)
//   rhythm=0      hide the bottom panel that pictures rate match and phase lock (also key T)
//
//   level=gentle|normal|deep   difficulty (also the Level button / key L); hold=8    seconds to hold "in sync" to win
// Keys: G guide on/off · [ ] guide slower/faster · L level · M sound · R reset bond · T rhythm panel
//       N mark a new round in the recording · D debug · F fullscreen
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const sim = !!params.get('sim');
  // ---- this big screen's own match: a code in its QR codes (/phone?p=A&m=K7M2),
  // so phones join THIS screen only and several screens can run at once.
  // ?m=K7M2 picks one; otherwise a new code, kept for this tab (a reload keeps it).
  const match = (() => {
    const ok = (c) => typeof c === 'string' && /^[A-Z0-9]{4,8}$/.test(c);
    let c = (params.get('m') || '').toUpperCase();
    if (!ok(c)) { try { c = sessionStorage.getItem('hs-match') || ''; } catch (e) {} }
    if (!ok(c)) c = Array.from({ length: 4 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 31)]).join('');
    try { sessionStorage.setItem('hs-match', c); } catch (e) {}
    if (params.get('m') !== c) { params.set('m', c); history.replaceState(null, '', '?' + params.toString()); }
    return c;
  })();
  let skippedWelcome = false; // "Skip intro" on the title page
  if (sim) document.body.classList.remove('welcoming'); // the demo goes straight to the session

  // ---- bond settings from the URL, so it can be tuned on the day without editing code
  const opts = Bond.lagOptions(params);
  for (const k of ['wRate', 'sigmaRate', 'sigma', 'wR', 'wP', 'cFull', 'minWobble', 'rate', 'on', 'off', 'fade', 'sigmaConv', 'wConv', 'wMove', 'moveFull']) {
    if (params.has(k)) opts[k] = Number(params.get(k));
  }
  if (params.has('window')) opts.windowMs = Number(params.get('window')) * 1000;
  if (params.get('breath') === '0') opts.useBreath = false;
  if (params.get('lock') === '0') opts.useLock = false; // don't count one heart on both phones as in sync
  // scoring (see bond.js): by default 'guide' (listen for the breathing guide's
  // rhythm; the old 'classic' way while the guide is off). ?mode=classic or
  // ?mode=trend switches to an older way for the whole session.
  if (['classic', 'trend', 'guide'].includes(params.get('mode'))) opts.mode = params.get('mode');
  // difficulty (?level=gentle|normal|deep, or the Level button / key L); other URL settings win over it
  const LEVEL_NAMES = Object.keys(Bond.LEVELS);
  let level = LEVEL_NAMES.includes(params.get('level')) ? params.get('level') : 'normal';
  if (params.has('hold')) opts.holdMs = Number(params.get('hold')) * 1000;
  const meter = new Bond.BondMeter({ ...Bond.levelOpts(level), ...opts });
  meter.level = level;
  // dataMeter: the same scoring, but it never stops. The visible meter
  // freezes once the round is won (the ending plays); this one keeps scoring
  // every beat until the next round, for the recording (score / run samples).
  const dataMeter = new Bond.BondMeter({ ...Bond.levelOpts(level), ...opts });
  dataMeter.level = level;
  const scoreMeter = () => (finale ? dataMeter : meter);
  function setLevel(name) {
    level = name;
    for (const m of [meter, dataMeter]) {
      m.setLevel(name);
      for (const k of ['on', 'off', 'rate', 'holdMs', 'cFull']) if (k in opts) { if (k === 'cFull') m.opts.cFull = opts.cFull; else m[k] = opts[k]; }
    }
    flash(`Level: ${Bond.LEVELS[name].label}`);
    logEvent('level', { to: name });
  }
  // the two bars mean different things in the new (trend) scoring
  if (meter.opts.mode === 'trend') {
    const lt = document.getElementById('lblTempo'), lb = document.getElementById('lblBreath');
    if (lt) lt.textContent = 'closer'; if (lb) lb.textContent = 'together';
  }

  const P = {
    A: { bpm: null, quality: 0, finger: false, present: false, lastBeat: -1e9 },
    B: { bpm: null, quality: 0, finger: false, present: false, lastBeat: -1e9 },
  };
  let guide = { on: false, rate: Number(params.get('guide')) || 6, t0: 0 };
  let wasFlooded = false, reachedSync = false;
  let musicOn = false, ambient = null, mix = null, phoneOutput = false; // music.js soundscape, see "music" below
  let round = 0;
  let showDebug = params.get('debug') === '1';
  const followOpts = {};
  for (const k of ['minCorr', 'minSwing']) if (params.has(k)) followOpts[k] = Number(params.get(k));
  const autoGuide = params.get('autoguide') !== '0';
  let guideTurnedOff = false; // someone pressed G to switch it off: don't switch it back on
  let bothLiveSince = null;
  // ---- the ending: reaching sync finishes the attempt ----
  let attemptStart = null; // when both pulses were first found (performance.now())
  let finale = null;       // set once the round is won: { id, ms, gap0, gapEnd }
  let attemptStartServer = null;
  // for the summary at the end: the whole round's beats, C / bond once a second, breaths followed
  const timeline = new Summary.Timeline();
  const sessionBeats = { A: [], B: [] };
  let followed = { A: [0, 0], B: [0, 0] };
  const bondHist = [];          // the bond over the last 3 s: is it dropping?
  let why = null, whyUntil = 0; // the reason shown, kept for a few seconds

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
    const link = `${location.origin}/phone?p=${k}&m=${match}`;
    q.addData(link);
    q.make();
    $('qr' + k).innerHTML = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    $('wqr' + k).innerHTML = $('qr' + k).innerHTML;
    for (const a of document.querySelectorAll(`a[href="phone?p=${k}"]`)) a.href = link;
  }
  { const cta = document.querySelector('.welcome-cta'); if (cta) cta.insertAdjacentHTML('beforeend', `<small class="match-code" style="display:block;opacity:.6;font-size:.7em;margin-top:.3em">match ${match}</small>`); }

  // A preview uses its own clock and cannot change a paired session.
  const net = sim ? { serverNow: Date.now, send() {}, rec() {} } : Net({ type: 'hello', role: 'display', match }, onMessage, (up) => {
    if (up && params.has('guide') && !sentInitialGuide) { sentInitialGuide = true; setGuide(true, guide.rate); }
  });
  // ---- recording (RECORDINGS.md): what the big screen decided, kept on the
  // server next to the phones' raw data. logEvent = something happened;
  // every second a 'score' snapshot of the meter.
  const logEvent = (name, data = {}) => net.rec({ type: 'event', name, round, level, mode: meter.opts.mode, ...data });
  net.rec({ type: 'device', page: 'display', ua: navigator.userAgent, url: location.search, settings: meterSettings() });
  setInterval(() => {
    if (!P.A.present && !P.B.present) return; // no phones: nothing to score
    const sm = scoreMeter(); // keeps scoring during the ending
    const L = sm.last || {}, r = (x) => (typeof x === 'number' ? Math.round(x * 1000) / 1000 : x ?? null);
    const pick = {};
    for (const k of ['mode', 'guideMode', 'raw', 'breath', 'rate', 'C', 'R', 'PLV', 'tempo', 'fA', 'fB', 'spanMs', 'followA', 'followB', 'shareA', 'shareB', 'swingA', 'swingB', 'phaseDiffDeg', 'agree', 'wobbleA', 'wobbleB', 'lagMs', 'lock', 'lockR', 'lockJitter'])
      if (L[k] !== undefined) pick[k] = r(L[k]);
    net.rec({ type: 'score', round, level, bond: r(sm.bond), flooded: sm.flooded, held: Math.round(sm.held || 0), won: !!meter.won,
      finale: !!finale, live: { A: live('A'), B: live('B') }, guide: guide.on ? { rate: guide.rate, t0: guide.t0 } : null, ...pick });
  }, 1000);

  function onMessage(m) {
    if (m.type === 'presence') {
      if (!sim) { P.A.present = m.A; P.B.present = m.B; }
      render(); return;
    }
    if (m.type === 'phoneHello') { onPhoneHello(m.player, m.load); return; }
    if (m.type === 'guide') { if (m.t0 !== guide.t0 || m.on !== guide.on) evalCycle = null; guide = m; meter.setGuide(m); dataMeter.setGuide(m); return; }
    // a phone tapped "Start a new round": only once this round is won, so a stray tap can't wipe a round in play
    if (m.type === 'newRound') { if (finale && !sim) { newRound(); flash(`round ${round}: started from phone ${m.player}`); } return; }
    const p = P[m.player];
    if (!p || sim) return;
    if (m.type === 'status') {
      p.health = m.source === 'healthkit';
      p.finger = m.finger; p.quality = m.quality; p.moved = !!m.moved; if (m.bpm) p.bpm = m.bpm;
      p.air = m.air || null; // the AirPods helper's rate, if that phone has one
      render();
    }
    if (m.type === 'beat') {
      p.health = m.source === 'healthkit';
      // every beat the phone shows is scored, moving finger or not; only beats the
      // AirPods helper made up (bridge) or flagged as far off (airOff) are just drawn
      onBeat(m.player, m.t, m.bpm, m.quality, !!(m.bridge || m.airOff));
    }
  }

  function onBeat(who, t, bpm, quality, moved = false) {
    const p = P[who];
    p.bpm = bpm; p.quality = quality; p.lastBeat = performance.now();
    // the picture (and the sound) beat through the harmony clock, see "hearts" below
    clock.beat(who, performance.now() - (net.serverNow() - t));
    // readings carry on through the ending, until the next round starts
    if (attemptStart !== null) { sessionBeats[who].push(t); if (sessionBeats[who].length > 3000) sessionBeats[who].shift(); }
    dataMeter.beat(who, t, moved);
    if (rec) rec.beat(who, t, bpm, quality, p.health);
    if (finale) return; // finished: the shown meter stays at "in sync", the merged heart keeps beating
    meter.beat(who, t, moved); // a beat taken while the finger moved isn't scored
    render();
  }

  // ---- hearts: each picture beats on a HeartClock (hearts-fx.js). At first it
  // follows its own heart; as the bond grows both are drawn into one shared
  // rhythm, so in sync they beat together even at different bpm. The sound
  // follows the pictures. The canvas behind them draws the light between them.
  const clock = new HeartClock();
  const fx = new HeartFX($('fx'), { beatRipples: false });
  const finFx = new HeartFX($('finaleFx'));
  const setFxColours = () => { const c = HeartPalette(document.body.dataset.colour); fx.setColors(c); finFx.setColors({ A: c.A, B: c.A }); };
  setFxColours();
  new MutationObserver(setFxColours).observe(document.body, { attributes: true, attributeFilter: ['data-colour'] });
  clock.onBeat = (k) => {
    if (soundOn) playCue(k);
    if (finale && finaleShown) { if (k === 'A') { finaleBeat(); finFx.beat('A'); } return; }
    fx.beat(k);
  };
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let burstDone = false, finaleShown = false;
  requestAnimationFrame(function animateHearts() { // (first frame after setup)
    requestAnimationFrame(animateHearts);
    const now = performance.now();
    const synced = meter.flooded || !!finale;
    clock.step(now, HeartClock.weight(Math.max(0, Math.min(1, meter.bond)), synced));
    const ph = guide.on ? breathPhase(guide, net.serverNow()) : null;
    const size = ph ? ph.size : 0.5;
    for (const k of ['A', 'B']) {
      const h = $('heart' + k);
      const on = live(k);
      h.classList.toggle('idle', !on);
      // both hearts breathe with the guide, and beat on the clock
      h.style.transform = on ? `scale(${((0.96 + 0.06 * size) * (1 + (calm ? 0 : 0.09 * clock.env(k)))).toFixed(4)})` : '';
    }
    if (finaleShown) {
      const c = $('finaleFx').getBoundingClientRect(), hr = $('finaleHeart').getBoundingClientRect();
      const x = hr.left - c.left + hr.width / 2, y = hr.top - c.top + hr.height / 2;
      const e = clock.env('A');
      finFx.frame(now, { A: { x, y, r: hr.width * 0.4, env: e, live: 1 }, B: { x, y, r: hr.width * 0.4, env: e, live: 1 }, bond: 1, breath: 0.5, guideOn: false, together: 1, merged: true, mergeX: x, mergeY: y });
      return;
    }
    const cv = $('fx').getBoundingClientRect();
    if (!cv.width) return;
    const at = (k) => { const r = $('heart' + k).parentNode.getBoundingClientRect(); return { x: r.left - cv.left + r.width / 2, y: r.top - cv.top + r.height / 2, r: r.width * 0.36 }; };
    const a = at('A'), b = at('B');
    const close = Math.abs(a.x - b.x) < cv.width * 0.06;
    if (synced && close && !burstDone) { burstDone = true; fx.burst((a.x + b.x) / 2, (a.y + b.y) / 2); }
    if (!synced) burstDone = false;
    fx.frame(now, {
      A: { ...a, env: clock.env('A'), live: clock.h.A.amp }, B: { ...b, env: clock.env('B'), live: clock.h.B.amp },
      bond: Math.max(0, Math.min(1, meter.bond)), breath: size, guideOn: guide.on, together: clock.together(),
      merged: synced && close, mergeX: cv.width / 2, mergeY: (a.y + b.y) / 2,
    });
  });

  const live = (k) => performance.now() - P[k].lastBeat < 3000;

  // if either heart goes quiet (finger lifted), the bond fades
  setInterval(() => {
    for (const k of ['A', 'B']) if (!live(k)) $('heart' + k).classList.add('idle');
    if (!finale) meter.tick(live('A'), live('B'), 250);
    dataMeter.opts.settle = meter.opts.settle;
    dataMeter.tick(live('A'), live('B'), 250);
    const both = live('A') && live('B');
    bothLiveSince = both ? (bothLiveSince ?? performance.now()) : null;
    if (both && attemptStart === null && !finale) { attemptStart = performance.now(); attemptStartServer = net.serverNow(); }
    if (attemptStart !== null && !finale) timeline.add(net.serverNow(), meter.last.C, meter.bond);
    // start the guide by itself as soon as both hearts are found (1 s to be sure)
    if (autoGuide && !guide.on && !guideTurnedOff && both && performance.now() - bothLiveSince > 1000) setGuide(true, guide.rate);
    judgeBreaths();
    updateSettle(both);
    logTick(both);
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
        followed[k] = [followed[k][0] + (r.good ? 1 : 0), followed[k][1] + 1];
        breaths[k].push(r.good);
        if (breaths[k].length > 6) breaths[k].shift();
        if (r.good) popUp(k);
      }
      lastResult[k] = r ? r.good : null;
    }
    if (rec && (res.A || res.B)) rec.breath(evalCycle, res.A, res.B);
    if (res.A && res.B && res.A.good && res.B.good) { lastTogether++; if (soundOn) playCue('breath'); } else lastTogether = 0;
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
    if (finale) {
      const t = fmtTime(finale.ms);
      return { stage: 3, main: `A & B synced in ${t}`, sub: 'Press N to play again', pct: 100,
        per: { A: `You synced in ${t} ❤`, B: `You synced in ${t} ❤` } };
    }
    const pct = Math.round(Math.max(0, Math.min(1, meter.bond)) * 100);
    const L = meter.last;
    const lv = { A: live('A'), B: live('B') };
    const per = { A: '', B: '' };
    let main, sub = '', stage;
    const minSpan = L.needMs || meter.opts.minOverlapMs;
    if (!P.A.present || !P.B.present) {
      stage = 0;
      const missing = ['A', 'B'].filter((k) => !P[k].present);
      main = missing.length === 2 ? 'Scan one code per person to begin.' : `Waiting for player ${missing[0]}: scan the QR code`;
      for (const k of ['A', 'B']) per[k] = P[k].present ? 'Waiting for the other player to join' : '';
    } else if (!lv.A || !lv.B) {
      stage = 1;
      const missing = ['A', 'B'].filter((k) => !lv[k]);
      main = missing.length === 2 ? 'Both: rest a fingertip on the back camera' : `Player ${missing[0]}: rest a fingertip on the back camera`;
      if (missing.some(k => P[k].health)) main = 'Waiting for live heart rate';
      sub = missing.some(k => P[k].health) ? 'Check the reading on your phone.' : 'Hold still. Your heart will move with your pulse.';
      for (const k of ['A', 'B']) per[k] = lv[k] ? 'Got your pulse ✓ Waiting for the other player' : P[k].health ? 'Check your AirPods fit and heart rate access.' : 'Keep your finger still on the camera';
    } else if (!guide.on) {
      stage = 2;
      main = 'Get ready to breathe together…';
      sub = 'The breathing circle starts in a moment (or press G).';
      per.A = per.B = 'Get ready to breathe with the circle';
    } else if (meter.flooded) {
      stage = 3;
      const left = Math.max(1, Math.ceil((meter.holdMs - meter.held) / 1000));
      main = 'In sync! Hold it, keep breathing';
      sub = `Stay with the circle together for ${left} more second${left === 1 ? '' : 's'}.`;
      per.A = per.B = `In sync ❤ Hold it, keep breathing: ${left} s`;
    } else if (L.breath === null && (L.spanMs || 0) < minSpan && !L.locked) {
      stage = 2;
      main = 'Breathe in as the circle grows, out as it shrinks';
      sub = 'Slow and deep.';
      per.A = per.B = 'Breathe in as it grows, out as it shrinks. Slow and deep.';
    } else {
      stage = 2;
      const flat = ['A', 'B'].filter((k) => { const w = k === 'A' ? L.wobbleA : L.wobbleB; return w !== null && w < meter.opts.minWobble; });
      const good = ['A', 'B'].filter((k) => lastResult[k] === true);
      // the bond is dropping (or the hold draining): say why, from what the phones report
      bondHist.push(meter.bond); if (bondHist.length > 12) bondHist.shift();
      const dropping = (bondHist.length >= 12 && bondHist[0] - meter.bond > 0.03) || (meter.held > 0 && !meter.flooded);
      const pp = {};
      for (const k of ['A', 'B']) pp[k] = { finger: P[k].finger, moved: P[k].moved, live: lv[k], quality: P[k].quality, followed: lastResult[k], wobble: k === 'A' ? L.wobbleA : L.wobbleB };
      if (dropping) { const r = Bond.explainDrop(pp, L, meter.opts.minWobble); if (r) { why = r; whyUntil = performance.now() + 4000; } }
      if (why && performance.now() > whyUntil && !dropping) why = null;
      if (why) {
        main = why.text; sub = Bond.DROP_TIPS[why.key];
        const you = { A: { s: 'You', p: 'Your' }, B: { s: 'Your partner', p: "Your partner's" } };
        for (const k of ['A', 'B']) {
          const names = k === 'A' ? you : { A: you.B, B: you.A };
          const r = Bond.explainDrop(pp, L, meter.opts.minWobble, names) || why;
          per[k] = r.who === k || r.who === null ? `${r.text}. ${Bond.DROP_TIPS[r.key]}` : `${r.text}. Keep breathing with the circle.`;
        }
        return { stage, main, sub, per, pct, why: true };
      }
      if (L.locked && L.lock > 0.5) {
        // the same pulse on both phones (bond.js beatLock): nothing to fix
        main = 'Your hearts are beating as one ❤';
        sub = 'Stay still and keep breathing.';
        per.A = per.B = 'Your hearts are beating as one ❤ Stay still.';
        return { stage, main, sub, per, pct };
      }
      if (flat.length) {
        main = flat.length === 2 ? 'Breathe a little slower and deeper, both of you' : `Player ${flat[0]}: breathe a little slower and deeper`;
        sub = 'We can\'t feel the breath in your heartbeat yet.';
      } else if (L.mode === 'trend' && L.breath !== null && L.breath >= 0.6 && L.tempo !== null && L.tempo < 0.6 && L.avgA && L.avgB) {
        // moving together, but the average heart rates are still far apart
        const faster = L.avgA > L.avgB ? 'A' : 'B';
        main = 'Moving together ✓ Now bring your heart rates closer';
        sub = `${faster}'s heart is ${Math.round(L.gap)} bpm faster: ${faster}, make your out-breaths long and slow.`;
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
    const msg = { type: 'coach', audio: phoneOutput ? { music: musicOn, track } : null, bond: c.pct, stage: c.stage, flooded: meter.flooded || !!finale, level, hold: Math.round(meter.hold * 100) / 100,
      finale: finale ? { id: finale.id, ms: Math.round(finale.ms) } : null,
      A: { text: c.per.A, breaths: breaths.A }, B: { text: c.per.B, breaths: breaths.B } };
    const s = JSON.stringify(msg);
    if (s === lastCoachSent && performance.now() - lastCoachAt < 2000) return;
    lastCoachSent = s; lastCoachAt = performance.now();
    net.send(msg);
  }

  let leftImmersive = false; // someone pressed Exit: stay in the normal page until the phones reconnect
  function render() {
    const connected = Number(P.A.present) + Number(P.B.present);
    const paired = connected === 2;
    document.body.classList.toggle('practicing', paired);
    // once both phones are in, the stage takes over the whole screen
    if (!paired) leftImmersive = false;
    const immersive = paired && !leftImmersive;
    if (immersive && !document.body.classList.contains('immersive')) {
      document.documentElement.requestFullscreen?.().catch(() => {}); // only works if the browser allows it right now
      window.scrollTo(0, 0);
    }
    document.body.classList.toggle('immersive', immersive);
    // the title page until both phones are in (Skip intro hides it for this visit)
    const welcome = !paired && !sim && !skippedWelcome;
    document.body.classList.toggle('welcoming', welcome);
    $('welcome').inert = !welcome;
    for (const k of ['A', 'B']) {
      $('welcome' + k).classList.toggle('joined', !!P[k].present);
      $('welcome' + k).querySelector('.welcome-state').textContent = P[k].present ? 'Joined, follow your phone' : 'Scan to join';
    }
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', immersive || welcome ? '#1f3029' : '#f5f3eb');
    $('fsToggle').textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen';
    $('connectionCount').textContent = sim ? 'Simulated beats' : connected + ' of 2 connected';
    $('rhythmToggle').setAttribute('aria-pressed', showRhythm);
    $('guideToggle').setAttribute('aria-pressed', guide.on);
    $('soundToggle').setAttribute('aria-pressed', soundOn);
    $('musicToggle').setAttribute('aria-pressed', musicOn);
    for (const k of ['A', 'B']) {
      const p = P[k];
      $('bpm' + k).toggleAttribute('data-empty', !live(k) || !p.bpm);
      $('bpm' + k).textContent = live(k) && p.bpm ? Math.round(p.bpm) : '--';
      $('qr' + k).classList.toggle('hidden', p.present);
      $('heart' + k).classList.toggle('waiting', !live(k));
      $('status' + k).textContent =
        !p.present ? '' :
        p.health ? (p.finger ? 'Apple Health · estimated beats' : 'waiting for Apple Health') :
        !p.finger ? 'place finger on camera' :
        !live(k) ? 'finding pulse…' :
        p.quality < 0.4 ? 'hold still' : 'pulse found ✓';
    }
    const c = coach();
    const pct = c.pct;
    $('bond').textContent = pct + '%';
    $('fill').style.width = pct + '%';
    // the hearts drift towards each other as the bond grows, and merge into one when in sync
    document.documentElement.style.setProperty('--pull', Math.max(0, Math.min(1, meter.bond)).toFixed(3));
    document.body.classList.toggle('synced', meter.flooded);
    for (let i = 0; i < 4; i++) {
      const li = $('step' + i);
      const at = c.stage; // 0 scan, 1 fingers on, 2 breathe together, 3 in sync
      li.className = i < at || (at === 3 && i === 3) ? 'done' : i === at ? 'now' : '';
      if (i === at) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    }
    $('coach').innerHTML = esc(c.main) + (c.sub ? `<small>${esc(c.sub)}</small>` : '');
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
    $('fillTempo').style.width = (both && (L.mode === 'trend' ? L.tempo : L.rate) != null ? (L.mode === 'trend' ? L.tempo : L.rate) * 100 : 0) + '%';
    $('fillBreath').style.width = (both && L.breath !== null ? L.breath * 100 : 0) + '%';

    const f = (x) => (x === null || x === undefined ? '-' : x.toFixed(2));
    $('debug').textContent =
      (L.mode === 'trend'
        ? `coming together ${f(L.tempo)}: averages ${f(L.avgA)} vs ${f(L.avgB)} bpm (gap ${f(L.gap)}, start gap ${f(meter.gap0)}, progress ${f(L.progress)})   moving together ${f(L.breath)}: r ${f(L.C)} at ${L.lagMs ?? '-'} ms lag, size match ${f(L.amp)}\n`
        : `similar rate ${f(L.rate)} (${f(L.fA)} vs ${f(L.fB)} bpm) × ${f(meter.opts.wRate)}   rhythm panel: R ${f(L.R)}, phase lock PLV ${f(L.PLV)}\n`) +
      (L.guideMode ? `guide fit: follow A ${f(L.followA)} (share ${f(L.shareA)}, swing ${f(L.swingA)} bpm)  B ${f(L.followB)} (share ${f(L.shareB)}, swing ${f(L.swingB)} bpm)  timing apart ${L.phaseDiffDeg != null ? L.phaseDiffDeg.toFixed(0) : '-'}°  agree ${f(L.agree)}\n` : '') +
      `beat lock ${f(L.lock)} (phase R ${L.lockR != null ? L.lockR.toFixed(3) : '-'}, jitter ${f(L.lockJitter)})${L.locked ? '  ← scoring as one heart' : ''}\n` +
      `together ${f(L.breath)} = heart-rate correlation C ${f(L.C)}   raw ${f(L.raw)}   shared ${((L.spanMs || 0) / 1000).toFixed(0)} s, wobble ${f(L.wobbleA)} / ${f(L.wobbleB)} bpm\n` +
      `AirPods A ${P.A.air ? Math.round(P.A.air) : '-'} / B ${P.B.air ? Math.round(P.B.air) : '-'} bpm · ` +
      `clock rtt ${net.rtt ?? '-'} ms · guide ${guide.on ? guide.rate + '/min' : 'off'} · sound ${soundOn ? 'on' : 'off'}${sim ? ' · SIM' : ''}`;

    if (meter.won && !finale) startFinale();
    // Keep the hold countdown and progress above the breathing circle.
    const holding = meter.flooded && !finale;
    $('flood').hidden = !holding;
    $('holdFill').style.width = (100 * meter.hold) + '%';
    $('levelToggle').textContent = `Level: ${Bond.LEVELS[level].label}`;
    if (holding) {
      const left = Math.max(1, Math.ceil((meter.holdMs - meter.held) / 1000));
      $('bond').textContent = `Hold ${left} s`;
      $('holdLeft').textContent = `${left}s`;
    }
    $('coach').classList.toggle('why', !!c.why);
    if (finale) { $('bond').textContent = 'In sync'; $('fill').style.width = '100%'; }
    document.body.classList.toggle('synced', meter.flooded || !!finale);
    if (meter.flooded && !wasFlooded && !finale) {
      if (!reachedSync && soundOn) playCue('achievement');
      reachedSync = true;
      if (musicOn) playCue('bloom');
    }
    if (meter.flooded !== wasFlooded) logEvent(meter.flooded ? 'sync' : 'unsync', { bond: Math.round(meter.bond * 100) / 100 });
    if (rec && meter.flooded !== wasFlooded) rec.event(meter.flooded ? 'sync' : 'unsync', { bond: Math.round(meter.bond * 100) / 100 });
    wasFlooded = meter.flooded;
  }

  // ---- the ending ----
  function fmtTime(ms) {
    const s = Math.max(1, Math.round(ms / 1000));
    return s < 60 ? `${s} seconds` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  }
  function startFinale() {
    const L = meter.last;
    finale = { id: `${Date.now()}`, ms: performance.now() - (attemptStart ?? performance.now()), gap0: meter.gap0, gapEnd: L.gap ?? (L.fA && L.fB ? Math.abs(L.fA - L.fB) : null),
      t0: attemptStartServer ?? net.serverNow() - 60000, t1: net.serverNow(), stretch: Summary.bestStretch(timeline.samples), followed: { A: followed.A.slice(), B: followed.B.slice() },
      bpm: { A: L.fA || null, B: L.fB || null } };
    const el = $('finale');
    $('finaleTime').textContent = 'in ' + fmtTime(finale.ms);
    const g0 = finale.gap0, g1 = finale.gapEnd;
    $('finaleJourney').textContent = g0 != null && g1 != null && g0 - g1 >= 2
      ? `Your heart rates went from ${Math.round(g0)} bpm apart to ${Math.max(0, Math.round(g1))}.`
      : g1 != null ? `Your hearts ended ${Math.max(0, Math.round(g1))} bpm apart, rising and falling together.` : '';
    // first the two hearts glide together and merge in a burst of light, then the ending
    const shown = finale;
    clearTimeout(startFinale.timer);
    startFinale.timer = setTimeout(() => {
      if (finale !== shown) return;
      finaleShown = true;
      Summary.draw($('finaleCard'), {
        title: 'A & B in sync', time: 'in ' + fmtTime(finale.ms), line: $('finaleJourney').textContent,
        t0: finale.t0, t1: finale.t1, beats: sessionBeats, names: { A: 'Heart A', B: 'Heart B' }, colors: HeartPalette(document.body.dataset.colour),
        followed: finale.followed, stretch: finale.stretch, bpm: finale.bpm,
      });
      $('finaleStats').textContent = [finale.stretch ? `Best stretch together: ${finale.stretch.seconds} s` : '',
        `Breaths followed: A ${finale.followed.A[0]} of ${finale.followed.A[1]}, B ${finale.followed.B[0]} of ${finale.followed.B[1]}`].filter(Boolean).join(' · ');
      el.hidden = false;
      requestAnimationFrame(() => el.classList.add('on'));
      refreshBoard();
    }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 300 : 3600);
    if (rec) rec.event('finish', { seconds: Math.round(finale.ms / 1000) });
    logEvent('finish', { ms: finale.ms, t0: finale.t0, t1: finale.t1 });
    playCue('roundComplete');
    if (musicOn) playCue('bloom'); // the soundscape swells too
    sendCoach();
  }
  // the leaderboard under the ending: a phone may name this round, so look again every few seconds
  const LEVEL_LABEL = { gentle: 'Gentle', normal: 'Normal', deep: 'Deep' };
  let boardTimer = 0;
  async function refreshBoard() {
    clearTimeout(boardTimer);
    if (!finaleShown || !finale || !window.Leaderboard || sim) return;
    const shown = finale, id = `${match || 'screen'}-${finale.id}`;
    const entries = await Leaderboard.get(level);
    if (finale !== shown || !finaleShown) return;
    const mine = entries.some((e) => e.id === id);
    $('finaleBoard').innerHTML = `<div class="lb-head"><b>Leaderboard</b><span>${LEVEL_LABEL[level] || level} · fastest to sync</span></div>` +
      (mine ? '' : '<p class="lb-hint">Want your names up here? Name this round on your phone.</p>') +
      (entries.length ? Leaderboard.listHtml(entries, id) : '');
    boardTimer = setTimeout(refreshBoard, 3000);
  }
  function hideFinale() { clearTimeout(boardTimer); $('finaleBoard').innerHTML = ''; clearTimeout(startFinale.timer); finaleShown = false; const el = $('finale'); el.classList.remove('on'); el.hidden = true; }
  function finaleBeat() {
    const h = $('finaleHeart');
    h.classList.remove('beat'); void h.offsetWidth; h.classList.add('beat');
  }
  // The completion cue also plays with heartbeat sound off, so prepare it on
  // the first interaction that allows browser audio.
  document.addEventListener('pointerdown', ensureAudio, { once: true });
  document.addEventListener('keydown', ensureAudio, { once: true });
  $('finaleSave').addEventListener('click', async (e) => {
    e.stopPropagation();
    const b = $('finaleSave'), old = b.textContent;
    const r = await Summary.save($('finaleCard'), `heart-sync-${new Date().toISOString().slice(0, 10)}.png`);
    b.textContent = r === 'downloaded' ? 'Saved ✓' : r === 'shared' ? 'Shared ✓' : old;
    setTimeout(() => { b.textContent = old; }, 1800);
  });
  $('finaleCard').addEventListener('click', (e) => e.stopPropagation());
  // Every fresh scan of a QR code starts a new session: a phone page that opens
  // anew (new `load` id) wipes whatever the last round left (bond, hold, the
  // ending). A phone coming back from a dropout (same page, same id) carries on.
  const phoneLoads = { A: null, B: null };
  function onPhoneHello(k, load) {
    if (sim || !(k in phoneLoads) || !load) return;
    const before = phoneLoads[k];
    phoneLoads[k] = load;
    if (before === load) return; // reconnect of the same page
    const used = finale || attemptStart !== null || meter.bond > 0.01;
    if (!used) return; // nothing to clear yet
    newRound();
    flash(`round ${round}: new scan from phone ${k}`);
  }
  function newRound() { round++; net.send({ type: 'mark', label: `round ${round}` }); resetRound(); render(); }
  document.getElementById('finale').addEventListener('click', newRound);

  function esc(t) { return String(t).replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch])); }
  let msTimer = null;
  function milestone(text) {
    const el = $('milestone');
    el.textContent = text; el.classList.add('on');
    clearTimeout(msTimer); msTimer = setTimeout(() => el.classList.remove('on'), 2500);
    if (soundOn) playCue('milestone');
  }
  function resetRound() {
    logEvent('reset');
    endRun('reset');
    resetSettle();
    meter.reset(); dataMeter.reset(); wasFlooded = false; reachedSync = false; reached.clear();
    finale = null; attemptStart = null; attemptStartServer = null; hideFinale();
    timeline.reset(); sessionBeats.A = []; sessionBeats.B = []; followed = { A: [0, 0], B: [0, 0] }; why = null; bondHist.length = 0;
    breaths.A = []; breaths.B = []; lastTogether = 0; lastResult = { A: null, B: null };
  }

  // ---- settling (off by default, ?pl=1 to turn on): the phase lock score and the
  // "In step?" runners ease from the measured phase towards aligned, reaching it at
  // a random moment 15-45 s after contact (sooner if the measured phase locks first).
  // Contact loss restarts it.
  const settleOn = params.get('pl') === '1';
  const settleMin = Number(params.get('plMin')) || 15, settleMax = Number(params.get('plMax')) || 45;
  const settle = { w: 0, since: null, target: 0, locked: false };
  function resetSettle() {
    settle.w = 0; settle.since = null; settle.locked = false;
    settle.target = settleMin + Math.random() * Math.max(0, settleMax - settleMin);
  }
  resetSettle();
  function updateSettle(both) {
    if (!settleOn) { meter.opts.settle = 0; return; }
    if (!both) { if (settle.since !== null || settle.w) resetSettle(); meter.opts.settle = 0; return; }
    settle.since ??= performance.now();
    if (!settle.locked && (meter.last.ph0 ?? 0) >= 0.7) settle.locked = true;
    const x = Math.min(1, (performance.now() - settle.since) / 1000 / settle.target);
    settle.w = settle.locked ? 1 : x * x * (3 - 2 * x); // smoothstep: eases in and out
    meter.opts.settle = settle.w;
  }

  // ---- run log: every attempt is recorded on this screen, with what the
  // meter saw each second and why it wasn't in sync (see runlog.js). Open the
  // Runs panel (button, or key E) to add how it felt and to export.
  const RUNS_KEY = 'heart-sync-runs', MAX_RUNS = 25;
  let rec = null, lastSampleAt = 0, goneSince = null, wasLive = { A: false, B: false };
  function meterSettings() { return { ...meter.opts, settle: 0, rate: meter.rate, on: meter.on, off: meter.off, fade: meter.fade, holdMs: meter.holdMs, level }; }
  function loadRuns() { try { return JSON.parse(localStorage.getItem(RUNS_KEY)) || []; } catch { return []; } }
  function saveRuns(runs) {
    runs = runs.slice(-MAX_RUNS);
    for (;;) {
      try { localStorage.setItem(RUNS_KEY, JSON.stringify(runs)); return; } catch {
        if (runs.length <= 1) return; // storage full or blocked: still downloadable from memory this session
        runs = runs.slice(1);
      }
    }
  }
  let sessionRuns = loadRuns();
  function logTick(both) {
    for (const k of ['A', 'B']) {
      const lv = live(k);
      if (rec && lv !== wasLive[k]) rec.event(lv ? 'found' : 'lost', { player: k });
      wasLive[k] = lv;
    }
    if (!rec && both) {
      rec = new RunLog.Recorder(meterSettings(), { url: location.search, sim, guide: guide.on ? guide.rate : 0,
 });
      if (guide.on) rec.event('guide', { on: true, rate: guide.rate });
      lastSampleAt = 0; renderRuns();
    }
    if (!rec) return;
    goneSince = both ? null : (goneSince ?? performance.now());
    if (goneSince !== null && performance.now() - goneSince > 20000) { endRun('hearts gone for 20 s'); return; }
    if (performance.now() - lastSampleAt < 1000) return;
    lastSampleAt = performance.now();
    const sm = scoreMeter(); // keeps scoring during the ending
    const L = sm.last, r = (x) => (x === null || x === undefined ? null : Math.round(x * 1000) / 1000);
    const phase = (v) => P.A.health || P.B.health ? null : r(v);
    rec.sample({ ending: !!finale, bond: r(sm.bond), raw: r(L.raw), tempo: r(L.tempo), rate: r(L.rate), breath: r(L.breath), R: phase(L.R), PLV: phase(L.PLV), ph0: phase(L.ph0), k: r(settleOn ? settle.w : 0), C: r(L.C),
      fA: r(L.fA), fB: r(L.fB), wobA: r(L.wobbleA), wobB: r(L.wobbleB), span: L.spanMs || 0,
      liveA: live('A'), liveB: live('B'), qA: r(P.A.quality), qB: r(P.B.quality),
      guide: guide.on ? guide.rate : 0, stage: coach().stage, flooded: sm.flooded });
  }
  function endRun(why) {
    if (!rec) return;
    const run = rec.finish(why);
    rec = null;
    net.rec({ type: 'run', why, run }); // the whole run (RunLog format) on the server too
    if (run.samples.length >= 5) {
      sessionRuns.push(run); saveRuns(sessionRuns);
      flash(`Run saved: ${run.summary.verdict}. Press E to add notes or export.`);
    }
    renderRuns();
  }

  // ---- breathing guide: a circle that grows on "in" and shrinks on "out".
  // Breathing together makes both heart rates rise and fall together, which
  // is what the "breath" part of the bond measures.
  function setGuide(on, rate) {
    rate = Math.max(3, Math.min(20, rate));
    if (rec) rec.event('guide', { on, rate });
    guide = { on, rate, t0: net.serverNow() }; // the server echoes back its own t0
    meter.setGuide(guide); dataMeter.setGuide(guide);
    net.send({ type: 'guide', on, rate });
  }
  (function animateGuide() {
    const ring = $('breathring');
    ring.classList.toggle('on', guide.on);
    if (guide.on) {
      const ph = breathPhase(guide, net.serverNow());
      ring.style.transform = `scale(${(0.62 + 0.38 * ph.size).toFixed(3)})`;
      $('breathtext').textContent = ph.inhale ? 'breathe in' : 'breathe out';
      if (ambient) { // the sound takes ~1 s to swell, so drive it a little ahead of the circle
        const ahead = breathPhase(guide, net.serverNow() + 800);
        ambient.update({ guideOn: true, size: ahead.size, inhale: ahead.inhale, bond: meter.bond });
      }
    } else {
      $('breathtext').textContent = '';
      if (ambient) ambient.update({ guideOn: false, bond: meter.bond });
    }
    requestAnimationFrame(animateGuide);
  })();

  // ---- rhythm panel: the TEMPO half of the bond as pictures.
  //  * beat lanes: A's and B's beats on a shared timeline (spacing = speed,
  //    lining up = in step)
  //  * speed ruler: both heart rates on one scale, the gap between them = R
  //  * in step: two runners, one lap per heartbeat each. Running side by side
  //    with a steady gap = locked in step (PLV high); lapping each other = drifting.
  let showRhythm = params.get('rhythm') === '1';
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
    if (fA === null || fB === null) { $('rateVal').textContent = '–'; return; }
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
  // "In step?": two runners on one track. Each heart's dot runs one lap per
  // heartbeat and is back at the top when that heart beats. Same speed and a
  // gap that stays put = in step (phase lock, PLV); if one keeps catching up
  // with the other, they are drifting.
  function lapOf(k, now) {
    const b = meter.beats[k];
    if (b.length < 2) return null;
    const last = b[b.length - 1];
    const ibis = [];
    for (let i = Math.max(1, b.length - 4); i < b.length; i++) ibis.push(b[i] - b[i - 1]);
    ibis.sort((x, y) => x - y);
    const ibi = ibis[ibis.length >> 1];
    return { p: Math.max(0, Math.min(1, (now - last) / ibi)), since: now - last };
  }
  function drawDial(now) {
    const { ctx, W, H } = canvasCtx('dial');
    const r = Math.min(W, H) / 2 - 12, cx = r + 12, cy = H / 2;
    const pos = (p, rr) => [cx + rr * Math.cos(p * 2 * Math.PI - Math.PI / 2), cy + rr * Math.sin(p * 2 * Math.PI - Math.PI / 2)];
    ctx.strokeStyle = COL.grid; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, 2 * Math.PI); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = 2;   // the "beat" line at the top
    ctx.beginPath(); ctx.moveTo(cx, cy - r - 7); ctx.lineTo(cx, cy - r + 7); ctx.stroke();
    ctx.fillStyle = COL.text; ctx.font = '10px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('beat', cx, cy);
    const a = lapOf('A', now); let b = lapOf('B', now);
    const plv = meter.last.PLV;
    if (a && b) {
      // settling: B's runner eases towards A's by the same weight as the score
      let toA = a.p - b.p; if (toA > 0.5) toA -= 1; if (toA < -0.5) toA += 1;
      b = { ...b, p: (b.p + settle.w * toA + 1) % 1 };
      // the gap between the runners, along the shorter way round
      let d = b.p - a.p; if (d > 0.5) d -= 1; if (d < -0.5) d += 1;
      const steady = plv !== null && plv >= 0.7;
      ctx.strokeStyle = steady ? COL.ok : 'rgba(255,255,255,0.35)'; ctx.lineWidth = 6; ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, r, a.p * 2 * Math.PI - Math.PI / 2, (a.p + d) * 2 * Math.PI - Math.PI / 2, d < 0);
      ctx.stroke();
      for (const [k, l] of [['A', a], ['B', b]]) {
        const [x, y] = pos(l.p, r);
        heartDot(ctx, x, y, l.since < 160 ? 10 : 7, COL[k], 1);
        ctx.fillStyle = '#fff'; ctx.font = 'bold 9px system-ui';
        ctx.fillText(k, x, y + 0.5);
      }
    }
    const word = plv === null ? 'Finding the rhythm…' : plv >= 0.7 ? 'In step' : plv >= 0.4 ? 'Settling in' : 'Drifting';
    $('phaseVal').textContent = plv === null ? word : `${word} · ${Math.round(plv * 100)}%`;
  }
  // ---- heart-rate waves: both heart rates over the last 20 s, each around its
  // own pace and on its own scale, so "same rhythm at different bpm" is visible.
  // Shaded bands = in-breaths of the guide.
  function drawWaves(now, gapReduction) {
    const { ctx, W, H } = canvasCtx('waves');
    const span = 20000, x0 = now - span, padR = 54, sampleMs = 250;
    const X = (t) => (W - padR) * (t - x0) / span;
    if (guide.on) {
      ctx.fillStyle = 'rgba(239,236,225,0.06)';
      let from = null; // one band per in-breath
      for (let t = x0; t <= now + 250; t += 250) {
        const inh = t <= now && breathPhase(guide, t).inhale;
        if (inh && from === null) from = t;
        if (!inh && from !== null) { ctx.fillRect(X(from), 0, X(Math.min(t, now)) - X(from), H); from = null; }
      }
    }
    ctx.strokeStyle = COL.grid; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(W - padR, H / 2); ctx.stroke();
    ctx.font = '12px system-ui'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    const waves = {};
    for (const k of ['A', 'B']) {
      const s = Bond.hrSeries(meter.beats[k]).filter((p) => p.t > x0 - 2000);
      if (s.length < 4) continue;
      const ys = [];
      const first = Math.max(0, Math.ceil((s[0].t - x0) / sampleMs));
      for (let t = x0 + first * sampleMs, j = 0; t <= s[s.length - 1].t; t += sampleMs) {
        while (j < s.length - 2 && s[j + 1].t <= t) j++;
        const a = s[j], b = s[j + 1];
        ys.push(a.hr + (b.hr - a.hr) * ((t - a.t) / (b.t - a.t)));
      }
      if (ys.length < 8) continue;
      const mean = ys.reduce((p, q) => p + q, 0) / ys.length;
      // remove each person's own pace and slow drift (as the score does), keep the waves
      const n = ys.length; let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (let i = 0; i < n; i++) { sx += i; sy += ys[i]; sxx += i * i; sxy += i * ys[i]; }
      const kk = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1), c = (sy - kk * sx) / n;
      const d = ys.map((y, i) => y - (kk * i + c));
      const sd = Math.sqrt(d.reduce((p, q) => p + q * q, 0) / n);
      const scale = (H * 0.2) / Math.max(sd, 1); // a flat curve stays flat
      waves[k] = { first, bpm: Math.round(P[k].bpm || mean), points: d.map((v) => Math.max(4, Math.min(H - 4, H / 2 - v * scale))) };
    }
    const labels = [];
    for (const k of ['A', 'B']) {
      if (!waves[k]) continue;
      const { first, bpm, points } = waves[k];
      const other = waves[k === 'A' ? 'B' : 'A'];
      // Draw each wave partway toward the other at their shared times.
      const plot = points.map((y, i) => {
        const otherY = other?.points[first + i - other.first];
        return otherY === undefined ? y : y + (otherY - y) * gapReduction / 2;
      });
      ctx.strokeStyle = COL[k]; ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.globalAlpha = 0.95;
      ctx.beginPath();
      plot.forEach((y, i) => { const x = X(x0 + (first + i) * sampleMs); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.stroke(); ctx.globalAlpha = 1;
      labels.push([k, bpm, Math.max(10, Math.min(H - 10, plot[plot.length - 1]))]);
    }
    if (labels.length === 2 && Math.abs(labels[0][2] - labels[1][2]) < 18) { // keep the two labels apart, same order
      const mid = (labels[0][2] + labels[1][2]) / 2, up = labels[0][2] <= labels[1][2] ? 0 : 1;
      labels[up][2] = Math.max(8, mid - 9); labels[1 - up][2] = labels[up][2] + 18;
    }
    for (const [k, bpm, y] of labels) { ctx.fillStyle = COL[k]; ctx.fillText(`${k} · ${bpm}`, W - padR + 8, y); }
    const L = meter.last;
    const word = L.C === null || L.C === undefined
      ? (L.wobbleA !== null && L.wobbleA !== undefined && (L.wobbleA < meter.opts.minWobble || L.wobbleB < meter.opts.minWobble) ? 'waves too flat: breathe slower and deeper' : 'tuning in…')
      : L.C >= 0.6 ? 'moving together' : L.C >= 0.3 ? 'coming together' : 'not together yet';
    $('wavesVal').textContent = word;
    $('wavesVal').classList.toggle('together', L.C >= 0.6);
  }
  const syncWaveGapReduction = 0.2, waveTransitionMs = 750;
  let waveGapReduction = 0, lastWaveFrame = performance.now();
  function animateWaves(time) {
    const on = live('A') && live('B');
    document.body.classList.toggle('waving', on);
    const target = meter.flooded || finale ? syncWaveGapReduction : 0;
    const step = syncWaveGapReduction * Math.max(0, time - lastWaveFrame) / waveTransitionMs;
    lastWaveFrame = time;
    if (!on || calm) waveGapReduction = target;
    else waveGapReduction += Math.max(-step, Math.min(step, target - waveGapReduction));
    if (on) {
      const now = net.serverNow();
      drawBeatLine($('beatline'), now, [{ beats: meter.beats.A, color: COL.A }, { beats: meter.beats.B, color: COL.B }], 5000, { split: true }); // A left, B right
      drawWaves(now, waveGapReduction);
    }
    requestAnimationFrame(animateWaves);
  }
  requestAnimationFrame(animateWaves);

  (function animateRhythm() {
    const on = showRhythm && live('A') && live('B');
    document.body.classList.toggle('rhythm', on);
    if (on) {
      const estimated = P.A.health || P.B.health;
      $('rhythm').classList.toggle('estimated', !!estimated);
      drawRate();
      if (!estimated) { drawLanes(net.serverNow()); drawDial(net.serverNow()); }
    }
    requestAnimationFrame(animateRhythm);
  })();

  // ---- heartbeat and session cues
  let ac = null, soundOn = false;
  function ensureAudio() {
    if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
    if (!phoneOutput && !mix) mix = new SessionSound(ac, track);
  }
  function playCue(cue) {
    if (phoneOutput) net.send({ type: 'sessionCue', cue });
    else mix?.play(cue);
  }

  function toggleGuide() {
    guideTurnedOff = guide.on;
    setGuide(!guide.on, guide.rate);
    render();
  }
  // ---- music: a generated soundscape that breathes with the guide (music.js)
  const track = /^[\w.-]+\.(mp3|ogg|wav|m4a)$/i.test(params.get('track') || '') ? params.get('track') : null;
  function updateMusic() {
    if (!phoneOutput && musicOn) {
      ensureAudio();
      ambient = mix.ambient;
      ambient.start();
    } else if (ambient) ambient.stop();
    sendCoach();
  }
  $('outputLabel').hidden = sim;
  $('audioOutput').onchange = () => {
    phoneOutput = $('audioOutput').value === 'phones';
    if (mix) mix.close();
    mix = ambient = null;
    if (!phoneOutput) ensureAudio();
    updateMusic();
  };
  function toggleMusic() {
    musicOn = !musicOn;
    updateMusic();
    render();
  }
  $('musicToggle').addEventListener('click', toggleMusic);
  function toggleSound() {
    soundOn = !soundOn;
    if (soundOn) ensureAudio();
    render();
  }
  $('guideToggle').addEventListener('click', toggleGuide);
  $('levelToggle').addEventListener('click', () => { setLevel(LEVEL_NAMES[(LEVEL_NAMES.indexOf(level) + 1) % LEVEL_NAMES.length]); render(); });
  $('soundToggle').addEventListener('click', toggleSound);
  $('appearanceOpen').onclick = $('appearanceOpen2').onclick = () => $('appearance').showModal();
  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.().catch(() => {});
  }
  $('fsToggle').onclick = toggleFullscreen;

  // ---- Runs panel
  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function openRuns() { if (!$('runs').open) $('runs').showModal(); renderRuns(); }
  const pctTxt = (x) => (x === null || x === undefined ? '–' : Math.round(x * 100) + '%');
  const num = (x, d = 2) => (x === null || x === undefined ? '–' : Number(x).toFixed(d));
  function runCard(run, i) {
    const s = run.summary, fb = run.feedback;
    const when = new Date(run.meta.startedAt);
    const mins = Math.floor(s.seconds / 60) + ':' + String(s.seconds % 60).padStart(2, '0');
    const shares = Object.entries(s.share).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `<span class="share share-${k}" style="flex:${v}" title="${RunLog.LABEL[k]} ${pctTxt(v)}"></span>`).join('');
    const legend = Object.entries(s.share).filter(([, v]) => v >= 0.05).sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `<span><i class="share-${k}"></i>${RunLog.LABEL[k]} ${pctTxt(v)}</span>`).join('');
    const wi = (run.whatIf || []).map((w) => `<tr${w.inSyncSeconds > 0 ? ' class="reach"' : ''}><td>${esc(w.name)}</td><td>${pctTxt(w.maxBond)}</td><td>${w.inSyncSeconds} s</td></tr>`).join('');
    const felt = ['yes', 'a bit', 'no'].map((v) => `<button type="button" data-run="${i}" data-felt="${v}" aria-pressed="${fb.feltInSync === v}">${v}</button>`).join('');
    return `<article class="run">
      <header><b>${when.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</b>
        <span>${mins} · peak ${pctTxt(s.maxBond)} · ${s.inSyncSeconds ? s.inSyncSeconds + ' s in sync' : 'never in sync'}${run.meta.sim ? ' · demo' : ''}</span>
        <span class="verdict v-${s.main}">${esc(s.verdict)}</span></header>
      <p class="advice">${esc(s.advice)}</p>
      <div class="shares">${shares}</div><div class="legend">${legend}</div>
      <dl class="stats">
        <div><dt>Breath match C</dt><dd>${num(s.C.median)} <small>median · best ${num(s.C.p90)} · needs ${num(s.C.needed)}</small></dd></div>
        <div><dt>Breaths followed</dt><dd>A ${pctTxt(s.breathHits.A)} · B ${pctTxt(s.breathHits.B)} <small>both ${pctTxt(s.breathHits.both)} of ${s.breathHits.breaths}</small></dd></div>
        <div><dt>Heart-rate wobble</dt><dd>A ${num(s.wobble.A, 1)} · B ${num(s.wobble.B, 1)} <small>bpm · needs ${num(s.wobble.needed, 1)}</small></dd></div>
        <div><dt>Resting rates</dt><dd>${num(s.rateGapMedian, 0)} bpm apart <small>in step ${num(s.PLVmedian)}</small></dd></div>
        <div><dt>Signal</dt><dd>quality A ${num(s.beatQuality.A)} · B ${num(s.beatQuality.B)} <small>${s.dropouts} dropouts</small></dd></div>
        <div><dt>Heart lag after breath</dt><dd>${s.breathLagMedianMs ?? '–'} ms <small>guide ${s.guideRates.join(', ') || 'off'}/min</small></dd></div>
      </dl>
      <details><summary>Would other settings have reached sync?</summary><table class="whatif"><tr><th>Setting</th><th>Peak</th><th>In sync</th></tr>${wi}</table></details>
      <div class="feedback"><span>Did it feel in sync?</span>${felt}
        <textarea data-run="${i}" rows="2" placeholder="Notes: who, posture, what you tried, what it felt like">${esc(fb.notes || '')}</textarea></div>
      <button type="button" class="link" data-dl="${i}">Download this run (JSON)</button>
    </article>`;
  }
  function renderRuns() {
    const list = $('runList');
    if (!list) return;
    $('runNow').textContent = rec ? `Recording a run now (${rec.run.samples.length} s).` : 'A run starts by itself once both hearts are beating.';
    $('runEnd').disabled = !rec;
    if (!$('runs').open) return;
    list.innerHTML = sessionRuns.length ? sessionRuns.map(runCard).reverse().join('') : '<p class="empty">No finished runs yet.</p>';
  }
  setInterval(() => { if ($('runs').open) { $('runNow').textContent = rec ? `Recording a run now (${rec.run.samples.length} s).` : 'A run starts by itself once both hearts are beating.'; $('runEnd').disabled = !rec; } }, 1000);
  $('runsOpen').onclick = openRuns;
  $('runsOpen2').onclick = openRuns;
  $('runEnd').onclick = () => { endRun('ended by hand'); };
  $('runJson').onclick = () => download(`heart-sync-runs-${new Date().toISOString().slice(0, 16).replace(/:/g, '')}.json`, JSON.stringify(sessionRuns, null, 1), 'application/json');
  $('runCsv').onclick = () => download(`heart-sync-runs-${new Date().toISOString().slice(0, 16).replace(/:/g, '')}.csv`, RunLog.toCSV(sessionRuns), 'text/csv');
  $('runClear').onclick = () => { if (confirm('Delete all saved runs on this screen? Download them first if you need them.')) { sessionRuns = []; saveRuns([]); renderRuns(); } };
  $('runList').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.felt) { const r = sessionRuns[b.dataset.run]; r.feedback.feltInSync = r.feedback.feltInSync === b.dataset.felt ? null : b.dataset.felt; saveRuns(sessionRuns); renderRuns(); }
    if (b.dataset.dl) { const r = sessionRuns[b.dataset.dl]; download(`heart-sync-run-${r.id}.json`, JSON.stringify(r, null, 1), 'application/json'); }
  });
  $('runList').addEventListener('input', (e) => {
    if (e.target.tagName !== 'TEXTAREA') return;
    sessionRuns[e.target.dataset.run].feedback.notes = e.target.value; saveRuns(sessionRuns);
  });
  $('welcomeSkip').onclick = () => { skippedWelcome = true; render(); };
  $('immersiveExit').onclick = () => {
    leftImmersive = true;
    if (document.fullscreenElement) document.exitFullscreen();
    render();
  };
  document.addEventListener('fullscreenchange', render);
  $('rhythmToggle').onclick = () => { showRhythm = !showRhythm; render(); };
  const demoUrl = new URL(location.href);
  if (sim) {
    demoUrl.searchParams.delete('sim');
    $('demo').textContent = 'Exit demo';
    $('sessionMode').textContent = 'Demo session';
  } else demoUrl.searchParams.set('sim', '1');
  $('demo').href = demoUrl.href;

  // ---- keyboard
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]') || e.ctrlKey || e.altKey || e.metaKey) return;
    const k = e.key.toLowerCase();
    if (k === 'g') toggleGuide();
    else if (k === '[') setGuide(true, guide.rate - 1);
    else if (k === ']') setGuide(true, guide.rate + 1);
    else if (k === 'm') toggleSound();
    else if (k === 'l') setLevel(LEVEL_NAMES[(LEVEL_NAMES.indexOf(level) + 1) % LEVEL_NAMES.length]);
    else if (k === 'b') toggleMusic();
    else if (k === 'r') resetRound();
    else if (k === 'e') openRuns();
    else if (k === 'n') { round++; net.send({ type: 'mark', label: `round ${round}` }); resetRound(); flash(`round ${round}`); }
    else if (k === 'd') { showDebug = !showDebug; $('debug').classList.toggle('hidden', !showDebug); $('parts').classList.toggle('hidden', !showDebug); $('hint').style.display = showDebug ? '' : 'none'; }
    else if (k === 't') showRhythm = !showRhythm;
    else if (k === 'f') toggleFullscreen();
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
  // people following it), so the "breath" part of the bond rises, and their
  // resting rates drift closer (people calm down), so the "closer" part rises.
  if (sim) {
    if (params.has('guide')) setGuide(true, guide.rate);
    P.A.present = P.B.present = true; P.A.finger = P.B.finger = true;
    const S = {
      A: { base: 64, base0: 64, amp: 5, breathS: 4.3, psi: 0, beatPh: 0 },
      B: { base: 78, base0: 78, amp: 5, breathS: 5.1, psi: 2, beatPh: 0.4 },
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
        // following the guide also calms people: the resting rates drift
        // towards each other (time constant ~25 s), stopping ~2 bpm apart
        if (guide.on) {
          const mid = (S.A.base0 + S.B.base0) / 2, target = mid + (s.base0 > mid ? 1 : -1);
          s.base += (target - s.base) * (dt / 25000);
        }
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
