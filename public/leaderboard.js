// leaderboard.js — the optional leaderboard: after a won round, the pair can
// give it a name, and it goes on the board (fastest time to sync, per level).
//   GET  /leaderboard[?level=normal]           -> { entries: [{ id, name, ms, level, mode, at }] }  fastest first
//   POST /leaderboard { id, name, ms, level, mode } -> { ok, rank, entries }   same id again = rename
// Used by the phone (after a round with the big screen, and online) and the big screen.
(() => {
  const LEVEL_LABEL = { gentle: 'Gentle', normal: 'Normal', deep: 'Deep' };
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (ms) => {
    const s = Math.max(1, Math.round(ms / 1000));
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const named = new Map(); // round id -> name given on this device (so a reopened card remembers it)

  async function get(level) {
    try {
      const r = await fetch('leaderboard' + (level ? '?level=' + encodeURIComponent(level) : ''), { cache: 'no-store' });
      if (!r.ok) return [];
      return (await r.json()).entries || [];
    } catch (e) { return []; }
  }
  async function submit(round, name) {
    const r = await fetch('leaderboard', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: round.id, name, ms: Math.round(round.ms), level: round.level || 'normal', mode: round.mode || 'screen' }),
    });
    if (!r.ok) throw new Error(await r.text().catch(() => 'not saved'));
    return r.json();
  }

  // the top of the board as an <ol>; the given round is highlighted
  function listHtml(entries, highlightId, max = 5) {
    if (!entries.length) return '<p class="lb-empty">No named rounds yet. Be the first.</p>';
    let rows = entries.slice(0, max).map((e, i) => row(e, i, highlightId));
    const at = entries.findIndex((e) => e.id === highlightId);
    if (at >= max) rows.push('<li class="lb-gap" aria-hidden="true">…</li>', row(entries[at], at, highlightId));
    return `<ol class="lb-list">${rows.join('')}</ol>`;
  }
  function row(e, i, highlightId) {
    return `<li class="${e.id === highlightId ? 'me' : ''}"><span class="lb-rank">${i + 1}</span><span class="lb-name">${esc(e.name)}</span><span class="lb-time">${fmt(e.ms)}</span></li>`;
  }

  // The card under a won round: "Name this round" (optional), then the board.
  // round = { id, ms, level, mode }. Returns the element; call again for a new round.
  function card(el, round) {
    if (!el) return;
    if (el.dataset.round === round.id) return; // already showing this round
    el.dataset.round = round.id;
    const level = round.level || 'normal';
    const done = named.get(round.id);
    el.innerHTML = `
      <div class="lb-head"><b>Leaderboard</b><span>${LEVEL_LABEL[level] || level} · fastest to sync</span></div>
      <form class="lb-form" ${done ? 'hidden' : ''} autocomplete="off">
        <label for="lbName-${esc(round.id)}">Name this round to put it on the board <small>(optional)</small></label>
        <div class="lb-row">
          <input id="lbName-${esc(round.id)}" name="name" maxlength="24" enterkeyhint="done" placeholder="e.g. The Steady Beats" required>
          <button type="submit">Add</button>
        </div>
        <p class="lb-msg" role="status" aria-live="polite"></p>
      </form>
      <div class="lb-board"></div>
      ${done ? '' : '<button class="lb-skip quiet" type="button">No thanks</button>'}`;
    const board = el.querySelector('.lb-board'), form = el.querySelector('.lb-form'), msg = el.querySelector('.lb-msg');
    const show = (entries) => { board.innerHTML = listHtml(entries, named.has(round.id) ? round.id : null); };
    get(level).then(show);
    const skip = el.querySelector('.lb-skip');
    if (skip) skip.onclick = (e) => { e.stopPropagation(); el.hidden = true; };
    el.onclick = (e) => e.stopPropagation(); // the card sits on tap-to-continue overlays
    form.onsubmit = async (e) => {
      e.preventDefault();
      const name = form.name.value.trim().replace(/\s+/g, ' ');
      if (!name) return;
      const btn = form.querySelector('button');
      btn.disabled = true; msg.textContent = 'Saving…';
      try {
        const r = await submit(round, name);
        named.set(round.id, name);
        form.hidden = true;
        if (skip) skip.remove();
        board.innerHTML = `<p class="lb-saved">“${esc(name)}” is <b>#${r.rank}</b> on the board.</p>` + listHtml(r.entries, round.id);
        form.name.blur();
      } catch (err) {
        msg.textContent = 'Could not save. Check the connection and try again.';
      } finally { btn.disabled = false; }
    };
  }

  window.Leaderboard = { get, submit, card, listHtml, fmt };
})();
