# Session 35 — the kicks decoded: exit admission, the 300s idle kick, refusal waves (2026-12-31)

User's brief: "do ur master analysis and then go to work … don't come back until
you have found proof/solution." Standing goal: 5 proxies × 2 = 10 bots holding
on Underworld, Node.js only, no browsers on the proxies.

## 1. Three different server verdicts, previously conflated as "Invalid session"

Every death today was attributed from the server's own close frame (`◀ socket
close code=… reason=…`, `ws._closeFrameReceived`) — never from the guard timer.
That split the old single "1008" bucket into three mechanisms:

| verdict | when | what it means | evidence |
|---|---|---|---|
| **1008 "Invalid session"** ~0.5s after the 7c, on FIRST contact | per **exit IP** | the server refuses that IP; stable 40+ min; a re-dial is refused instantly at connect | cookie swap, Chromium-WebSocket transport A/B, pacing — all unchanged the verdict; `tools/admission-probe.js`: 24 of 105 pool-2 exits accepted, spread across the whole run (not a time window) |
| **1008 "Kicked for being idle too long"** at **exactly 300s after the socket opened** | per session, **timer, not activity** | see §3 | 8/10 bots at +309s (09:49), 7/10 at +309s (10:12); B9 was kicked 310s after connect although it had rejoined at +69s; a bot with a far cursor circling at 25 Hz was kicked at +311s too |
| **1008 "Invalid session" on a RE-dial shortly after a kick** | **server-wide wave**, ≤ ~10 min | every exit is refused, warm ones included, whatever the name/machine; the SAME exit + the SAME kicked name held again 12 min later; a fresh name held on a just-refused exit 3 min into the wave | 09:48:38–09:53:05: 15 dials on 14 probe-accepted exits, all refused; 10:02/10:04 same exit + kicked name → HELD; 10:16 fresh name on an exit whose previous name was kicked 2.5 min earlier → HELD; 10:23 'sable' (kicked 10:12:44) on another exit → HELD |

The admission model (v4.5.0) stays: probe exits once, keep the ones that hold.
What changes (v4.5.1): a 1008 on a re-dial is **not** the exit's verdict — the
farm must not shelve exits during a wave (run 09:48 emptied the whole warm list
in 5 min: 24 flagged). `manager._noteKick1008()`: ≥3 different exits refused
inside 5 min → "1008 WAVE" → all dials held for 10 min (×2 per further wave,
cap 30 min), the exits refused inside the wave are taken back out of
`flagged` (`exits.unflag()`), the bot keeps its exit. Verified live at
10:13:58: the wave fired on the third distinct exit and the exits stayed warm.

## 2. Fixes shipped in v4.5.1

- `lib/exits.js`: `classify()` no longer reads "Kicked for being idle too long"
  as an exit verdict (it is a 1008 too); `unflag(key)`.
- `lib/manager.js`: `_noteKick1008()` wave detector (above); idle-kick log line
  with the fix pointer; "Invalid session" rotates the bot only when it is the
  exit's own verdict; the single-proxy delay floor keys on "Invalid session".
- `lib/bot.js`: `inputWander` gains `centered: true` (viewport offsets, the
  coordinate space the real client sends).
- `server.js`: a headless farm (`--url`) defaults `inputWander` on unless the
  config sets it explicitly; `config.json` ships `"inputWander": true` plus
  the three wave knobs.
- `tools/session-probe.js` (new): one exit, one session, honest verdict
  (HELD / REFUSED / IDLE-KICK / NO-7A), optional frame dump and custom wander —
  the tool every claim above was made with.
- `tools/capture-play.js` (new): the REAL client through one warm exit with
  CDP-level WebSocket capture (the shield keeps pristine `WebSocket` refs from a
  hidden iframe, so page-level hooks are bypassed) and an in-page mouse circle.

## 3. The 300s "Kicked for being idle too long" — mapped, NOT solved

The server kills the cell (0xF0) and closes with that message exactly 300s
after the socket opened. It is a per-session ceiling our bots hit almost
always; what does and does not influence it (one session each, `tools/session-probe.js --hold 330`):

| variant | sessions | result |
|---|---|---|
| no cursor input after the join (farm 09:44) | 10 | kicked +309s |
| `inputWander` drift around a world anchor, 12/s (farm 10:07) | 10 | kicked +309s |
| far cursor circling at 25 Hz, world anchor ±1500 | 1 | kicked +311s |
| viewport-centred offsets ±300 around (0,0), 12–20 Hz | 7 | **2 HELD (+332s, +333s)**, 5 kicked (+303–311s) |
| constant viewport offset (full-speed travel) | 2 | kicked +311s |
| donor machine (donors.json) vs fresh machine | — | no difference seen: fresh machines were kicked too; the two that held were fresh |
| the exact machine that held once, re-run on the same exit | 1 | kicked +311s — the two escapes are not a property of the machine either |
| same exit (jnbekvdhk1), same minute | — | one held, two kicked |
| rejoin on the same socket at +69s / +205s | 2 | still kicked 310s after the CONNECT (the timer is not reset by a rejoin) |

So the cursor packets do not reliably reset the timer, and neither does
anything else I could vary from the client side: 2 of 21 sessions that reached
the mark survived (both on exit jnbekvdhk1, 10:52 and 11:05), 19 were kicked
at +303..311s, and re-running the surviving machine did not survive again.
Treat the ceiling as "always", the two escapes as noise. What IS known:

- the real client's mouse packet is `[0x10][i32 LE x][i32 LE y]` (9 bytes) —
  identical in shape to ours (CDP capture of the live client, 10:36); the real
  client sends viewport-centred offsets (−140..−94, −500..−302) and keeps
  sending ~8 frames/s with the mouse at rest. `inputWander` therefore sends
  centred offsets by default now (`centered:false` restores the old drift).
- the handshake frames (f0/47/00+name+0000/7b/e2/7d/e5/68/7e) have the same
  shape and order as the real client's.
- the first real-client run was closed by the server after 57s for an unknown
  reason; the second hit a Cloudflare challenge page. There is therefore NO
  real-client >300s baseline yet — whether a genuine browser session on these
  exits survives the timer is unverified. That is the next experiment, and it
  decides between "our fingerprint fails a deeper check at 300s" and "these
  exits/this headless client get ceilinged regardless".

What the farm does about it meanwhile (v4.5.1): the kick is classified as a
clean death (not an exit verdict), the exit's donor machine is rotated for the
next dial, the re-dial refusals that follow are treated as a wave (§1) so the
exits are kept, and the HUD/log say exactly what happened.

## 4. Capacity, honestly

- 24 of 105 pool-2 exits are accepted right now → 48 bots at 2 per exit.
- A held session currently lasts **~5 minutes** (the idle kick), then the
  kicked name/exit is refused for up to ~10 min (the wave pause matches that).
- Yesterday's "16 min, 0 kicks" was real but every session inside it was
  shorter than 5 min (38 rejoins for 10 bots — round resets), so it never met
  the 300s timer.

## 5. Workflow

```
node tools/admission-probe.js          # → proxies-clean.txt (accepted exits) + warm/flagged verdicts in exits.json
node server.js                         # dials the probe-accepted (warm) exits only — dialWarmOnly:true
node tools/session-probe.js --sid <id> # single-exit diagnosis when in doubt
```
