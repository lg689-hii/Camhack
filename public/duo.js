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
// Practice alone (?solo=1): the same session, with a made-up partner on this
// phone whose heart follows the breathing guide. You learn the finger and the
// breathing before roping someone in (and it is a demo with ?fake= as well).
//
// If a phone drops out (locked, lost signal, reloaded), the session PAUSES on
// both phones ("Paused, waiting for your partner") and carries on where it
// left off once both are back with a pulse: the bond, the hold, the time and
// the breaths are kept. A's phone also keeps the session in sessionStorage, so
// even a reload of A's page resumes it.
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
  const solo = params.get('solo') === '1';
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('hs.' + k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem('hs.' + k, JSON.stringify(v)); } catch (e) {} },
  };
  if (solo) document.body.classList.add('solo');
  const KEEP_MS = 20 * 60000; // beats kept for the summary at the end

  // ---------------------------------------------------------------- state
  const beats = { A: [], B: [] };  // beat times (server clock), the last 20 min
  const P = {
    A: { present: false, finger: false, live: false, moved: false, quality: null, bpm: null, lastBeat: -1e9, lastMsg: -1e9 },
    B: { present: false, finger: false, live: false, moved: false, quality: null, bpm: null, lastBeat: -1e9, lastMsg: -1e9 },
  };
  P[me].present = true;
  if (solo) { P[them].present = true; P[them].finger = true; P[them].quality = 0.9; }
  const LEVEL_NAMES = Object.keys(Bond.LEVELS);
  // the session, as A's phone works it out (B receives it)
  let S = { bond: 0, flooded: false, reachedSync: false, stage: 0, guide: { on: false, rate: 6, t0: 0 }, text: { A: {}, B: {} },
    breaths: { A: [], B: [] }, followed: { A: [0, 0], B: [0, 0] }, finale: null, ms: null, startedAt: null,
    paused: false, pausedAt: null, pausedMs: 0, elapsed: 0, hold: 0, level: 'normal', C: null, gap: null, wob: null };
  let lastSyncAt = 0;
  let myAdvice = { msg: '', tip: '', live: false, finger: false, bpm: null };
  let failed = null;

  const live = (k) => performance.now() - P[k].lastBeat < 3000;
  const toLocal = (t) => performance.now() - (net.serverNow() - t);
  const timeline = new Summary.Timeline(); // C and bond once a second, for the summary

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
    if (k === them && HS.fingerOn()) HS.playPartnerBeat();
  };
  function bump(el) { el.classList.remove('beat'); void el.offsetWidth; el.classList.add('beat'); }

  // ---------------------------------------------------------------- input
  function onBeat(k, t, bpm, moved = false) {
    const b = beats[k];
    if (b.length && t <= b[b.length - 1]) return;
    b.push(t);
    while (b.length && b[0] < t - KEEP_MS) b.shift();
    P[k].lastBeat = performance.now();
    if (bpm) P[k].bpm = bpm;
    clock.beat(k, toLocal(t));
    if (host && !S.paused) dataMeter.beat(k, t, moved); // keeps going through the ending (recording)
    if (host && !S.finale && !S.paused) meter.beat(k, t, moved); // moved beats aren't scored
  }
  window.addEventListener('hs:beat', (e) => onBeat(me, e.detail.t, e.detail.bpm, !!(e.detail.moved || e.detail.bridge)));
  window.addEventListener('hs:status', (e) => { Object.assign(P[me], { health: e.detail.source === 'healthkit', finger: e.detail.finger, moved: !!e.detail.moved, quality: e.detail.quality }); });
  window.addEventListener('hs:advice', (e) => { myAdvice = e.detail; });
  window.addEventListener('hs:net', () => render());
  window.addEventListener('hs:msg', (e) => {
    const m = e.detail;
    if (m.player === them) P[them].lastMsg = performance.now();
    if (m.type === 'presence') {
      if (!solo) {
        P.A.present = !!m.A; P.B.present = !!m.B;
        if (!P[them].present) P[them].lastBeat = -1e9;
        else P[them].lastMsg = Math.max(P[them].lastMsg, performance.now());
      }
      P[me].present = true;
      if (host) sendSync(true);
    } else if (solo) {
      // practice alone: nothing comes from a partner
    } else if (m.type === 'beat' && m.player === them) onBeat(them, m.t, m.bpm, !!(m.moved || m.bridge));
    else if (m.type === 'status' && m.player === them) Object.assign(P[them], { health: m.source === 'healthkit', finger: !!m.finger, moved: !!m.moved, quality: m.quality, bpm: m.bpm || P[them].bpm });
    else if (m.type === 'sync' && !host) {
      const wasFinale = !!S.finale;
      if (S.startedAt && S.startedAt === m.startedAt) {
        if (!S.reachedSync && m.reachedSync) HS.playRoundCue('achievement');
        if (!wasFinale && m.finale) HS.playRoundCue('roundComplete');
      }
      S = m; lastSyncAt = performance.now(); HS.guide = S.guide;
      if (S.ms && S.ms.seq !== shownMs) { shownMs = S.ms.seq; milestone(S.ms.text); }
      if (!S.finale && wasFinale) hideFinale();
    } else if (m.type === 'ctl' && host && m.cmd === 'again') resetRound();
    else if (m.type === 'noroom') fail(`Nobody is waiting with the code ${HS.room}. Check the code, or ask your partner to create one.`);
    else if (m.type === 'full') fail(`The code ${HS.room} already has two people in it.`);
    else if (m.type === 'taken' && host) { // someone else picked the same code: pick another
      const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
      HS.setRoom(Array.from({ length: solo ? 8 : 4 }, () => A[Math.floor(Math.random() * A.length)]).join(''));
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

  // ---------------------------------------------------------------- practice partner (?solo=1)
  // A made-up heart: its rate rises on every in-breath and falls on every
  // out-breath. It breathes at its own pace at first and is slowly drawn onto
  // the guide (about 20 s), with a typical 1.5 s breathing-to-pulse delay.
  if (solo) {
    const base = 66 + Math.random() * 12, amp = 4.5, ownMs = 4200 + Math.random() * 1500, lagMs = 1500;
    let psi = Math.random(), next = null, follow = 0, lastT = null;
    setInterval(() => {
      const now = net.serverNow();
      if (next === null) { next = now + 300; lastT = now; }
      while (next <= now) {
        const g = S.guide && S.guide.on ? S.guide : null;
        const dt = next - lastT; lastT = next;
        follow = g ? Math.min(1, follow + dt / 20000) : Math.max(0, follow - dt / 20000);
        const period = g ? 60000 / g.rate : ownMs;
        psi += dt / ownMs + (dt / period - dt / ownMs) * follow;
        if (g) {
          // Scoring puts the resulting heart rate at the midpoint of the beat interval.
          const target = (next + dt / 2 - g.t0 - lagMs) / period;
          const drift = target - psi;
          psi += 0.25 * follow * (drift - Math.round(drift)) * dt / 1000;
        }
        const hr = base - amp * Math.cos(2 * Math.PI * psi) + (Math.random() - 0.5) * 0.8;
        onBeat(them, next + (Math.random() - 0.5) * 24, hr);
        next += 60000 / hr;
      }
    }, 40);
  }

  // ---------------------------------------------------------------- the session (A's phone)
  const levelParam = params.get('level');
  let level = LEVEL_NAMES.includes(levelParam) ? levelParam : LEVEL_NAMES.includes(store.get('level')) ? store.get('level') : 'normal';
  // scoring: 'guide' by default (see bond.js); ?mode=classic|trend for the older ways
  const opts = { ...Bond.levelOpts(level), ...Bond.lagOptions(params) };
  if (params.get('lock') === '0') opts.useLock = false; // see bond.js beatLock
  if (['classic', 'trend', 'guide'].includes(params.get('mode'))) opts.mode = params.get('mode');
  const meter = host ? new Bond.BondMeter(opts) : null;
  if (meter) { meter.setLevel(level); S.level = level; }
  // dataMeter: the same scoring, but it doesn't stop when the round is won:
  // it keeps scoring every beat through the ending, for the recording.
  const dataMeter = host ? new Bond.BondMeter(opts) : null;
  if (dataMeter) dataMeter.setLevel(level);
  let bothLiveSince = null, evalCycle = null, lastTogether = 0;
  let lastResult = { A: null, B: null };
  const reached = new Set();
  let msSeq = 0, shownMs = 0;
  const bondHist = [];            // the bond over the last 3 s: is it dropping?
  let why = null, whyUntil = 0;   // the reason shown, kept for a few seconds so it doesn't flicker
  let finaleSeq = 0;
  const settleOn = params.get('pl') === '1'; // off by default (see display.js)
  const settle = { w: 0, since: null, target: 0, locked: false };
  function resetSettle() { settle.w = 0; settle.since = null; settle.locked = false; settle.target = 15 + Math.random() * 30; }
  resetSettle();

  function setGuide(on) {
    S.guide = { on, rate: S.guide.rate || 6, t0: net.serverNow() };
    HS.guide = S.guide;
    if (meter) { meter.setGuide(S.guide); dataMeter.setGuide(S.guide); }
    evalCycle = null;
  }
  function setLevel(name) {
    if (!host || !LEVEL_NAMES.includes(name)) return;
    level = name; store.set('level', name);
    meter.setLevel(name); dataMeter.setLevel(name); S.level = name;
    logEvent('level', { to: name });
    sendSync(true); render();
  }

  function resetRound() {
    logEvent('reset');
    meter.reset(); dataMeter.reset(); reached.clear(); resetSettle();
    S.finale = null; S.flooded = false; S.reachedSync = false; S.ms = null; lastTogether = 0;
    S.breaths = { A: [], B: [] }; S.followed = { A: [0, 0], B: [0, 0] }; lastResult = { A: null, B: null };
    S.startedAt = null; S.paused = false; S.pausedAt = null; S.pausedMs = 0; S.elapsed = 0; S.hold = 0;
    why = null; bondHist.length = 0;
    timeline.reset(); historySaved = false;
    for (const k of ['A', 'B']) beats[k] = beats[k].slice(-12);
    hideFinale();
    for (const k of ['A', 'B']) for (const t of beats[k]) meter.beat(k, t); // keep the pulses warm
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
      if (r) {
        S.breaths[k] = S.breaths[k].concat(r.good).slice(-6);
        S.followed[k] = [S.followed[k][0] + (r.good ? 1 : 0), S.followed[k][1] + 1];
      }
      lastResult[k] = r ? r.good : null;
    }
    if (res.A && res.B && res.A.good && res.B.good) lastTogether++; else lastTogether = 0;
    evalCycle++;
  }

  function updateSettle(both) {
    if (!settleOn) { meter.opts.settle = 0; return; }
    if (!both) { if (settle.since !== null || settle.w) resetSettle(); meter.opts.settle = 0; return; }
    settle.since ??= performance.now();
    if (!settle.locked && (meter.last.ph0 ?? 0) >= 0.7) settle.locked = true;
    const x = Math.min(1, (performance.now() - settle.since) / 1000 / settle.target);
    settle.w = settle.locked ? 1 : x * x * (3 - 2 * x);
    meter.opts.settle = settle.w;
  }

  // ---- pause: a phone dropped out (it left, or nothing from it for 2 s: it
  // sends its status every 0.5 s, so this is before a quiet heart starts to
  // fade the bond). Only once the attempt has started; it resumes once both
  // phones are back with a pulse.
  const partnerHere = () => solo || (P[them].present && performance.now() - P[them].lastMsg < 2000);
  function pauseNow() {
    if (S.paused) return;
    S.paused = true; S.pausedAt = net.serverNow();
    sendSync(true);
  }
  function resumeNow() {
    S.pausedMs += net.serverNow() - S.pausedAt;
    S.paused = false; S.pausedAt = null;
    meter.resume(); evalCycle = null; bondHist.length = 0; bothLiveSince = performance.now();
    sendSync(true);
  }
  const elapsedNow = () => (S.startedAt ? net.serverNow() - S.startedAt - S.pausedMs - (S.paused ? net.serverNow() - S.pausedAt : 0) : 0);
  document.addEventListener('visibilitychange', () => { if (host && document.hidden && S.startedAt && !S.finale) { pauseNow(); saveSnapshot(); } });

  // A's phone keeps the session, so a reload of this page carries on where it was
  const SNAP = 'hs.duo.' + HS.room;
  function saveSnapshot() {
    if (!host || solo) return;
    try {
      if (!S.startedAt) { sessionStorage.removeItem(SNAP); return; }
      sessionStorage.setItem(SNAP, JSON.stringify({ at: net.serverNow(), S, bond: meter.bond, held: meter.held, flooded: meter.flooded,
        beats, timeline: timeline.samples, msSeq, reached: [...reached], finaleSeq }));
    } catch (e) {}
  }
  function loadSnapshot() {
    if (!host || solo) return;
    try {
      const z = JSON.parse(sessionStorage.getItem(SNAP));
      if (!z || Date.now() - z.at > 15 * 60000 || !z.S || !z.S.startedAt) return;
      S = { ...S, ...z.S };
      S.reachedSync = z.S.reachedSync ?? !!(z.flooded || z.held || S.finale);
      meter.setLevel(S.level || level); dataMeter.setLevel(S.level || level); level = S.level || level;
      meter.bond = z.bond || 0; meter.held = z.held || 0; meter.flooded = !!z.flooded;
      for (const k of ['A', 'B']) beats[k] = (z.beats && z.beats[k]) || [];
      timeline.samples = z.timeline || [];
      msSeq = z.msSeq || 0; shownMs = msSeq; finaleSeq = z.finaleSeq || 0;
      for (const v of z.reached || []) reached.add(v);
      // the time away counts as a pause; it resumes once both pulses are back
      if (!S.paused) { S.paused = true; S.pausedAt = z.at; }
      if (S.finale) historySaved = true;
      HS.guide = S.guide;
      if (meter) { meter.setGuide(S.guide); dataMeter.setGuide(S.guide); }
    } catch (e) {}
  }
  if (host) setInterval(saveSnapshot, 2000);

  const youThem = (k) => ({ [k]: { s: 'You', p: 'Your' }, [k === 'A' ? 'B' : 'A']: { s: 'Your partner', p: "Your partner's" } });

  // what to tell each person right now ({main, sub} for A and for B)
  function coach() {
    const lv = { A: live('A'), B: live('B') };
    const L = meter.last;
    const out = { A: {}, B: {} };
    const both = (main, sub = '') => { out.A = { main, sub }; out.B = { main, sub }; };
    let stage;
    if (S.finale) {
      stage = 3; both('In sync. Your hearts beat as one ❤', 'Keep breathing together.');
    } else if (S.paused) {
      stage = 2;
      for (const k of ['A', 'B']) out[k] = { main: 'Paused, waiting for your partner', sub: "You'll carry on where you left off once you both have a pulse." };
      if (partnerHere() && net.connected) {
        for (const k of ['A', 'B']) if (!lv[k]) out[k] = { main: P[k].health ? 'Paused · Waiting for Apple Health' : 'Paused: put your fingertip back on the camera', sub: "You'll carry on where you left off." };
        for (const k of ['A', 'B']) if (lv[k] && !lv[k === 'A' ? 'B' : 'A']) out[k] = { main: 'Paused, waiting for your partner\'s pulse', sub: "You'll carry on where you left off." };
      }
    } else if (!P.A.present || !P.B.present) {
      stage = 0;
      out.A = { main: 'Waiting for your partner to join', sub: `They tap Connect online and enter ${HS.room}.` };
      out.B = { main: 'Waiting for your partner', sub: '' };
    } else if (!lv.A || !lv.B) {
      stage = 1;
      for (const k of ['A', 'B']) out[k] = lv[k]
        ? { main: 'Got your pulse ✓', sub: solo ? 'Your practice partner is ready.' : "Waiting for your partner's pulse…" }
        : P[k].health ? { main: 'Waiting for heart rate', sub: 'Check your AirPods fit and heart rate access.' }
        : { main: 'Rest a fingertip on the back camera', sub: 'Hold still: your heart will start to beat with your pulse.' };
    } else if (!S.guide.on) {
      stage = 2; both('Get ready to breathe together…', 'The breathing circle starts in a moment.');
    } else if (meter.flooded) {
      stage = 3;
      const left = Math.max(1, Math.ceil((meter.holdMs - meter.held) / 1000));
      both('In sync. Hold it there…', `Keep breathing together for ${left} more second${left === 1 ? '' : 's'}.`);
    } else if (L.breath === null && (L.spanMs || 0) < (L.needMs || meter.opts.minOverlapMs)) {
      stage = 2;
      const left = Math.max(1, Math.ceil(((L.needMs || meter.opts.minOverlapMs) - (L.spanMs || 0)) / 1000));
      both(meter.frozen ? 'Back together: picking up where you left off' : 'Breathe in as the circle grows, out as it shrinks',
        meter.frozen ? `Tuning in again… ${left} s` : `Tuning in to your breathing… ${left} s`);
    } else {
      stage = 2;
      // is the bond dropping (or the hold draining)? Then say why.
      bondHist.push(meter.bond); if (bondHist.length > 12) bondHist.shift();
      const dropping = (bondHist.length >= 12 && bondHist[0] - meter.bond > 0.03) || (meter.held > 0 && !meter.flooded);
      const pp = {};
      for (const k of ['A', 'B']) pp[k] = { finger: P[k].finger, moved: P[k].moved, live: lv[k], quality: P[k].quality, followed: lastResult[k], wobble: k === 'A' ? L.wobbleA : L.wobbleB };
      if (dropping) {
        const r = Bond.explainDrop(pp, L, meter.opts.minWobble);
        if (r) { why = r; whyUntil = performance.now() + 4000; }
      }
      if (why && performance.now() > whyUntil && !dropping) why = null;
      const flat = (k) => { const w = k === 'A' ? L.wobbleA : L.wobbleB; return w !== null && w !== undefined && w < meter.opts.minWobble; };
      for (const k of ['A', 'B']) {
        const o = k === 'A' ? 'B' : 'A';
        if (why) {
          const r = Bond.explainDrop(pp, L, meter.opts.minWobble, youThem(k)) || why;
          const mine = r.who === k || r.who === null;
          out[k] = { main: r.text, sub: mine ? Bond.DROP_TIPS[r.key] : 'Keep breathing with the circle: they\'ll catch up.', why: true };
        } else if (L.locked && L.lock > 0.5) out[k] = { main: 'Your hearts are beating as one ❤', sub: 'Stay still and keep breathing.' };
        else if (flat(k)) out[k] = { main: 'Breathe a little slower and deeper', sub: "We can't feel your breath in your heartbeat yet." };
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
      reachedSync: S.reachedSync, stage: S.stage, guide: S.guide, text: S.text, breaths: S.breaths, followed: S.followed, finale: S.finale, ms: S.ms, startedAt: S.startedAt,
      paused: S.paused, pausedAt: S.pausedAt, pausedMs: S.pausedMs, elapsed: Math.round(elapsedNow()), hold: Math.round(meter.hold * 100) / 100,
      holdMs: meter.holdMs, level: S.level,
      C: L.C ?? null, gap: L.fA && L.fB ? Math.abs(L.fA - L.fB) : null, wob: L.wobbleA != null ? [L.wobbleA, L.wobbleB] : null };
    Object.assign(S, msg);
    if (solo) return;
    const s = JSON.stringify(msg);
    if (!force && s === lastSent && performance.now() - lastSentAt < 1000) return;
    lastSent = s; lastSentAt = performance.now();
    net.send(msg);
  }

  // ---- recording (RECORDINGS.md): A's phone runs the session, so it records
  // what it decided: a 'score' snapshot every second and events (start,
  // finish, reset, level). The server also keeps every sync/ctl message.
  const logEvent = (name, data = {}) => { if (host) net.rec({ type: 'event', name, room: HS.room, level: S.level, mode: meter.opts.mode, solo: !!solo, ...data }); };
  if (host) setInterval(() => {
    const sm = S.finale ? dataMeter : meter; // keeps scoring during the ending
    const L = sm.last || {}, r = (x) => (typeof x === 'number' ? Math.round(x * 1000) / 1000 : x ?? null);
    const pick = {};
    for (const k of ['mode', 'guideMode', 'raw', 'breath', 'rate', 'C', 'fA', 'fB', 'spanMs', 'followA', 'followB', 'shareA', 'shareB', 'swingA', 'swingB', 'phaseDiffDeg', 'agree', 'wobbleA', 'wobbleB', 'lagMs', 'lock', 'lockR', 'lockJitter'])
      if (L[k] !== undefined) pick[k] = r(L[k]);
    net.rec({ type: 'score', room: HS.room, solo: !!solo, level: S.level, bond: r(sm.bond), flooded: sm.flooded, held: Math.round(sm.held || 0), won: !!meter.won, ending: !!S.finale,
      finale: !!S.finale, paused: !!S.paused, startedAt: S.startedAt, live: { A: live('A'), B: live('B') }, guide: S.guide && S.guide.on ? S.guide : null, ...pick });
  }, 1000);

  if (host) {
    loadSnapshot();
    setInterval(() => {
      const lA = live('A'), lB = live('B'), both = lA && lB;
      // a phone dropped out mid-attempt: pause; carry on once both are back with a pulse
      const connOk = partnerHere() && net.connected;
      if (S.startedAt && !S.finale && !S.paused && !connOk) pauseNow();
      if (S.paused && connOk && both) resumeNow();
      if (!S.paused) {
        if (!S.finale) meter.tick(lA, lB, 250);
        dataMeter.opts.settle = meter.opts.settle; dataMeter.tick(lA, lB, 250);
        bothLiveSince = both ? (bothLiveSince ?? performance.now()) : null;
        if (both && S.startedAt === null && !S.finale) S.startedAt = net.serverNow();
        if (!S.guide.on && both && performance.now() - bothLiveSince > 3000) setGuide(true);
        judgeBreaths();
        updateSettle(both);
        for (const [v, text] of [[0.25, 'Getting closer…'], [0.5, 'Halfway there!'], [0.75, 'Almost there!']]) {
          if (meter.bond >= v && !reached.has(v)) { reached.add(v); S.ms = { seq: ++msSeq, text }; shownMs = msSeq; milestone(text); }
        }
        if (S.startedAt && !S.finale) timeline.add(net.serverNow(), meter.last.C, meter.bond);
        if (meter.flooded && !S.reachedSync) {
          S.reachedSync = true;
          HS.playRoundCue('achievement');
        }
        if (meter.won && !S.finale) {
          const L = meter.last;
          S.finale = { id: `${HS.room}-${++finaleSeq}-${S.startedAt}`, ms: elapsedNow(), t0: S.startedAt, t1: net.serverNow(),
            gap0: meter.gap0 ?? null, gapEnd: L.gap ?? (L.fA && L.fB ? Math.abs(L.fA - L.fB) : null),
            stretch: Summary.bestStretch(timeline.samples), followed: S.followed, level: S.level,
            bpm: { A: L.fA || null, B: L.fB || null } };
          logEvent('finish', { ms: S.finale.ms, t0: S.finale.t0, t1: S.finale.t1 });
          HS.playRoundCue('roundComplete');
        }
      }
      const c = coach();
      S.stage = c.stage; S.text = c.out;
      sendSync(false);
    }, 250);
  }
  // B keeps its own copy of the C / bond timeline (for its summary card)
  if (!host) setInterval(() => { if (S.startedAt && !S.finale && !S.paused && performance.now() - lastSyncAt < 3000) timeline.add(net.serverNow(), S.C, S.bond); }, 1000);

  $('duoAgain').onclick = () => { if (host) resetRound(); else net.send({ type: 'ctl', cmd: 'again' }); $('duoAgain').disabled = true; setTimeout(() => { $('duoAgain').disabled = false; }, 1500); };

  // ---- difficulty (A's phone decides; B sees which one)
  function renderLevels() {
    const cur = host ? level : S.level || 'normal';
    for (const b of document.querySelectorAll('[data-level]')) {
      b.setAttribute('aria-pressed', String(b.dataset.level === cur));
      b.disabled = !host;
    }
    $('levelNote').textContent = host
      ? 'Gentle: easier to reach and hold. Deep: you need to stay in sync for longer.'
      : 'Set on your partner\'s phone (the one that made the code).';
    $('duoLevel').textContent = Bond.LEVELS[cur] ? Bond.LEVELS[cur].label : '';
  }
  for (const b of document.querySelectorAll('[data-level]')) b.onclick = () => { setLevel(b.dataset.level); renderLevels(); };
  $('levelSection').hidden = false;

  // ---- history: this phone keeps its own sessions ("your 3rd session, 20 s faster")
  let historySaved = false, historyText = '';
  function saveHistory(won) {
    if (historySaved) return;
    historySaved = true;
    Summary.History.add({ ms: won ? S.finale.ms : null, won, mode: solo ? 'solo' : 'online', level: S.level || 'normal' });
    historyText = Summary.History.line();
  }
  // leaving mid-attempt (after 30 s) still counts as a session
  window.addEventListener('pagehide', () => { if (!historySaved && !S.finale && (S.elapsed || elapsedNow()) > 30000) saveHistory(false); });

  // ---------------------------------------------------------------- screens
  let duoOn = false;
  window.addEventListener('hs:healthend', () => {
    P[me].lastBeat = -1e9;
    P[me].health = false;
    myAdvice = { live: false, finger: false };
    duoOn = false;
    $('duo').hidden = true;
    document.body.classList.remove('duo-on', 'duo-in');
    document.querySelector('meta[name=theme-color]').content = document.body.classList.contains('screenlight') ? '#fff' : '#1f3029';
  });
  let msTimer = null;
  function milestone(text) {
    const el = $('duoMilestone');
    el.textContent = text; el.classList.remove('on'); void el.offsetWidth; el.classList.add('on');
    clearTimeout(msTimer); msTimer = setTimeout(() => el.classList.remove('on'), 2600);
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
      ? (HS.usingHealth ? 'Waiting for a live Apple Health reading.' : 'Your session starts when both pulse readings are ready.')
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

  // B's view: is A's phone (which runs the session) still talking to us?
  const hostGone = () => !host && (!P.A.present || performance.now() - lastSyncAt > 4000);
  function partnerState() {
    const p = P[them];
    if (solo) return live(them) ? 'practice partner' : 'getting ready…';
    if (!p.present) return 'away';
    if (performance.now() - p.lastMsg > 4000) return 'connecting…';
    if (p.health) return p.finger ? 'Apple Health · estimated beats' : 'waiting for Apple Health';
    if (!p.finger) return 'finger off';
    if (!live(them)) return 'finding pulse…';
    return 'pulse ✓';
  }

  function render() {
    renderRoomCard();
    renderLevels();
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
    HS.synced = synced;
    document.body.classList.toggle('duo-synced', synced);
    $('duoRoom').textContent = solo ? 'Practice' : `Online · ${HS.room}`;
    const pct = Math.round(Math.max(0, Math.min(1, S.bond || 0)) * 100);
    // in sync: the ring shows how long you've held it (hold to win)
    const holding = S.flooded && !S.finale;
    $('duoPct').textContent = S.finale ? '❤' : holding ? `${Math.max(1, Math.ceil(((S.holdMs || 8000) * (1 - (S.hold || 0))) / 1000))} s` : pct + '%';
    $('duoPctLabel').textContent = holding ? 'hold it' : 'sync';
    $('duoArc').style.strokeDashoffset = (276.46 * (1 - (S.finale ? 1 : holding ? S.hold || 0 : pct / 100))).toFixed(1);
    $('duoArc').classList.toggle('hold', holding);
    const myBpm = myAdvice.bpm || P[me].bpm;
    $('duoBpmMe').textContent = live(me) && myBpm ? Math.round(myBpm) : '--';
    $('duoBpmThem').textContent = live(them) && P[them].bpm ? Math.round(P[them].bpm) : '--';
    $('duoStateMe').textContent = HS.usingHealth ? (myAdvice.live ? 'Apple Health · estimated beats' : 'waiting for Apple Health') : !myAdvice.finger ? 'finger off' : live(me) ? 'pulse ✓' : 'finding pulse…';
    $('duoStateThem').textContent = partnerState();
    $('duoNameThem').textContent = solo ? 'Practice' : 'Partner';
    for (const [k, el] of [[me, 'duoDotsMe'], [them, 'duoDotsThem']]) {
      const b = (S.breaths && S.breaths[k]) || [];
      $(el).innerHTML = b.map((g) => `<i class="${g ? 'good' : 'miss'}"></i>`).join('');
    }
    $('duoMe').classList.toggle('waiting', !live(me));
    $('duoThem').classList.toggle('waiting', !live(them));
    let t = (S.text && S.text[me]) || {};
    // paused: the session waits for both phones (and carries on where it was)
    const started = !!S.startedAt && !S.finale;
    let paused = !!S.paused && started;
    if (started && hostGone()) { paused = true; t = { main: 'Paused, waiting for your partner', sub: "You'll carry on where you left off once their phone is back." }; }
    if (!net.connected && started) { paused = true; t = { main: 'Reconnecting…', sub: 'Your session is paused, not lost.' }; }
    if (!started && !P[them].present) t = { main: 'Your partner left', sub: `They can come back with the code ${HS.room}.` };
    else if (!started && !host && P[them].present && performance.now() - lastSyncAt > 5000) t = { main: "Connecting to your partner's phone…", sub: 'It runs the session. Keep your finger on.' };
    document.body.classList.toggle('duo-paused', paused);
    $('duoPauseText').textContent = t.main || 'Paused';
    $('duoPauseSub').textContent = t.sub || '';
    $('duoCoach').textContent = t.main || '';
    $('duoSub').textContent = t.sub || '';
    $('duoCoach').parentElement.classList.toggle('why', !!t.why);
    // stats
    const gap = myBpm && P[them].bpm && live(me) && live(them) ? Math.abs(myBpm - P[them].bpm) : null;
    $('duoGap').textContent = gap === null ? '–' : gap < 1 ? 'same' : `${Math.round(gap)} bpm`;
    const C = S.C;
    $('duoTogether').textContent = C === null || C === undefined ? (S.wob && Math.min(...S.wob) < 0.7 ? 'breathe deeper' : 'tuning in…') : `${Math.round(Math.max(0, C) * 100)}%`;
    $('duoRate').textContent = S.guide && S.guide.on ? `${S.guide.rate}/min` : 'soon';
    $('duoTime').textContent = clockTxt(S.finale ? S.finale.ms : host ? elapsedNow() : S.elapsed || 0);
    const word = C === null || C === undefined ? '' : C >= 0.6 ? 'moving together' : C >= 0.3 ? 'coming together' : 'not together yet';
    $('duoWavesVal').textContent = word;
    $('duoWavesVal').classList.toggle('together', C >= 0.6);
    // your finger slipped: say so without leaving the session
    const fingerBad = !myAdvice.finger || !live(me);
    $('duoFinger').classList.toggle('on', fingerBad && !S.finale);
    $('duoFingerText').textContent = !myAdvice.finger ? (myAdvice.msg || 'Put your fingertip back on the camera') : (myAdvice.tip || myAdvice.msg || 'Hold still…');
    if (S.finale && !historySaved) saveHistory(true);
    if (S.finale && !finaleOn && !finaleTimer) finaleTimer = setTimeout(showFinale, calm ? 600 : 3600);
  }
  setInterval(render, 250);

  // ---------------------------------------------------------------- the ending
  let finaleOn = false, finaleTimer = 0;
  function cardData() {
    const f = S.finale;
    const names = { A: 'You', B: solo ? 'Practice partner' : 'Partner' };
    // the card always shows you as A (left, your colour)
    const mapK = (o) => (o ? { A: o[me], B: o[them] } : null);
    return {
      title: 'In sync', time: 'You found each other in ' + fmtTime(f.ms), line: journey(f), history: historyText,
      t0: f.t0 || S.startedAt, t1: f.t1 || net.serverNow(), beats: { A: beats[me], B: beats[them] }, names, colors: colours,
      followed: mapK(f.followed || S.followed), stretch: f.stretch || Summary.bestStretch(timeline.samples), bpm: mapK(f.bpm),
    };
  }
  function journey(f) {
    const g0 = f.gap0, g1 = f.gapEnd;
    return g0 != null && g1 != null && g0 - g1 >= 2
      ? `Your heart rates went from ${Math.round(g0)} bpm apart to ${Math.max(0, Math.round(g1))}.`
      : g1 != null ? `${Math.max(0, Math.round(g1))} bpm apart, and still rising and falling as one.` : '';
  }
  function showFinale() {
    finaleTimer = 0;
    if (!S.finale) return;
    finaleOn = true;
    const f = S.finale;
    $('duoFinaleTitle').textContent = 'In sync';
    $('duoFinaleTime').textContent = 'You found each other in ' + fmtTime(f.ms);
    $('duoFinaleJourney').textContent = journey(f);
    $('duoFinaleHistory').textContent = historyText;
    Summary.draw($('duoCard'), cardData());
    // online rounds can go on the leaderboard too (not practice with the made-up partner)
    const lb = $('duoLb');
    if (lb && window.Leaderboard && !solo) {
      Leaderboard.card(lb, { id: String(f.id).replace(/[^\w.:-]/g, '-'), ms: f.ms, level: f.level || S.level || 'normal', mode: 'online' });
      lb.hidden = false;
    } else if (lb) lb.hidden = true;
    const el = $('duoFinale');
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('on'));
  }
  function hideFinale() {
    clearTimeout(finaleTimer); finaleTimer = 0;
    finaleOn = false;
    const el = $('duoFinale'); el.classList.remove('on'); el.hidden = true;
    burstDone = false; historySaved = false; historyText = '';
    if (!host) timeline.reset();
  }
  $('duoSave').onclick = async () => {
    const b = $('duoSave'), old = b.textContent;
    const r = await Summary.save($('duoCard'), `heart-sync-${new Date().toISOString().slice(0, 10)}.png`);
    b.textContent = r === 'downloaded' ? 'Saved ✓' : r === 'shared' ? 'Shared ✓' : old;
    setTimeout(() => { b.textContent = old; }, 1800);
  };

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
    // hold to win: a ring around the merged heart fills while you stay in sync
    const hold = $('duoHold');
    const holding = !!S.flooded && !S.finale;
    hold.classList.toggle('on', holding && mergeT > 0.6);
    if (holding) {
      const hr = r * 1.55;
      hold.style.width = hold.style.height = (2 * hr).toFixed(1) + 'px';
      hold.style.transform = `translate(${(cx - hr).toFixed(1)}px, ${(cy - hr).toFixed(1)}px)`;
      $('duoHoldArc').style.strokeDashoffset = (301.6 * (1 - (S.hold || 0))).toFixed(1);
    }
    if (mergeT > 0.86 && !burstDone && synced) { burstDone = true; const cr = $('duoFx').getBoundingClientRect(); fx.burst(cx + st.left - cr.left, cy + st.top - cr.top); }
    if (!synced && mergeT < 0.2) burstDone = false;
    // breathing circle: three rings that open on the in-breath
    ring.classList.toggle('on', !!g && !S.finale);
    if (g) {
      const s = 0.56 + 0.44 * size;
      ring.style.transform = `translate(-50%,-50%) scale(${s.toFixed(4)})`;
      ring.style.setProperty('--b', size.toFixed(3));
      $('duoBreath').textContent = S.finale ? '' : ph.inhale ? 'breathe in' : 'breathe out';
    } else $('duoBreath').textContent = '';
    // the effects canvas is a little bigger than the stage, so glows and the shockwave aren't cut off
    const cr = $('duoFx').getBoundingClientRect(), ox = st.left - cr.left, oy = st.top - cr.top;
    fx.frame(now, {
      A: { x: pos[me] + ox, y: cy + oy, r, env: clock.env(me), live: clock.h[me].amp },
      B: { x: pos[them] + ox, y: cy + oy, r, env: clock.env(them), live: clock.h[them].amp },
      bond, breath: size, guideOn: !!g, together: clock.together(), merged: mergeT > 0.9, mergeX: cx + ox, mergeY: cy + oy,
    });
    drawSparks(net.serverNow(), cy, r, synced);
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

  // ---- line helpers: heart rate on an even grid, a gentle Gaussian smooth,
  // and a curve through the points (midpoint quadratics, no corners)
  const hexA = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a)).toFixed(3)})`; };
  function hrGrid(k, from, step) {
    const s = Bond.hrSeries(beats[k].filter((t) => t > from - 15000)).filter((p) => p.t > from - 3000);
    const ts = [], ys = [];
    if (s.length < 4) return { ts, ys };
    for (let t = Math.max(from, s[0].t), j = 0; t <= s[s.length - 1].t; t += step) {
      while (j < s.length - 2 && s[j + 1].t <= t) j++;
      const a = s[j], b = s[j + 1];
      ts.push(t); ys.push(a.hr + (b.hr - a.hr) * Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))));
    }
    return { ts, ys };
  }
  function smooth(ys, sigma) {
    const R = Math.ceil(sigma * 2.5), w = [];
    for (let i = -R; i <= R; i++) w.push(Math.exp(-(i * i) / (2 * sigma * sigma)));
    return ys.map((_, i) => {
      let s = 0, ws = 0;
      for (let d = -R; d <= R; d++) { const j = i + d; if (j < 0 || j >= ys.length) continue; s += ys[j] * w[d + R]; ws += w[d + R]; }
      return s / ws;
    });
  }
  function curve(ctx, pts) {
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
      ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
    }
    const l = pts[pts.length - 1]; ctx.lineTo(l[0], l[1]);
  }
  function fitCanvas(c) {
    const rr = c.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    const w = Math.round(rr.width * dpr), h = Math.round(rr.height * dpr);
    if (!w || !h) return null;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rr.width, rr.height);
    return { ctx, W: rr.width, H: rr.height };
  }

  // ---- a heart-monitor trace under each heart: a spike (P, QRS, T) at every
  // real beat of that heart, scrolling right to left over the last few
  // seconds, with a bright tip that flares on each beat. Each stays in its
  // own half (you left, your partner right), even as the hearts merge.
  const TRACE_MS = 4000;
  function drawSparks(now, cy, r, synced) {
    const f = fitCanvas($('duoSpark'));
    if (!f) return;
    const { ctx, W, H } = f;
    const x1 = now - TRACE_MS, blip = HeartsFX.blip;
    ctx.globalCompositeOperation = 'lighter';
    for (const k of [me, them]) {
      const w = Math.min(1.8 * r, W * 0.42), bh = Math.min(48, H * 0.16);
      const left = (k === me ? W * 0.25 : W * 0.75) - w / 2; // fixed halves: never overlap
      const top = Math.min(H - bh - 6, cy + r * 0.9);
      const base = top + bh * 0.66, amp = bh * 0.6;
      const col = k === me ? colours.A : colours.B;
      const alpha = synced ? 0.6 : 1;
      // faint baseline, fading at both ends
      const gb = ctx.createLinearGradient(left, 0, left + w, 0);
      gb.addColorStop(0, hexA('#efece1', 0)); gb.addColorStop(0.5, hexA('#efece1', 0.08)); gb.addColorStop(1, hexA('#efece1', 0));
      ctx.strokeStyle = gb; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(left, Math.round(base) + 0.5); ctx.lineTo(left + w, Math.round(base) + 0.5); ctx.stroke();
      const bs = beats[k].filter((t) => t > x1 - 600 && t <= now + 300);
      if (!live(k) || !bs.length) continue;
      const step = 3, pts = []; // fine enough to catch every sharp R spike at full height
      let j = 0;
      for (let t = x1; t <= now; t += step) {
        while (j < bs.length - 1 && bs[j + 1] - t < 260) j++;
        let v = 0;
        for (let q = Math.max(0, j - 1); q <= Math.min(bs.length - 1, j + 1); q++) v += blip(t - bs[q]);
        pts.push([left + (w * (t - x1)) / TRACE_MS, base - v * amp]);
      }
      if (pts.length < 2) continue;
      const trail = (a) => {
        const g = ctx.createLinearGradient(left, 0, left + w, 0);
        g.addColorStop(0, hexA(col, 0)); g.addColorStop(0.35, hexA(col, 0.45 * a * alpha)); g.addColorStop(1, hexA(col, a * alpha));
        return g;
      };
      const path = () => { ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); };
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      path(); ctx.strokeStyle = trail(0.22); ctx.lineWidth = 6; ctx.stroke();   // soft glow
      path(); ctx.strokeStyle = trail(1); ctx.lineWidth = 1.8;
      ctx.shadowColor = col; ctx.shadowBlur = 10; ctx.stroke(); ctx.shadowBlur = 0;
      // the tip flares on each new beat
      const last = bs.filter((t) => t <= now).pop();
      const fresh = last === undefined ? 0 : Math.max(0, 1 - (now - last) / 500);
      const [ex, ey] = pts[pts.length - 1];
      const hr = 8 + 12 * fresh;
      const halo = ctx.createRadialGradient(ex, ey, 0, ex, ey, hr);
      halo.addColorStop(0, hexA(col, (0.5 + 0.5 * fresh) * alpha)); halo.addColorStop(1, hexA(col, 0));
      ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(ex, ey, hr, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = hexA('#ffffff', alpha); ctx.beginPath(); ctx.arc(ex, ey, 1.6 + 1.2 * fresh, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  // ---- heart-rate waves: both heart rates over the last 20 s, each around its
  // own pace, so "same rhythm at different bpm" is visible. Shaded = in-breaths.
  function drawWaves(now, g) {
    const f = fitCanvas($('duoWaves'));
    if (!f) return;
    const { ctx, W, H } = f;
    const span = 20000, x0 = now - span;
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
      const { ts, ys: raw } = hrGrid(k, x0, 250);
      const n = raw.length;
      if (n < 8) continue;
      const ys = smooth(raw, 2.5); // ~0.6 s: takes the jitter off, keeps the breathing waves
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (let i = 0; i < n; i++) { sx += i; sy += ys[i]; sxx += i * i; sxy += i * ys[i]; }
      const kk = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1), cc = (sy - kk * sx) / n;
      const d = ys.map((y, i) => y - (kk * i + cc));
      const sd = Math.sqrt(d.reduce((p, q) => p + q * q, 0) / n);
      const scale = (H * 0.28) / Math.max(sd, 1);
      const col = k === me ? colours.A : colours.B;
      const pts = d.map((v, i) => [X(ts[i]), Math.max(3, Math.min(H - 3, H / 2 - v * scale))]);
      ctx.strokeStyle = col; ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.shadowColor = col; ctx.shadowBlur = 8;
      ctx.beginPath(); curve(ctx, pts); ctx.stroke(); ctx.shadowBlur = 0;
      const [lx, ly] = pts[n - 1];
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
