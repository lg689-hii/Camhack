// lab.js — one-phone test bench. Captures the fingertip camera, shows live
// checks, records 30 s and analyses it with lab-algos.js. Needs no server
// connection (works from any https address that serves the files).
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const video = $('video');
  const grab = $('grab');
  const gctx = grab.getContext('2d', { willReadFrequently: true });

  let stream = null, track = null;
  let backCams = [], camIndex = -1, useScreenLight = false;
  let torch = 'off', exposureLocked = false;
  let looping = false;
  const recent = [];            // last ~6 s of frames for live checks
  let recording = null;         // {start, frames}
  const trials = [];
  let lastAnalysis = null, lastFrames = null, lastMeta = null;
  const liveDet = new PPG.PPGDetector();

  // ---------- camera ----------
  async function startCamera() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    torch = 'off'; exposureLocked = false;
    const v = { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 30 } };
    if (useScreenLight) v.facingMode = { ideal: 'user' };
    else if (camIndex >= 0 && backCams[camIndex]) v.deviceId = { exact: backCams[camIndex].deviceId };
    else v.facingMode = { ideal: 'environment' };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: v });
    } catch (e) {
      $('caminfo').textContent = 'Camera blocked: ' + e.message + ' (the page must be opened over https)';
      return;
    }
    track = stream.getVideoTracks()[0];
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      backCams = devs.filter((d) => !/front|user|facetime/i.test(d.label));
      if (!backCams.length) backCams = devs;
    } catch (e) {}
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    if (!useScreenLight) {
      try {
        if (caps.torch) { await track.applyConstraints({ advanced: [{ torch: true }] }); torch = 'on'; }
        else torch = 'not supported by this browser';
      } catch (e) { torch = 'failed: ' + e.message; }
    }
    video.srcObject = stream;
    await video.play().catch(() => {});
    liveDet.reset(); recent.length = 0;
    $('lensBtn').disabled = useScreenLight || backCams.length < 2;
    $('lightBtn').disabled = false;
    $('lockBtn').disabled = !(caps.exposureMode && caps.exposureMode.length);
    $('lockBtn').textContent = 'Lock exposure';
    $('runBtn').disabled = false;
    showCamInfo();
    if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(() => {});
    if (!looping) { looping = true; loop(); }
  }

  function camLabel() { return (track && track.label) || 'camera'; }
  function lightLabel() { return useScreenLight ? 'screen light' : torch === 'on' ? 'torch' : 'no torch'; }
  function showCamInfo() {
    const caps = track && track.getCapabilities ? track.getCapabilities() : {};
    const s = track && track.getSettings ? track.getSettings() : {};
    $('caminfo').innerHTML =
      `lens: ${camLabel()}${backCams.length > 1 && !useScreenLight ? ` (${(camIndex < 0 ? 0 : camIndex) + 1} of ${backCams.length})` : ''}<br>` +
      `light: ${useScreenLight ? 'screen light (front camera)' : 'torch ' + torch} · exposure: ${exposureLocked ? 'LOCKED' : (caps.exposureMode ? 'auto (lockable)' : 'auto (this browser cannot lock it)')}<br>` +
      `${s.width || '?'}×${s.height || '?'} @ ${s.frameRate ? Math.round(s.frameRate) : '?'} fps requested`;
  }

  $('start').onclick = () => { $('start').disabled = true; startCamera(); };
  $('lensBtn').onclick = () => { camIndex = (camIndex + 1) % backCams.length; startCamera(); };
  $('lightBtn').onclick = () => {
    useScreenLight = !useScreenLight;
    document.body.classList.toggle('screenlight', useScreenLight);
    $('lightBtn').textContent = useScreenLight ? 'Back to rear camera + torch' : 'Use front camera + screen light';
    startCamera();
  };
  $('lockBtn').onclick = async () => {
    // freeze the camera's automatic brightness/colour/focus adjustments,
    // which otherwise show up as steps in the signal
    if (!track) return;
    try {
      const caps = track.getCapabilities();
      const s = track.getSettings();
      const adv = {};
      if (caps.exposureMode?.includes('manual')) { adv.exposureMode = 'manual'; if (s.exposureTime) adv.exposureTime = s.exposureTime; }
      if (caps.whiteBalanceMode?.includes('manual')) adv.whiteBalanceMode = 'manual';
      if (caps.focusMode?.includes('manual')) adv.focusMode = 'manual';
      await track.applyConstraints({ advanced: [adv] });
      exposureLocked = !!adv.exposureMode;
      $('lockBtn').textContent = exposureLocked ? 'Exposure locked' : 'Lock not supported';
    } catch (e) { $('lockBtn').textContent = 'Lock failed'; }
    showCamInfo();
  };

  // ---------- frames ----------
  function loop() {
    const rvfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    const next = () => (rvfc ? video.requestVideoFrameCallback(onFrame) : requestAnimationFrame(onFrame));
    function onFrame(now) { processFrame(performance.timeOrigin + now); next(); }
    next();
  }

  let lastT = 0;
  function processFrame(t) {
    if (!video.videoWidth || t - lastT < 15) return;
    lastT = t;
    gctx.drawImage(video, 0, 0, grab.width, grab.height);
    const px = gctx.getImageData(0, 0, grab.width, grab.height).data;
    let r = 0, g = 0, b = 0, red = 0, satR = 0, satG = 0;
    const n = px.length / 4;
    for (let i = 0; i < px.length; i += 4) {
      const pr = px[i], pg = px[i + 1], pb = px[i + 2];
      r += pr; g += pg; b += pb;
      if (pr > 40 && pr > 1.6 * pg && pr > 1.6 * pb) red++;
      if (pr >= 250) satR++;
      if (pg >= 250) satG++;
    }
    const f = [Math.round(t * 10) / 10, +(r / n).toFixed(3), +(g / n).toFixed(3), +(b / n).toFixed(3), +(red / n).toFixed(3), +(satR / n).toFixed(3), +(satG / n).toFixed(3)];
    recent.push(f);
    while (recent.length && recent[0][0] < t - 6000) recent.shift();
    liveDet.push(t, f[2]);
    if (recording) {
      recording.frames.push(f);
      const el = t - recording.start;
      $('progressfill').style.width = Math.min(100, (el / 30000) * 100) + '%';
      $('runmsg').textContent = `Recording… ${Math.max(0, Math.ceil((30000 - el) / 1000))} s left. Keep completely still.`;
      if (el >= 30000) finishRun();
    }
  }

  // ---------- live checks (4x a second) ----------
  function setChk(id, level, text) { const el = $(id); el.className = 'chk ' + level; if (text) el.textContent = text; }
  setInterval(() => {
    if (recent.length < 10) return;
    const last = recent.slice(-30);
    const avg = (k) => last.reduce((s, f) => s + f[k], 0) / last.length;
    const cov = avg(4), sr = avg(5), sg = avg(6), br = (avg(1) + avg(2) + avg(3)) / 3;
    setChk('cCov', cov > 0.8 ? 'good' : cov > 0.5 ? 'warn' : 'bad', `Lens covered ${Math.round(cov * 100)}%`);
    setChk('cBright', br > 25 && br < 230 ? 'good' : 'bad', `Brightness ${Math.round(br)}`);
    setChk('cSatR', sr < 0.2 ? 'good' : sr < 0.6 ? 'warn' : 'bad', `Red clipped ${Math.round(sr * 100)}%`);
    setChk('cSatG', sg < 0.1 ? 'good' : sg < 0.4 ? 'warn' : 'bad', `Green clipped ${Math.round(sg * 100)}%`);
    let jumps = 0;
    for (let i = 1; i < recent.length; i++) {
      const a = recent[i - 1][1] + recent[i - 1][2], c = recent[i][1] + recent[i][2];
      if (Math.abs(c - a) > 0.03 * a) jumps++;
    }
    setChk('cMove', jumps === 0 ? 'good' : jumps < 3 ? 'warn' : 'bad', jumps ? `Movement: ${jumps} jumps` : 'Holding still');
    const tm = LabAlgos.frameTiming(recent);
    setChk('cFps', tm.fps > 24 ? 'good' : tm.fps > 18 ? 'warn' : 'bad', `${tm.fps.toFixed(0)} fps ±${tm.jitterMs.toFixed(0)} ms`);
    $('livebpm').textContent = liveDet.bpm && cov > 0.6 ? `${Math.round(liveDet.bpm)} bpm` : '--';
    drawLive();
  }, 250);

  // ---------- plotting ----------
  function setupCanvas(c) {
    const dpr = window.devicePixelRatio || 1;
    c.width = c.clientWidth * dpr; c.height = c.clientHeight * dpr;
    const ctx = c.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, c.clientWidth, c.clientHeight);
    return { ctx, W: c.clientWidth, H: c.clientHeight };
  }
  // series: [{xs, ys, color, dash}], opts: {x0, x1, y0, y1, marks:[{x, color, h}], bands:[{x, w, color}], yLabels}
  function plot(c, series, opts = {}) {
    const { ctx, W, H } = setupCanvas(c);
    const pad = { l: opts.yLabels ? 30 : 4, r: 4, t: 6, b: 6 };
    let x0 = opts.x0, x1 = opts.x1, y0 = opts.y0, y1 = opts.y1;
    const allX = series.flatMap((s) => s.xs), allY = series.flatMap((s) => s.ys).filter((y) => isFinite(y));
    if (x0 === undefined) x0 = Math.min(...allX); if (x1 === undefined) x1 = Math.max(...allX);
    if (y0 === undefined) y0 = Math.min(...allY); if (y1 === undefined) y1 = Math.max(...allY);
    if (!(y1 > y0)) { y0 -= 1; y1 += 1; }
    const X = (x) => pad.l + ((x - x0) / (x1 - x0 || 1)) * (W - pad.l - pad.r);
    const Y = (y) => H - pad.b - ((y - y0) / (y1 - y0)) * (H - pad.t - pad.b);
    for (const bnd of opts.bands || []) { ctx.fillStyle = bnd.color; ctx.fillRect(X(bnd.x), 0, Math.max(2, X(bnd.x + bnd.w) - X(bnd.x)), H); }
    if (opts.yLabels) {
      ctx.fillStyle = '#6b6f7c'; ctx.font = '10px ui-monospace, monospace'; ctx.strokeStyle = '#1e2029'; ctx.lineWidth = 1;
      for (const yl of opts.yLabels) { ctx.beginPath(); ctx.moveTo(pad.l, Y(yl)); ctx.lineTo(W, Y(yl)); ctx.stroke(); ctx.fillText(String(yl), 2, Y(yl) + 3); }
    }
    for (const s of series) {
      ctx.strokeStyle = s.color; ctx.lineWidth = s.width || 1.6; ctx.setLineDash(s.dash || []);
      ctx.beginPath(); let first = true;
      for (let i = 0; i < s.xs.length; i++) {
        if (!isFinite(s.ys[i])) { first = true; continue; }
        const px = X(s.xs[i]), py = Y(s.ys[i]);
        if (first) { ctx.moveTo(px, py); first = false; } else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const m of opts.marks || []) { ctx.fillStyle = m.color; ctx.fillRect(X(m.x) - 1, 0, 2, m.h || 10); }
  }

  function drawLive() {
    const s = liveDet.sig;
    if (s.length < 5) return;
    const t1 = s[s.length - 1].t;
    const pts = s.filter((p) => p.t > t1 - 5000);
    plot($('liveplot'), [{ xs: pts.map((p) => p.t), ys: pts.map((p) => p.v), color: '#3ecf8e' }], {
      x0: t1 - 5000, x1: t1, marks: liveDet.beats.filter((b) => b > t1 - 5000).map((b) => ({ x: b, color: '#fff' })),
    });
  }

  // ---------- the test ----------
  $('runBtn').onclick = () => {
    if (!stream) return;
    recording = { start: performance.timeOrigin + performance.now(), frames: [] };
    $('runBtn').disabled = true;
    $('report').classList.add('hidden');
  };

  function finishRun() {
    const frames = recording.frames;
    recording = null;
    $('runBtn').disabled = false;
    $('runmsg').textContent = 'Analysing…';
    const count = Number($('refCount').value);
    const ref = count > 0 ? count * 2 : null; // beats in 30 s -> per minute
    const meta = { when: new Date().toISOString(), lens: camLabel(), light: lightLabel(), exposureLocked, ua: navigator.userAgent, referenceBpm: ref };
    setTimeout(() => {
      try {
        const a = LabAlgos.analyse(frames, { referenceBpm: ref });
        lastAnalysis = a; lastFrames = frames; lastMeta = meta;
        showReport(a, frames, ref);
        addTrial(a, meta);
        uploadRun({ format: 'heart-sync-lab-v1', columns: ['t_ms', 'r', 'g', 'b', 'coverage', 'satR', 'satG'], meta, frames, result: labSummary(a) });
        $('runmsg').textContent = 'Done. Change one thing (lens, light, finger, pressure) and run again to compare.';
      } catch (e) {
        $('runmsg').textContent = 'Analysis failed: ' + e.message + '. Was the finger on the camera?';
      }
    }, 30);
  }

  const fmt = (x, d = 1) => (x === null || x === undefined || !isFinite(x) ? '–' : x.toFixed(d));

  function showReport(a, frames, ref) {
    $('report').classList.remove('hidden');
    const h = $('headline'); h.className = a.verdict.level; h.textContent = a.verdict.headline;
    $('problems').innerHTML = a.verdict.problems.map((p) => `<li>⚠️ ${p}</li>`).join('');
    $('notes').innerHTML = a.verdict.notes.map((p) => `<li>${p}</li>`).join('');

    const rows = [['current', '#ff5d6c'], ['repaired', '#3ecf8e'], ['rhythm', '#5aa9ff']];
    $('methods').innerHTML = '<tr><th>Method</th><th>Typical</th><th>Wobble (±)</th><th>Biggest jump</th></tr>' +
      rows.map(([k, c]) => { const m = a.methods[k], s = m.stats; return `<tr><td style="color:${c}">${m.label}</td><td>${fmt(s.median, 0)} bpm</td><td>${fmt(s.sd)} bpm</td><td>${fmt(s.maxJump)} bpm</td></tr>`; }).join('') +
      `<tr><td>Whole-recording spectrum peak</td><td>${fmt(a.ch[a.best].spectralBpm, 0)} bpm</td><td colspan="2">clarity ${fmt(a.ch[a.best].snrDb)} dB (best channel: ${a.best === 'g' ? 'green' : 'red'})</td></tr>` +
      `<tr><td>Clarity per channel</td><td colspan="3">red ${fmt(a.ch.r.snrDb)} dB · green ${fmt(a.ch.g.snrDb)} dB · blue ${fmt(a.ch.b.snrDb)} dB · pulse size ${fmt(a.ch[a.best].pulsePct, 2)}% of brightness</td></tr>`;

    const t0 = frames[0][0];
    const sec = (t) => (t - t0) / 1000;
    const all = rows.flatMap(([k]) => a.methods[k].series.map((s) => s.bpm));
    const lo = Math.max(35, Math.floor((Math.min(...all, ref || 999) - 5) / 10) * 10), hi = Math.min(200, Math.ceil((Math.max(...all, ref || 0) + 5) / 10) * 10);
    const ser = rows.map(([k, c]) => ({ xs: a.methods[k].series.map((s) => sec(s.t)), ys: a.methods[k].series.map((s) => s.bpm), color: c }));
    if (ref) ser.push({ xs: [0, 30], ys: [ref, ref], color: '#ffffff', dash: [4, 4], width: 1 });
    const yl = []; for (let y = lo; y <= hi; y += hi - lo > 60 ? 20 : 10) yl.push(y);
    plot($('bpmplot'), ser, { x0: 0, x1: 30, y0: lo, y1: hi, yLabels: yl });

    const ch = a.ch[a.best];
    const xs = ch.y.map((_, i) => i / ch.fs);
    const fixed = a.corr.log.filter((l) => l.action !== 'ok');
    plot($('sigplot'), [{ xs, ys: ch.y, color: a.best === 'g' ? '#3ecf8e' : '#ff5d6c', width: 1.2 }], {
      x0: 0, x1: xs[xs.length - 1],
      marks: [...a.beats.map((b) => ({ x: sec(b.t), color: '#fff' })), ...fixed.map((l) => ({ x: sec(l.t), color: '#f5b041', h: 22 }))],
      bands: a.scene.jumps.map((j) => ({ x: sec(j) - 0.15, w: 0.3, color: 'rgba(255,93,108,0.35)' })),
    });

    const sp = ch.spectrum;
    plot($('specplot'), [{ xs: sp.freqs.map((f) => f * 60), ys: sp.power, color: '#5aa9ff' }], {
      y0: 0, marks: [{ x: sp.bpm, color: '#fff', h: 130 }], yLabels: null,
    });

    const norm = (k) => { const v = frames.map((f) => f[k]); const mn = Math.min(...v), mx = Math.max(...v); return v.map((x) => (x - mn) / (mx - mn || 1)); };
    plot($('rawplot'), [
      { xs: frames.map((f) => sec(f[0])), ys: norm(1).map((v) => v * 0.48 + 0.52), color: '#ff5d6c', width: 1 },
      { xs: frames.map((f) => sec(f[0])), ys: norm(2).map((v) => v * 0.48), color: '#3ecf8e', width: 1 },
    ], { x0: 0, x1: 30, y0: 0, y1: 1 });

    if (navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.json', { type: 'application/json' })] })) $('shareBtn').classList.remove('hidden');
    $('report').scrollIntoView({ behavior: 'smooth' });
  }

  function addTrial(a, meta) {
    trials.push({ a, meta });
    $('trials').classList.remove('hidden');
    $('trialtable').innerHTML = '<tr><th>#</th><th>Setup</th><th>Clarity</th><th>Current ±</th><th>Repaired ±</th><th>Rhythm ±</th><th>Verdict</th></tr>' +
      trials.map(({ a, meta }, i) => {
        const col = { good: 'var(--good)', warn: 'var(--warn)', bad: 'var(--bad)' }[a.verdict.level];
        return `<tr><td>${i + 1}</td><td>${meta.lens.replace(/camera/i, 'cam')}<br><span class="small">${meta.light}${meta.exposureLocked ? ', exp. locked' : ''}</span></td>` +
          `<td>${fmt(a.ch[a.best].snrDb)} dB</td><td>${fmt(a.methods.current.stats.sd)}</td><td>${fmt(a.methods.repaired.stats.sd)}</td><td>${fmt(a.methods.rhythm.stats.sd)}</td>` +
          `<td style="color:${col}">${a.verdict.level}</td></tr>`;
      }).join('');
  }

  // ---- every Lab run also goes to the server (RECORDINGS.md), kept in
  // localStorage and retried until the server confirms it is stored
  const PENDING = 'hs-lab-pending';
  const labSummary = (a) => { try { return { verdict: a.verdict, best: a.best, snrDb: a.ch[a.best].snrDb, sd: Object.fromEntries(Object.entries(a.methods).map(([k, m]) => [k, m.stats && m.stats.sd])) }; } catch (e) { return null; } };
  const pending = () => { try { return JSON.parse(localStorage.getItem(PENDING) || '[]'); } catch (e) { return []; } };
  const setPending = (list) => { try { if (list.length) localStorage.setItem(PENDING, JSON.stringify(list)); else localStorage.removeItem(PENDING); } catch (e) {} };
  async function postRun(body) {
    const r = await fetch('/upload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'lab', ...body }) });
    if (!r.ok) throw new Error('upload ' + r.status);
  }
  async function uploadRun(body) {
    body.id = body.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    try { await postRun(body); } catch (e) { const list = pending(); list.push(body); setPending(list.slice(-5)); }
  }
  async function retryPending() {
    const list = pending();
    const left = [];
    for (const b of list) { try { await postRun(b); } catch (e) { left.push(b); } }
    setPending(left);
  }
  retryPending(); setInterval(retryPending, 30000);

  function recordingBlob() {
    const body = { format: 'heart-sync-lab-v1', columns: ['t_ms', 'r', 'g', 'b', 'coverage', 'satR', 'satG'], meta: lastMeta, frames: lastFrames };
    return new Blob([JSON.stringify(body)], { type: 'application/json' });
  }
  const fname = () => `lab-${(lastMeta?.when || new Date().toISOString()).replace(/[:.]/g, '-')}.json`;
  $('dlBtn').onclick = () => {
    if (!lastFrames) return;
    const url = URL.createObjectURL(recordingBlob());
    const a = document.createElement('a'); a.href = url; a.download = fname(); a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  $('shareBtn').onclick = async () => {
    if (!lastFrames) return;
    try { await navigator.share({ files: [new File([recordingBlob()], fname(), { type: 'application/json' })], title: 'Heart Sync lab recording' }); } catch (e) {}
  };
})();
