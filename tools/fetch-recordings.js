// tools/fetch-recordings.js — download every recorded session from a running
// Heart Sync (Cloudflare or local) into recordings/<site>/, skipping ones
// already downloaded in full. Safe to run again and again.
//
//   node tools/fetch-recordings.js https://camhack.lg689.workers.dev
//   node tools/fetch-recordings.js http://localhost:3000 --out=somewhere
//   node tools/fetch-recordings.js <site> --all      download again even if present
//
// Each file is the session's .jsonl as stored, with repeats removed (a page
// may have sent something twice after a reconnect: same sid + seq). The JSON
// index goes next to them as index.json. Format: RECORDINGS.md.
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const site = (args.find((a) => !a.startsWith('--')) || '').replace(/\/$/, '');
const flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
if (!site) { console.log('usage: node tools/fetch-recordings.js <site url> [--out=dir] [--all]'); process.exit(1); }
const out = flags.out || path.join(__dirname, '..', 'recordings', new URL(site).host.replace(/[:]/g, '_'));

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const index = await (await fetch(`${site}/recordings?format=json`)).json();
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index, null, 1));
  let got = 0, skipped = 0, bytes = 0;
  for (const m of index.sessions) {
    const file = path.join(out, m.name + '.jsonl');
    // skip a finished session we already have (no new lines since)
    const doneFile = file + '.done';
    if (!flags.all && fs.existsSync(doneFile) && fs.readFileSync(doneFile, 'utf8') === String(m.lines || m.bytes || '')) { skipped++; continue; }
    const res = await fetch(`${site}/recordings?name=${encodeURIComponent(m.name)}`);
    if (!res.ok) { console.log(`  ${m.name}: HTTP ${res.status}`); continue; }
    const text = await res.text();
    const seen = new Set(), keep = [];
    let repeats = 0;
    for (const line of text.split('\n')) {
      if (!line) continue;
      let e; try { e = JSON.parse(line); } catch (err) { keep.push(line); continue; }
      if (e.sid && e.seq) { const k = e.sid + ':' + e.seq; if (seen.has(k)) { repeats++; continue; } seen.add(k); }
      keep.push(line);
    }
    fs.writeFileSync(file, keep.join('\n') + '\n');
    // a session still being recorded changes again; it is fetched next time too
    const idle = m.last && Date.now() - m.last > 5 * 60000;
    if (idle) fs.writeFileSync(doneFile, String(m.lines || m.bytes || '')); else if (fs.existsSync(doneFile)) fs.unlinkSync(doneFile);
    got++; bytes += text.length;
    console.log(`  ${m.name}.jsonl  ${keep.length} lines${repeats ? `, ${repeats} repeats dropped` : ''}${idle ? '' : '  (still recording)'}`);
  }
  console.log(`${got} downloaded (${(bytes / 1e6).toFixed(1)} MB), ${skipped} already here -> ${path.relative(process.cwd(), out) || out}`);
})().catch((e) => { console.error(e.message); process.exit(1); });
