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
1. Open the big screen (`…/display`). It opens on the title page (*Our lives run out of sync.*) with one QR code per person (on a phone, tap it instead). The codes point to whatever address the screen was opened on. Each code turns into a ✓ when its phone joins, and once both are in, the title page fades into the session. It comes back if a phone drops out. **Skip intro** at the bottom goes straight to the normal page.
2. Each person scans their QR code (A or B). **Every fresh scan starts a new session**: the big screen clears the last round (bond, hold, ending). A phone that only drops out and reconnects (locked screen, lost wifi) carries on where it was; reloading the phone page counts as a new scan.
   Then each person presses **Start** and covers the **back camera and torch** with a fingertip, pressing lightly and holding still.
3. No torch (likely on iPhone)? Tap **"No torch? Use front camera + screen light"** and cover the front camera instead. Weak signal on a phone with several rear lenses? Tap **"Switch camera"** until you're on the lens next to the torch.
4. The step list on the left walks you through **Scan**, **Fingers on**, **Breathe together** and **In sync**. Each heart lights up once its pulse is found: as soon as a phone shows a bpm, its beats go to the big screen and count, even if the finger isn't perfectly still. Once both phones are connected, the page switches to a dark full-screen session view; **Exit ×** (top right) goes back to the normal page. Browsers only allow true fullscreen after a click, so press **Full screen** (or **F**) once to hide the browser bars too. As soon as both hearts are found (1 s), the breathing guide starts by itself. Breathe in as the circle grows and out as it shrinks.
5. There is no countdown: the bond can start building straight away, and after the first breath (10 s at 6 breaths a minute) you get feedback on every breath. A **green dot** under your heart (and on your phone) means your heart rate followed that breath. The line under the circle says what to do next. When the bond drops, it names the cause: someone's finger came off or moved, a weak signal, a heart rate that doesn't show the breathing yet, or who drifted out of the breathing rhythm (from the phones' finger status, signal quality, heart-rate wobble and per-breath results). The meter has milestones (closer, halfway, almost, in sync), and the hearts drift towards each other as the bond grows. At **In sync** they merge into one heart inside the breathing circle.
6. **Hold to win:** reaching *In sync* isn't the end. A ring round the merged heart fills while you stay in sync for 10 s (every level), and drains twice as fast if you drop out, except in the last 3 s: once the ring is that close to full, it fills to the end whatever happens. The screen says *hold it, keep breathing* with a countdown, and the breathing circle keeps going all through the hold. When it's full, the ending shows how long it took and a **summary card**: both heart-rate waves over the whole session with the best stretch together shaded, and how many breaths each heart followed. **Save image** shares the card (phones) or downloads it (computers). **Level** (button, or **L**, or `?level=`) switches between **Gentle**, **Normal** and **Deep**: how high the bond must get, how fast it can rise, and how long to hold it.

**What the score measures:** with the breathing guide on (the normal case), whether each heart rate rises and falls with the guide's rhythm over the last ~20 s (two breaths), and whether the two hearts do it at the same point in the breath. Nothing is given for free: similar heart rates add nothing (`?wRate=0.1` brings back the old 10% bonus), the two hearts must peak within about 55° of a breath of each other for full credit, and the bond falls twice as fast as it rises, so drifting off shows straight away. A perfect match in the waves reaches sync at any gap in heart rate. See `public/bond.js` and `PLAN.md`.

**One heart beats as one:** if the two phones are reading the same pulse (say one person with a finger on each phone), the beats line up beat for beat, and that counts as in sync straight away, breathing or not. The check (`beatLock` in `public/bond.js`): over B's last 16 beats, each lands at the same point of A's beat (within about 40 ms, any constant delay between the phones is fine), the rates are within 3 bpm, and the gap between them only jitters from beat to beat instead of slowly drifting. The bond starts climbing after about 6 matching beats, but stays below *In sync* until the match has held for 7 s more, because two different people drift apart again. Then it counts in full: one heart on both phones reaches *In sync* in about 20 s (plus the usual 10 s hold to win). The catch: two people whose hearts happen to beat in step at almost the same rate can get the same boost while it lasts. In simulations that was about 1 in 100 random pairs winning that way, and a few in 100 getting a brief boost (`test/test-maths.js` checks both cases). `?lock=0` on the big screen (or on the phone that made the code) turns it off.

Under the hearts, a thin glowing cardiogram draws every real beat of both hearts as a heart-monitor trace (on one baseline, in each heart's colour), just for the look. Below it, **Your heart-rate waves** draws both heart rates over the last 20 s, each around its own pace and on its own scale, with the guide's in-breaths shaded. Two hearts at 60 and 80 bpm can still rise and fall together, and that is what the breath part of the bond scores. In guide mode, the timing gets full credit up to `maxLag` (2 s by default) or 55° of a breath, whichever is smaller. Credit then fades to zero at 120°. In classic mode, the correlation looks for the best offset up to `maxLag` or 15% of a breath, whichever is smaller. `?maxLag=0` removes the delay allowance. The same setting works on the big screen, on the phone, and in `npm run analyse -- file.jsonl --maxLag=0`.

### No big screen? Connect online

Two phones can do a whole session on their own, wherever the two people are. On the title page, tap **Connect online**:
- **Create a code**: you get a 4-character code (e.g. `K7M2`) to send to your partner (**Share invite** sends a link that joins directly).
- **Enter a code**: type in your partner's code and tap **Join**.

Both phones then show the normal pulse reader with the code on top. Once your pulse is found and your partner is in, the phone switches to the session view: both hearts (you on the left), the breathing circle, the sync ring, both heart rates, your breath dots, the coaching line, the heart-rate waves and a few numbers (rates apart, moving together, breathing pace, time). The camera shrinks to a small lens in the corner and keeps reading; if your finger slips, a bar at the bottom says what to fix. You hear (and in the iPhone app feel) your partner's heartbeat. At **In sync** the hearts glide together and merge in a burst of light, then the ending shows how long it took; **Breathe again** starts a new round on both phones.

How it works: the phones join a private room on the same server (`server.js` / `worker/index.js`) and pass each other their beats. The phone that made the code runs the session the way the big screen does (same bond maths, guide, per-breath feedback, ending; `public/duo.js`) and sends the result to the other phone a few times a second. A code is free again once both phones have left.

**If a phone drops out** (locked, lost signal, page reloaded), the session **pauses** on both phones ("Paused, waiting for your partner") and carries on where it left off, with the bond, the hold, the time and the breaths kept, once both are back with a pulse. The phone that made the code also keeps the session in the browser's session storage, so even reloading its page resumes it.

**Difficulty:** settings (on the phone that made the code) → **Difficulty**: Gentle, Normal or Deep. The other phone shows which one.

### Practice alone

**Practice alone** on the title page starts the online session with a made-up practice partner on your own phone. Its heart rate rises and falls with its breathing, and it starts following the breathing circle after about 20 seconds. The practice partner's pulse responds about 1.5 s after each breath, and the score uses the same delay allowance as the big screen. Use it to learn the finger placement and the breathing before roping someone in. With `&fake=66` added to the address it plays by itself, as a demo.

### Before, during and after a session (phones)

- **Intro:** three steps each time you open a session (finger on, breathe with the circle, watch the hearts meet). Tap **Skip** to go straight to the session, or replay it from Settings → **Show the intro again**.
- **Eyes-closed cues:** the **Close your eyes?** button in the breathing guide (or the eye icon in the online session) turns on a soft tone that rises as you breathe in and falls as you breathe out (Settings → **Breathing cues**). There is no vibration anywhere: shaking the phone moves the finger on the camera and corrupts the reading. Then you can close your eyes and relax instead of watching the circle.
- **History:** each phone keeps its own sessions (on the phone only). The ending says e.g. *Your 3rd session · 20 s faster than last time*, and the title page shows how many sessions and the best time.

**Testing without fingers:** add `&fake=70` to a phone address for a made-up 70 bpm pulse (fed through the real detector) whose breathing slowly starts following the guide, e.g. `phone?room=TEST&p=A&fake=64` and `phone?room=TEST&p=B&join=1&fake=78` in two browser windows.

### The hearts look in sync, even at different heart rates

Two people almost never have the same heart rate, so if each heart picture just jumped on its own beats, two "synced" hearts at 64 and 78 bpm would still look out of step. `public/hearts-fx.js` (`HeartClock`) drives each picture with a smooth oscillator instead: at first it follows its own real beats (it predicts the next beat, so it doesn't lag behind the network either); only once the bond is high (above ~40%) are they pulled, gently and at most halfway, towards one shared rhythm at the average of the two rates (Kuramoto-style coupling), with no jumps or skipped beats. At **In sync** they beat as one. The heartbeat sound follows the pictures. The bpm numbers and all the maths always use the real beats. `test/test-fx.js` checks this.

The same file draws the effects on a canvas behind the hearts, on the big screen and on the phones: a soft glow that swells with each beat and breath, light threads between the hearts that are loose and faint at first and pull tight and bright as the bond grows, a spark that travels to the other heart on every beat (a flash when two meet in the middle), ripples, and the merge: a shockwave, a flash and a burst of light, then light orbiting the merged heart. Heart B wears the partner colour of the chosen heart colour and turns into A's colour as they merge. All of it is off with the system's *reduce motion* setting.

**Opening the app on a phone** (from the home-screen icon, or typing the address) shows the title page with **Scan the code**: it opens the camera, reads one of the big screen's QR codes and joins as A or B. Below it, **Connect online** is for when there's no big screen (see above). Scanning the code with the phone's own camera app works too and skips the title page. The big-screen page opened on a phone also offers **Scan the code on the big screen**. QR reading uses the browser's built-in detector where there is one, otherwise `public/vendor/jsQR.js` (loaded only when the scanner opens).

**Install it like an app:** on the phone, use the browser's *Add to Home Screen* (Safari: Share → Add to Home Screen; Chrome: ⋮ → Install app). It then opens full-screen from its own icon, with no browser bars, and remembers whether it's heart A or B. The big screen can be installed the same way from a desktop browser (it opens full-screen). Heart style, colour and the technical details are under the settings button (top right) on the phone.

The phone page shows where to place your fingertip, then opens a circular camera preview that should glow evenly red. The outer ring fills as the phone finds your pulse and turns green once the signal is steady. The heart above the BPM moves with each detected beat. When you pair with the big screen, the phone's breathing circle grows and shrinks on the same rhythm. Placement and lighting tips and the live waveform are below the reading. **Technical details** in Settings has the debug numbers.

## Leaderboard (optional)

After a won round, each phone offers to name the round ("No thanks" skips it). A named
round goes on the board for its level, fastest time to sync first, and the big screen's
ending shows the board live (it checks every 3 s), so the name appears there too. Online
rounds can be named the same way; practice-alone rounds can't. Either phone can name the
round; naming it again renames it.

- `GET /leaderboard[?level=gentle|normal|deep]`: the board as JSON
- Stored in `leaderboard.json` next to `server.js` locally (or `LB_FILE=...`), and in the
  Durable Object on Cloudflare. Rules: `lib/leaderboard.js`.

## Big screen keys

| Key | Does |
|---|---|
| **G** | breathing guide on/off (it also starts by itself; also shown on both phones) |
| **[** / **]** | guide slower / faster (breaths per minute) |
| **L** | difficulty level: Gentle → Normal → Deep (also the **Level** button, or `?level=`) |
| **B** | music on/off: a generated soundscape that breathes with the guide (also the **Music** button) |
| **M** | heartbeat sound on/off (A on the left speaker, B on the right) |
| **R** | reset the bond to 0 |
| **N** | start a new round: resets the bond and marks the recording |
| **E** | open the Runs panel (log of every attempt, diagnosis, export) |
| **T** | show/hide the rhythm panel at the bottom (beats timeline, speed ruler, phase dial) |
| **D** | show/hide the debug numbers (hidden by default, or `?debug=1`) |
| **F** | fullscreen |

## Music

**Music** (button at the bottom, or **B**) plays a calm soundscape from the big screen's speakers. Nothing is a recording: it's all generated in the browser by `public/music.js`, so it fits any breathing speed and needs no licence. It follows the breathing guide:
- a low drone that is always there
- a pad that opens up and rises to a brighter chord as you breathe in, and settles back as you breathe out
- a soft "wave" of noise that rolls in and out with the breath
- a high shimmer that grows with the bond, and a slow bell bloom when the hearts reach **In sync**

The sound runs about 0.8 s ahead of the circle, so it swells together with it. The browser only allows sound after a click or key press, so press **Music** or **B** once. To use your own track instead of the generated chords, put the file in `public/` and open `display?track=yourfile.mp3`. It loops and still swells with the breath.

## Round sound credits

- First sync uses [Achievement.wav by Akatukoaut](https://freesound.org/people/Akatukoaut/sounds/500997/) under [CC0](https://creativecommons.org/publicdomain/zero/1.0/).
- Round completion uses [Warm Success Notification by Zeno Sounds](https://freesound.org/people/zenosounds/sounds/878437/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Both recordings have been adjusted in volume for the session mix.

## The rhythm panel (bottom of the big screen)

It pictures how the two hearts beat (tempo and phase), once both hearts are beating. This is only a picture: the score comes from the heart-rate waves.
- **Beats, last 6 seconds:** A's and B's beats on one timeline. Even spacing on both rows means a steady rate, and a green line joins two beats that land within 80 ms of each other.
- **Same speed?** Both heart rates on one ruler. The percentage is the rate match R; the gap turns greener as they get closer.
- **In step?** Two runners on one track: each heart's dot runs one lap per heartbeat and passes the top line when that heart beats. Running side by side with a gap that stays the same means the hearts are locked in step; one dot catching up with and lapping the other means they're drifting. The label says Drifting / Settling in / In step, with the phase lock (PLV) as a percentage; the gap turns green once it's steady.

## Tuning without editing code

Every bond setting can be changed in the display URL, for example
`display?level=gentle&cFull=0.8&on=0.85&hold=10`. `wRate` (0.1) is the share of the score for similar heart rates and `sigmaRate` (10 bpm) how forgiving it is. `?pl=1` turns the rhythm panel's phase easing back on. See the top of `public/display.js` and `public/bond.js` for the full list. `?mode=trend` switches to a stricter scoring that needs both the average heart rates to come close *and* the waves to move together (tuning: `sigmaConv`, `wConv`, `wMove`, `moveFull`). `?guide=6` starts with the guide on at 6 breaths/min, `?autoguide=0` stops it from starting by itself, and `?breath=0` turns off the breathing part of the bond. `?minCorr=0.4&minSwing=1.5` makes the green breath dots easier to get.

## Runs: find out why people don't reach sync

The big screen logs every attempt by itself. A run starts once both hearts are beating, and ends on **R**/**N**, on **End run now**, or after a heart has been gone for 20 s. Open **Runs** (top bar, "Runs & export" in the session view, or key **E**). Each run shows:
- **What held it back:** for each second, the reason the bond wasn't in sync. The reasons are signal dropouts, still tuning in, heart rate too flat (breathing doesn't show in the heart rate), and breathing not matched (both hearts wobble, but not together). There's plain advice for the main one.
- **The numbers behind it:** breath match C against what sync needs, how many breaths each heart followed, heart-rate wobble, the resting-rate gap, signal quality, and how long hearts lag the breath.
- **Would other settings have reached sync?** The run's beats are replayed through the meter with looser settings (`cFull`, `on`, `minWobble`, `window`, `sigma`).
- **Did it feel in sync?** yes / a bit / no, plus notes. Fill this in straight after each run, because it's how you check whether the meter agrees with people.

Runs are kept in this browser (the last 25). Use **Download all (JSON)** to keep them, and **Summary (CSV)** for a spreadsheet with one row per run. To compare many runs:

```bash
npm run runs -- heart-sync-runs-*.json                  # table of runs, where the time went, which settings would have helped
npm run runs -- heart-sync-runs-*.json --cFull=0.6 --on=0.8   # replay every run with your own settings
npm run runs -- heart-sync-runs-*.json --csv > runs.csv
```

Demo runs (`?sim=1`) are marked and skipped by the script unless you add `--demo`.

## Recordings: tune on real data after the fact

The server records every session (big screen and online rooms): locally to `recordings/<name>.jsonl`, and on Cloudflare at `/recordings`. That includes every camera frame from each phone (finger on or off), every beat and status, the display's score every second, events, the guide, and Lab runs. Pages keep their data until the server confirms it is stored, so a dropped connection, a reload or a deploy loses nothing. Download everything with `node tools/fetch-recordings.js https://camhack.lg689.workers.dev`. Format: [RECORDINGS.md](RECORDINGS.md). Set `RECORD=0` to turn this off.

```bash
npm run analyse -- recordings/<file>.jsonl                 # bond timeline per round, as the display saw it
npm run analyse -- recordings/<file>.jsonl --level=deep --cFull=0.8   # same session, different settings (says when it would have been won)
npm run analyse -- recordings/<file>.jsonl --redetect      # re-run the beat detector on the raw camera data
npm run replay -- recordings/<file>.jsonl --round=2 --loop # play a session back into the big screen
```

## Test without phones

- `…/display?sim=1` fakes two hearts 14 bpm apart, each breathing on its own. Press **G** and they gradually follow the guide, and the bond climbs.
- `npm run sim -- A 64` and `npm run sim -- B 78`, in two terminals, run fake phones against a real display. They follow the guide too.
- `npm test` runs the maths tests on synthetic pulse signals and beat trains, plus the session logic (hold, pause, why, summary, history).
- `npm run tune` simulates pairs breathing together or apart and prints how long each difficulty level takes to win. Synthetic only: check against real recordings with `npm run analyse -- file.jsonl --level=…`.

## Lab: one-phone diagnosis (`/lab`)

Open `…/lab` on a single phone. No second phone or big screen is needed.
1. **Camera:** start it. Switch lens, try front camera + screen light, or lock exposure (where the browser allows it).
2. **Live checks:** traffic lights for lens coverage, brightness, red/green clipping, movement and frame rate, plus a live waveform.
3. **30 s test:** keep still. Optionally have someone count your wrist pulse for the same 30 s and enter the count.
4. **Report:** the verdict, either **sensing problem** (the pulse isn't visible in the raw signal, so fix the light, finger or lens, or go native app / clip-on sensor) or **detector problem** (the signal is fine, so fix it in software). It also shows the same recording run through three methods: the current detector, the detector plus spike repair, and a rhythm-based rate (autocorrelation). There are plots of the signal, the spectrum and the raw channels.

Each run is added to a **trials table**, so you can change one thing at a time and compare. **Download recording** saves the raw frames as JSON for offline tuning. The analysis code is in `public/lab-algos.js`, and `node test/test-lab.js` tests it.

## Matches: several big screens at once

Each big screen makes its own match code (shown under "Scan a code each", and in its address as `?m=K7M2`). Its QR codes carry that code (`/phone?p=A&m=K7M2`), so phones join that screen only; other screens on the same site run their own matches. Reloading the screen keeps its code; open `/display?m=K7M2` to pick one. Recordings are kept per match (`..._screen-K7M2.jsonl`). A phone link without `m=` goes to the old shared match. The test tools take `MATCH=K7M2 node tools/sim-phone.js A 72`.

## AirPods helper (iPhone app + AirPods Pro 3)

Settings → **AirPods helper**. The app starts an Apple Health workout so the AirPods report the heart rate (one number every few seconds). The camera stays the sensor; the AirPods only help it: a camera beat whose interval is far from the AirPods' rate isn't scored, the number shown switches to the AirPods if the camera reads half or double for more than 4 s, and if the finger slips the heart keeps beating at the AirPods' rate for up to 20 s (not scored). Every AirPods reading is recorded (`air` lines) next to the camera's data. Needs an Xcode rebuild only if the app is older than the Health workout support.
