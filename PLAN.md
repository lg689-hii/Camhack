# Heart Sync: action plan

**CamHack 2026 · theme: "out of sync"**

Two people press a fingertip to their own phone's camera. The phone reads their pulse from tiny changes in colour as blood flows (photoplethysmography). A big screen shows two hearts, one per person, pumping on each real beat. The people try to bring their hearts into sync. The "bond" between them grows as they do, and at 90% the screen floods red.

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
- **HTTPS for phone cameras:** `cloudflared tunnel --url http://localhost:3000`, a free public https link.

### Files
| File | What it does |
|---|---|
| `server.js` | Static files, WebSocket relay, clock-sync replies, `/qr.svg` join codes |
| `public/ppg.js` | Signal processing: brightness samples → beats, bpm, quality |
| `public/phone.html` / `phone.js` | Camera, torch, finger detection, debug waveform, sends beats |
| `public/net.js` | WebSocket with auto-reconnect, plus clock sync with the server |
| `public/display.html` / `display.js` | Two hearts, bpm, QR codes, bond meter, red flood; `?sim=1` fakes two players |
| `public/bond.js` | Sync maths |
| `test/test-maths.js` | Tests `ppg.js` and `bond.js` on synthetic signals |
| `tools/sim-phone.js` | A fake phone, for testing the screen without fingers |

### How the pulse is detected (`ppg.js`)
1. Average the red and green channels of each camera frame (about 30 fps). Use whichever channel is cleaner.
2. Remove slow drift by fitting a straight line to the last 1.5 s and subtracting it.
3. Smooth twice with 120 ms box filters, which together make a triangle filter.
4. Detect a beat at the moment the fingertip darkens fastest: the peak of the slope, above half the recent maximum.
5. Ignore any beat that comes too soon after the last one: under 330 ms, or under 60% of the usual interval.
6. bpm = median of the last 5 intervals. Quality = how regular those intervals are.

### Bond maths (`bond.js`)
- **Rate match:** R = exp(−|f_A − f_B| / 4 bpm)
- **Phase lock:** PLV = |mean of e^{iφ}|, where φ is A's position within its own beat (0 to 2π) at each of B's beats.
- **raw** = 0.6·R + 0.4·PLV. The displayed bond moves 15% of the way to the raw value on each beat.
- The bond fades if a heart goes quiet for 3 s. The red flood turns on at ≥ 90% and off below 80%.
- **Clock sync:** each phone estimates its clock offset from the server as server time − round-trip midpoint, keeping the fastest of the last 10 pings. Beat times are sent in server time, so both phones' beats are directly comparable.

### Draft test protocol (on the day, in the hall)
1. `npm install && npm start`, then run the cloudflared tunnel and open `<tunnel>/display.html` on the laptop.
2. **Phone check:** open the phone page on each phone. Does the torch turn on? Is the waveform clean and regular?
3. **Accuracy:** count your wrist pulse for 15 s × 4. The phone's bpm should be within about 5 bpm.
4. **Relay:** scan both QR codes. Do both hearts pump in time with the flashes on the phones?
5. **Bond:** breathe together for 2 minutes, and the bond should climb. Then one person does star jumps, and the bond should collapse.

### Known risks
- **iPhone torch:** a web page may not be able to turn the torch on in Safari. Fallback button: front camera plus a bright white screen as the light source.
- **Signal quality:** pressing too hard or moving ruins the signal. The page shows "hold still / press lightly".
- **Tuning:** 90% must be reachable with real effort (breathing together) but not by accident.

---

## Stage 2: FINAL (only after the draft passes the tests above)

**Goal:** clean, delightful, demo-proof by **Sunday 12:00**. Features freeze then; submissions close at 14:30.

- **iPhone app** (planned): clean native camera and torch access, which removes the Safari torch risk. Decide whether it's worth the time once the draft works. The web version must keep working as a fallback either way.
- **Display UI:** proper visual design. Hearts with depth and glow, a visible "bond" link between them that strengthens, the 90% red flood with a reveal moment, and sound (heartbeats).
- **Breathing guide:** a shared on-screen "in… out…" rhythm, so people have something to *do* to sync.
- **Join flow:** room codes, so we're not limited to one A/B pair, and polished phone onboarding (how to hold the finger).
- **Demo hardening:**
  - a demo mode that skips to the payoff
  - recovery if a phone disconnects
  - testing on the hall wifi
  - a judge-proof explanation of the "star jumps break it" test
- **Stretch:** a strangers mode with a leaderboard of the fastest pairs to bond, or a hall view with everyone's heart in a grid.
- **Submission:** project name, description, how we used AI, and how the idea came about.

## Status
- [x] Plan written (this file)
- [x] Plan confirmed by the team
- [x] Draft pushed
- [ ] Draft tested on real phones
- [ ] Final
