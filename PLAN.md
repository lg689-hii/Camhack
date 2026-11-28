# Heart Sync: action plan

**CamHack 2026 · theme: "out of sync"**

A meditation app where people sit together and bring their hearts into sync. Each person presses a fingertip to their own phone's camera. The phone reads their pulse from tiny changes in colour as blood flows (photoplethysmography). Every person is shown as a heart that pumps on each real beat, and **every beat plays a sound**. Out of sync, the sounds are scattered; in sync, they land together and form a chord. The app suggests how to sync (and later guides breathing), and the "bond" grows as hearts come together. At 90% the screen floods red.

**Modes**
- **Solo:** sync your heart with a calm guide heart and a breathing rhythm. A meditation on your own.
- **Duo:** two people, in the same room *or online* in different places, each on their own phone.
- **Group:** three or more people in one room code, meditating together.

Edit this file freely; it's the source of truth for what we build.

> Framing: a wellbeing / meditation tool, not a medical device. No health claims in the pitch or the UI.

---

## Stage 1: DRAFT (rough, works on the day)

**Goal:** prove the risky things, in this order. Each one is a go/no-go for the next.

1. A phone web page can read a clean pulse from a fingertip.
2. Phones can stream beats to a shared view in real time, **including from different networks (online)**.
3. A bond score from those beats behaves sensibly **for 2 and for 3+ people**. It rises when the hearts match and falls when they don't.
4. **Beats play as sound on every device at the right relative times**, so a synced room actually *sounds* synced.

**Deliberately rough:** no styling, no modes UI, no app. Rooms are a bare `?room=XXXX` URL parameter, nothing more.

### Stack
- **Server:** Node.js plus `ws`. One process serves the pages, relays beats **per room** and answers clock-sync pings.
- **Frontend:** plain HTML and JavaScript. No framework, no build step.
- **Sound:** Web Audio API (no samples needed at first; synthesised notes).
- **HTTPS for phone cameras:** `cloudflared tunnel --url http://localhost:3000`, a free public https link. This also makes online play work: anyone with the link can join a room from anywhere.

### Files
| File | What it does |
|---|---|
| `server.js` | Static files, WebSocket relay **grouped by room**, clock-sync replies, `/qr.svg` join codes (with room code) |
| `public/ppg.js` | Signal processing: brightness samples → beats, bpm, quality |
| `public/phone.html` / `phone.js` | Camera, torch, finger detection, debug waveform, sends beats. **Also shows the shared view and plays sound**, because in an online duo there is no shared big screen |
| `public/net.js` | WebSocket with auto-reconnect, plus clock sync with the server |
| `public/display.html` / `display.js` | **N hearts** (one per person), bpm, QR codes, bond meter, red flood; `?sim=N` fakes N players |
| `public/bond.js` | Sync maths, **generalised to N people and to solo** |
| `public/sound.js` | **New.** Turns every beat into a note, scheduled with a playout delay; harmony grows with the bond |
| `public/tips.js` | **New.** Suggestions for how to sync, from the live numbers |
| `test/test-maths.js` | Tests `ppg.js` and `bond.js` on synthetic signals (**2 players, 4 players, solo**) |
| `tools/sim-phone.js` | A fake phone, for testing the screen without fingers (**can run several at once**) |

### How the pulse is detected (`ppg.js`)
1. Average the red and green channels of each camera frame (about 30 fps). Use whichever channel is cleaner.
2. Remove slow drift by fitting a straight line to the last 1.5 s and subtracting it.
3. Smooth twice with 120 ms box filters, which together make a triangle filter.
4. Detect a beat at the moment the fingertip darkens fastest: the peak of the slope, above half the recent maximum.
5. Ignore any beat that comes too soon after the last one: under 330 ms, or under 60% of the usual interval.
6. bpm = median of the last 5 intervals. Quality = how regular those intervals are.

### Bond maths (`bond.js`)
**Duo (unchanged)**
- **Rate match:** R = exp(−|f_A − f_B| / 4 bpm)
- **Phase lock:** PLV = |mean of e^{iφ}|, where φ is A's position within its own beat (0 to 2π) at each of B's beats.
- **raw** = 0.6·R + 0.4·PLV. The displayed bond moves 15% of the way to the raw value on each beat.

**Group (3+), new**
- **Rate match:** R = exp(−SD(bpms) / 4 bpm), using the spread of everyone's bpm.
- **Phase lock:** sample everyone's phase θ_k at regular moments (e.g. every 250 ms) and take r = |mean over people of e^{iθ_k}| (the Kuramoto order parameter), averaged over the last ~10 s.
- **raw** = 0.6·R + 0.4·r, same smoothing as duo. With 2 people this behaves like the duo formula, so one code path can serve both.
- Also keep each person's **own score against the group** (their pairwise PLV with the group mean phase), so the screen and tips can say who is drifting.

**Solo, new**
- The partner is a **guide heart**: a steady virtual pulse that starts near the user's own bpm and slowly eases down (e.g. −1 bpm every 20 s, to a floor). Score the user against the guide with the duo formula.

**All modes**
- The bond fades if a heart goes quiet for 3 s. The red flood turns on at ≥ 90% and off below 80%. **Group threshold may need lowering (tune on the day).**
- **Clock sync:** each phone estimates its clock offset from the server as server time − round-trip midpoint, keeping the fastest of the last 10 pings. Beat times are sent in server time, so all phones' beats are directly comparable, **online as well as in the room**.

### Sound (`sound.js`), new
- **Every beat is a note.** Each person gets their own pitch from one pentatonic scale/chord (e.g. C–E–G–A–D), so any combination sounds pleasant, never harsh.
- **Soft timbre:** a short sine/triangle note with a gentle attack and long decay (bell / marimba-like). No samples needed for the draft.
- **Playout delay:** beats arrive over the network late and at different times. Every device plays each beat at *beat time (server clock) + fixed delay* (start with 400 ms, tune for online). This keeps the relative timing exact, so beats that really coincide sound together on every device.
- **The bond shapes the music:** as the bond rises, add reverb, open a filter and fade in a soft pad chord built from everyone's notes. In sync, the beats land as one chord over the pad. That's the "sounds amazing when in sync" moment.

### Tips (`tips.js`), new
Rule-based suggestions from the live numbers, shown on screen (one at a time, calmly):
- Low signal quality → "Press lighter and keep still."
- One heart faster than the others → "[Name], lengthen your out-breath."
- Rates close but phase apart → "You're close. Breathe in together… and out."
- Bond rising → "That's it. Stay with it."
- Optional AI feature (Stage 2): short, calm, varied wording for these tips generated by an AI model from the same numbers.

### Draft test protocol (on the day, in the hall)
1. `npm install && npm start`, then run the cloudflared tunnel and open `<tunnel>/display.html?room=TEST` on the laptop.
2. **Phone check:** open the phone page on each phone. Does the torch turn on? Is the waveform clean and regular?
3. **Accuracy:** count your wrist pulse for 15 s × 4. The phone's bpm should be within about 5 bpm.
4. **Relay:** scan both QR codes. Do both hearts pump in time with the flashes on the phones?
5. **Online:** put one phone on mobile data instead of the hall wifi. Do its beats still arrive and line up?
6. **Group:** run `tools/sim-phone.js` ×2 plus one real phone. Do three hearts show and does the bond behave?
7. **Bond:** breathe together for 2 minutes, and the bond should climb. Then one person does star jumps, and the bond should collapse.
8. **Sound:** with `?sim=2` set to identical bpm and phase, do the notes land together on the laptop *and* the phone? Then shift one: do they audibly separate?

### Known risks
- **iPhone torch:** a web page may not be able to turn the torch on in Safari. Fallback button: front camera plus a bright white screen as the light source.
- **Signal quality:** pressing too hard or moving ruins the signal. The page shows "hold still / press lightly".
- **Tuning:** 90% must be reachable with real effort (breathing together) but not by accident, **separately for duo and group**.
- **Online latency:** mobile networks vary. If beats arrive later than the playout delay, they'll sound late; measure and raise the delay if needed.
- **Sound in a loud hall:** headphones or the laptop speakers turned up; test early.
- **Hearts change slowly:** real sync may take a minute or more. The breathing guide (Stage 2) is how people get there faster.

---

## Stage 2: FINAL (only after the draft passes the tests above)

**Goal:** clean, delightful, demo-proof by **Sunday 12:00**. Features freeze then; submissions close at 14:30.

- **iPhone app** (planned): clean native camera and torch access, which removes the Safari torch risk. Decide whether it's worth the time once the draft works. The web version must keep working as a fallback either way.
- **Modes UI:** a start screen with **Solo / Duo / Group**, and join by room code or QR. Duo and Group work in the same room or online.
- **Meditation experience:** calm visuals, a short "settle in" intro while pulses are found, a session length (e.g. 3 min) and a gentle end screen ("you were in sync for 1 min 40 s").
- **Display UI:** proper visual design. Hearts with depth and glow, a visible "bond" link between them that strengthens (a web of links for groups), the 90% red flood with a reveal moment.
- **Sound polish:** better instrument sound, pad and reverb tuned so the in-sync moment is beautiful; a mute button.
- **Breathing guide:** a shared on-screen "in… out…" rhythm (an expanding and shrinking circle), the same for everyone in the room, so people have something to *do* to sync. Start around 6 breaths per minute (slow breathing is commonly used to calm the heart rate), adjustable. In Solo it leads the guide heart.
- **Suggestions:** tips shown alongside the breathing guide; optionally worded by an AI model.
- **Join flow:** polished phone onboarding (how to hold the finger) and names/colours per person.
- **Demo hardening:**
  - a demo mode that skips to the payoff
  - recovery if a phone disconnects
  - testing on the hall wifi **and on mobile data**
  - a judge-proof explanation of the "star jumps break it" test
- **Stretch:** a strangers mode with a leaderboard of the fastest pairs to bond, or a hall view with everyone's heart in a grid.
- **Submission:** project name, description, how we used AI, and how the idea came about.

## Status
- [x] Plan written (this file)
- [x] Plan amended: modes (solo / duo / group), online rooms, meditation framing, sound, tips, breathing guide
- [ ] Plan confirmed by the team
- [ ] Draft pushed
- [ ] Draft tested on real phones
- [ ] Final
