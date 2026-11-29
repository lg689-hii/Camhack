# Heart Sync

Two phones, two heartbeats, one bond. CamHack 2026, theme "out of sync". See `PLAN.md` for the plan.

## Run it

### Option 1: Cloudflare (normal use, nothing to run)

Once it's connected (one-time setup below), the app lives at a permanent address like
`https://camhack.lg689.workers.dev` (big screen: `/display`). **Every push to `main` redeploys it automatically** in about a minute.

- Big screen: open `https://…workers.dev/display` on any laptop.
- Recorded sessions: `https://…workers.dev/recordings` (download the `.jsonl` and use the tools below).

**One-time setup** (about 5 minutes, done once by whoever owns the Cloudflare account):
1. Sign up for a free account at https://dash.cloudflare.com.
2. Go to **Workers & Pages** → **Create** → **Import a repository** → connect GitHub → pick **camhack**.
3. Keep the defaults (deploy command `npx wrangler deploy`) → **Deploy**. It reads `wrangler.jsonc`. The address appears on the project page.

The Cloudflare server is `worker/index.js`, and the local one is `server.js`. **They speak the same protocol, so a change to one needs the same change in the other.**

### Option 2: local (offline, or to try changes before pushing)

```bash
npm run go
```

That one command:
- pulls the latest code,
- installs dependencies,
- starts the server,
- opens a public https tunnel (it downloads cloudflared if needed and retries if Cloudflare is flaky, with localtunnel as a fallback),
- prints the big-screen address and opens it.

Leave it running and press Ctrl+C to stop. Recordings go to `recordings/`.

### Using it
1. Open the big screen (`…/display`). The QR codes point to whatever address it was opened on.
2. Each person scans their QR code (A or B), presses **Start** and covers the **back camera and torch** with a fingertip, pressing lightly and holding still.
3. No torch (likely on iPhone)? Tap **"No torch? Use front camera + screen light"** and cover the front camera instead. Weak signal on a phone with several rear lenses? Tap **"Switch camera"** until you're on the lens next to the torch.
4. Each heart lights up on its first detected beat. A ripple travels along that player's filament, which also swells or settles as their heart rate changes. Once both hearts are beating for 3 s, the blue breathing cue starts. Breathe in as the circle grows and out as it shrinks.
5. More of the connection lights up as the bond grows. A **green dot** under your heart and on your phone means your heart rate followed a breath. At a win, the full connection lights up before "IN SYNC" appears. Open **Presenter** for coaching, scoring diagnostics, rhythm graphs, and appearance controls.

The phone page first shows how to hold the finger. Then it shows the live camera view in a circle: it should glow evenly red when the finger is right. The ring around it fills blue while the pulse is being found, then turns green (good signal) or amber (unsteady). Below that are tips for what's wrong, worked out from what the camera sees: lens only partly covered, too dark (pressing too hard, or no light), too bright, finger moving, pulse too faint, cold fingers. A live waveform with beat markers sits underneath, and "Technical details" has the debug numbers.

## Big screen keys

| Key | Does |
|---|---|
| **G** | breathing guide on/off (it also starts by itself; also shown on both phones) |
| **[** / **]** | guide slower / faster (breaths per minute) |
| **M** | heartbeat sound on/off (A on the left speaker, B on the right) |
| **R** | reset the bond to 0 |
| **N** | start a new round: resets the bond and marks the recording |
| **P** | show/hide Presenter |
| **T** | open or toggle the rhythm graphs in Presenter (beats timeline, speed ruler, phase dial) |
| **D** | open or toggle the debug numbers in Presenter (also `?debug=1`) |
| **F** | fullscreen |

## Rhythm graphs (Presenter)

The graphs picture the **tempo** half of the bond:
- **Beats, last 6 seconds:** A's and B's beats on one timeline. Even spacing on both rows means a steady rate, and a green line joins two beats that land within 80 ms of each other.
- **Same speed?** Both heart rates on one ruler. The percentage is the rate match R; the gap turns greener as they get closer.
- **In step?** One lap of the dial is one of A's heartbeats, and A beats at the top. Each dot is one of B's last 10 beats, placed where A was in its lap at that moment. Dots bunched in one place mean the hearts are locked in step (phase lock PLV, the percentage and the arrow's length). Dots spread all round mean they're drifting.

## Tuning without editing code

Every bond setting can be changed in the display URL, for example
`display?sigma=6&cFull=0.8&on=0.85`. See the top of `public/display.js` and `public/bond.js` for the full list. `?guide=6` starts with the guide on at 6 breaths/min, `?autoguide=0` stops it from starting by itself, and `?breath=0` turns off the breathing part of the bond. `?minCorr=0.4&minSwing=1.5` makes the green breath dots easier to get.

## Recordings: tune on real data after the fact

The server records every session: locally to `recordings/<time>.jsonl`, and on Cloudflare at `/recordings`. That includes beats, status, rounds marked with **N**, and the phones' raw camera brightness at ~30 fps. Set `RECORD=0` to turn this off.

```bash
npm run analyse -- recordings/<file>.jsonl                 # bond timeline per round, as the display saw it
npm run analyse -- recordings/<file>.jsonl --sigma=6 --cFull=0.8   # same session, different settings
npm run analyse -- recordings/<file>.jsonl --redetect      # re-run the beat detector on the raw camera data
npm run replay -- recordings/<file>.jsonl --round=2 --loop # play a session back into the big screen
```

## Test without phones

- `…/display?sim=1` opens the simulated preview. **Waiting** freezes both hearts. **First beats** starts A, then B a few seconds later. **Full reveal** gives both players the same rises and falls in heart rate, with resting rates 15 BPM apart, and runs the regular bond meter. **Drop B signal** and **Restore B signal** let you inspect signal loss and recovery. The preview runs in its own tab without connecting to the live session.
- `npm run sim -- A 64` and `npm run sim -- B 78`, in two terminals, run fake phones against a real display. They follow the guide too.
- `npm test` runs the maths tests on synthetic pulse signals and beat trains.

## Lab: one-phone diagnosis (`/lab`)

Open `…/lab` on a single phone. No second phone or big screen is needed.
1. **Camera:** start it. Switch lens, try front camera + screen light, or lock exposure (where the browser allows it).
2. **Live checks:** traffic lights for lens coverage, brightness, red/green clipping, movement and frame rate, plus a live waveform.
3. **30 s test:** keep still. Optionally have someone count your wrist pulse for the same 30 s and enter the count.
4. **Report:** the verdict, either **sensing problem** (the pulse isn't visible in the raw signal, so fix the light, finger or lens, or go native app / clip-on sensor) or **detector problem** (the signal is fine, so fix it in software). It also shows the same recording run through three methods: the current detector, the detector plus spike repair, and a rhythm-based rate (autocorrelation). There are plots of the signal, the spectrum and the raw channels.

Each run is added to a **trials table**, so you can change one thing at a time and compare. **Download recording** saves the raw frames as JSON for offline tuning. The analysis code is in `public/lab-algos.js`, and `node test/test-lab.js` tests it.
