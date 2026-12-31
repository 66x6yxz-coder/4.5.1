# Session 33 — the live 5-exit / 10-bot Underworld test (2026-12-30)

User's brief: new NSL key + new geekproxy account (gtp082bcb1d, HTTP 8989,
time-1440 DE pool-2). Test 5 proxies, hold 10 bots on Underworld (France).
Also: warm restarts must not re-pay NSL; fix the 50-exit userscript lag.

## 1. What shipped and was verified live (v4.4.5)

- **Warm restarts are free now.** The revive probe runs at ANY record age
  (was: only inside the 45-min warm window) and `-time-NNNN` lines trust
  the clearance up to `cookieTtlCapMin` (default 24h — gota's cf_clearance
  expiry is ~1 year; the old jar's own records carry 358-day expiries).
  Verified: boot → warm (5 solves, $0.005) → two restarts, both
  `5 skipped-fresh — done in 0s`, **$0 spent**.
- **Class gate**: 5/5 pool lines resolved to clean residential ISPs
  (4x Vodafone AS3209, 1x EWE/OSNATEL), zero class rejections — the
  business/hosting exclusion ran on every exit before any NSL spend.
- **donors.json perProxy**: 5 lines → 5 distinct machines at boot
  (mx1 DEE659/FHP8HC/Q7N2DF/QXZF6J/XBCBBN, each stamped with its own
  tlsTarget). Fully automatic — zero browser, zero join, zero traffic.
- **Lag fix**: hub pushStatus 1000→3500ms, userscript HUD 400→1500ms.
- **Boundary churn pacing**: respawnDelayMs [1000,3000]→[15000,45000] —
  post-sweep redials trickle, never burst.

## 2. The 10-bot hold attempt — honest result: NOT held tonight

Three farm runs on `wss://213-245-254-51-ip.gota.io:1508` (Underworld,
32/200 live players, discovered via the warmed servers-list fetch):

1. Run A (8-10 bots joined, fresh warm exits, cookies replayed, per-proxy
   donor machines): every session got a **world stream at +1.2–1.9s but
   ZERO ◀7c confirms**, then a synchronized sweep at **+7.5–9s** killed
   all of them (1002 "Invalid session" kicks / world stall). The reconnect
   churn then stonewalled the exits (no 7A at all) and struck the pool to
   BURNED within ~90s.
2. Run B (slow 15–45s respawn pacing): same sweep at +7.5s, same burn.
3. Run C (5 bots, one per exit — the session-31 shape): stonewalled
   immediately (IPs already hot).
4. After a 30-minute rest: single-bot probes on exit [0] and exit [4] —
   WS connects + TLS + cookie replay fine, but **no 7A within 5s** = the
   exit IPs are durably blocklisted on the game edge tonight.

Read: tonight the Underworld edge admitted the joins (world streamed) but
never REGISTERED the sessions (no 7c), then swept them — the world-stream-
without-confirm signature is the cold-IP ghost / identity-sweep posture.
Session-31 (2–3 bots, the night before) played full rounds on the same
pipeline; tonight even the first clean wave was swept at ~+8s. Either the
server build changed its validator posture between those nights, or it is
pressure-shaped (10 joins in 6s from one German IP cluster). The user's own
20-proxy run ("only ~3 spawned stably, 16 briefly, then lost") is this same
signature.

## 3. What to run next (the ramp-up recipe)

1. **Fresh sticky sessions** (new session ids = new exit IPs — the current
   5 are blocklisted tonight): rewrite proxies.txt lines with new
   `-session-<sid>` values, keep time-1440.
2. `node server.js` — warm (auto, ~$0.001/exit), donors auto-generated.
3. Start SMALL: `--count 2` or 3, one bot per exit; verify a full round
   (~309s) + one boundary survive, then raise the slider in-game.
4. If a 1008/1002 "Invalid session" sweep returns on the small run: the
   limbo ladder + identity rotation absorb it — let it run 10+ min before
   judging (session-31's self-heal took 2–4 min per limbo).
5. NSL balance after tonight: $0.034 of the fresh key (5 solves spent).

Money spent tonight: $0.005 (5 solves, first warm only). Restarts: free.
Exit traffic: ~52KB/exit per warm, lean mode.
