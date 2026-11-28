# Heart Sync

Two phones, two heartbeats, one bond. CamHack 2026, theme "out of sync". See `PLAN.md` for the plan.

## Run it (draft)

```bash
npm install
npm start                                     # http://localhost:3000
cloudflared tunnel --url http://localhost:3000   # in a second terminal → prints https://xxxx.trycloudflare.com
```

You need `cloudflared` installed, e.g. `sudo pacman -S cloudflared` on Arch, or download it from Cloudflare. Phones only allow camera access over **https**, which is why the tunnel is needed.

1. On the laptop, open **`https://xxxx.trycloudflare.com/display.html`**. Use the tunnel address, so the QR codes point to it.
2. Each person scans their QR code (A or B), presses **Start** and covers the **back camera and torch** with a fingertip, pressing lightly and holding still.
3. No torch (likely on iPhone)? Tap **"No torch? Use front camera + screen light"** and cover the front camera instead.
4. Press **G** on the laptop for the breathing guide and breathe along with it together.

The phone page first shows how to hold the finger. Then it shows the live camera view in a circle: it should glow evenly red when the finger is right. The ring around it fills blue while the pulse is being found, then turns green (good signal) or amber (unsteady). Below that are tips for what's wrong, worked out from what the camera sees: lens only partly covered, too dark (pressing too hard, or no light), too bright, finger moving, pulse too faint, cold fingers. A live waveform with beat markers sits underneath, and "Technical details" has the debug numbers.

## Big screen keys

| Key | Does |
|---|---|
| **G** | breathing guide on/off (also shown on both phones) |
| **[** / **]** | guide slower / faster (breaths per minute) |
| **M** | heartbeat sound on/off (A on the left speaker, B on the right) |
| **R** | reset the bond to 0 |
| **N** | start a new round: resets the bond and marks the recording |
| **D** | hide/show the debug numbers |
| **F** | fullscreen |

## Tuning without editing code

Every bond setting can be changed in the display URL, for example
`display.html?sigma=6&cFull=0.8&on=0.85`. See the top of `public/display.js` and `public/bond.js` for the full list. `?guide=6` starts with the guide on at 6 breaths/min, and `?breath=0` turns off the breathing part of the bond.

## Recordings: tune on real data after the fact

The server records every session to `recordings/<time>.jsonl`. That includes beats, status, rounds marked with **N**, and the phones' raw camera brightness at ~30 fps. Set `RECORD=0` to turn this off.

```bash
npm run analyse -- recordings/<file>.jsonl                 # bond timeline per round, as the display saw it
npm run analyse -- recordings/<file>.jsonl --sigma=6 --cFull=0.8   # same session, different settings
npm run analyse -- recordings/<file>.jsonl --redetect      # re-run the beat detector on the raw camera data
npm run replay -- recordings/<file>.jsonl --round=2 --loop # play a session back into the big screen
```

## Test without phones

- `http://localhost:3000/display.html?sim=1` fakes two hearts 14 bpm apart, each breathing on its own. Press **G** and they gradually follow the guide, and the bond climbs.
- `npm run sim -- A 64` and `npm run sim -- B 78`, in two terminals, run fake phones against a real display. They follow the guide too.
- `npm test` runs the maths tests on synthetic pulse signals and beat trains.
