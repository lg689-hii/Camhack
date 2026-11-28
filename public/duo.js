// duo.js — an online session: two phones, no big screen. Loaded by phone.html
// when the page has ?room=CODE (after phone.js, which reads the pulse).
//
// Who does what:
//   * both phones send their beats to each other through the server (same
//     server clock, so the beat times compare directly);
//   * A's phone (the one that made the code) runs the session, the way the big
//     screen does: the bond meter, the breathing guide, the per-breath
//     feedback, the coaching and the ending. ~4 times a second it sends the
//     result to B as {type:'sync'};
//   * both phones draw the same session: two hearts (you on the left), the
//     breathing circle, the bond, both heart rates and the heart-rate waves.
//
// The hearts beat through HeartClock (hearts-fx.js): at first each one shows
// its own pulse, and as the bond grows they are drawn into one shared rhythm,
// so two hearts at 64 and 78 bpm still look (and sound) in sync at the end.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const HS = window.HS, net = HS.net;
  const me = HS.player, them = me === 'A' ? 'B' : 'A';
  const host = me === 'A';
  const params = new URLSearchParams(location.search);
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------------------------------------------------------------- state
  const beats = { A: [], B: [] };  // beat times (server clock), last 90 s
  const P = {
    A: { present: false, finger: false, live: false, bpm: null, lastBeat: -1e9 },
    B: { present: false, finger: false, live: false, bpm: null, lastBeat: -1e9 },
  };
  P[me].present = true;
  // the session, as A's phone works it out (B receives it)
  let S = { bond: 0, flooded: false, stage: 0, guide: { on: false, rate: 6, t0: 0 }, text: { A: {}, B: {} },
    breaths: { A: [], B: [] }, finale: null, ms: null, startedAt: null, C: null, gap: null, wob: null };
  let lastSyncAt = 0;
  let myAdvice = { msg: '', tip: '', live: false, finger: false, bpm: null };
  let failed = null;

  const live = (k) => performance.now() - P[k].lastBeat < 3000;
  const toLocal = (t) => performance.now() - (net.serverNow() - t);

  // ---------------------------------------------------------------- pictures
  const clock = new HeartClock();
  const fx = new HeartFX($('duoFx'));
  const finFx = new HeartFX($('duoFinaleFx'));
  let colours = HeartPalette(document.body.dataset.colour);
  const applyColours = () => { colours = HeartPalette(document.body.dataset.colour); fx.setColors(colours); finFx.setColors({ A: colours.A, B: colours.A }); };
  applyColours();
  new MutationObserver(applyColours).observe(document.body, { attributes: true, attributeFilter: ['data-colour'] });
  // on screen: you on the left ('A' to the effects), your partner on the right
  const side = (k) => (k === me ? 'A' : 'B');
  clock.onBeat = (k) => {
    if (finaleOn) { if (k === me) { finFx.beat('A'); bump($('duoFinaleHeart')); } return; }
    fx.beat(side(k));
    // you hear and feel your partner's heart (on the shared rhythm once in sync)
    if (k === them && HS.fingerOn()) { HS.thump(); HS.haptic(); }
  };
  function bump(el) { el.classList.remove('beat'); void el.offsetWidth; el.classList.add('beat'); }

  // ---------------------------------------------------------------- input
  function onBeat(k, t, bpm, filled) {
    const b = beats[k];
    if (b.length && t <= b[b.length - 1]) return;
    b.push(t);
    while (b.length && b[0] < t - 90000) b.shift();
    P[k].lastBeat = performance.now();
    if (bpm) P[k].bpm = bpm;
    clock.beat(k, toLocal(t));
    if (host && !S.finale) meter.beat(k, t);
  }
  window.addEventListener('hs:beat', (e) => onBeat(me, e.detail.t, e.detail.bpm, e.detail.filled));
  window.addEventListener('hs:status', (e) => { P[me].finger = e.detail.finger; });
  window.addEventListener('hs:advice', (e) => { myAdvice = e.detail; });
  window.addEventListener('hs:net', () => render());
  window.addEventListener('hs:msg', (e) => {
    const m = e.detail;
    if (m.type === 'presence') {
      P.A.present = !!m.A; P.B.present = !!m.B;
      if (!P[them].present) P[them].lastBeat = -1e9;
      if (host) sendSync(true);
    } else if (m.type === 'beat' && m.player === them) onBeat(them, m.t, m.bpm, m.filled);
    else if (m.type === 'status' && m.player === them) { P[them].finger = !!m.finger; if (m.bpm) P[them].bpm = m.bpm; }
    else if (m.type === 'sync' && !host) {
      const wasFinale = !!S.finale;
      S = m; lastSyncAt = performance.now(); HS.guide = S.guide;
      if (S.ms && S.ms.seq !== shownMs) { shownMs = S.ms.seq; milestone(S.ms.text); }
      if (!S.finale && wasFinale) hideFinale();
    } else if (m.type === 'ctl' && host && m.cmd === 'again') resetRound();
    else if (m.type === 'noroom') fail(`Nobody is waiting with the code ${HS.room}. Check the code, or ask your partner to create one.`);
    else if (m.type === 'full') fail(`The code ${HS.room} already has two people in it.`);
    else if (m.type === 'taken' && host) { // someone else picked the same code: pick another
      const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
      HS.setRoom(Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join(''));
      HS.rehello();
    }
    render();
  });
  function fail(text) {
    failed = text;
    $('rcError').hidden = false;
    $('rcError').querySelector('p').textContent = text;
  }
  $('rcRetry').onclick = () => { location.href = 'phone?err=' + encodeURIComponent(failed || ''); };

  // ---------------------------------------------------------------- the session (A's phone)
  const meter = host ? new Bond.BondMeter({}) : null;
  let bothLiveSince = null, attemptStart = null, evalCycle = null, lastTogether = 0;
  let lastResult = { A: null, B: null };
  const reached = new Set();
  let msSeq = 0, shownMs = 0;
  const settle = { w: 0, since: null, target: 0, locked: false };
  function resetSettle() { settle.w = 0; settle.since = null; settle.locked = false; settle.target = 15 + Math.random() * 30; }
  resetSettle();

  function setGuide(on) {
    S.guide = { on, rate: S.guide.rate || 6, t0: net.serverNow() };
    HS.guide = S.guide;
    evalCycle = null;
  }

  function resetRound() {
    meter.reset(); reached.clear(); resetSettle();
    S.finale = null; S.flooded = false; S.ms = null; attemptStart = null; lastTogether = 0;
    S.breaths = { A: [], B: [] }; lastResult = { A: null, B: null };
    S.startedAt = null;
    hideFinale();
    for (const k of ['A', 'B']) for (const t of beats[k].slice(-12)) meter.beat(k, t); // keep the pulses warm
    sendSync(true);
  }

  // after each breath of the guide (plus a few seconds, since the heart lags the
  // breath): did each heart rate follow it? (same as the big screen)
  function judgeBreaths() {
    if (!S.guide.on) { evalCycle = null; return; }
    const period = 60000 / S.guide.rate, now = net.serverNow();
    const current = Math.floor((now - S.guide.t0) / period);
    if (evalCycle === null) evalCycle = current;
    const start = S.guide.t0 + evalCycle * period;
    if (now < start + period + 3000) return;
    const res = {};
    for (const k of ['A', 'B']) {
      const r = live(k) ? Bond.breathFollow(meter.beats[k], start, period) : null;
      res[k] = r;
      if (r) { S.breaths[k] = S.breaths[k].concat(r.good).slice(-6); }
      lastResult[k] = r ? r.good : null;
    }
    if (res.A && res.B && res.A.good && res.B.good) lastTogether++; else lastTogether = 0;
    evalCycle++;
  }

  const settleOn = params.get('pl') === '1'; // off by default (see display.js)
  function updateSettle(both) {
    if (!settleOn) { meter.opts.settle = 0; return; }
    if (!both) { if (settle.since !== null || settle.w) resetSettle(); meter.opts.settle = 0; return; }
    settle.since ??= performance.now();
    if (!settle.locked && (meter.last.ph0 ?? 0) >= 0.7) settle.locked = true;
    const x = Math.min(1, (performance.now() - settle.since) / 1000 / settle.target);
    settle.w = settle.locked ? 1 : x * x * (3 - 2 * x);
    meter.opts.settle = settle.w;
  }

  // what to tell each person right now ({main, sub} for A and for B)
  function coach() {
    const lv = { A: live('A'), B: live('B') };
    const L = meter.last;
    const out = { A: {}, B: {} };
    const both = (main, sub = '') => { out.A = { main, sub }; out.B = { main, sub }; };
    let stage;
    if (S.finale) {
      stage = 3; both('In sync. Your hearts beat as one ❤', 'Keep breathing together.');
    } else if (!P.A.present || !P.B.present) {
      stage = 0;
      out.A = { main: 'Waiting for your partner to join', sub: `They tap Connect online and enter ${HS.room}.` };
      out.B = { main: 'Waiting for your partner', sub: '' };
    } else if (!lv.A || !lv.B) {
      stage = 1;
      for (const k of ['A', 'B']) out[k] = lv[k]
        ? { main: 'Got your pulse ✓', sub: "Waiting for your partner's pulse…" }
        : { main: 'Rest a fingertip on the back camera', sub: 'Hold still: your heart will start to beat with your pulse.' };
    } else if (!S.guide.on) {
      stage = 2; both('Get ready to breathe together…', 'The breathing circle starts in a moment.');
    } else if (meter.flooded) {
      stage = 3; both('In sync. Your hearts are beating as one.', 'Keep breathing together to stay here.');
    } else if (L.breath === null && (L.spanMs || 0) < meter.opts.minOverlapMs) {
      stage = 2;
      const left = Math.max(1, Math.ceil((meter.opts.minOverlapMs - (L.spanMs || 0)) / 1000));
      both('Breathe in as the circle grows, out as it shrinks', `Tuning in to your breathing… ${left} s`);
    } else {
      stage = 2;
      const flat = (k) => { const w = k === 'A' ? L.wobbleA : L.wobbleB; return w !== null && w !== undefined && w < meter.opts.minWobble; };
      for (const k of ['A', 'B']) {
        const o = k === 'A' ? 'B' : 'A';
        if (flat(k)) out[k] = { main: 'Breathe a little slower and deeper', sub: "We can't feel your breath in your heartbeat yet." };
        else if (flat(o)) out[k] = { main: 'Lovely. Your partner needs slower, deeper breaths', sub: 'Keep the circle\'s pace, you\'re helping them.' };
        else if (lastTogether >= 2) out[k] = { main: 'Together! Keep going, the bond is growing', sub: '' };
        else if (lastResult[k] && lastResult[o]) out[k] = { main: 'Both hearts followed that breath ✓', sub: '' };
        else if (lastResult[k]) out[k] = { main: '✓ Your heart followed that breath', sub: 'Your partner is finding the rhythm.' };
        else if (lastResult[o]) out[k] = { main: "Your partner's heart followed that breath", sub: 'Breathe with the circle, slow and deep.' };
        else out[k] = { main: 'Follow the circle together', sub: 'In as it grows, out as it shrinks. Each green dot is a breath your heart followed.' };
      }
    }
    return { stage, out };
  }

  let lastSent = '', lastSentAt = 0;
  function sendSync(force) {
    if (!host) return;
    const L = meter.last;
    const msg = { type: 'sync', bond: Math.round(Math.max(0, Math.min(1, meter.bond)) * 1000) / 1000, flooded: meter.flooded || !!S.finale,
      stage: S.stage, guide: S.guide, text: S.text, breaths: S.breaths, finale: S.finale, ms: S.ms, startedAt: S.startedAt,
      C: L.C ?? null, gap: L.fA && L.fB ? Math.abs(L.fA - L.fB) : null, wob: L.wobbleA != null ? [L.wobbleA, L.wobbleB] : null };
    Object.assign(S, msg);
    const s = JSON.stringify(msg);
    if (!force && s === lastSent && performance.now() - lastSentAt < 1000) return;
    lastSent = s; lastSentAt = performance.now();
    net.send(msg);
  }

  if (host) setInterval(() => {
    const lA = live('A'), lB = live('B'), both = lA && lB;
    if (!S.finale) meter.tick(lA, lB);
    bothLiveSince = both ? (bothLiveSince ?? performance.now()) : null;
    if (both && attemptStart === null && !S.finale) { attemptStart = performance.now(); S.startedAt = net.serverNow(); }
    if (!S.guide.on && both && performance.now() - bothLiveSince > 3000) setGuide(true);
    judgeBreaths();
    updateSettle(both);
    for (const [v, text] of [[0.25, 'Getting closer…'], [0.5, 'Halfway there!'], [0.75, 'Almost there!']]) {
      if (meter.bond >= v && !reached.has(v)) { reached.add(v); S.ms = { seq: ++msSeq, text }; shownMs = msSeq; milestone(text); }
    }
    if (meter.flooded && !S.finale) {
      const L = meter.last;
      S.finale = { ms: performance.now() - (attemptStart ?? performance.now()), gap0: meter.gap0 ?? null, gapEnd: L.gap ?? (L.fA && L.fB ? Math.abs(L.fA - L.fB) : null) };
    }
    const c = coach();
    S.stage = c.stage; S.text = c.out;
    sendSync(false);
  }, 250);
  $('duoAgain').onclick = () => { if (host) resetRound(); else net.send({ type: 'ctl', cmd: 'again' }); $('duoAgain').disabled = true; setTimeout(() => { $('duoAgain').disabled = false; }, 1500); };

  // ---------------------------------------------------------------- screens
  let duoOn = false;
  let msTimer = null;
  function milestone(text) {
    const el = $('duoMilestone');
    el.textContent = text; el.classList.remove('on'); void el.offsetWidth; el.classList.add('on');
    clearTimeout(msTimer); msTimer = setTimeout(() => el.classList.remove('on'), 2600);
    if (navigator.vibrate && !calm) navigator.vibrate([12, 60, 12]);
  }
  const fmtTime = (ms) => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s} seconds` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`; };
  const clockTxt = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  function renderRoomCard() {
    const code = HS.room;
    if ($('rcCode').dataset.code !== code) {
      $('rcCode').dataset.code = code;
      $('rcCode').innerHTML = code.split('').map((c, i) => `<span style="--i:${i}">${c}</span>`).join('');
    }
    const partner = P[them].present;
    $('rcState').textContent = failed ? 'Not connected' : !net.connected ? 'Connecting…' : partner ? 'Partner connected ✓' : host ? 'Waiting for your partner…' : 'Connected';
    $('rcState').classList.toggle('ok', partner && !failed);
    $('roomcard').classList.toggle('paired', partner);
    $('rcHint').textContent = failed ? '' : partner
      ? (HS.started ? 'You\'re both here. Hold your fingertip on the camera: the session starts once your pulse is found.' : 'You\'re both here. Tap Start camera and cover it with a fingertip.')
      : host ? 'Send this code to your partner. They open Heart Sync, tap Connect online and type it in.' : 'Waiting for the person who made this code…';
    $('roomcard').querySelector('.rc-actions').hidden = !host || partner || !!failed;
  }
  $('rcShare').onclick = async () => {
    const url = `${location.origin}/phone?room=${HS.room}&p=B&join=1`;
    const text = `Breathe with me on Heart Sync. Tap the link, or open the app, tap Connect online and enter ${HS.room}.`;
    try { if (navigator.share) { await navigator.share({ title: 'Heart Sync', text, url }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
    copy(url, $('rcShare'), 'Link copied ✓');
  };
  $('rcCopy').onclick = () => copy(HS.room, $('rcCopy'), 'Copied ✓');
  async function copy(text, btn, done) {
    try { await navigator.clipboard.writeText(text); } catch (e) {
      const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select(); try { document.execCommand('copy'); } catch (e2) {} ta.remove();
    }
    const old = btn.textContent; btn.textContent = done; setTimeout(() => { btn.textContent = old; }, 1600);
  }

  function partnerState() {
    const p = P[them];
    if (!p.present) return 'not here yet';
    if (!host && performance.now() - lastSyncAt > 5000) return 'connecting…';
    if (!p.finger) return 'finger off';
    if (!live(them)) return 'finding pulse…';
    return 'pulse ✓';
  }

  function render() {
    renderRoomCard();
    // the session takes over the screen once your pulse is found and your partner is here
    const ready = P[them].present && (live(me) || myAdvice.live);
    if (ready && !duoOn && !failed) {
      duoOn = true;
      $('duo').hidden = false;
      document.body.classList.add('duo-on');
      requestAnimationFrame(() => document.body.classList.add('duo-in'));
      const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = '#141f1a';
    }
    if (!duoOn) return;
    const synced = S.flooded || !!S.finale;
    document.body.classList.toggle('duo-synced', synced);
    $('duoRoom').textContent = `Online · ${HS.room}`;
    const pct = Math.round(Math.max(0, Math.min(1, S.bond || 0)) * 100);
    $('duoPct').textContent = synced ? '❤' : pct + '%';
    $('duoArc').style.strokeDashoffset = (276.46 * (1 - (synced ? 1 : pct / 100))).toFixed(1);
    const myBpm = myAdvice.bpm || P[me].bpm;
    $('duoBpmMe').textContent = live(me) && myBpm ? Math.round(myBpm) : '--';
    $('duoBpmThem').textContent = live(them) && P[them].bpm ? Math.round(P[them].bpm) : '--';
    $('duoStateMe').textContent = !myAdvice.finger ? 'finger off' : live(me) ? 'pulse ✓' : 'finding pulse…';
    $('duoStateThem').textContent = partnerState();
    for (const [k, el] of [[me, 'duoDotsMe'], [them, 'duoDotsThem']]) {
      const b = (S.breaths && S.breaths[k]) || [];
      $(el).innerHTML = b.map((g) => `<i class="${g ? 'good' : 'miss'}"></i>`).join('');
    }
    $('duoMe').classList.toggle('waiting', !live(me));
    $('duoThem').classList.toggle('waiting', !live(them));
    let t = (S.text && S.text[me]) || {};
    if (!host && P[them].present && performance.now() - lastSyncAt > 5000) t = { main: "Connecting to your partner's phone…", sub: 'It runs the session. Keep your finger on.' };
    if (!P[them].present) t = { main: 'Your partner left', sub: `They can come back with the code ${HS.room}.` };
    $('duoCoach').textContent = t.main || '';
    $('duoSub').textContent = t.sub || '';
    // stats
    const gap = myBpm && P[them].bpm && live(me) && live(them) ? Math.abs(myBpm - P[them].bpm) : null;
    $('duoGap').textContent = gap === null ? '–' : gap < 1 ? 'same' : `${Math.round(gap)} bpm`;
    const C = S.C;
    $('duoTogether').textContent = C === null || C === undefined ? (S.wob && Math.min(...S.wob) < 0.7 ? 'breathe deeper' : 'tuning in…') : `${Math.round(Math.max(0, C) * 100)}%`;
    $('duoRate').textContent = S.guide && S.guide.on ? `${S.guide.rate}/min` : 'soon';
    $('duoTime').textContent = S.startedAt ? clockTxt((S.finale ? S.finale.ms : net.serverNow() - S.startedAt)) : '0:00';
    const word = C === null || C === undefined ? '' : C >= 0.6 ? 'moving together' : C >= 0.3 ? 'coming together' : 'not together yet';
    $('duoWavesVal').textContent = word;
    $('duoWavesVal').classList.toggle('together', C >= 0.6);
    // your finger slipped: say so without leaving the session
    const fingerBad = !myAdvice.finger || !live(me);
    $('duoFinger').classList.toggle('on', fingerBad && !S.finale);
    $('duoFingerText').textContent = !myAdvice.finger ? (myAdvice.msg || 'Put your fingertip back on the camera') : (myAdvice.tip || myAdvice.msg || 'Hold still…');
    // reaching sync: chime, then the ending after the hearts have merged
    if (synced && !wasSynced) { HS.chime(); if (navigator.vibrate && !calm) navigator.vibrate([30, 80, 30, 80, 60]); }
    wasSynced = synced;
    if (S.finale && !finaleOn && !finaleTimer) finaleTimer = setTimeout(showFinale, calm ? 600 : 3600);
  }
  let wasSynced = false;
  setInterval(render, 250);

  // ---------------------------------------------------------------- the ending
  let finaleOn = false, finaleTimer = 0;
  function showFinale() {
    finaleTimer = 0;
    if (!S.finale) return;
    finaleOn = true;
    const f = S.finale;
    $('duoFinaleTitle').textContent = 'In sync';
    $('duoFinaleTime').textContent = 'You found each other in ' + fmtTime(f.ms);
    const g0 = f.gap0, g1 = f.gapEnd;
    $('duoFinaleJourney').textContent = g0 != null && g1 != null && g0 - g1 >= 2
      ? `Your heart rates went from ${Math.round(g0)} bpm apart to ${Math.max(0, Math.round(g1))}.`
      : g1 != null ? `${Math.max(0, Math.round(g1))} bpm apart, and still rising and falling as one.` : '';
    const el = $('duoFinale');
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('on'));
  }
  function hideFinale() {
    clearTimeout(finaleTimer); finaleTimer = 0;
    finaleOn = false;
    const el = $('duoFinale'); el.classList.remove('on'); el.hidden = true;
    burstDone = false;
  }

  // ---------------------------------------------------------------- animation
  let mergeT = 0, burstDone = false, lastFrame = performance.now();
  const ring = $('duoRing');
  function frame() {
    requestAnimationFrame(frame);
    const now = performance.now();
    const dt = Math.min(64, now - lastFrame); lastFrame = now;
    const synced = !!(S.flooded || S.finale);
    const bond = Math.max(0, Math.min(1, S.bond || 0));
    clock.step(now, HeartClock.weight(bond, synced));
    if (!duoOn) return;
    if (finaleOn) { drawFinale(now); return; }
    const g = S.guide && S.guide.on ? S.guide : null;
    const ph = g ? breathPhase(g, net.serverNow()) : null;
    const size = ph ? ph.size : 0.5;
    // the hearts glide together over ~2.4 s once in sync
    const target = synced ? 1 : 0;
    mergeT += (target - mergeT) * Math.min(1, dt / (synced ? 700 : 400));
    const st = $('duoStage').getBoundingClientRect();
    const W = st.width, H = st.height;
    const r = Math.min(W * 0.2, H * 0.3);
    const ease = (x) => x * x * (3 - 2 * x);
    const pull = 0.35 * bond + (1 - 0.35 * bond) * ease(mergeT);
    const x0 = W * 0.25, cx = W / 2, cy = H * 0.5;
    const pos = { [me]: x0 + (cx - x0) * pull, [them]: W - x0 - (cx - x0) * pull };
    for (const [k, el] of [[me, $('duoMe')], [them, $('duoThem')]]) {
      const env = calm ? 0 : clock.env(k);
      const sc = (0.94 + 0.08 * size) * (1 + 0.1 * env) * (1 + 0.22 * ease(mergeT));
      el.style.transform = `translate(${(pos[k] - r).toFixed(1)}px, ${(cy - r).toFixed(1)}px) scale(${sc.toFixed(4)})`;
      el.style.width = el.style.height = (2 * r).toFixed(1) + 'px';
    }
    if (mergeT > 0.86 && !burstDone && synced) { burstDone = true; const cr = $('duoFx').getBoundingClientRect(); fx.burst(cx + st.left - cr.left, cy + st.top - cr.top); }
    if (!synced && mergeT < 0.2) burstDone = false;
    // breathing circle: three rings that open on the in-breath
    ring.classList.toggle('on', !!g && !synced);
    if (g) {
      const s = 0.56 + 0.44 * size;
      ring.style.transform = `translate(-50%,-50%) scale(${s.toFixed(4)})`;
      ring.style.setProperty('--b', size.toFixed(3));
      $('duoBreath').textContent = synced ? '' : ph.inhale ? 'breathe in' : 'breathe out';
    } else $('duoBreath').textContent = '';
    // the effects canvas is a little bigger than the stage, so glows and the shockwave aren't cut off
    const cr = $('duoFx').getBoundingClientRect(), ox = st.left - cr.left, oy = st.top - cr.top;
    fx.frame(now, {
      A: { x: pos[me] + ox, y: cy + oy, r, env: clock.env(me), live: clock.h[me].amp },
      B: { x: pos[them] + ox, y: cy + oy, r, env: clock.env(them), live: clock.h[them].amp },
      bond, breath: size, guideOn: !!g, together: clock.together(), merged: mergeT > 0.9, mergeX: cx + ox, mergeY: cy + oy,
    });
    drawWaves(net.serverNow(), g);
  }
  requestAnimationFrame(frame);

  function drawFinale(now) {
    const c = $('duoFinaleFx').getBoundingClientRect();
    const h = $('duoFinaleHeart').getBoundingClientRect();
    const x = h.left - c.left + h.width / 2, y = h.top - c.top + h.height / 2;
    const env = calm ? 0 : clock.env(me);
    finFx.frame(now, { A: { x, y, r: h.width / 2, env, live: 1 }, B: { x, y, r: h.width / 2, env, live: 1 }, bond: 1, breath: 0.5, guideOn: false, together: 1, merged: true, mergeX: x, mergeY: y });
  }

  // ---- heart-rate waves: both heart rates over the last 30 s, each around its
  // own pace, so "same rhythm at different bpm" is visible. Shaded = in-breaths.
  function drawWaves(now, g) {
    const c = $('duoWaves'), rr = c.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    const w = Math.round(rr.width * dpr), h = Math.round(rr.height * dpr);
    if (!w || !h) return;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = rr.width, H = rr.height;
    ctx.clearRect(0, 0, W, H);
    const span = 30000, x0 = now - span;
    const X = (t) => W * (t - x0) / span;
    if (g) {
      ctx.fillStyle = 'rgba(239,236,225,0.07)';
      let from = null;
      for (let t = x0; t <= now + 250; t += 250) {
        const inh = t <= now && breathPhase(g, t).inhale;
        if (inh && from === null) from = t;
        if (!inh && from !== null) { ctx.fillRect(X(from), 0, X(Math.min(t, now)) - X(from), H); from = null; }
      }
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.1)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke();
    for (const k of [them, me]) {
      const s = Bond.hrSeries(beats[k]).filter((p) => p.t > x0 - 2000);
      if (s.length < 4) continue;
      const ts = [], ys = [];
      for (let t = Math.max(x0, s[0].t), j = 0; t <= s[s.length - 1].t; t += 250) {
        while (j < s.length - 2 && s[j + 1].t <= t) j++;
        const a = s[j], b = s[j + 1];
        ts.push(t); ys.push(a.hr + (b.hr - a.hr) * ((t - a.t) / (b.t - a.t)));
      }
      const n = ys.length;
      if (n < 8) continue;
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (let i = 0; i < n; i++) { sx += i; sy += ys[i]; sxx += i * i; sxy += i * ys[i]; }
      const kk = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1), cc = (sy - kk * sx) / n;
      const d = ys.map((y, i) => y - (kk * i + cc));
      const sd = Math.sqrt(d.reduce((p, q) => p + q * q, 0) / n);
      const scale = (H * 0.28) / Math.max(sd, 1);
      const col = k === me ? colours.A : colours.B;
      ctx.strokeStyle = col; ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.shadowColor = col; ctx.shadowBlur = 8;
      ctx.beginPath();
      d.forEach((v, i) => { const x = X(ts[i]), y = Math.max(3, Math.min(H - 3, H / 2 - v * scale)); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.stroke(); ctx.shadowBlur = 0;
      const lx = X(ts[n - 1]), ly = Math.max(4, Math.min(H - 4, H / 2 - d[n - 1] * scale));
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(lx, ly, 3.5, 0, Math.PI * 2); ctx.fill();
    }
  }

  document.documentElement.style.setProperty('--duo-a', colours.A);
  new MutationObserver(() => {
    document.documentElement.style.setProperty('--duo-a', colours.A);
    document.documentElement.style.setProperty('--duo-b', colours.B);
  }).observe(document.body, { attributes: true, attributeFilter: ['data-colour'] });
  document.documentElement.style.setProperty('--duo-b', colours.B);
  render();
})();
