// welcome.js: the phone's title page. Shown when the app is opened without a
// player (from the home screen, or the address typed in). "Scan the code"
// opens the camera, reads the big screen's QR code and joins as A or B.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let stream = null, timer = 0, detector = null, lastBad = 0;

  const say = (text) => { $('scanmsg').textContent = text; };
  // the app shell (and browsers) colour the status bar from this
  const theme = (c) => { const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = c; };

  // a Heart Sync join code is an address ending in /phone?p=A or /phone?p=B
  function joinUrl(text) {
    try {
      const u = new URL(text, location.href);
      const p = u.searchParams.get('p');
      if (/\/phone(\.html)?$/.test(u.pathname) && (p === 'A' || p === 'B') && /^https?:$/.test(u.protocol)) return u.href;
    } catch (e) {}
    return null;
  }

  function loadJsQR() {
    if (window.jsQR) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/jsQR.js'; s.onload = resolve; s.onerror = reject;
      document.head.append(s);
    });
  }

  async function open() {
    $('scanner').hidden = false;
    $('scanner').classList.remove('found');
    document.body.classList.add('scanning');
    theme('#000000');
    say('Point your camera at your code on the big screen');
    try {
      if (!detector && 'BarcodeDetector' in window) {
        try {
          const formats = await BarcodeDetector.getSupportedFormats();
          if (formats.includes('qr_code')) detector = new BarcodeDetector({ formats: ['qr_code'] });
        } catch (e) {}
      }
      if (!detector) await loadJsQR();
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
      });
      const v = $('scanvideo');
      v.srcObject = stream;
      await v.play();
      scan();
    } catch (e) {
      say(e && e.name === 'NotAllowedError'
        ? 'The camera is blocked. Allow camera access for this site, or join by letter below.'
        : "Couldn't open the camera. You can join by letter below.");
    }
  }

  async function scan() {
    const v = $('scanvideo');
    if (!stream) return;
    if (v.readyState >= 2) {
      try {
        let text = null;
        if (detector) {
          const found = await detector.detect(v);
          text = found[0] ? found[0].rawValue : null;
        } else {
          const k = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
          canvas.width = Math.round(v.videoWidth * k); canvas.height = Math.round(v.videoHeight * k);
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const r = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
          text = r ? r.data : null;
        }
        if (text) {
          const url = joinUrl(text);
          if (url) return join(url);
          if (performance.now() - lastBad > 2500) { lastBad = performance.now(); say("That's not a Heart Sync code. Use one of the codes under the hearts."); }
        }
      } catch (e) {}
    }
    timer = setTimeout(scan, 120);
  }

  function stop() {
    clearTimeout(timer);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }

  function join(url) {
    stop();
    if (navigator.vibrate) navigator.vibrate(30);
    $('scanner').classList.add('found');
    say(`Found it: you're Heart ${new URL(url).searchParams.get('p')}`);
    setTimeout(() => { location.href = url; }, 600);
  }

  function close() {
    stop();
    $('scanner').hidden = true;
    document.body.classList.remove('scanning');
    theme('#1f3029');
    if (location.hash === '#scan') history.replaceState(null, '', location.pathname + location.search);
  }

  $('scanOpen').onclick = open;
  $('scanClose').onclick = close;
  for (const b of document.querySelectorAll('[data-join]')) b.onclick = () => { location.href = 'phone?p=' + b.dataset.join; };
  document.addEventListener('visibilitychange', () => { if (document.hidden && stream) close(); });
  if (location.hash === '#scan') open(); // arriving from "Scan the code" elsewhere
})();
