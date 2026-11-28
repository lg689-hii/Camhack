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

The phone page shows a debug view: a live waveform with white beat markers, bpm, quality, torch status and clock offset.

## Test without phones

- `http://localhost:3000/display.html?sim=1` fakes two hearts that converge over 40 s.
- `npm run sim -- A 72` and `npm run sim -- B 80`, in two terminals, run fake phones against a real display.
- `npm test` runs the maths tests on synthetic pulse signals.
