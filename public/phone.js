// phone.js — reads the fingertip through the camera, finds heartbeats,
// sends them to the server.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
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
  let nativeLens = store.get('nativeLens') || 'wide';
  let lastPreview = 0;
  let haptics = store.get('haptics') !== false; // feel the partner's heartbeat (app only)

  // ---- sound, online sessions only: the partner's heartbeat as a soft
  // "lub-dub", and a chime when the pair reaches sync. With the big screen the
  // phone stays silent (the big screen has its own sound). Browsers only allow
  // sound after a tap, so the audio is switched on by the Start button (or any tap).
  let soundOn = !!room && store.get('sound') !== false;
  let ac = null;
  function ensureAudio() {
    try {
      if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
      if (ac.state === 'suspended') ac.resume();
      // newer iPhones: play even when the ring/silent switch is on silent
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
    } catch (e) {}
  }
  document.addEventListener('pointerdown', () => { if (room) ensureAudio(); }, { once: true });
  function thump() {
    if (!soundOn || !ac) return;
    const t = ac.currentTime;
    for (const [dt, vol] of [[0, 0.9], [0.17, 0.5]]) {               // lub, then a softer dub
      // pitched higher than the big screen's: phone speakers can't play 80 Hz
      for (const [freq, type, v] of [[130, 'sine', 0.7], [260, 'triangle', 0.35]]) {
        const o = ac.createOscillator(), g = ac.createGain();
        o.type = type;
        o.frequency.setValueAtTime(freq * 1.5, t + dt);
        o.frequency.exponentialRampToValueAtTime(freq, t + dt + 0.07);
        g.gain.setValueAtTime(0.0001, t + dt);
        g.gain.exponentialRampToValueAtTime(vol * v, t + dt + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.22);
        o.connect(g); g.connect(ac.destination); o.start(t + dt); o.stop(t + dt + 0.25);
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
      g.gain.exponentialRampToValueAtTime(0.15, t + 0.4 + i * 0.15);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 4);
      o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + 4.1);
    });
  }
  let wasSynced = false;
  let lastFinaleId = null, historyLine = '';

  // what the online session (duo.js) needs from this page
  window.HS = Object.assign(window.HS || {}, {
    player, deviceKey, get room() { return room; },
    setRoom(r) { room = r; params.set('room', r); history.replaceState(null, '', '?' + params.toString()); },
    haptic: () => { if (nativeApp && haptics) toApp({ cmd: 'haptic' }); },
    fingerOn: () => !!(stream && finger),
    start: () => { ensureAudio(); showMeasuring(); startCamera(); },
    thump: () => thump(), chime: () => chime(),
    get started() { return !!stream; },
    guide: null,
  });

  const hello = () => (room ? { type: 'hello', role: 'phone', player, room, key: deviceKey, join: joining || undefined } : { type: 'hello', role: 'phone', player });
  const net = Net(hello, onMessage, (up) => { render(); emit('net', { up }); });
  window.HS.net = net;
  window.HS.rehello = () => net.send(hello());

  function onMessage(m) {
    if (room) {
      if (m.type === 'joined') {
        joining = false;
        if (params.get('join')) { params.delete('join'); history.replaceState(null, '', '?' + params.toString()); }
      }
      if (m.type === 'replaced') { replaced = true; render(); }
      emit('msg', m);
      return; // everything else in an online session is handled by duo.js
    }
    if (m.type === 'guide') guide = m;
    if (m.type === 'coach') { coach = m; coachAt = performance.now(); renderCoach(); }
    if (m.type === 'replaced') { replaced = true; render(); }
    // the other player's heartbeat: felt as a vibration in the iPhone app
    // (only while our own finger is on)
    if (m.type === 'partnerBeat' && stream && finger && nativeApp && haptics) toApp({ cmd: 'haptic' });
    if (m.type === 'coach') {
      wasSynced = !!m.flooded;
      // the round was won: keep it in this phone's history (once per round)
      if (m.finale && m.finale.id !== lastFinaleId && window.Summary) {
        lastFinaleId = m.finale.id;
        Summary.History.add({ ms: m.finale.ms, won: true, mode: 'screen', level: m.level || 'normal' });
        historyLine = Summary.History.line();
      }
      if (!m.finale) historyLine = '';
    }
  }

  function setPlayer(p) {
    player = p;
    if (!room) store.set('player', p);
    params.set('p', p);
    history.replaceState(null, '', '?' + params.toString());
    $('pA').classList.toggle('on', p === 'A');
    $('pB').classList.toggle('on', p === 'B');
    net.send({ type: 'hello', role: 'phone', player: p });
  }
  $('pA').onclick = () => setPlayer('A');
  $('pB').onclick = () => setPlayer('B');
  setPlayer(player);

  async function startCamera() {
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
      cameraError = e;
      render();
      return;
    }
    // phones have several rear lenses, and the browser doesn't always pick the
    // one next to the torch: list them so "Switch camera" can cycle through
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      backCams = devs.filter((d) => !FRONT_CAM.test(d.label));
      if (!backCams.length) backCams = devs;
    } catch (e) {}
    // Pin ONE physical lens. Asked for "the back camera", iPhones (and some
    // Androids) hand over a combined multi-lens camera ("Back Dual Wide / Triple
    // Camera") that swaps lenses by itself as distance and light change, and a
    // fingertip on the glass is exactly what makes it jump to macro / ultra-wide.
    // Each jump restarts the pulse. So on the first start: the lens that last
    // gave a clear pulse if there is one, else the plain main lens.
    if (!triedRememberedLens && !useScreenLight) {
      triedRememberedLens = true;
      const nowLabel = stream.getVideoTracks()[0].label;
      const rem = store.get('lens');
      let idx = rem && rem.label && !rem.screen && !AUTO_CAM.test(rem.label) ? backCams.findIndex((d) => d.label === rem.label) : -1;
      if (idx < 0) idx = mainLensIndex();
      if (idx >= 0 && backCams[idx].label !== nowLabel) { camIndex = idx; return startCamera(); }
      if (idx >= 0) camIndex = idx;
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
    const label = () => `iPhone ${nativeLens === 'ultra' ? 'ultra-wide' : 'main'} camera (app)`;
    // a stand-in for the browser's camera stream, so the rest of the page
    // (tips, coaching, saved lens) works unchanged
    stream = { native: true, getTracks: () => [{ stop() {} }], getVideoTracks: () => [{ label: label(), getCapabilities: () => ({}), applyConstraints: async () => {} }] };
    torch = 'on';
    cameraError = null;
    det.r.reset(); det.g.reset();
    live = false; finger = false;
    $('lens').classList.add('native');
    $('camname').textContent = 'using: ' + label() + ', 60 fps, exposure locks once your finger is on';
    $('camswitch').style.display = nativeStatus && nativeStatus.lenses && nativeStatus.lenses.length > 1 ? '' : 'none';
    toApp({ cmd: 'start', lens: nativeLens });
    nativeOn = true;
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
      if (st.error) { cameraError = new Error(st.error); }
      $('camswitch').style.display = !useScreenLight && st.lenses && st.lenses.length > 1 ? '' : 'none';
      render();
    };
  }

  function showMeasuring() {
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
  if (remLens && remLens.screen) {
    useScreenLight = true;
    document.body.classList.add('screenlight');
    $('screenlight').textContent = 'Back to rear camera + torch';
  }
  $('start').onclick = () => { if (room) ensureAudio(); showMeasuring(); startCamera(); };

  // settings: hear (online only) / feel (iPhone app) the partner's heartbeat
  function renderSoundButtons() {
    $('soundToggle').textContent = `Partner's heartbeat sound: ${soundOn ? 'on' : 'off'}`;
    $('soundToggle').setAttribute('aria-pressed', String(soundOn));
    $('soundToggle').style.display = room ? '' : 'none'; // with the big screen the phone is silent
    $('hapticToggle').textContent = `Partner's heartbeat vibration: ${haptics ? 'on' : 'off'}`;
    $('hapticToggle').setAttribute('aria-pressed', String(haptics));
    $('hapticToggle').style.display = nativeApp ? '' : 'none'; // vibration needs the iPhone app
  }
  $('hapticToggle').onclick = () => { haptics = !haptics; store.set('haptics', haptics); if (haptics) toApp({ cmd: 'haptic' }); renderSoundButtons(); };
  $('soundToggle').onclick = () => { soundOn = !soundOn; store.set('sound', soundOn); ensureAudio(); if (soundOn) thump(); renderSoundButtons(); };
  renderSoundButtons();
  $('camswitch').style.display = 'none';
  $('camswitch').onclick = () => {
    if (nativeApp && !useScreenLight) {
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
  $('screenlight').onclick = () => {
    useScreenLight = !useScreenLight;
    document.body.classList.toggle('screenlight', useScreenLight);
    $('screenlight').textContent = useScreenLight ? 'Back to rear camera + torch' : 'No torch? Use front camera + screen light';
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
  // camera names (English, German, French, Spanish): the front camera, and
  // rear cameras that are not the plain main lens (combined multi-lens
  // cameras that switch by themselves, and the ultra-wide / tele lenses)
  const FRONT_CAM = /front|user|facetime|vorder|avant|frontal|delantera/i;
  const AUTO_CAM = /dual|triple/i; // combined cameras: these switch lenses by themselves
  const OTHER_CAM = /dual|triple|ultra|tele|zoom|macro|depth|infrared|weitwinkel|grand.angle|gran.angular/i;
  const mainLensIndex = () => backCams.findIndex((d) => d.label && !OTHER_CAM.test(d.label));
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
    if (!finger || !nowFinger) { drawWave(); return; }

    rawBatch.push([Math.round((t + net.offset) * 10) / 10, +r.toFixed(2), +g.toFixed(2), +b.toFixed(2)]);

    const br = det.r.push(t, r);
    const bg = det.g.push(t, g);
    // stick with the cleaner channel
    if (det.r.quality > det.g.quality + 0.15) channel = 'r';
    else if (det.g.quality > det.r.quality + 0.15) channel = 'g';
    const beat = channel === 'r' ? br : bg;
    if (beat) onBeat(beat);
    drawWave();
  }

  function onBeat(beat) {
    diag.lastBeatAt = beat.t;
    $('lens').classList.add('beat');
    setTimeout(() => { $('lens').classList.remove('beat'); }, 120);
    // "live" = a few clean, regular beats in a row. Until then the big
    // screen isn't fed, so its heart doesn't twitch on a finger still settling
    const d = current();
    if (!live && beat.bpm && d.quality >= 0.5 && d.ibis.length >= 4 && alignedFor() >= ALIGN_HOLD) live = true;
    if (live && beat.bpm) {
      if (beat.filled) net.send({ type: 'beat', t: beat.filled + net.offset, bpm: beat.bpm, quality: beat.quality, filled: true }); // repaired missed beat
      net.send({ type: 'beat', t: beat.t + net.offset, bpm: beat.bpm, quality: beat.quality });
      if (beat.filled) emit('beat', { t: beat.filled + net.offset, bpm: beat.bpm, quality: beat.quality, filled: true });
      emit('beat', { t: beat.t + net.offset, bpm: beat.bpm, quality: beat.quality });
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
      if (t - diag.movedAt < 1500) fail('still', 'Keep still: rest your hand and the phone on a table or your knee.');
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
    if (now - diag.movedAt < 1500) tip('✋', 'You moved. Rest your hand and phone on a table and keep still.');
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

  const RING_COLOURS = { idle: 'transparent', finding: 'var(--info)', bad: 'var(--warn)', fair: 'var(--info)', good: 'var(--ok)' };
  const CIRC = 2 * Math.PI * 45;
  let lastTipsHtml = '';

  function render() {
    const d = current();
    const a = advise();
    $('bpm').textContent = finger && d.bpm ? Math.round(d.bpm) : '--';
    $('msg').textContent = a.msg;
    const html = a.tips.slice(0, 3).map((t) => `<li class="${t.kind}"><span class="ic" aria-hidden="true"></span><span>${t.text}</span></li>`).join('');
    if (html !== lastTipsHtml) { $('tips').innerHTML = html; lastTipsHtml = html; } // don't flicker
    renderAlign();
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

  let samplesSent = 0;
  setInterval(() => {
    if (rawBatch.length) {
      if (net.connected && !replaced) { net.send({ type: 'samples', data: rawBatch }); samplesSent += rawBatch.length; }
      rawBatch = [];
    }
    const d = current();
    const moved = performance.timeOrigin + performance.now() - diag.movedAt < 1500; // the finger shifted just now
    net.send({ type: 'status', finger, live, moved, bpm: finger && live ? d.bpm : null, quality: finger ? d.quality : 0, torch: useScreenLight ? 'screen' : torch });
    if (room) emit('status', { finger, live, moved, bpm: finger && live ? d.bpm : null, quality: finger ? d.quality : 0 });
    // remember this lens/light once it has given a clear pulse
    if (finger && live && d.quality > 0.6 && track()) {
      const label = track().label;
      const saved = store.get('lens');
      if (!AUTO_CAM.test(label) && (!saved || saved.label !== label || saved.screen !== useScreenLight)) store.set('lens', { label, screen: useScreenLight });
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
    wctx.strokeStyle = '#365442'; wctx.lineWidth = 2.5; wctx.lineJoin = 'round'; wctx.beginPath();
    let first = true;
    for (const s of sig) {
      if (s.t < t0) continue;
      const x = ((s.t - t0) / 5000) * W;
      const y = H - 8 - ((s.v - min) / (max - min)) * (H - 16);
      if (first) { wctx.moveTo(x, y); first = false; } else wctx.lineTo(x, y);
    }
    wctx.stroke();
    // beat markers
    wctx.fillStyle = '#c98a3a';
    for (const bt of current().beats) if (bt >= t0) { wctx.beginPath(); wctx.arc(((bt - t0) / 5000) * W, 6, 3.5, 0, Math.PI * 2); wctx.fill(); }
  }

  // what the big screen says about this player: the bond, what to do now,
  // and a dot per recent breath (green = your heart followed it)
  function renderCoach() {
    const el = $('coach');
    const mine = coach && coach[player];
    const fresh = coach && performance.now() - coachAt < 5000;
    el.classList.toggle('on', !!(mine && fresh && stream && !replaced));
    if (!mine) return;
    el.classList.toggle('sync', !!coach.flooded);
    $('coachbond').textContent = coach.bond + '%';
    $('coachfill').style.width = coach.bond + '%';
    $('coachtext').textContent = mine.text || '';
    $('coachhist').textContent = historyLine;
    const b = Array.isArray(mine.breaths) ? mine.breaths : [];
    $('coachdots').innerHTML = b.length ? '<span>Your breaths</span>' + b.map((g) => `<i class="${g ? 'good' : ''}"></i>`).join('') : '';
  }
  if (!room) setInterval(renderCoach, 1000);

  // breathing guide: the same rhythm as the big screen, from the server clock
  function drawGuide() {
    if (room) return; // the online session draws its own
    const el = $('guide');
    el.style.display = guide.on ? '' : 'none';
    if (guide.on) {
      const ph = breathPhase(guide, net.serverNow());
      $('guidetext').textContent = ph.inhale ? 'breathe in…' : 'breathe out…';
      $('guidefill').style.width = (ph.size * 100).toFixed(1) + '%';
    }
    requestAnimationFrame(drawGuide);
  }
  drawGuide();

  // ---- breathing cues you don't have to watch, so you can close your eyes:
  //  * a soft tone that rises as you breathe in and falls as you breathe out
  //  * a light vibration at each turn between in and out (in the iPhone app:
  //    a few rising taps for "in", two soft taps for "out"; Android: a short buzz)
  // Both follow the same guide clock as the circle. Off by default.
  let cueTone = store.get('cueTone') === true;
  let cueBuzz = store.get('cueBuzz') === true;
  const canBuzz = () => nativeApp || !!navigator.vibrate;
  let tone = null, lastInhale = null;
  function guideNow() { const g = room ? window.HS.guide : guide; return g && g.on ? g : null; }
  function makeTone() {
    ensureAudio();
    if (!ac || tone) return;
    const g = ac.createGain(); g.gain.value = 0; g.connect(ac.destination);
    const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900; lp.connect(g);
    const o1 = ac.createOscillator(), o2 = ac.createOscillator(), g2 = ac.createGain();
    o1.type = 'sine'; o2.type = 'sine'; g2.gain.value = 0.35;
    o1.connect(lp); o2.connect(g2); g2.connect(lp);
    o1.start(); o2.start();
    tone = { g, o1, o2 };
  }
  function cueTick() {
    const g = guideNow();
    const synced = room ? !!(window.HS.synced) : !!wasSynced;
    const on = g && stream && !replaced;
    const ph = on ? breathPhase(g, net.serverNow()) : null;
    if (cueTone && on && !synced) {
      makeTone();
      if (tone) {
        const t = ac.currentTime;
        // pitch follows the breath (a calm fifth on top); volume swells a little with it
        const f = 174 + 88 * ph.size;
        tone.o1.frequency.setTargetAtTime(f, t, 0.08);
        tone.o2.frequency.setTargetAtTime(f * 1.5, t, 0.08);
        tone.g.gain.setTargetAtTime(0.035 + 0.05 * ph.size, t, 0.15);
      }
    } else if (tone) tone.g.gain.setTargetAtTime(0, ac.currentTime, 0.3);
    if (on && !synced) {
      if (lastInhale !== null && ph.inhale !== lastInhale && cueBuzz) {
        if (nativeApp) toApp({ cmd: 'haptic', kind: ph.inhale ? 'in' : 'out' });
        else if (navigator.vibrate) navigator.vibrate(ph.inhale ? [18, 90, 18, 90, 30] : [40, 120, 20]);
      }
      lastInhale = ph.inhale;
    } else lastInhale = null;
  }
  setInterval(cueTick, 50);
  function renderCueButtons() {
    $('cueToneToggle').textContent = `Breathing tone: ${cueTone ? 'on' : 'off'}`;
    $('cueToneToggle').setAttribute('aria-pressed', String(cueTone));
    $('cueBuzzToggle').textContent = `Vibrate at each breath: ${cueBuzz ? 'on' : 'off'}`;
    $('cueBuzzToggle').setAttribute('aria-pressed', String(cueBuzz));
    $('cueBuzzToggle').style.display = canBuzz() ? '' : 'none';
    const both = cueTone || cueBuzz;
    for (const id of ['cuesQuick', 'duoCues']) {
      const b = $(id); if (!b) continue;
      b.setAttribute('aria-pressed', String(both));
      b.querySelector('span').textContent = both ? 'Eyes-closed cues on' : 'Close your eyes?';
    }
  }
  $('cueToneToggle').onclick = () => { cueTone = !cueTone; store.set('cueTone', cueTone); ensureAudio(); renderCueButtons(); };
  $('cueBuzzToggle').onclick = () => { cueBuzz = !cueBuzz; store.set('cueBuzz', cueBuzz); if (cueBuzz && nativeApp) toApp({ cmd: 'haptic', kind: 'in' }); renderCueButtons(); };
  // one tap for both: "close your eyes" turns the tone and the vibration on (or both off)
  for (const id of ['cuesQuick', 'duoCues']) {
    const b = $(id); if (!b) continue;
    b.onclick = () => {
      const on = !(cueTone || cueBuzz);
      cueTone = on; cueBuzz = on && canBuzz();
      store.set('cueTone', cueTone); store.set('cueBuzz', cueBuzz);
      ensureAudio(); renderCueButtons();
    };
  }
  renderCueButtons();
  window.HS.cues = () => cueTone || cueBuzz;

  // ---- the intro: three steps before the first session, shown once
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
    store.set('introSeen', true);
    $('intro').hidden = true;
    document.body.classList.remove('intro-on');
  }
  $('introNext').onclick = () => { if (introStep < 2) { introStep++; renderIntro(); } else closeIntro(); };
  $('introSkip').onclick = closeIntro;
  $('introAgain').onclick = () => { $('settings').close(); showIntro(); };
  if (!store.get('introSeen') && !fakeBpm) showIntro();
})();
