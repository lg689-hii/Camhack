// start.js — ONE command: starts the server AND a public https tunnel,
// then prints (and opens) the big-screen address.
//   npm run go
//
// Tunnel: tries cloudflared (downloads it on Linux if missing, retries if
// Cloudflare is flaky). If that fails, falls back to localtunnel.
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
process.env.PORT = PORT;
process.env.HS_LAUNCHER = '1';
require('./server.js'); // starts the server in this same process

const CF_LOCAL = path.join(__dirname, 'cloudflared');

function which(cmd) {
  try { return execSync(`command -v ${cmd}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null; } catch { return null; }
}

async function getCloudflared() {
  if (fs.existsSync(CF_LOCAL)) return CF_LOCAL;
  const sys = which('cloudflared');
  if (sys) return sys;
  if (process.platform === 'linux' && process.arch === 'x64') {
    console.log('Downloading cloudflared (one-time)…');
    const url = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64';
    const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error('download failed: ' + res.status);
    fs.writeFileSync(CF_LOCAL, Buffer.from(await res.arrayBuffer()));
    fs.chmodSync(CF_LOCAL, 0o755);
    return CF_LOCAL;
  }
  if (process.platform === 'darwin') console.log('Tip: on a Mac install cloudflared with  brew install cloudflared');
  return null;
}

function tryCloudflared(bin) {
  return new Promise((resolve) => {
    const p = spawn(bin, ['tunnel', '--url', `http://localhost:${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    let done = false;
    const onData = (buf) => {
      // real tunnel addresses look like https://word-word-word.trycloudflare.com
      // (ignore api.trycloudflare.com, which appears in error messages)
      const m = buf.toString().match(/https:\/\/(?!api\.)[a-z0-9]+(?:-[a-z0-9]+)+\.trycloudflare\.com/);
      if (m && !done) { done = true; resolve({ url: m[0], proc: p }); }
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('exit', () => { if (!done) { done = true; resolve(null); } });
    setTimeout(() => { if (!done) { done = true; p.kill(); resolve(null); } }, 30000);
  });
}

async function tryLocaltunnel() {
  try {
    const lt = require('localtunnel');
    const t = await Promise.race([
      lt({ port: Number(PORT) }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), 20000)),
    ]);
    return { url: t.url, lt: true };
  } catch (e) { console.log('localtunnel failed:', e.message); return null; }
}

function banner(url, isLt) {
  const display = `${url}/display`;
  const line = '='.repeat(Math.max(60, display.length + 8));
  console.log(`\n${line}\n  BIG SCREEN:   ${display}\n  Phones: scan the QR codes on that screen\n  Test without phones:  ${display}?sim=1\n${line}`);
  if (isLt) console.log('  (localtunnel shows a "tunnel password" page on first visit: it is this laptop\'s public IP,\n   shown at https://loca.lt/mytunnelpassword)');
  console.log('  Leave this running. Ctrl+C to stop.\n');
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  try { spawn(opener, [display], { stdio: 'ignore', detached: true }).unref(); } catch {}
}

(async () => {
  let bin = null;
  try { bin = await getCloudflared(); } catch (e) { console.log('Could not get cloudflared:', e.message); }
  if (bin) {
    for (let i = 1; i <= 3; i++) {
      console.log(`Starting tunnel (cloudflared, attempt ${i}/3)…`);
      const r = await tryCloudflared(bin);
      if (r) { banner(r.url, false); return; }
    }
  }
  console.log('cloudflared did not work, trying localtunnel…');
  const r = await tryLocaltunnel();
  if (r) { banner(r.url, true); return; }
  console.log(`\nNo tunnel worked. The laptop page still works at http://localhost:${PORT}/display,\nbut phones need https. Try a phone hotspot for the laptop and run again.`);
})();
