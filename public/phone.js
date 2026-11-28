// phone.js — reads the fingertip through the camera, finds heartbeats,
// sends them to the server.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  let player = params.get('p') === 'B' ? 'B' : 'A';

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
  let wakeLock = null;
  // raw brightness samples, sent in batches so sessions can be re-analysed later
  let rawBatch = [];

  const net = Net(() => ({ type: 'hello', role: 'phone', player }), onMessage, () => render());

  function onMessage(m) {
    if (m.type === 'guide') guide = m;
    if (m.type === 'replaced') { replaced = true; render(); }
  }

  function setPlayer(p) {
    player = p;
    history.replaceState(null, '', `?p=${p}`);
    $('pA').classList.toggle('on', p === 'A');
    $('pB').classList.toggle('on', p === 'B');
    net.send({ type: 'hello', role: 'phone', player: p });
  }
  $('pA').onclick = () => setPlayer('A');
  $('pB').onclick = () => setPlayer('B');
  setPlayer(player);

  async function startCamera() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    torch = 'off';
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: useScreenLight ? 'user' : 'environment' },
          width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 30 },
        },
      });
    } catch (e) {
      $('msg').textContent = 'Camera blocked: ' + e.message + ' (the page must be opened over https)';
      return;
    }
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
    det.r.reset(); det.g.reset();
    keepAwake();
    loop();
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

  $('start').onclick = () => { $('start').style.display = 'none'; startCamera(); };
  $('screenlight').onclick = () => {
    useScreenLight = !useScreenLight;
    document.body.classList.toggle('screenlight', useScreenLight);
    $('screenlight').textContent = useScreenLight ? 'Back to rear camera + torch' : 'No torch? Use front camera + screen light';
    $('start').style.display = 'none';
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
  function processFrame(t) {
    if (!video.videoWidth || t - lastFrameT < 20) return; // rAF fallback: cap ~50 fps
    lastFrameT = t;
    gctx.drawImage(video, 0, 0, grab.width, grab.height);
    const px = gctx.getImageData(0, 0, grab.width, grab.height).data;
    let r = 0, g = 0, b = 0;
    const n = px.length / 4;
    for (let i = 0; i < px.length; i += 4) { r += px[i]; g += px[i + 1]; b += px[i + 2]; }
    r /= n; g /= n; b /= n;
    lastRGB = [r, g, b];

    // a fingertip lit from behind looks almost entirely red
    const nowFinger = r > 40 && r > 1.6 * g && r > 1.6 * b;
    if (nowFinger !== finger) { finger = nowFinger; if (!finger) { det.r.reset(); det.g.reset(); } }
    if (!finger) { drawWave(); return; }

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
    $('heart').classList.add('beat');
    setTimeout(() => $('heart').classList.remove('beat'), 120);
    if (beat.bpm) {
      net.send({ type: 'beat', t: beat.t + net.offset, bpm: beat.bpm, quality: beat.quality });
    }
    render();
  }

  function current() { return det[channel]; }

  function render() {
    const d = current();
    $('bpm').textContent = finger && d.bpm ? Math.round(d.bpm) : '--';
    let msg;
    if (replaced) msg = 'Another phone joined as player ' + player + '. This one has stopped sending.';
    else if (!stream) msg = 'Press start, then cover the back camera AND torch with your fingertip.';
    else if (!finger) msg = useScreenLight ? 'Cover the FRONT camera with your fingertip.' : 'Cover the camera and torch fully with your fingertip.';
    else if (!d.bpm) msg = 'Hold still… finding your pulse';
    else if (d.quality < 0.4) msg = 'Hold still, press lightly';
    else msg = 'Got it ❤';
    $('msg').textContent = msg;
    $('takeback').style.display = replaced ? '' : 'none';
    $('debug').innerHTML =
      `player ${player} · server ${net.connected ? 'connected' : 'DISCONNECTED'} · clock offset ${Math.round(net.offset)} ms (rtt ${net.rtt ?? '-'})<br>` +
      `torch: ${useScreenLight ? 'screen light' : torch} · channel ${channel} · quality ${d.quality.toFixed(2)}<br>` +
      `samples sent ${samplesSent} · rgb ${lastRGB.map((x) => x.toFixed(0)).join(', ')} · finger ${finger}`;
  }

  let samplesSent = 0;
  setInterval(() => {
    if (rawBatch.length) {
      if (net.connected && !replaced) { net.send({ type: 'samples', data: rawBatch }); samplesSent += rawBatch.length; }
      rawBatch = [];
    }
    const d = current();
    net.send({ type: 'status', finger, bpm: finger ? d.bpm : null, quality: finger ? d.quality : 0, torch: useScreenLight ? 'screen' : torch });
    render();
  }, 500);

  function drawWave() {
    const W = wave.width, H = wave.height;
    wctx.fillStyle = '#000'; wctx.fillRect(0, 0, W, H);
    const sig = current().sig;
    if (sig.length < 2) return;
    const t1 = sig[sig.length - 1].t, t0 = t1 - 5000;
    let min = Infinity, max = -Infinity;
    for (const s of sig) if (s.t >= t0) { min = Math.min(min, s.v); max = Math.max(max, s.v); }
    if (max <= min) return;
    wctx.strokeStyle = '#e0245e'; wctx.lineWidth = 2; wctx.beginPath();
    let first = true;
    for (const s of sig) {
      if (s.t < t0) continue;
      const x = ((s.t - t0) / 5000) * W;
      const y = H - 8 - ((s.v - min) / (max - min)) * (H - 16);
      if (first) { wctx.moveTo(x, y); first = false; } else wctx.lineTo(x, y);
    }
    wctx.stroke();
    // beat markers
    wctx.fillStyle = '#fff';
    for (const bt of current().beats) if (bt >= t0) wctx.fillRect(((bt - t0) / 5000) * W - 1, 0, 2, 10);
  }

  // breathing guide: the same rhythm as the big screen, from the server clock
  function drawGuide() {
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
})();
