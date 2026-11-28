// summary.js — the card at the end of a session, on the big screen and the
// phones: both heart-rate waves over the WHOLE session, the best stretch
// together, how many breaths each heart followed, and a "Save image" button
// that shares (or downloads) the same card as a picture.
//
//   const tl = new Summary.Timeline();   tl.add(serverTime, C, bond)  once a second
//   Summary.bestStretch(tl.samples)      -> { start, end, seconds } | null
//   Summary.draw(canvas, data)           draws the card (1080 x 1350 by default)
//   Summary.save(canvas, name)           share sheet / download / long-press fallback
//
// data = { title, time, line, history, t0, t1, beats: {A:[...], B:[...]},
//          names: {A, B}, colors: {A, B}, followed: {A:[good, total], B:[...]},
//          stretch, bpm: {A, B}, guide: {on, rate, t0} | null, date }
(function (root) {
  'use strict';
  const Bond = root.Bond || (typeof require !== 'undefined' ? require('./bond.js') : null);
  const TOGETHER = 0.6; // C at or above this counts as "moving together" (same word as the waves card)

  class Timeline {
    constructor() { this.samples = []; }
    reset() { this.samples = []; }
    add(t, C, bond) {
      const s = this.samples;
      if (s.length && t - s[s.length - 1].t < 900) return;
      s.push({ t, C: C === null || C === undefined ? null : Math.round(C * 100) / 100, bond: Math.round((bond || 0) * 100) / 100 });
      if (s.length > 3600) s.shift(); // an hour
    }
  }

  // the longest unbroken stretch with the waves moving together
  function bestStretch(samples, thr = TOGETHER) {
    let best = null, from = null, prev = null;
    const close = (end) => {
      if (from === null) return;
      const sec = Math.round((end - from) / 1000) + 1;
      if (!best || sec > best.seconds) best = { start: from, end, seconds: sec };
      from = null;
    };
    for (const s of samples) {
      const ok = s.C !== null && s.C >= thr;
      if (prev && s.t - prev.t > 2500) close(prev.t); // a gap in the samples breaks the stretch
      if (ok && from === null) from = s.t;
      if (!ok) close(prev ? prev.t : s.t);
      prev = s;
    }
    if (prev) close(prev.t);
    return best && best.seconds >= 3 ? best : null;
  }

  // one person's heart rate over [t0, t1], every 500 ms, around their own
  // moving average (20 s), in units of their own spread: the shape of the waves
  function waveOf(beats, t0, t1) {
    const s = Bond.hrSeries(beats).filter((p) => p.t >= t0 - 15000 && p.t <= t1 + 15000);
    if (s.length < 6) return null;
    const ts = [], ys = [];
    let j = 0;
    for (let t = Math.max(t0, s[0].t); t <= Math.min(t1, s[s.length - 1].t); t += 500) {
      while (j < s.length - 2 && s[j + 1].t <= t) j++;
      const a = s[j], b = s[j + 1];
      ts.push(t); ys.push(a.hr + (b.hr - a.hr) * ((t - a.t) / (b.t - a.t || 1)));
    }
    if (ys.length < 8) return null;
    const half = 20; // samples = 10 s either side
    const d = ys.map((y, i) => {
      let sum = 0, n = 0;
      for (let k = Math.max(0, i - half); k <= Math.min(ys.length - 1, i + half); k++) { sum += ys[k]; n++; }
      return y - sum / n;
    });
    const sd = Math.sqrt(d.reduce((p, q) => p + q * q, 0) / d.length) || 1;
    return { ts, vs: d.map((v) => v / Math.max(sd, 0.8)) };
  }

  const fmtClock = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function heartPath(ctx, cx, cy, s) { // a simple heart, s = width
    const k = s / 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy + k * 0.85);
    ctx.bezierCurveTo(cx - k * 1.25, cy + k * 0.05, cx - k * 0.7, cy - k * 0.95, cx, cy - k * 0.35);
    ctx.bezierCurveTo(cx + k * 0.7, cy - k * 0.95, cx + k * 1.25, cy + k * 0.05, cx, cy + k * 0.85);
    ctx.closePath();
  }

  function draw(canvas, d, size = { w: 1080, h: 1350 }) {
    const W = size.w, H = size.h;
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    const ctx = canvas.getContext('2d');
    const serif = 'Georgia, "Times New Roman", serif', sans = 'system-ui, -apple-system, "Segoe UI", sans-serif';
    const col = d.colors || { A: '#efad67', B: '#e58ea0' };
    const names = d.names || { A: 'A', B: 'B' };
    // background
    const bg = ctx.createRadialGradient(W / 2, H * 0.22, 40, W / 2, H * 0.4, H * 0.9);
    bg.addColorStop(0, '#2c3d33'); bg.addColorStop(0.55, '#16211b'); bg.addColorStop(1, '#0c120f');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    const pad = 72;
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    // two hearts that overlap: the moment
    ctx.globalCompositeOperation = 'lighter';
    for (const [k, dx] of [['A', -26], ['B', 26]]) {
      ctx.fillStyle = col[k]; ctx.globalAlpha = 0.75;
      heartPath(ctx, W / 2 + dx, 150, 120); ctx.fill();
    }
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgba(239,236,225,0.55)'; ctx.font = `600 26px ${sans}`;
    ctx.fillText('HEART SYNC', W / 2, 262);
    ctx.fillStyle = '#efece1'; ctx.font = `italic 104px ${serif}`;
    ctx.fillText(d.title || 'In sync', W / 2, 370);
    ctx.font = `40px ${serif}`;
    if (d.time) ctx.fillText(d.time, W / 2, 432);
    ctx.fillStyle = 'rgba(239,236,225,0.78)'; ctx.font = `28px ${sans}`;
    let y = 482;
    for (const line of [d.line, d.history].filter(Boolean)) { ctx.fillText(line, W / 2, y); y += 42; }

    // ---- the waves, whole session
    const cx0 = pad, cw = W - 2 * pad, cy0 = Math.max(y + 16, 590), ch = 380;
    ctx.fillStyle = 'rgba(255,255,255,0.05)'; roundRect(ctx, cx0, cy0, cw, ch, 28); ctx.fill();
    ctx.textAlign = 'left'; ctx.fillStyle = 'rgba(239,236,225,0.85)'; ctx.font = `600 26px ${sans}`;
    ctx.fillText('Your heart-rate waves', cx0 + 32, cy0 + 50);
    ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(239,236,225,0.55)'; ctx.font = `24px ${sans}`;
    ctx.fillText('the whole session', cx0 + cw - 32, cy0 + 50);
    const px0 = cx0 + 32, pw = cw - 64, py0 = cy0 + 80, ph = ch - 175;
    const t0 = d.t0, t1 = Math.max(d.t1, d.t0 + 1000);
    const X = (t) => px0 + pw * (t - t0) / (t1 - t0);
    if (d.stretch) { // shade the best stretch together
      ctx.fillStyle = 'rgba(122,214,160,0.16)';
      ctx.fillRect(X(d.stretch.start), py0 - 6, Math.max(4, X(d.stretch.end) - X(d.stretch.start)), ph + 12);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(px0, py0 + ph / 2); ctx.lineTo(px0 + pw, py0 + ph / 2); ctx.stroke();
    for (const k of ['B', 'A']) {
      const w = waveOf((d.beats && d.beats[k]) || [], t0, t1);
      if (!w) continue;
      ctx.strokeStyle = col[k]; ctx.lineWidth = 4; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.shadowColor = col[k]; ctx.shadowBlur = 10;
      ctx.beginPath();
      w.ts.forEach((t, i) => { const yy = py0 + ph / 2 - Math.max(-1, Math.min(1, w.vs[i] / 2.4)) * (ph / 2); i ? ctx.lineTo(X(t), yy) : ctx.moveTo(X(t), yy); });
      ctx.stroke(); ctx.shadowBlur = 0;
    }
    ctx.fillStyle = 'rgba(239,236,225,0.5)'; ctx.font = `22px ${sans}`; ctx.textAlign = 'center';
    const step = (t1 - t0) > 6 * 60000 ? 120000 : (t1 - t0) > 2 * 60000 ? 60000 : 30000;
    for (let t = 0; t <= t1 - t0 + 1; t += step) ctx.fillText(fmtClock(t), X(t0 + t), py0 + ph + 40);
    // legend
    ctx.textAlign = 'left'; ctx.font = `24px ${sans}`;
    let lx = px0;
    for (const k of ['A', 'B']) {
      ctx.fillStyle = col[k]; ctx.fillRect(lx, cy0 + ch - 34, 28, 6);
      ctx.fillStyle = 'rgba(239,236,225,0.8)'; ctx.fillText(names[k], lx + 38, cy0 + ch - 24);
      lx += 60 + ctx.measureText(names[k]).width + 30;
    }
    if (d.stretch) { ctx.fillStyle = 'rgba(122,214,160,0.5)'; ctx.fillRect(lx, cy0 + ch - 40, 22, 18); ctx.fillStyle = 'rgba(239,236,225,0.8)'; ctx.fillText('best stretch', lx + 32, cy0 + ch - 24); }

    // ---- three numbers
    const ty = cy0 + ch + 36, tw = (cw - 2 * 24) / 3, th = 190;
    const tiles = [
      ['Best stretch together', d.stretch ? `${d.stretch.seconds} s` : '–', 'waves moving as one'],
      ['Breaths followed', d.followed && d.followed.A && d.followed.A[1] ? `${d.followed.A[0]} of ${d.followed.A[1]}` : '–', names.A],
      ['Breaths followed', d.followed && d.followed.B && d.followed.B[1] ? `${d.followed.B[0]} of ${d.followed.B[1]}` : '–', names.B],
    ];
    tiles.forEach(([label, value, sub], i) => {
      const x = cx0 + i * (tw + 24);
      ctx.fillStyle = 'rgba(255,255,255,0.05)'; roundRect(ctx, x, ty, tw, th, 24); ctx.fill();
      ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(239,236,225,0.6)'; ctx.font = `22px ${sans}`;
      ctx.fillText(label, x + tw / 2, ty + 48);
      ctx.fillStyle = i === 0 ? '#9fe0b8' : col[i === 1 ? 'A' : 'B']; ctx.font = `56px ${serif}`;
      ctx.fillText(value, x + tw / 2, ty + 122);
      if (sub) { ctx.fillStyle = 'rgba(239,236,225,0.45)'; ctx.font = `20px ${sans}`; ctx.fillText(sub, x + tw / 2, ty + 160); }
    });
    // footer
    ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(239,236,225,0.4)'; ctx.font = `22px ${sans}`;
    const bpm = d.bpm && d.bpm.A && d.bpm.B ? ` · hearts at ${Math.round(d.bpm.A)} and ${Math.round(d.bpm.B)} bpm` : '';
    ctx.fillText((d.date || new Date()).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' }) + bpm, W / 2, H - 56);
    return canvas;
  }

  // Share the card as a picture: the share sheet where it can take files
  // (phones), else a download, else show it so it can be long-pressed and saved.
  async function save(canvas, name = 'heart-sync.png') {
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    if (!blob) return 'failed';
    try {
      const file = new File([blob], name, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Heart Sync' });
        return 'shared';
      }
    } catch (e) { if (e && e.name === 'AbortError') return 'cancelled'; }
    const url = URL.createObjectURL(blob);
    const inApp = !!(root.webkit && root.webkit.messageHandlers && root.webkit.messageHandlers.heartsync);
    if (!inApp && 'download' in HTMLAnchorElement.prototype) {
      const a = document.createElement('a'); a.href = url; a.download = name;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      return 'downloaded';
    }
    // last resort: the picture full-screen, to long-press and save
    const box = document.createElement('div');
    box.className = 'summary-save';
    box.innerHTML = '<img alt="Your Heart Sync card"><p>Press and hold the picture to save it</p><button type="button">Done</button>';
    box.querySelector('img').src = url;
    box.querySelector('button').onclick = () => { box.remove(); URL.revokeObjectURL(url); };
    document.body.append(box);
    return 'shown';
  }

  // ---- this phone's own history of sessions (kept on the phone only)
  // entry: { at: Date.now(), ms: time to sync or null, won: bool, mode: 'online'|'solo'|'screen', level }
  const HKEY = 'hs.history';
  const History = {
    list() { try { return JSON.parse(localStorage.getItem(HKEY)) || []; } catch (e) { return []; } },
    add(entry) {
      const l = History.list();
      l.push({ at: Date.now(), ...entry });
      try { localStorage.setItem(HKEY, JSON.stringify(l.slice(-100))); } catch (e) {}
      return l.length;
    },
    // "Your 3rd session · 20 s faster than last time", for the entry just added
    line(list = History.list()) {
      const n = list.length;
      if (!n) return '';
      const cur = list[n - 1];
      const ord = (k) => { const s = ['th', 'st', 'nd', 'rd'], v = k % 100; return k + (s[(v - 20) % 10] || s[v] || s[0]); };
      let text = n === 1 ? 'Your first session' : `Your ${ord(n)} session`;
      const prev = list.slice(0, -1).reverse().find((e) => e.won && e.ms);
      if (cur.won && cur.ms && prev) {
        const d = Math.round((prev.ms - cur.ms) / 1000);
        text += d >= 2 ? ` · ${d} s faster than last time` : d <= -2 ? ` · ${-d} s longer than last time` : ' · as quick as last time';
        const best = Math.min(...list.slice(0, -1).filter((e) => e.won && e.ms).map((e) => e.ms));
        if (cur.ms < best && d >= 2) text += ', your best yet';
      } else if (cur.won && !prev && n > 1) text += ' · your first time in sync';
      return text;
    },
    // for the title page: "3 sessions · best 1:12"
    brief(list = History.list()) {
      if (!list.length) return '';
      const won = list.filter((e) => e.won && e.ms);
      return `${list.length} session${list.length > 1 ? 's' : ''} on this phone` + (won.length ? ` · best ${fmtClock(Math.min(...won.map((e) => e.ms)))}` : '');
    },
  };

  const api = { Timeline, bestStretch, waveOf, draw, save, History, TOGETHER };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Summary = api;
})(typeof window !== 'undefined' ? window : globalThis);
