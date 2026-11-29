// phone.js — reads the fingertip through the camera, finds heartbeats,
// sends them to the server.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const params = new URLSearchParams(location.search);
  // small saved settings: survive a reload or reopening the page
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('hs.' + k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem('hs.' + k, JSON.stringify(v)); } catch (e) {} },
  };
  // the QR code / URL decides the player; otherwise reuse the last one
  let player = params.get('p') === 'B' ? 'B' : params.get('p') === 'A' ? 'A' : (store.get('player') === 'B' ? 'B' : 'A');
  // online (no big screen): ?room=K7M2. The phones run the session between
  // themselves (duo.js); A created the code, B entered it.
  let room = /^[A-Z0-9]{4,8}$/.test(params.get('room') || '') ? params.get('room') : '';
  // the big screen this phone belongs to (from its QR code: ?m=K7M2); '' = the old shared one
  const match = room ? '' : (/^[A-Z0-9]{4,8}$/.test((params.get('m') || '').toUpperCase()) ? params.get('m').toUpperCase() : '');
  let joining = room && params.get('join') === '1'; // B's first hello: only if someone is waiting
  const deviceKey = store.get('key') || (() => { const k = Math.random().toString(36).slice(2, 12); store.set('key', k); return k; })();
  if (room) document.body.classList.add('online');
  // ?fake=70: a made-up 70 bpm pulse instead of the camera (testing, demos)
  const fakeBpm = Number(params.get('fake')) || 0;
  // tell the online session (duo.js) what is happening on this phone
  const emit = (name, detail) => { try { window.dispatchEvent(new CustomEvent('hs:' + name, { detail })); } catch (e) {} };

  const video = $('video');
  const grab = $('grab');
  const gctx = grab.getContext('2d', { willReadFrequently: true });
  const wave = $('wave');
  const wctx = wave.getContext('2d');

  // two detectors: red and green channel; we use whichever is cleaner
  const det = { r: new PPG.PPGDetector(), g: new PPG.PPGDetector() };
  let channel = 'g';
  let finger = false;
  let torch = 'off';
  let useScreenLight = false;
  let stream = null;
  let lastRGB = [0, 0, 0];
  let guide = { on: false, rate: 6, t0: 0 };
  let replaced = false;
  let coach = null, coachAt = 0; // the big screen's instructions for us
  let wakeLock = null;
  // raw brightness samples, sent in batches so sessions can be re-analysed later
  let rawBatch = [];
  // what the camera sees, for the tips (updated every frame)
  const diag = {
    coverage: 0,      // fraction of the image that looks like a lit fingertip (0..1)
    saturated: 0,     // fraction of pixels blown out to full red
    brightness: 0,    // mean of r, g, b (0..255)
    movedAt: -1e9,    // last time the brightness jumped (finger moved)
    fingerSince: null, // when the finger was put on
    lastBeatAt: -1e9,
  };
  let prevLevel = null;
  let looping = false;
  let cameraError = null;

  // ---- inside the iPhone app: the app runs the camera itself (60 fps,
  // exposure locked once the finger is on) and hands us each frame's average
  // colour. Everything after that (pulse maths, coaching) is unchanged.
  const nativeApp = window.heartSyncNative && window.heartSyncNative.available &&
    window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.heartsync;
  const toApp = (msg) => { try { window.webkit.messageHandlers.heartsync.postMessage(msg); } catch (e) {} };
  let nativeOn = false;           // the app's camera is running for us
  let nativeStatus = null;        // {lens, fps, exposure, iso, shutterMs, torch, lenses}
  const fixedNativeLens = nativeApp && window.heartSyncNative.fixedPulseLens === 'tele';
  let nativeLens = fixedNativeLens ? 'tele' : store.get('nativeLens') || 'wide';
  const pulseLensPlacement = $('pulseLensPlacement');
  if (fixedNativeLens && pulseLensPlacement) pulseLensPlacement.textContent = 'the torch and the camera directly below it';
  let lastPreview = 0;

  // HealthKit reports measured rates. Only the animation/relay clock interpolates beats.
  let health = null, healthNotice = '';
  const freshRate = () => health && Date.now() - health.time < 12000 ? health.bpm : null;
  const supportsHealth = nativeApp && window.heartSyncNative.healthAvailable && !fakeBpm;
  // ---- AirPods helper (iPhone app + AirPods Pro 3, setting "AirPods helper").
  // The camera stays the sensor; the AirPods' heart rate (one number every few
  // seconds, from an Apple Health workout) only helps it:
  //   1. a camera beat whose interval is far from the AirPods' rate is marked
  //      off (not scored), e.g. a missed or doubled beat
  //   2. the number shown follows the AirPods if the camera reads half or
  //      double for a while
  //   3. if the camera loses the pulse (finger slipped), the heart keeps
  //      beating at the AirPods' rate for up to 20 s (bridge beats, not scored)
  //   4. every AirPods reading is recorded ('air'), next to the camera's data
  const air = { on: store.get('airHelper') === true, id: null, bpm: null, time: 0, state: '', msg: '', wrongSince: null, nextBridge: 0 };
  const AIR_FRESH_MS = 15000, BRIDGE_MAX_MS = 20000;
  const airRate = () => (air.bpm && Date.now() - air.time < AIR_FRESH_MS ? air.bpm : null);
  function airStart() {
    if (!supportsHealth || !air.on || air.id || health) return;
    air.id = crypto.randomUUID(); air.state = 'starting'; air.msg = '';
    toApp({ cmd: 'healthStart', id: air.id });
    renderAir();
  }
  function airStop() {
    if (!air.id) return;
    toApp({ cmd: 'healthStop', id: air.id });
    air.id = null; air.state = ''; renderAir();
  }
  function airUpdate(data) {
    if (data.state === 'ended') { air.id = null; air.state = ''; air.msg = data.message || ''; renderAir(); return; }
    if (data.state === 'listening') air.state = 'listening';
    if (data.state === 'sample') {
      const age = Date.now() - data.time;
      if (!Number.isFinite(data.time) || age < -1000 || age >= AIR_FRESH_MS || data.time <= air.time ||
          !Number.isFinite(data.bpm) || data.bpm < 30 || data.bpm > 220) return;
      air.time = data.time; air.bpm = data.bpm; air.state = 'reading';
      net.rec({ type: 'air', player, room, match, bpm: Math.round(data.bpm * 10) / 10, t: Math.round(data.time + net.offset), tl: Math.round(data.time) });
    }
    renderAir();
  }
  function renderAir() {
    const b = $('airToggle');
    if (!b) return;
    b.hidden = !supportsHealth;
    for (const n of document.querySelectorAll('[data-air-note]')) n.hidden = !supportsHealth;
    const r = airRate();
    b.textContent = `AirPods helper: ${air.on ? 'on' : 'off'}` + (air.on && r ? ` · ${Math.round(r)} bpm` : air.on && air.id ? ' · waiting for AirPods' : '') + (air.msg && air.on && !air.id ? ` · ${air.msg}` : '');
    b.setAttribute('aria-pressed', String(air.on));
  }
  if ($('airToggle')) {
    $('airToggle').onclick = () => {
      air.on = !air.on; store.set('airHelper', air.on);
      if (air.on && stream) airStart(); else if (!air.on) airStop();
      renderAir();
    };
    renderAir();
  }
  window.addEventListener('pagehide', () => airStop());
  // 1. is this beat's interval believable, given the AirPods' rate?
  // (breathing moves the rate by up to ~25%, so only clear misses count)
  let lastSentBeatT = null;
  function airOff(t) {
    const r = airRate(), prev = lastSentBeatT;
    lastSentBeatT = t;
    if (!r || prev === null || t - prev > 3000) return false;
    const ratio = 60000 / (t - prev) / r;
    return ratio < 0.68 || ratio > 1.45;
  }
  // 2. the rate to show: the camera's, unless it has been far off the AirPods' for 4 s
  function shownBpm(camBpm) {
    const r = airRate();
    if (!r || !camBpm) { air.wrongSince = null; return camBpm; }
    const ratio = camBpm / r;
    if (ratio > 0.8 && ratio < 1.25) { air.wrongSince = null; return camBpm; }
    const now = Date.now();
    if (air.wrongSince === null) air.wrongSince = now;
    return now - air.wrongSince > 4000 ? r : camBpm;
  }
  function shownBpmNow(b) { return shownBpm(b); }
  // 3. bridge beats while the camera has lost the pulse
  setInterval(() => {
    const r = airRate();
    if (!r || !stream || replaced || health) return;
    const now = performance.timeOrigin + performance.now();
    const since = now - (diag.lastBeatAt || 0);
    if (!diag.lastBeatAt || since < 2500 || since > BRIDGE_MAX_MS) { air.nextBridge = 0; return; }
    if (now < air.nextBridge) return;
    air.nextBridge = now + 60000 / r;
    const beat = { t: now + net.offset, bpm: r, quality: 0, bridge: true, estimated: true, source: 'airpods' };
    net.rec({ type: 'beat', player, room, match, ...beat });
    emit('beat', beat);
  }, 100);

  $('healthStart').hidden = !supportsHealth;
  if (supportsHealth) {
    $('start').textContent = 'Use camera';
    $('healthStart').onclick = () => {
      $('healthConsent').returnValue = '';
      $('healthConsent').showModal();
    };
    $('healthConsent').addEventListener('close', () => {
      if ($('healthConsent').returnValue !== 'start' || health || stream || replaced) return;
      airStop(); // one workout at a time: the Health-only reading replaces the helper
      if (room) ensureAudio();
      healthNotice = '';
      health = { id: crypto.randomUUID(), bpm: null, time: 0, timer: null, listening: false };
      document.body.classList.add('health-reading', 'running');
      $('howto').style.display = 'none';
      $('healthReading').hidden = false;
      for (const button of document.querySelectorAll('[data-end-health]')) button.hidden = false;
      toApp({ cmd: 'healthStart', id: health.id });
      render();
    });
    window.heartSyncNative.healthUpdate = (id, data) => {
      if (air.id && id === air.id) return airUpdate(data); // the AirPods helper (below)
      if (!health || id !== health.id) return;
      if (data.state === 'ended') { endHealth(data.message); return; }
      if (data.state === 'listening') health.listening = true;
      if (data.state === 'sample') {
        const age = Date.now() - data.time;
        if (!Number.isFinite(data.time) || age < -1000 || age >= 12000 || data.time <= health.time ||
            !Number.isFinite(data.bpm) || data.bpm <= 0 || data.bpm > 300) return;
        health.time = data.time;
        health.bpm = data.bpm;
        if (health.timer === null) healthBeat();
      }
      render();
    };
    for (const button of document.querySelectorAll('[data-end-health]')) {
      button.onclick = () => { if ($('settings').open) $('settings').close(); endHealth(); };
    }
    window.addEventListener('pagehide', () => endHealth());
  }

  function healthBeat() {
    const bpm = freshRate();
    if (!bpm || replaced) { if (health) health.timer = null; return; }
    const beat = { type: 'beat', t: net.serverNow(), bpm, quality: 1, estimated: true, source: 'healthkit' };
    net.rec({ ...beat, player, room, match });
    emit('beat', beat);
    health.timer = setTimeout(healthBeat, 60000 / bpm);
  }

  function endHealth(message = '') {
    if (!health) return;
    const { id, timer } = health;
    health = null;
    clearTimeout(timer);
    hideScreenSync();
    toApp({ cmd: 'healthStop', id });
    healthNotice = message;
    document.body.classList.remove('health-reading', 'running');
    $('healthReading').hidden = true;
    $('howto').style.display = '';
    for (const button of document.querySelectorAll('[data-end-health]')) button.hidden = true;
    emit('healthend', {});
    render();
  }

  // ---- sound, online sessions only: the partner's heartbeat as a harmonic
  // tone, and a chime when the pair reaches sync. With the big screen the
  // phone stays silent (the big screen has its own sound). Browsers only allow
  // sound after a tap, so the audio is switched on by the Start button (or any tap).
  let soundOn = !!room && store.get('sound') !== false;
  let ac = null, roomMix = null;
  function ensureAudio() {
    try {
      if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
      if (ac.state === 'suspended') ac.resume();
      if (room && soundOn && !roomMix) roomMix = new SessionSound(ac);
      // newer iPhones: play even when the ring/silent switch is on silent
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
    } catch (e) {}
  }
  document.addEventListener('click', ensureAudio, { once: true });
  let screenMix = null;
  function updateScreenAudio() {
    const route = !room && net.connected && !replaced && performance.now() - coachAt < 5000 && coach?.audio;
    $('enableSessionAudio').hidden = !route || ac?.state === 'running';
    const track = /^[\w.-]+\.(mp3|ogg|wav|m4a)$/i.test(route?.track || '') ? route.track : null;
    if (screenMix && (!route || screenMix.ambient.track !== track)) {
      screenMix.close();
      screenMix = null;
    }
    if (!route || ac?.state !== 'running') return;
    if (!screenMix) screenMix = new SessionSound(ac, track);
    const music = screenMix.ambient;
    if (route.music && !music.on) music.start();
    if (!route.music && music.on) music.stop();
    if (music.on) {
      const ph = guide.on ? breathPhase(guide, net.serverNow() + 800) : null;
      music.update({ guideOn: !!ph, size: ph?.size, inhale: ph?.inhale, bond: coach.bond / 100 });
    }
  }
  $('enableSessionAudio').onclick = ensureAudio;
  setInterval(updateScreenAudio, 150);
  window.addEventListener('pagehide', () => { screenMix?.close(); screenMix = null; coach = null; });
  function playPartnerBeat() {
    if (soundOn && ac) playHeartbeatTone(ac, player === 'A' ? 'B' : 'A');
  }
  function playRoundCue(cue) {
    if (soundOn && ac?.state === 'running') roomMix?.play(cue);
  }
  let wasSynced = false;
  let lastFinaleId = null, historyLine = '';
  const screenSync = $('screenSync');
  let screenSyncTimer = 0;

  function hideScreenSync() {
    if (!screenSyncTimer) return;
    clearTimeout(screenSyncTimer);
    screenSyncTimer = 0;
    screenSync.hidden = true;
    $('screenSyncStatus').textContent = '';
  }
  // a ring of sparks thrown out where the two hearts meet
  const sparks = screenSync && screenSync.querySelector('.screen-sync-sparks');
  if (sparks) sparks.innerHTML = Array.from({ length: 14 }, (_, i) => {
    const a = (i / 14) * Math.PI * 2, r = 110 + (i % 3) * 28;
    return `<i style="--x:${Math.round(Math.cos(a) * r)}px;--y:${Math.round(Math.sin(a) * r)}px;--d:${(i % 4) * 0.05}s"></i>`;
  }).join('');
  if (screenSync) screenSync.onclick = hideScreenSync;
  function playScreenSync(label, sub) {
    if (!screenSync || document.hidden) return;
    if (!screenSync.hidden) {
      hideScreenSync();
      void screenSync.offsetWidth; // restart the merge if the round finishes during the first animation
    }
    $('screenSyncLabel').textContent = label;
    $('screenSyncSub').textContent = sub || '';
    $('screenSyncStatus').textContent = sub ? `${label}. ${sub}` : label;
    screenSync.hidden = false;
    screenSyncTimer = setTimeout(hideScreenSync, 4600);
  }
  if (!room) {
    document.addEventListener('visibilitychange', () => { if (document.hidden) hideScreenSync(); });
    window.addEventListener('pagehide', hideScreenSync);
  }

  // what the online session (duo.js) needs from this page
  window.HS = {
    ...window.HS,
    player, deviceKey, get room() { return room; },
    setRoom(r) { room = r; params.set('room', r); history.replaceState(null, '', '?' + params.toString()); },
    haptic: () => {}, // no vibration anywhere (it shakes the camera and corrupts the reading)
    fingerOn: () => !!freshRate() || !!(stream && finger),
    start: () => { ensureAudio(); showMeasuring(); startCamera(); },
    playPartnerBeat, playRoundCue,
    get started() { return !!stream || !!health; },
    get usingHealth() { return !!health; },
    guide: null,
  };

  // load: a new id each time the page opens (a fresh QR scan, or a reload) and the
  // same on every reconnect, so the big screen can tell "new player" from "back again"
  const pageLoad = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const hello = () => (room ? { type: 'hello', role: 'phone', player, room, key: deviceKey, join: joining || undefined } : { type: 'hello', role: 'phone', player, match, dev: deviceKey, load: pageLoad });
  const net = Net(hello, onMessage, (up) => { if (!up) { coach = null; updateScreenAudio(); hideScreenSync(); } render(); emit('net', { up }); });
  window.HS.net = net;
  net.rec({ type: 'device', page: 'phone', dev: deviceKey, player, room, match, ua: navigator.userAgent, app: !!nativeApp, screen: [screen.width, screen.height, devicePixelRatio], url: location.search });
  window.HS.rehello = () => net.send(hello());

  function onMessage(m) {
    if (m.type === 'replaced') endHealth();
    if (room) {
      if (m.type === 'joined') {
        joining = false;
        if (params.get('join')) { params.delete('join'); history.replaceState(null, '', '?' + params.toString()); }
      }
      if (m.type === 'replaced') { replaced = true; render(); }
      emit('msg', m);
      return; // everything else in an online session is handled by duo.js
    }
    if (m.type === 'guide') {
      guide = m;
      syncGuide();
    }
    if (m.type === 'sessionCue' && !replaced && performance.now() - coachAt < 5000) screenMix?.play(m.cue);
    if (m.type === 'replaced') { replaced = true; hideScreenSync(); render(); }
    if (m.type === 'coach') {
      coach = m;
      coachAt = performance.now();
      updateScreenAudio();
      const enteredSync = m.flooded && !wasSynced;
      wasSynced = !!m.flooded;
      const newFinale = m.finale && m.finale.id !== lastFinaleId;
      // the round was won: keep it in this phone's history (once per round)
      if (newFinale) {
        lastFinaleId = m.finale.id;
        if (window.Summary) {
          Summary.History.add({ ms: m.finale.ms, won: true, mode: 'screen', level: m.level || 'normal' });
          historyLine = Summary.History.line();
        }
      }
      if (!m.finale) historyLine = '';
      showLeaderboard(m);
      renderRoundDone(m, newFinale);
      if (renderCoach() && wasSynced && (enteredSync || newFinale)) {
        if (newFinale) playScreenSync('Synced!', (m[player] && m[player].text) || 'Your hearts beat as one');
        else playScreenSync('In sync', 'Your hearts are beating together. Hold it');
      }
    }
  }

  // the round was won: offer to name it for the leaderboard (either phone can)
  function showLeaderboard(m) {
    const el = $('lbCard');
    if (!el || !window.Leaderboard) return;
    if (!m.finale || replaced || !(stream || health)) { el.hidden = true; delete el.dataset.round; return; }
    const id = `${match || 'screen'}-${m.finale.id}`;
    if (el.dataset.round === id) return; // already shown (or skipped) for this round
    Leaderboard.card(el, { id, ms: m.finale.ms, level: m.level || 'normal', mode: 'screen' });
    el.hidden = false;
  }

  // the round is won: after the sync animation the phone shows the result, the
  // leaderboard and "Start a new round" (asks the big screen, which resets for
  // both phones). It goes away when the big screen starts the next round.
  let roundDoneTimer = 0, roundDoneId = null;
  function renderRoundDone(m, isNew) {
    const el = $('roundDone');
    if (!el) return;
    if (!m.finale || replaced || !(stream || health)) {
      clearTimeout(roundDoneTimer); roundDoneTimer = 0; roundDoneId = null;
      el.classList.remove('on'); el.hidden = true;
      return;
    }
    if (roundDoneId === m.finale.id) return; // already shown (or on its way)
    roundDoneId = m.finale.id;
    $('roundDoneTime').textContent = (m[player] && m[player].text) || 'Your hearts beat as one';
    $('roundDoneHistory').textContent = historyLine;
    const btn = $('newRound');
    btn.disabled = false; btn.textContent = 'Start a new round';
    clearTimeout(roundDoneTimer);
    // let the merge animation play first (it lasts 4.6 s)
    roundDoneTimer = setTimeout(() => {
      roundDoneTimer = 0;
      if (roundDoneId !== m.finale.id) return;
      hideScreenSync();
      el.hidden = false; el.scrollTop = 0;
      requestAnimationFrame(() => el.classList.add('on'));
    }, isNew && !document.hidden ? 4400 : 0);
  }
  $('newRound').onclick = () => {
    const btn = $('newRound');
    btn.disabled = true; btn.textContent = 'Starting…';
    net.send({ type: 'newRound' });
    // nothing came back (big screen gone?): let them try again
    setTimeout(() => { if (!$('roundDone').hidden) { btn.disabled = false; btn.textContent = 'Start a new round'; } }, 4000);
  };

  function setPlayer(p) {
    player = p;
    if (!room) store.set('player', p);
    params.set('p', p);
    history.replaceState(null, '', '?' + params.toString());
    $('playerTag').textContent = `Heart ${p}`;
    $('pA').classList.toggle('on', p === 'A');
    $('pB').classList.toggle('on', p === 'B');
    net.send(hello());
  }
  $('pA').onclick = () => setPlayer('A');
  $('pB').onclick = () => setPlayer('B');
  setPlayer(player);

  async function startCamera() {
    endHealth();
    healthNotice = '';
    if (fakeBpm) return startFake();
    if (nativeApp && !useScreenLight) return startNative();
    if (nativeOn) { toApp({ cmd: 'stop' }); nativeOn = false; $('lens').classList.remove('native'); }
    if (stream) stream.getTracks().forEach((t) => t.stop());
    torch = 'off';
    try {
      const vid = { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 30 } };
      if (useScreenLight) vid.facingMode = { ideal: 'user' };
      else if (camIndex >= 0 && backCams[camIndex]) vid.deviceId = { exact: backCams[camIndex].deviceId };
      else vid.facingMode = { ideal: 'environment' };
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: vid });
    } catch (e) {
      cameraFailed(e);
      return;
    }
    // phones have several rear lenses, and the browser doesn't always pick the
    // one next to the torch: list them so "Switch camera" can cycle through
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      backCams = devs.filter((d) => !/front|user|facetime/i.test(d.label));
      if (!backCams.length) backCams = devs;
    } catch (e) {}
    // first start: go straight to the lens that last gave a clear pulse
    if (!triedRememberedLens) {
      triedRememberedLens = true;
      const rem = store.get('lens');
      const nowLabel = stream.getVideoTracks()[0].label;
      if (rem && !useScreenLight && rem.label && rem.label !== nowLabel) {
        const idx = backCams.findIndex((d) => d.label === rem.label);
        if (idx >= 0) { camIndex = idx; return startCamera(); }
      }
    }
    $('camname').textContent = `using: ${stream.getVideoTracks()[0].label || 'camera'}` + (backCams.length > 1 ? ` (${camIndex + 1 || 1} of ${backCams.length})` : '');
    $('camswitch').style.display = !useScreenLight && backCams.length > 1 ? '' : 'none';
    video.srcObject = stream;
    await video.play().catch(() => {});
    const track = stream.getVideoTracks()[0];
    if (!useScreenLight) {
      try {
        const caps = track.getCapabilities ? track.getCapabilities() : {};
        if (caps.torch) {
          await track.applyConstraints({ advanced: [{ torch: true }] });
          torch = 'on';
        } else torch = 'not supported';
      } catch (e) { torch = 'failed: ' + e.message; }
    }
    cameraError = null;
    video.classList.toggle('mirror', useScreenLight);
    det.r.reset(); det.g.reset();
    keepAwake();
    live = false;
    if (!looping) { looping = true; loop(); } // one frame loop, even if the camera is restarted
  }
  function startNative() {
    if (stream && !stream.native) stream.getTracks().forEach((t) => t.stop());
    const label = () => fixedNativeLens
      ? 'iPhone telephoto camera (app)'
      : `iPhone ${nativeLens === 'ultra' ? 'ultra-wide' : 'main'} camera (app)`;
    // a stand-in for the browser's camera stream, so the rest of the page
    // (tips, coaching, saved lens) works unchanged
    stream = { native: true, getTracks: () => [{ stop() {} }], getVideoTracks: () => [{ label: label(), getCapabilities: () => ({}), applyConstraints: async () => {} }] };
    torch = 'on';
    cameraError = null;
    det.r.reset(); det.g.reset();
    live = false; finger = false;
    $('lens').classList.add('native');
    $('camname').textContent = 'using: ' + label() + ', 60 fps, exposure locks once your finger is on';
    $('camswitch').style.display = !fixedNativeLens && nativeStatus?.lenses?.length > 1 ? '' : 'none';
    toApp({ cmd: 'start', lens: nativeLens });
    nativeOn = true;
    airStart(); // the AirPods helper, if it is switched on
    keepAwake();
    render();
  }
  // a made-up fingertip: a pulse at ~fakeBpm whose rate rises on every
  // in-breath and falls on every out-breath (with the guide when it's on),
  // fed through the real pulse detector
  function startFake() {
    stream = { native: true, getTracks: () => [{ stop() {} }], getVideoTracks: () => [{ label: `made-up pulse (${fakeBpm} bpm)`, getCapabilities: () => ({}), applyConstraints: async () => {} }] };
    torch = 'on'; cameraError = null; live = false;
    det.r.reset(); det.g.reset();
    $('lens').classList.add('native');
    $('camname').textContent = 'using: a made-up pulse (?fake=)';
    let phase = 0, psi = Math.random() * 6, last = performance.now();
    const ownBreath = 3800 + Math.random() * 2600; // ms per breath before following the guide
    clearInterval(startFake.timer);
    startFake.timer = setInterval(() => {
      const now = performance.now(), dt = now - last; last = now;
      const g = window.HS && window.HS.guide && window.HS.guide.on ? window.HS.guide : guide.on ? guide : null;
      // breathing (0..1, 0 = start of an in-breath): its own pace, slowly
      // drawn onto the guide's like a person slowly following the circle (~45 s)
      psi += dt / ownBreath;
      if (g) {
        const period = 60000 / g.rate, target = (net.serverNow() - g.t0) / period;
        const follow = Math.max(0, Math.min(1, (now - (startFake.guideSince ??= now) - 15000) / 30000));
        psi += (dt / period - dt / ownBreath) * follow;
        psi += 0.00004 * follow * dt * Math.sin(2 * Math.PI * (target - psi));
      } else startFake.guideSince = null;
      const breath = ((psi % 1) + 1) % 1;
      const bpm = fakeBpm - 4 * Math.cos(2 * Math.PI * (breath - 0.12)); // peaks late in the in-breath
      phase += (bpm / 60000) * dt;
      const p = phase % 1;
      const pulse = Math.exp(-((p - 0.2) ** 2) / (2 * 0.06 ** 2)) + 0.35 * Math.exp(-((p - 0.5) ** 2) / (2 * 0.08 ** 2));
      const n = () => (Math.random() - 0.5) * 0.25;
      const t = performance.timeOrigin + now;
      handleFrame(t, 190 - 1.6 * pulse + n(), 45 - 0.9 * pulse + n(), 30 + n(), 0.96, 0);
      if (Math.random() < 0.1) $('lens').style.background = `rgb(${190 - Math.round(20 * pulse)}, 30, 25)`;
    }, 33);
    keepAwake();
    render();
  }
  if (nativeApp) {
    window.heartSyncNative.frames = (arr) => {
      if (!nativeOn) return;
      for (const f of arr) handleFrame(f[0], f[1], f[2], f[3], f[4], f[5]);
      // the round preview shows the colour the camera sees (a glowing red fingertip)
      const now = performance.now();
      if (now - lastPreview > 100 && arr.length) {
        lastPreview = now;
        const f = arr[arr.length - 1];
        $('lens').style.background = `rgb(${Math.round(f[1])}, ${Math.round(f[2])}, ${Math.round(f[3])})`;
      }
    };
    window.heartSyncNative.status = (st) => {
      nativeStatus = st;
      if (st.torch) torch = st.torch === 'on' ? 'on' : st.torch === 'none' ? 'not supported' : 'off';
      if (st.error) cameraFailed(new Error(st.error));
      $('camswitch').style.display = !fixedNativeLens && !useScreenLight && st.lenses?.length > 1 ? '' : 'none';
      render();
    };
  }

  function cameraFailed(error) {
    cameraError = error;
    stream = null;
    $('start').style.display = '';
    $('start').textContent = 'Retry camera';
    $('viewer').classList.remove('on');
    document.body.classList.remove('running');
    render();
  }

  function showMeasuring() {
    healthNotice = '';
    $('howto').style.display = 'none';
    $('start').style.display = 'none';
    $('viewer').classList.add('on');
    $('wave').classList.add('on');
    document.body.classList.add('running');
  }

  // the screen must not sleep mid-measurement. The lock is dropped whenever
  // the tab is hidden, so take it again when we come back.
  function keepAwake() {
    if (!navigator.wakeLock || !stream) return;
    navigator.wakeLock.request('screen').then((l) => { wakeLock = l; }).catch(() => {});
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (!wakeLock || wakeLock.released)) keepAwake();
  });

  $('takeback').onclick = () => { replaced = false; net.reconnect(); render(); };

  const remLens = store.get('lens');
  if (!fixedNativeLens && remLens?.screen) {
    useScreenLight = true;
    renderScreenLight();
  }
  $('start').onclick = () => { if (room) ensureAudio(); showMeasuring(); startCamera(); };

  // settings: hear the partner's heartbeat (online only). No vibration: shaking
  // the phone moves the finger on the camera and corrupts the reading.
  function renderSoundButtons() {
    $('soundToggle').textContent = `Partner's heartbeat sound: ${soundOn ? 'on' : 'off'}`;
    $('soundToggle').setAttribute('aria-pressed', String(soundOn));
    $('soundToggle').style.display = room ? '' : 'none'; // with the big screen the phone is silent
  }
  $('soundToggle').onclick = () => { soundOn = !soundOn; store.set('sound', soundOn); ensureAudio(); if (soundOn) playPartnerBeat(); renderSoundButtons(); };
  renderSoundButtons();
  $('camswitch').style.display = 'none';
  $('camswitch').onclick = () => {
    if (nativeApp && !useScreenLight) {
      if (fixedNativeLens) return;
      const lenses = (nativeStatus && nativeStatus.lenses) || ['wide'];
      nativeLens = lenses[(lenses.indexOf(nativeLens) + 1) % lenses.length];
      store.set('nativeLens', nativeLens);
      showMeasuring();
      startNative();
      return;
    }
    if (!backCams.length) return;
    camIndex = (camIndex + 1) % backCams.length;
    showMeasuring();
    startCamera();
  };
  function renderScreenLight() {
    document.body.classList.toggle('screenlight', useScreenLight);
    document.querySelector('meta[name=theme-color]').content = useScreenLight ? '#fff' : '#1f3029';
    $('screenlight').textContent = useScreenLight ? 'Back to rear camera + torch' : 'No torch? Use front camera + screen light';
  }
  $('screenlight').onclick = () => {
    useScreenLight = !useScreenLight;
    renderScreenLight();
    showMeasuring();
    startCamera();
  };

  function loop() {
    const useRVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    const onFrame = (now) => {
      processFrame(performance.timeOrigin + now);
      if (useRVFC) video.requestVideoFrameCallback(onFrame); else requestAnimationFrame(onFrame);
    };
    if (useRVFC) video.requestVideoFrameCallback(onFrame); else requestAnimationFrame(onFrame);
  }

  let lastFrameT = 0;
  let lastFingerSeen = 0;
  let backCams = [];  // rear cameras on this phone
  let camIndex = -1;  // -1 = let the browser choose
  let triedRememberedLens = false;
  let live = false;   // pulse has settled: beats go to the big screen
  const track = () => (stream ? stream.getVideoTracks()[0] : null);
  function processFrame(t) {
    if (!video.videoWidth || t - lastFrameT < 20) return; // rAF fallback: cap ~50 fps
    lastFrameT = t;
    gctx.drawImage(video, 0, 0, grab.width, grab.height);
    const px = gctx.getImageData(0, 0, grab.width, grab.height).data;
    let r = 0, g = 0, b = 0, red = 0, sat = 0;
    const n = px.length / 4, GW = grab.width, GH = grab.height;
    const open = { top: 0, bottom: 0, left: 0, right: 0 }; // uncovered pixels in each half
    for (let i = 0, j = 0; i < px.length; i += 4, j++) {
      const pr = px[i], pg = px[i + 1], pb = px[i + 2];
      r += pr; g += pg; b += pb;
      if (pr > 40 && pr > 1.6 * pg && pr > 1.6 * pb) red++; // this pixel looks like lit skin
      else {
        const x = j % GW, y = (j / GW) | 0;
        if (y < GH / 2) open.top++; else open.bottom++;
        if (x < GW / 2) open.left++; else open.right++;
      }
      if (pr >= 250) sat++;
    }
    r /= n; g /= n; b /= n;
    for (const k in open) open[k] /= n / 2;
    // the front camera is shown mirrored, so its left and right swap on screen
    if (useScreenLight) [open.left, open.right] = [open.right, open.left];
    diag.open = open;
    handleFrame(t, r, g, b, red / n, sat / n);
  }

  // one frame's average colour (from the browser camera above, or from the
  // iPhone app's native camera) -> finger check, pulse detection
  function handleFrame(t, r, g, b, coverage, saturated) {
    lastRGB = [r, g, b];
    diag.coverage = coverage;
    diag.saturated = saturated;
    diag.brightness = (r + g + b) / 3;
    // movement: a pulse changes brightness by well under 1% between frames,
    // a finger shifting changes it by several %
    const level = r + g;
    if (prevLevel !== null && Math.abs(level - prevLevel) > 0.03 * prevLevel) diag.movedAt = t;
    prevLevel = level;

    // a fingertip lit from behind looks almost entirely red, all over the
    // picture (a half-covered lens can still look red on average).
    // Slightly easier to stay on than to get on, so it doesn't flicker.
    const nowFinger = r > 40 && r > 1.6 * g && r > 1.6 * b && diag.coverage > (finger ? 0.6 : 0.8);
    // Grace period: only drop the finger after it has looked wrong for 0.8 s.
    // Before, a single odd frame reset the pulse tracking, which is why it kept
    // "disconnecting". Frames during the grace period are skipped, not fed in.
    if (nowFinger) lastFingerSeen = t;
    if (nowFinger && !finger) { finger = true; diag.fingerSince = t; }
    if (!nowFinger && finger && t - lastFingerSeen > 800) {
      finger = false; diag.fingerSince = null; det.r.reset(); det.g.reset(); live = false;
    }
    checkAlign(t);
    // EVERY frame is recorded, finger on or not (columns: SAMPLE_COLS)
    rawBatch.push([Math.round((t + net.offset) * 10) / 10, +r.toFixed(2), +g.toFixed(2), +b.toFixed(2), +(+coverage || 0).toFixed(3), +(+saturated || 0).toFixed(3), finger && nowFinger ? 1 : 0]);
    if (!finger || !nowFinger) { drawWave(); return; }

    const br = det.r.push(t, r);
    const bg = det.g.push(t, g);
    // stick with the cleaner channel
    if (det.r.quality > det.g.quality + 0.15) channel = 'r';
    else if (det.g.quality > det.r.quality + 0.15) channel = 'g';
    const beat = channel === 'r' ? br : bg;
    if (beat) onBeat(beat);
    drawWave();
  }

  let pulseAnimationTimer;
  function onBeat(beat) {
    diag.lastBeatAt = beat.t;
    if (!reduceMotion.matches) {
      const lens = $('lens');
      lens.classList.add('beat');
      clearTimeout(pulseAnimationTimer);
      pulseAnimationTimer = setTimeout(() => lens.classList.remove('beat'), 300);
    }
    // "live" = the phone has a heart rate (the moment it shows a bpm): from
    // then on every beat goes to the big screen / partner, even while the
    // finger isn't perfectly still
    if (!live && beat.bpm) live = true;
    if (live && beat.bpm) {
      // moved: the brightness jumped (finger or phone shifted) within the last
      // second. Sent as it is and scored anyway (the score drops odd beats by
      // itself); it only drives the "keep still" hints.
      const moved = beat.t - diag.movedAt < 1000;
      // AirPods helper: an interval far from the AirPods' rate isn't scored either
      const offF = beat.filled ? airOff(beat.filled) : false, off = airOff(beat.t);
      const bpm = shownBpm(beat.bpm), a = airRate() ? Math.round(airRate()) : undefined;
      // net.rec: sent now AND kept until the server confirms it is stored
      if (beat.filled) net.rec({ type: 'beat', player, room, match, t: beat.filled + net.offset, bpm, camBpm: beat.bpm, quality: beat.quality, filled: true, moved: moved || offF, airOff: offF || undefined, air: a, ch: channel }); // repaired missed beat
      net.rec({ type: 'beat', player, room, match, t: beat.t + net.offset, bpm, camBpm: beat.bpm, quality: beat.quality, moved: moved || off, airOff: off || undefined, air: a, ch: channel, tl: Math.round(beat.t * 10) / 10 });
      if (beat.filled) emit('beat', { t: beat.filled + net.offset, bpm, quality: beat.quality, filled: true, moved: moved || offF, airOff: offF || undefined });
      emit('beat', { t: beat.t + net.offset, bpm, quality: beat.quality, moved: moved || off, airOff: off || undefined });
    }
    render();
  }

  function current() { return det[channel]; }

  // ---- finger alignment: four checks, in order, that must all pass (and
  // stay passing for ALIGN_HOLD) before the pulse counts and the session
  // starts. Each failing check says what to do about it; only the first
  // failing one is spelled out, so there's always one clear next step.
  const ALIGN_HOLD = 1500;
  const align = { checks: { cover: 'todo', light: 'todo', press: 'todo', still: 'todo' }, hint: '', ok: false, since: null, gap: null };
  const alignedFor = () => (align.ok && align.since !== null ? performance.timeOrigin + performance.now() - align.since : 0);
  function gapSide() {
    // which edge of the picture still shows the room (browser camera only)
    const o = diag.open;
    if (!o || diag.coverage > 0.95) return null;
    const sides = [['top', o.top - o.bottom], ['bottom', o.bottom - o.top], ['left', o.left - o.right], ['right', o.right - o.left]];
    sides.sort((a, b) => b[1] - a[1]);
    return sides[0][1] > 0.18 ? sides[0][0] : null;
  }
  function checkAlign(t) {
    const c = align.checks;
    const lightOn = useScreenLight || torch === 'on';
    let hint = '';
    align.gap = null;
    const fail = (k, h) => { c[k] = 'bad'; if (!hint) hint = h; };
    for (const k in c) c[k] = 'todo';
    // 1. the whole lens is covered by the fingertip
    if (finger) c.cover = 'ok';
    else if (diag.coverage > 0.15) {
      align.gap = gapSide();
      const where = { top: 'up, towards the top of the phone', bottom: 'down a little', left: 'a little to the left', right: 'a little to the right' }[align.gap];
      fail('cover', where ? `Light is getting in at the ${align.gap} edge. Slide your fingertip ${where}.` : 'Almost: centre the pad of your fingertip over the lens so no room shows.');
    } else if (diag.brightness < 25) {
      fail('cover', lightOn ? 'Very dark: you may be pressing too hard. Rest your finger lightly on the lens.' : 'No light behind your finger yet. Cover the lens, and see the light tip below.');
    } else fail('cover', `Rest the pad of your fingertip over the ${useScreenLight ? 'front camera' : 'back camera'}${useScreenLight ? '' : ', covering the torch too'}.`);
    // 2. light is coming through the finger (torch / screen light / a lamp)
    if (c.cover === 'ok') {
      if (lastRGB[0] < 60 && !lightOn) fail('light', 'Your torch is off. Tap "No torch?" below, or point your finger at a bright lamp.');
      else if (!useScreenLight && torch !== 'on' && lastRGB[0] < 110) fail('light', 'Slide your finger so it also covers the torch: its light must shine through your fingertip.');
      else c.light = 'ok';
    }
    // 3. pressure: too light lets light leak and blows out the picture; too hard squeezes the blood away
    if (c.light === 'ok') {
      if (diag.saturated > 0.4) fail('press', 'Press a touch more firmly, so your whole fingertip touches the glass.');
      else if (lastRGB[0] < 80) fail('press', 'Ease off a little: pressing hard squeezes the blood out and hides the pulse.');
      else c.press = 'ok';
    }
    // 4. still
    if (c.press === 'ok') {
      if (t - diag.movedAt < 1500) fail('still', 'Keep still: rest your forearm on the table while you hold the phone.');
      else c.still = 'ok';
    }
    const ok = c.cover === 'ok' && c.light === 'ok' && c.press === 'ok' && c.still === 'ok';
    if (ok && !align.ok) align.since = t;
    if (!ok) align.since = null;
    align.ok = ok;
    align.hint = hint;
  }
  function renderAlign() {
    const el = $('align');
    const show = !!stream && !replaced && !cameraError;
    el.classList.toggle('on', show);
    if (!show) return;
    const held = Math.min(1, alignedFor() / ALIGN_HOLD);
    const done = align.ok && held >= 1;
    let n = 0;
    for (const li of el.querySelectorAll('li')) {
      const st = align.checks[li.dataset.k]; // checks run in order: at most one is 'bad'
      if (st === 'ok') n++;
      li.className = st;
      const txt = st === 'bad' ? align.hint : '';
      const sm = li.querySelector('small');
      if (sm.textContent !== txt) sm.textContent = txt;
    }
    el.classList.toggle('done', done);
    $('alignTitle').textContent = done ? 'Finger lined up ✓' : align.ok ? 'Good, hold it there…' : 'Line up your finger';
    $('alignCount').textContent = `${n} of 4`;
    $('alignHold').style.width = (align.ok ? held * 100 : 0).toFixed(0) + '%';
    // an arrow on the lens towards the uncovered edge
    const ar = $('alignArrow');
    ar.classList.toggle('on', !!align.gap);
    if (align.gap) ar.dataset.side = align.gap;
  }

  // What to tell the person, from what the camera sees. Returns the headline,
  // a few concrete tips, and how the ring should look. The thresholds are
  // first guesses: check them against the recordings from real phones.
  function advise() {
    const d = current();
    const now = performance.timeOrigin + performance.now();
    const tips = [];
    const tip = (ic, text, kind = 'warn') => tips.push({ ic, text, kind });
    const cam = useScreenLight ? 'front camera' : 'camera and torch';

    if (replaced) return { msg: `Another phone joined as player ${player}`, tips: [{ ic: '📱', text: 'This phone has stopped sending. Tap below to use it again.', kind: 'warn' }], ring: 'idle', progress: 0 };
    if (cameraError) {
      tip('🔒', 'Allow camera access when the browser asks. The page must be opened from the https link (the QR code on the big screen).');
      tip('↻', 'If you said no before: reload the page, or allow the camera in the browser\'s site settings.');
      return { msg: 'Camera blocked', tips, ring: 'idle', progress: 0 };
    }
    if (!stream) return { msg: '', tips: [], ring: 'idle', progress: 0 };

    // placing the finger: the checklist (renderAlign) shows what to fix, one step at a time
    if (!finger) {
      if (!useScreenLight && torch !== 'on' && diag.coverage <= 0.15) tip('💡', 'Your torch didn\'t turn on. Hold your finger towards a bright light, or tap "No torch?" below.');
      return { msg: diag.coverage > 0.15 ? 'Almost: cover the whole camera' : diag.brightness < 25 ? 'Too dark to see your pulse' : `Cover the ${cam}`, tips, ring: 'idle', progress: 0, hint: align.hint };
    }
    if (!align.ok && !live) return { msg: 'Adjust your finger', tips, ring: 'idle', progress: 0, hint: align.hint };

    // lined up: what else could make the pulse hard to read?
    const fingerFor = diag.fingerSince ? now - diag.fingerSince : 0;
    if (now - diag.movedAt < 1500) tip('✋', 'You moved. Rest your forearm on the table and keep the phone in your hand.');
    if (fingerFor > 4000 && d.amp < d.minAmp) tip('〰️', 'The pulse is too faint to see. Press slightly firmer, and make sure the torch is under your fingertip.');
    if (!d.bpm && fingerFor > 8000) {
      tip('🔥', 'Cold fingers give a weak pulse: rub your hands together and try again.');
      tip('☝️', 'Try another finger: the index or middle finger usually works best.');
    }
    // quality is held low until 4 intervals are in, so only judge it after that
    const settled = d.bpm && d.ibis.length >= 4;
    if (settled && d.quality < 0.4) tip('🧘', 'Your pulse looks uneven. Keep still and breathe calmly; it settles in a few seconds.');
    if (d.bpm && now - diag.lastBeatAt > 2500 && fingerFor > 3000) tip('👆', 'Lost the pulse. Keep your finger where it was and wait a moment.');

    const found = Math.min(1, d.ibis.length / 4); // how far along finding the pulse is
    if (!settled) {
      if (!tips.length) tip('⏳', alignedFor() < ALIGN_HOLD ? 'Lined up. Hold it there…' : 'Keep still: it takes about 10 seconds.', 'ok');
      return { msg: 'Finding your pulse…', tips, ring: 'finding', progress: Math.max(0.06, found) };
    }
    if (d.quality < 0.4) return { msg: 'Hold still…', tips, ring: 'bad', progress: 1 };
    if (!tips.length) tip('❤', 'Great signal. Keep your finger here and look at the big screen.', 'ok');
    return { msg: d.quality < 0.65 ? 'Got your pulse' : 'Got your pulse ❤', tips, ring: d.quality < 0.65 ? 'fair' : 'good', progress: 1 };
  }

  // a calm screen once everything works: the set-up help (checklist, tips,
  // wave, camera options) hides after 2 s of a good reading, and comes back
  // at once when something needs fixing (CSS: .handset.settled)
  let settledSince = 0;
  function renderSettled(a) {
    const good = !!stream && !replaced && !cameraError && finger && align.ok &&
      (a.ring === 'good' || a.ring === 'fair') && a.tips.every((t) => t.kind === 'ok');
    const now = performance.now();
    if (!good) settledSince = 0; else if (!settledSince) settledSince = now;
    document.body.classList.toggle('settled', good && now - settledSince > 2000);
  }

  const RING_COLOURS = { idle: 'transparent', finding: 'var(--info)', bad: 'var(--warn)', fair: 'var(--info)', good: 'var(--ok)' };
  const CIRC = 2 * Math.PI * 45;
  let lastTipsHtml = '';

  function render() {
    if (health) {
      const bpm = freshRate();
      $('healthBpm').textContent = bpm ? Math.round(bpm) : '—';
      const msg = bpm ? 'Live BPM · Beat timing estimated' : health.listening || health.time
        ? 'Waiting for heart rate. Check the fit of your AirPods and Heart Sync’s heart rate access in Health.'
        : 'Allow heart rate and workout access in Apple Health.';
      $('healthStatus').textContent = msg;
      $('msg').textContent = '';
      $('tips').innerHTML = '';
      lastTipsHtml = '';
      $('debug').textContent = msg;
      if (room) emit('advice', { msg, tip: '', aligned: !!bpm, finger: !!bpm, live: !!bpm, bpm });
      return;
    }
    const d = current();
    const a = advise();
    $('bpm').textContent = finger && d.bpm ? Math.round(shownBpmNow(d.bpm)) : '--';
    $('msg').textContent = a.msg || healthNotice;
    const html = a.tips.slice(0, 3).map((t) => `<li class="${t.kind}"><span class="ic" aria-hidden="true"></span><span>${t.text}</span></li>`).join('');
    if (html !== lastTipsHtml) { $('tips').innerHTML = html; lastTipsHtml = html; } // don't flicker
    renderAlign();
    renderSettled(a);
    if (room) emit('advice', { msg: a.msg, tip: a.hint || (a.tips[0] ? a.tips[0].text : ''), aligned: align.ok, ring: a.ring, finger, live, bpm: finger && d.bpm ? d.bpm : null });
    const fg = $('ringfg');
    fg.style.stroke = RING_COLOURS[a.ring];
    fg.style.strokeDashoffset = (CIRC * (1 - a.progress)).toFixed(1);
    $('takeback').style.display = replaced ? '' : 'none';
    $('debug').innerHTML =
      `player ${player}${room ? ' · online room ' + room : ''} · server ${net.connected ? 'connected' : 'DISCONNECTED'} · clock offset ${Math.round(net.offset)} ms (rtt ${net.rtt ?? '-'})<br>` +
      `torch: ${useScreenLight ? 'screen light' : torch} · channel ${channel} · quality ${d.quality.toFixed(2)}<br>` +
      `signal ${d.amp.toFixed(3)} (min ${d.minAmp}) · coverage ${(diag.coverage * 100).toFixed(0)}% · samples sent ${samplesSent} · rgb ${lastRGB.map((x) => x.toFixed(0)).join(', ')} · finger ${finger}` +
      (nativeOn && nativeStatus ? `<br>app camera: ${nativeStatus.lens} · ${nativeStatus.fps ?? '?'} fps · exposure ${nativeStatus.exposure} · ISO ${nativeStatus.iso ?? '?'} · shutter ${nativeStatus.shutterMs ?? '?'} ms${nativeStatus.error ? ' · ERROR ' + nativeStatus.error : ''}` : '');
  }

  // Recording (RECORDINGS.md): the raw frames go out every half second through
  // net.rec, which keeps them until the server confirms they are stored, so a
  // dropped connection or a server restart loses nothing.
  const SAMPLE_COLS = ['t', 'r', 'g', 'b', 'coverage', 'saturated', 'finger'];
  let samplesSent = 0, lastCamInfo = '';
  setInterval(() => {
    if (health) {
      const bpm = freshRate();
      const status = { type: 'status', source: 'healthkit', estimated: true, finger: !!bpm, live: !!bpm, bpm, quality: bpm ? 1 : 0, moved: false };
      net.rec({ ...status, player, room, match });
      if (room) emit('status', status);
      render();
      return;
    }
    if (rawBatch.length) {
      net.rec({ type: 'samples', player, room, match, cols: SAMPLE_COLS, off: Math.round(net.offset * 10) / 10, rtt: net.rtt, data: rawBatch });
      samplesSent += rawBatch.length;
      rawBatch = [];
    }
    // which camera and settings: recorded whenever they change
    if (stream) {
      const info = JSON.stringify({ label: (stream.getVideoTracks()[0] || {}).label || '', native: !!nativeOn, screenLight: !!useScreenLight, torch, app: nativeOn ? nativeStatus : null });
      if (info !== lastCamInfo) { lastCamInfo = info; net.rec({ type: 'camera', player, room, match, ...JSON.parse(info) }); }
    }
    const d = current();
    const moved = performance.timeOrigin + performance.now() - diag.movedAt < 1500; // the finger shifted just now
    net.rec({ type: 'status', player, room, match, air: airRate() ? Math.round(airRate() * 10) / 10 : null, airState: air.on ? air.state || 'off' : undefined, camBpm: finger && live ? d.bpm : null, finger, live, moved, bpm: finger && live ? shownBpmNow(d.bpm) : null, quality: finger ? d.quality : 0, torch: useScreenLight ? 'screen' : torch, ch: channel, align: align.ok, hint: align.hint || undefined });
    if (room) emit('status', { finger, live, moved, bpm: finger && live ? shownBpmNow(d.bpm) : null, quality: finger ? d.quality : 0 });
    // remember this lens/light once it has given a clear pulse
    if (finger && live && d.quality > 0.6 && track()) {
      const label = track().label;
      const saved = store.get('lens');
      if (!saved || saved.label !== label || saved.screen !== useScreenLight) store.set('lens', { label, screen: useScreenLight });
    }
    render();
  }, 500);

  function drawWave() {
    const W = wave.width, H = wave.height;
    wctx.clearRect(0, 0, W, H);
    const sig = current().sig;
    if (sig.length < 2) return;
    const t1 = sig[sig.length - 1].t, t0 = t1 - 5000;
    let min = Infinity, max = -Infinity;
    for (const s of sig) if (s.t >= t0) { min = Math.min(min, s.v); max = Math.max(max, s.v); }
    if (max <= min) return;
    wctx.strokeStyle = useScreenLight ? '#365442' : '#c4d2c6';
    wctx.lineWidth = 2.5; wctx.lineJoin = 'round'; wctx.beginPath();
    let first = true;
    for (const s of sig) {
      if (s.t < t0) continue;
      const x = ((s.t - t0) / 5000) * W;
      const y = H - 8 - ((s.v - min) / (max - min)) * (H - 16);
      if (first) { wctx.moveTo(x, y); first = false; } else wctx.lineTo(x, y);
    }
    wctx.stroke();
    // beat markers
    wctx.fillStyle = useScreenLight ? '#9c5c1b' : '#efad67';
    for (const bt of current().beats) if (bt >= t0) { wctx.beginPath(); wctx.arc(((bt - t0) / 5000) * W, 6, 3.5, 0, Math.PI * 2); wctx.fill(); }
  }

  // what the big screen says about this player: the bond, what to do now,
  // and a dot per recent breath (green = your heart followed it)
  function renderCoach() {
    const el = $('coach');
    const mine = coach && coach[player];
    const fresh = coach && performance.now() - coachAt < 5000;
    const active = !!(mine && fresh && (stream || health) && !replaced);
    el.classList.toggle('on', active);
    el.classList.toggle('sync', active && !!coach.flooded);
    if (!active || !coach.flooded) hideScreenSync();
    if (!mine) return false;
    $('coachbond').textContent = coach.bond + '%';
    $('coachfill').style.transform = `scaleX(${coach.bond / 100})`;
    $('coachtext').textContent = mine.text || '';
    $('coachhist').textContent = historyLine;
    const b = Array.isArray(mine.breaths) ? mine.breaths : [];
    $('coachdots').innerHTML = b.length ? '<span>Your breaths</span>' + b.map((g) => `<i class="${g ? 'good' : ''}"></i>`).join('') : '';
    return active;
  }
  if (!room) setInterval(renderCoach, 1000);

  // breathing guide: the same rhythm as the big screen, from the server clock
  const guideSection = $('guide');
  const guideText = $('guidetext');
  const guideRing = $('phoneBreathRing');
  let guideFrame = 0;

  function syncGuide() {
    guideSection.hidden = !guide.on;
    if (!guide.on) {
      cancelAnimationFrame(guideFrame);
      guideFrame = 0;
    } else if (!guideFrame) drawGuide();
  }

  function drawGuide() {
    const ph = breathPhase(guide, net.serverNow());
    const phase = ph.inhale ? 'Breathe in…' : 'Breathe out…';
    if (guideText.textContent !== phase) guideText.textContent = phase;
    if (!reduceMotion.matches) guideRing.style.transform = `scale(${(0.62 + 0.38 * ph.size).toFixed(3)})`;
    guideFrame = requestAnimationFrame(drawGuide);
  }

  // The fundamental stays steady while the circle opens and closes the overtones.
  let cueTone = store.get('cueTone') === true;
  const savedVolume = store.get('cueVolume');
  let cueVolume = Number.isFinite(savedVolume) ? Math.max(0, Math.min(100, savedVolume)) : 55;
  let tone = null;
  function guideNow() { const g = room ? window.HS.guide : guide; return g && g.on ? g : null; }

  function makeTone() {
    ensureAudio();
    if (!ac) return;
    const master = ac.createGain();
    master.gain.value = 0;
    master.connect(ac.destination);
    const partials = [1, 2, 3].map(harmonic => {
      const voice = ac.createOscillator();
      const level = ac.createGain();
      voice.frequency.value = 130.8128 * harmonic;
      level.gain.value = harmonic === 1 ? 1 : 0;
      voice.connect(level);
      level.connect(master);
      voice.start();
      return level.gain;
    });
    tone = { master: master.gain, octave: partials[1], fifth: partials[2] };
  }

  function cueTick() {
    const g = guideNow();
    const synced = room ? !!window.HS.synced : wasSynced;
    const audible = cueTone && cueVolume > 0 && g && (stream || freshRate()) && !replaced && !synced;
    if (audible && !tone) makeTone();
    if (!tone) return;
    const now = ac.currentTime;
    if (audible) {
      const { size } = breathPhase(g, net.serverNow());
      tone.octave.setTargetAtTime(0.04 + 0.40 * size, now, 0.018);
      tone.fifth.setTargetAtTime(0.16 * size * size, now, 0.018);
    }
    tone.master.setTargetAtTime(audible ? 0.15 * (cueVolume / 100) ** 2 : 0, now, 0.06);
  }
  setInterval(cueTick, 50);

  const volumeSlider = $('cueVolume');
  volumeSlider.value = cueVolume;
  function showVolume() {
    $('cueVolumeValue').textContent = cueVolume + '%';
    volumeSlider.setAttribute('aria-valuetext', cueVolume + '%');
  }
  volumeSlider.oninput = () => {
    cueVolume = volumeSlider.valueAsNumber;
    showVolume();
    cueTick();
  };
  volumeSlider.onchange = () => store.set('cueVolume', cueVolume);
  showVolume();
  function renderCueButtons() {
    $('cueToneToggle').textContent = `Breathing tone: ${cueTone ? 'on' : 'off'}`;
    $('cueToneToggle').setAttribute('aria-pressed', String(cueTone));
    const both = cueTone;
    for (const id of ['cuesQuick', 'duoCues']) {
      const b = $(id); if (!b) continue;
      b.setAttribute('aria-pressed', String(both));
      b.querySelector('span').textContent = both ? 'Eyes-closed cues on' : 'Close your eyes?';
    }
  }
  $('cueToneToggle').onclick = () => { cueTone = !cueTone; store.set('cueTone', cueTone); ensureAudio(); renderCueButtons(); };
  // one tap: "close your eyes" turns the tone on (or off)
  for (const id of ['cuesQuick', 'duoCues']) {
    const b = $(id); if (!b) continue;
    b.onclick = () => {
      cueTone = !cueTone;
      store.set('cueTone', cueTone);
      ensureAudio(); renderCueButtons();
    };
  }
  renderCueButtons();
  window.HS.cues = () => cueTone;

  // ---- the three-step intro at the start of each session
  let introStep = 0;
  function showIntro() {
    introStep = 0;
    $('intro').hidden = false;
    document.body.classList.add('intro-on');
    renderIntro();
  }
  function renderIntro() {
    const steps = document.querySelectorAll('.intro-step'), dots = document.querySelectorAll('.intro-dots i');
    steps.forEach((el, i) => el.classList.toggle('on', i === introStep));
    dots.forEach((el, i) => el.classList.toggle('on', i === introStep));
    $('introNext').textContent = introStep < steps.length - 1 ? 'Next' : "Let's begin";
  }
  function closeIntro() {
    $('intro').hidden = true;
    document.body.classList.remove('intro-on');
  }
  $('introNext').onclick = () => { if (introStep < 2) { introStep++; renderIntro(); } else closeIntro(); };
  $('introSkip').onclick = closeIntro;
  $('introAgain').onclick = () => { $('settings').close(); showIntro(); };
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) showIntro();
  });
  showIntro();
})();
