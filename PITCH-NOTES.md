# Heart Sync: pitch notes (for me)

Deck: https://claude.ai/artifact/KrKKuwmfPCgZqxwM2RkMk6 (speaker notes are on each slide too)
Live app: https://camhack.lg689.workers.dev (big screen: `/display`)
Fill in before the day: **[team names]** (cover and close slides), the origin story in the submission text.

---

## 1. The one-liner (memorise it)

> Two hearts never beat at the same rate, but when two people breathe together, their heart rates rise and fall together. Heart Sync turns that into a game: fingertip on your phone, breathe with the circle, and watch two hearts become one.

Shorter, for the corridor: **"Two phones, two heartbeats, one breath."**

---

## 2. Script and timing

**3-minute version** (default). Skip the *How it works* slide.

| # | Slide | Time | Say (gist, not word for word) |
|---|---|---|---|
| 1 | Cover | 0:00–0:10 | "We're [team]. This is Heart Sync." |
| 2 | Insight | 0:10–0:30 | Theme is out of sync. Two hearts are never in sync: 63 vs 71. But breathing in speeds your heart up and breathing out slows it. Breathe together and the hearts rise and fall together. **"That's the game."** |
| 3 | How you play | 0:30–0:50 | Fingertip on camera → breathe with the circle → hold 10 s, hearts merge. Call volunteers up *during* step 3. |
| 4 | **Let's sync → LIVE DEMO** | 0:50–2:05 | Switch to the display tab. See the demo runbook below. |
| 5 | Why breathing works | 2:05–2:20 | Respiratory sinus arrhythmia. Look at the waves: 8 bpm apart, same shape. |
| 7 | It can't be faked | 2:20–2:40 | Real pairs 51 s / 76 s. Strangers at their own pace never sync (simulation). Bond falls 2× as fast as it rises. |
| 8 | Built this weekend | 2:40–2:50 | Pick two: no install, play anywhere with a code. |
| 9 | Close | 2:50–3:00 | "Two different heartbeats, one rhythm, found in a minute without a word. Thank you." **Stop talking.** |

**5-minute version:** same, plus *How it works* (slide 6, ~20 s), a slower demo with more narration, and one sentence on the iPhone app (60 fps, locked exposure) and the generated music.

**If the demo eats the time:** go straight from the demo to the Close. The demo *is* the pitch.

### Lines worth landing word for word
- "Two hearts never beat at the same rate."
- "We don't compare beats, we compare waves."
- "You can't fake it: you only sync if you really breathe together."
- "Two different heartbeats, one rhythm."

---

## 3. Demo runbook

### Setup (≥15 min before)
- [ ] Laptop: open `https://camhack.lg689.workers.dev/display?level=gentle` (Gentle ≈ 40 s to win; hold is 10 s at every level). Press **F** for full screen. Click once so sound is allowed, then **B** for music and/or **M** for the heartbeat sound if the room has speakers.
- [ ] Deck open in a second tab/window. Practise the switch (Cmd/Alt-Tab) twice.
- [ ] Two phones charged, brightness up, Do Not Disturb on, auto-lock off. Already joined (scan A and B QR codes), on the pulse page. iPhone: use the native app if it's built (torch + 60 fps); otherwise Safari and the **Switch camera** / **front camera + screen light** fallbacks.
- [ ] Test both pulses on the venue Wi-Fi *in the room*. If the Wi-Fi is bad, use a phone hotspot for all three devices.
- [ ] Plan B tab ready: `https://camhack.lg689.workers.dev/display?sim=1&level=gentle` (simulated hearts that slowly follow the guide).
- [ ] A small table or a surface for the volunteers' forearms.
- [ ] Ideally: a 30-second screen recording of a real successful session, in case everything fails.

### Volunteers
Use teammates or pre-briefed friends, not random judges: you need a reliable sync in ~1 minute. Brief them beforehand: forearm resting on the table, fingertip *lightly* over the camera and torch, don't press, don't talk, breathe with the circle, slow and deep.

### Live (≈75 s)
1. Hand over the phones. "Forearm on the table, fingertip light on the camera."
2. While pulses lock (~10 s): point at the two hearts and the two **different** bpm numbers. "Two hearts, two rhythms, out of sync."
3. Circle starts by itself (or press **G**). "Now just breathe with the circle. In… and out." Breathe audibly with them; the room will follow.
4. Narrate the green dots and the meter: "There's a green dot: her heart followed that breath… closer… halfway… almost."
5. **In sync → hold**: go quiet and let the ring fill. 10 seconds of silence is powerful.
6. Flood + merge: "Two different heartbeats. One rhythm." Pause, then back to the deck.

### Keys on the big screen
**G** guide · **L** level · **B** music · **M** heartbeat sound · **N** new round · **R** reset bond · **F** full screen · **D** debug numbers

### Plan B (decide within ~20 s, don't debug on stage)
| Problem | Do this |
|---|---|
| One pulse won't lock | "Press lighter", switch lens / front camera + screen light. After 20 s move on. |
| Bond stuck low | Press **L** to Gentle if it isn't already. Keep breathing, it needs ~2 breaths to tune in. |
| Network / server dead | Switch to the `?sim=1` tab and say honestly: "The hall Wi-Fi isn't having it, so here are simulated hearts running the exact same scoring." Then press **G**. |
| Everything dead | Play the screen recording. |

Saying it's a simulation is fine. Pretending it's live is not.

---

## 4. Q&A prep

**Is it really my pulse? How accurate is it?**
Yes. It's photoplethysmography, the same principle as a smartwatch's green light: blood changes the colour of your fingertip on every beat. The phone reads ~30 frames a second (60 in our iPhone app) and finds beats in the browser. We built a Lab page that compares it against a counted wrist pulse; our first real-phone trial had a clear signal and we fixed the detector's jumpiness in software.

**Why not just match the heartbeats?**
Two hearts at different rates can't lock beat for beat, and at close rates they'd line up by luck. Breathing is the thing you can actually control, and it moves both hearts in a way you can measure.

**Can you cheat / game it?**
The score needs both heart-rate waves to follow the breathing guide *and* to peak at the same point of the breath. Beats taken while a finger moves aren't scored. The bond falls twice as fast as it rises, so you can't coast. Simulated pairs breathing at their own pace never synced. Star jumps break it.

**How did you test it?**
Every session is recorded (every camera frame, every beat), so we could replay and re-score real sessions with different settings. Real pairs reached sync in 51 s and 76 s. Be honest: that's a small number of real sessions; the larger numbers come from simulation.

**What's the tech?**
Plain JavaScript, no framework, no build step. Signal processing on the phone; WebSockets with clock sync so both phones' beats share one timeline; Cloudflare Workers + a Durable Object as the server, auto-deployed on every push. A native SwiftUI iPhone app for a better camera. Music generated live in the browser.

**Who is it for / what's next?**
Anyone who wants to feel connected without talking: couples and long-distance friends (online mode with a code), team warm-ups, classrooms, calm-down rituals. Next: a leaderboard of the fastest pairs, a hall view with everyone's heart, more real-world tuning.

**Is it a medical device?**
No. It's a game about connection; the bpm is good enough for play, not for diagnosis.

**Privacy?**
No account. Sessions are recorded on our server for tuning during the hackathon; history lives only on the phone. (If asked, we can turn recording off with `RECORD=0`.)

**How did you use AI?**
See the submission text below. Answer straight: we used it heavily for code and tuning; the idea, the testing on real fingers and the design decisions were ours.

---

## 5. Submission text (copy and paste, then edit)

**Project name:** Heart Sync

**Tagline:** Two phones, two heartbeats, one breath.

**Description:**
Heart Sync is a two-player game about getting back in sync. Each player rests a fingertip on their phone's camera, and the phone reads their pulse from tiny changes in colour as blood flows. A big screen shows two hearts, each beating on its owner's real heartbeat, at their own, different rates. To bring them together, the players breathe with an on-screen circle. Breathing in speeds the heart up and breathing out slows it down, so two people breathing as one get heart rates that rise and fall together, even when their resting rates are far apart. As their heart-rate waves line up, the hearts drift together; hold the sync for 10 seconds and they merge into one as the screen floods red. It runs in the phone's browser with no install (scan a QR code), plus a native iPhone app for a cleaner signal, an online mode for two phones anywhere, a practice mode with a simulated partner, and generated music that breathes with you.

**How we used AI:**
[Edit to match what you actually did.] We used Claude (Claude Code) as a pair programmer throughout: writing and refactoring the signal processing, the WebSocket server and Cloudflare Worker, the UI, the iPhone app, and the testing and analysis tools. We decided the idea, the scoring approach and the experience, tested on real fingers and phones, and used recordings of real sessions to tune the settings with the AI-written analysis tools.

**How the idea came about:**
[Your story: 2–3 sentences. Start from the theme "out of sync": what made you think of heartbeats, and the moment you learned that breathing moves your heart rate.]

---

## 6. Day-of checklist

- [ ] Fill in team names (deck cover + close)
- [ ] Charger, USB-C/HDMI adapter, phone hotspot as backup
- [ ] Rehearse the full 3 minutes with a timer at least twice, once with the demo failing on purpose (practise Plan B)
- [ ] Phones: Do Not Disturb, auto-lock off, brightness up, app/page already open
- [ ] Submit before **14:30** (features freeze at 12:00)
- [ ] After the pitch: leave the Close slide up so judges can try it at the address
