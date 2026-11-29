# Heart Sync: action plan

**CamHack 2026 · theme: "out of sync"**

Two people press a fingertip to their own phone's camera. The phone reads their pulse from tiny changes in colour as blood flows (photoplethysmography). A big screen shows two hearts, one per person, pumping on each real beat. The people try to bring their hearts into sync, mainly by breathing together with an on-screen guide. The "bond" between them grows as they do, and at 90% the screen floods red.

Edit this file freely; it's the source of truth for what we build.

---

## Stage 1: DRAFT (rough, works on the day)

**Goal:** prove the three risky things, in this order. Each one is a go/no-go for the next.

1. A phone web page can read a clean pulse from a fingertip.
2. Two phones can stream beats to a shared screen in real time.
3. A bond score from those beats behaves sensibly. It rises when the hearts match and falls when they don't.

**Deliberately rough:** no styling, no rooms, no modes, no app.

### Stack
- **Server:** Node.js plus `ws`. One process serves the pages, relays beats and answers clock-sync pings.
- **Frontend:** plain HTML and JavaScript. No framework, no build step.
- **Hosting:** Cloudflare Workers, auto-deployed from GitHub on every push to `main` (`worker/index.js` + `wrangler.jsonc`). A Durable Object holds the WebSocket connections and the recordings. Local alternative: `npm run go`, which runs the server and a tunnel with one command.

### Files
| File | What it does |
|---|---|
| `server.js` | Static files, WebSocket relay, clock-sync replies, `/qr.svg` join codes, breathing-guide relay, session recording |
| `public/ppg.js` | Signal processing: brightness samples → beats, bpm, quality |
| `public/phone.html` / `phone.js` | Camera, torch, finger detection, debug waveform, breathing guide; sends beats and raw samples |
| `public/net.js` | WebSocket with auto-reconnect, clock sync with the server, shared breathing-guide clock |
| `public/display.html` / `display.js` | Two hearts, bpm, QR codes, bond meter, breathing circle, sound, hold-to-win ring, ending with summary card; `?sim=1` fakes two players |
| `public/summary.js` | The end-of-session card (whole-session waves, best stretch, breaths followed, Save image) and the phone's session history |
| `public/duo.js` | Online session with no big screen (`phone?room=CODE`): the session runs on the phones, A's phone is in charge |
| `public/hearts-fx.js` | `HeartClock` (the hearts' pictures drift into one shared rhythm as the bond grows) and `HeartFX` (glow, light threads, sparks, merge burst) |
| `public/bond.js` | Sync maths, plus the `BondMeter` that the display and the analysis tool share |
| `test/test-maths.js` | Tests `ppg.js` and `bond.js` on synthetic signals |
| `tools/sim-phone.js` | A fake phone that breathes, and follows the guide, for testing without fingers |
| `tools/analyse.js` | Re-runs the bond (and the beat detector) over a recording with any settings |
| `tools/replay.js` | Plays a recording back into the big screen |
| `tools/tune-levels.js` | `npm run tune`: time to win per difficulty level on simulated pairs |

### How the pulse is detected (`ppg.js`)
1. Average the red and green channels of each camera frame (about 30 fps). Use whichever channel is cleaner.
2. Remove slow drift by fitting a straight line to the last 1.5 s and subtracting it.
3. Smooth twice with 120 ms box filters, which together make a triangle filter.
4. Detect a beat at the moment the fingertip darkens fastest: the peak of the slope, above half the recent maximum.
5. Ignore any beat that comes too soon after the last one: under 330 ms, or under 60% of the usual interval.
6. bpm = median of the last 5 intervals. Quality = how regular those intervals are.

### Bond maths (`bond.js`)
The score is how well the two heart rates **move together**, plus a small bonus for similar heart rates.

**Together (breath):** the heart rates rise and fall *together*.
- Heart rate speeds up on every in-breath and slows on every out-breath (respiratory sinus arrhythmia). Two people breathing together get matching wobbles in heart rate, even if their resting rates are far apart.
- C = correlation of the two heart-rate curves over the last 30 s. Each curve is resampled at 4 Hz with its slow trend removed, and missed or extra beats are dropped. The waves may be offset by up to 2 s. C needs at least 10 s of shared data and a wobble of at least 0.7 bpm on both sides; otherwise there's no breath score.
- breath = clamp(C / cFull, 0, 1)

**Similar (rate):** rate = exp(−|f_A − f_B| / 10 bpm), a small bonus.

**raw** = 0.9 · breath + 0.1 · rate (`wRate` = 0.1). "In sync" is at 0.9, so a perfect breath match reaches sync at **any** gap in heart rate; similar rates only make it a little easier. The rate match R and phase lock PLV are still worked out for the rhythm panel, but they are not scored: two separate hearts don't lock beat for beat, and at close rates PLV is high by chance. (The old score was max(tempo, breath), which let two people with similar resting rates "sync" without breathing together.)
- The displayed bond moves `rate` (10% at Normal) of the way to the raw value on each beat. It fades if a heart goes quiet for 3 s. "In sync" turns on at ≥ `on` and off below `off`.
- **Hold to win:** the round is won only after staying in sync for `holdMs` (8 s at Normal). A ring round the merged heart fills; dropping out drains it twice as fast.
- **Difficulty levels** (`Bond.LEVELS`): Gentle (in sync at 85%, bond rises fast, hold 6 s, cFull 0.75), Normal (90%, hold 8 s, cFull 0.8), Deep (90%, slow rise, hold 12 s, cFull 0.85).
- **Per-breath feedback (green dots):** after each breath of the guide, each person's heart-rate curve over that breath is compared with the guide's shape (highest at the end of the in-breath, allowing the heart to lag by up to 2 s). Correlation ≥ 0.5 and a swing of ≥ 2 bpm earn a green dot. This is only feedback, so players feel progress every ~10 s; the bond itself still comes from C.
- **Settings check (synthetic, `npm run tune`):** simulated pairs who slowly start following the 6/min guide, 4 min each, 60 pairs per level. Gentle: 60/60 win, median 74 s; Normal: 57/60, median 87 s; Deep: 46/60, median 101 s. Pairs breathing at their own paces win by luck 14/60, 7/60 and 4/60 times over 4 minutes. **Re-tune on real recordings** (`npm run analyse -- file.jsonl --level=normal`).
- Every number above can be changed from the display URL (`?level=deep&cFull=0.8&hold=20…`) or in `tools/analyse.js`.
- **Clock sync:** each phone estimates its clock offset from the server as server time − round-trip midpoint, keeping the fastest of the last 10 pings. Beat times are sent in server time, so both phones' beats are directly comparable.

### Draft test protocol (on the day, in the hall)
1. `npm install && npm start`, then run the cloudflared tunnel and open `<tunnel>/display.html` on the laptop.
2. **Phone check:** open the phone page on each phone. Does the torch turn on? Is the waveform clean and regular?
3. **Accuracy:** count your wrist pulse for 15 s × 4. The phone's bpm should be within about 5 bpm.
4. **Relay:** scan both QR codes. Do both hearts pump in time with the flashes on the phones?
5. **Bond:** press **N** to start a round before each of these, so the recording is split:
   - **Baseline:** 1 minute, both just sitting, no guide. The bond should stay low.
   - **Together:** press **G** and both breathe with the guide for 2 minutes. The bond should climb. Watch the "breath" bar and C in the debug line.
   - **Apart:** one person follows the guide, the other breathes at their own pace. The bond should stay low.
   - **Break it:** one person does star jumps. The bond should collapse.
6. **Tune:** afterwards, run `npm run analyse -- recordings/<file>.jsonl` and try settings (`--cFull`, `--window`, `--on`) until the together rounds flood and the others don't. Put the winners in the display URL or in `DEFAULTS` in `bond.js`. `--redetect` re-runs the beat detector on the raw camera data, to tune `ppg.js` without more finger time.

### Known risks
- **iPhone torch:** a web page may not be able to turn the torch on in Safari. Fallback button: front camera plus a bright white screen as the light source.
- **Signal quality:** pressing too hard or moving ruins the signal. The page shows "hold still / press lightly".
- **Tuning:** 90% must be reachable with real effort (breathing together) but not by accident. Every session is recorded, so tuning can happen offline with `tools/analyse.js`.
- **Real heart-rate wobble may be small:** if someone's heart rate barely changes with breathing, the breath score stays empty. Slower breathing (about 6 per minute, the guide's default) makes the wobble much bigger. Lower `minWobble` if needed.
- **Chance syncs:** two short breathing rhythms can line up by luck for a few breaths. The 30 s window and the slow meter guard against this. Check the "apart" rounds in the recordings.

---

## Stage 2: FINAL (only after the draft passes the tests above)

**Goal:** clean, delightful, demo-proof by **Sunday 12:00**. Features freeze then; submissions close at 14:30.

- **iPhone app** (planned): clean native camera and torch access, which removes the Safari torch risk. Decide whether it's worth the time once the draft works. The web version must keep working as a fallback either way.
- **Display UI:** proper visual design. Hearts with depth and glow, a visible "bond" link between them that strengthens, and the 90% red flood with a reveal moment. *(A first version of heartbeat sound is in the draft: press M.)*
- **Breathing guide:** ~~a shared on-screen "in… out…" rhythm~~ *done in the draft, because the bond maths now depends on it.* It is on the big screen and both phones, synced by server time. For the final, it should look nicer.
- **Join flow:** room codes, so we're not limited to one A/B pair, and polished phone onboarding (how to hold the finger).
- **Demo hardening:**
  - a demo mode that skips to the payoff (partly there: `?sim=1` then **G**, or `npm run replay` of a good real session)
  - recovery if a phone disconnects
  - testing on the hall wifi
  - a judge-proof explanation of the "star jumps break it" test
- **Stretch:** a strangers mode with a leaderboard of the fastest pairs to bond, or a hall view with everyone's heart in a grid.
- **Submission:** project name, description, how we used AI, and how the idea came about.

## Status
- [x] Plan written (this file)
- [x] Plan confirmed by the team
- [x] Draft pushed
- [x] Draft improved: breath-based bond, breathing guide, recordings + analysis/replay tools, sound, phone slot fixes. Tested end to end in headless Chrome with a fake camera.
- [x] Clearer game: step checklist, auto-starting guide, "tuning in" countdown, green dot per followed breath (big screen and phones), coaching line that says why the bond isn't moving, one meter with milestones, hearts drawing together, slightly easier settings
- [ ] Draft tested on real phones (record it, then tune with `tools/analyse.js`)
- [ ] Final
- [x] Cloudflare auto-deploy connected: https://camhack.lg689.workers.dev
- [x] Lab page (`/lab`): one-phone diagnosis of sensing vs detector problems
- [x] Run Lab trials on real phones → first trial (iPhone, ultra-wide lens + torch): signal CLEAR (16.7 dB); detector jumpy (±4.4 bpm, read ~3 high) → software fix
- [x] Detector fix: displayed bpm from the rhythm of the last 6 s (autocorrelation, drift removed); sub-frame beat timing; 2.5 s warm-up skip; missed beats (≈2× interval) filled in. Synthetic tests: shown rate 4-5× steadier, missed-beat jitter at 100 bpm ±149 → ±14 ms
- [x] Halving fix: the live detector's drift removal amplified noise near 0.9 Hz (= half of 105-110 bpm), faking a 2-beat rhythm. Rhythm rate now cleans its own raw window (cubic + Gaussian high-pass, centred), safer half-rate check, hold through weak patches, jump guard (>20% change shown only after 3 s). Synthetic: halving at 95-110 bpm 20-27% -> 0% (rare only at extreme noise), no doubling
- [x] Phone: remembers player slot and the lens/light that last gave a clear pulse; beats only go to the big screen once the pulse has settled (4 regular beats); status 'pulse found ✓'
- [ ] Re-run on real phones (two people) to confirm
- [ ] C: analyse a two-person recording from /recordings
- [x] Optional sync scoring (mode 'trend', `?mode=trend`; the default stays 'classic' so different resting rates can still reach sync): bond = 45% 'closer' (average heart rates close, or closer than at the start) + 55% 'together' (heart rates rise and fall at the same time by a similar proportion, up to 2 s lag). Needs both to reach IN SYNC.
- [x] Ending: reaching IN SYNC finishes the attempt. Score freezes, full-screen ending (red flood, merged beating heart, 'A & B synced in X', how far the heart rates came, chime even with sound off), phones show 'You synced in X'. Timer starts when both pulses are found. N / click to play again
- [x] Fix: drifting/weak signal read as exactly 40 bpm and the number froze (seen on a real phone for ~30 s). Rhythm answers at the edge of the range or without a clear dip between beats are rejected; search 45-180 bpm; slow readings (<55) need a clearer rhythm; a new reading appears only once two estimates agree; hold <=3 s; a shown value not confirmed for 6 s is dropped. Real session replay: 27 floor readings -> 0, longest frozen value 22 s -> 4.5 s; weak signal now shows '--'
- [x] iPhone app: native pulse camera (60 fps, torch, exposure/ISO/WB/focus locked once the finger is on, unlocked when off; stabilisation/HDR/low-light boost off) feeding the unchanged web detector; partner heartbeat felt as a lub-dub vibration (server forwards each beat to the other phone as partnerBeat). Synthetic: 60 fps cuts beat-timing errors on noisy signals by ~40-65%. Needs an Xcode rebuild
- [x] Score = 0.9 × moving together + 0.1 × similar heart rates (the tempo/phase-lock route is gone from the score); phase easing off by default
- [x] Intro (3 steps, once, skippable); larger breathing words; summary card at the end with Save image; phone session history ("your 3rd session, 20 s faster")
- [x] Eyes-closed breathing cues (rising/falling tone; app vibration at each turn); Practice alone with a made-up partner; hold to win + Gentle/Normal/Deep; coaching says why the bond is dropping; online sessions pause and resume when a phone drops out (A's phone also survives a reload)
- [x] Phones play the partner's heartbeat as a soft lub-dub sound (pitched for phone speakers) and the chime on sync; settings switches for sound and (app) vibration; the app plays sound even with the silent switch on (needs an Xcode rebuild for that part)
- [x] All phone vibration removed (partner heartbeat, breath-turn cues, sync, intro taps, app handler): shaking the phone moves the finger on the camera and could even copy one person's heartbeat into the other's reading. Sounds stay
- [x] Guide-rhythm scoring (default with the guide on): each heart rate is fitted to the guide's 6/min rhythm; score = both following it × rising and falling together, + small similar-rate bonus. Beats taken while the finger moved are not scored. Old scoring with ?mode=classic. Simulated: followers win in ~35 s, strangers at their own pace never sync; real recordings s1/s2 win in 51 s / 76 s (classic: never / 95 s)
- [x] New holding instructions: forearm resting on the table, fingertip light over lens and torch
- [x] Recording v2 (RECORDINGS.md): every camera frame, beat, status, camera change; online rooms too; display/host scores every second, events, runs, Lab runs. Pages keep data until the server acks it (resend after reconnect, localStorage across reloads); tools/fetch-recordings.js downloads everything
- [x] Softer sounds: the partner heartbeat (phones and big screen) is a low lub-dub knock instead of a beep-like note, at the same loudness; the big screen's 'breath followed' cue is a quiet low bell instead of the 880 Hz blip
- [x] AirPods helper (app + AirPods Pro 3): AirPods' rate checks camera beats (far-off intervals not scored), corrects a halved/doubled number, bridges up to 20 s of lost pulse (not scored), all recorded. Levels retimed for the guide scoring: Gentle ~40 s, Normal ~1 min, Deep ~1 min 15 (hold 10 / 18 / 25 s)
