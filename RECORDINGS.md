# Recordings (format v2)

Every session is recorded on the server, so the maths can be re-run and
improved later on real data. Nothing here is needed to play; it is for
future tuning.

## What is recorded

| From | Type | What |
|---|---|---|
| phone | `samples` | **every camera frame**, finger on or off: `cols` names the columns, `data` is the rows. Sent every 0.5 s. |
| phone | `beat` | every beat the phone found: `t` (server ms), `tl` (phone ms), `bpm`, `quality`, `moved` (finger moved in the last second; still scored, it only drives the "keep still" hints), `filled` (a repaired missed beat), `ch` (colour channel used); with the AirPods helper also `air` (its rate then), `camBpm` (the camera's own number when `bpm` was corrected), `airOff` (interval far from the AirPods' rate, not scored), `bridge` (a beat made at the AirPods' rate while the camera lost the pulse, not scored) |
| phone | `status` | every 0.5 s: `finger`, `live`, `moved`, `bpm`, `quality`, `torch`, `ch`, `align` (the finger checklist passed), `hint` |
| phone | `camera` | when the camera or its settings change: lens label, native app camera, torch, the app's exposure / ISO / shutter / fps |
| phone | `air` | AirPods helper: each AirPods heart-rate reading, `bpm`, `t` (server ms), `tl` (phone ms) |
| phone | `device` | once per page load: `dev` (the phone's id, kept across reloads), user agent, app or browser, screen, URL |
| display / online host (A's phone) | `score` | every second: bond, in sync, hold, won, level, guide, and the scoring's workings (`followA/B`, `shareA/B`, `swingA/B`, `phaseDiffDeg`, `agree`, `breath`, `rate`, `C`, `raw`, ...) |
| display / online host | `event` | `sync`, `unsync`, `finish` (with `ms`), `reset`, `level` |
| display | `run` | each finished run in the RunLog format (`public/runlog.js`) |
| display | `device` | once: user agent, URL, the scoring settings |
| display | `mark` | round marks (key N) |
| online phones | `sync`, `ctl` | A's session state sent to B, and B's requests |
| server | `guide` | the breathing guide: `on`, `rate` (breaths/min), `t0` (server ms the cycle started) |
| server | `presence`, `conn` | which phones are connected; every connect / disconnect (`dev` = device id) |
| Lab | `lab` | each Lab run: `meta`, `columns`, `frames` (every frame), `result` |

`samples` columns: `t` (server ms, = phone time + `off`), `r`, `g`, `b`
(average brightness 0..255), `coverage` (share of the picture that is red),
`saturated` (share blown out), `finger` (1 if the phone counted the finger
as on). `off` (phone-to-server clock offset) and `rtt` are on each message.

## Every line

One JSON object per line (`.jsonl`):

```
{"ts": 1795910609990, "v": 2, "type": "beat", "role": "phone", "player": "A", "room": "", "sid": "mx12ra01s5x77v", "seq": 812, ...}
```

- `ts` server time the line was received (ms since 1970); `v` format version.
- `role` phone / display; `player` A / B; `room` the online room code ('' = big screen).
- `sid` the page load that sent it, `seq` its message number (1, 2, 3, ...).
  `resend: true` = sent again after a reconnect.

## Nothing is lost

Pages keep every recorded message until the server says it is stored
(`{type:'ack', sid, upto}`), and send the rest again after any reconnect.
They also copy what is unconfirmed to localStorage, so a reload or crash
sends it on the next page load. The server writes about once a second
(local) or every 2 s (Cloudflare) and only then acks.

So a message can arrive twice: **drop repeats by (`sid`, `seq`)**. And data
sent again after a restart lands in the session that was open then, so for
one page load, gather by `sid` across sessions if needed; sort by `t`.
`tools/fetch-recordings.js` and `tools/analyse.js` drop repeats already.

Check a page load is complete: its `seq` runs 1..N with no gaps.

## Sessions

One per big-screen match (`_screen-K7M2`) or online room (`_room-K7M2`). A new one starts after 2 minutes with
nothing from a phone, and whenever the server restarts (e.g. a deploy).
Names sort by time: `2026-11-28T14-03-22-118Z_screen`,
`..._room-K7M2`, `..._lab`.

## Getting them

- `GET /recordings` list, `?format=json` the index (`name`, `kind`, `room`,
  `started`, `last`, `lines`, `bytes`, `types`, `players`, `sids`),
  `?name=<name>` one session's `.jsonl`.
- `node tools/fetch-recordings.js https://camhack.lg689.workers.dev`
  downloads all of them into `recordings/<site>/` (run it again any time:
  it only fetches what changed).
- Locally: `recordings/<name>.jsonl` and `<name>.meta.json` (`REC_DIR` to
  move them, `RECORD=0` to turn recording off).
- On Cloudflare: Durable Object storage, keys `rec:<name>:<ms>-<n>-<part>`
  (pieces of the text, in order) and `idx:<name>`.

Version 1 (before 29 Nov 2026): one file per server run, no `v`/`sid`/`seq`,
`samples` rows `[t, r, g, b]` only while the finger was on, online rooms
not recorded.
