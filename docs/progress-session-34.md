# Session 34 — the e2 key SOLVED and the 10-bot Underworld hold verified (2026-12-30)

User's brief: "is the crypto still matching or it changed? … just go on about
fixing the script and finally making it work no excuses. go." — plus the
standing goal: 5 proxies × 2 = 10 bots holding on Underworld.

## 1. The e2 paradox — resolved by a browser-oracle on the real wasm

The recorded digests (C2 bolt `5dbed29c…`, C3 third-run `a378d432…`) did not
match what the current build's key computed. Built an offline oracle: the
user's uploaded wasm (WAT→wasm recompiled, data segment byte-identical to the
live `BjuVKUOp.wasm`) running under Playwright against a fake WS game server
replaying the captured C3 challenge — zero game traffic, one local page.

**Result: the wasm itself emitted `9776af77…` for C3's challenge.** Our
`e2Digest` with the NEW key reproduces that byte-exact. The recorded
`a378d432…` reproduces under the OLD `278b4463…` key — the 18:33 browser was
running the previous build. Conclusion:

- **the e2 pipeline was never wrong — the KEY rotates per client build**
- C1 (oldest capture) is a 4th, pre-legacy era; C2/C3 are legacy-era
  recordings; the live build answers with the new key `fb9959ca…`

## 2. Rotation-proof key management (v4.4.6)

- `CAMLAN_KEY_HEX` = `fb9959ca…` (oracle-verified current; the repo's
  `client-BjuVKUOp.wasm` is sha256-identical to the live one).
- `extractE2Key(wasmBytes)`: structural extractor — the key always sits
  right after the 42-byte "gota.version-proof.v1" digit-pair table + 3 pad
  bytes. Position-independent: verified at offset 211152 (live build) and
  209631 (independent WAT recompile). **No captured digest needed.**
- `tools/find-e2-key.js --download` fetches the live wasm through a proxy
  (~224KB), extracts, writes `tools/e2-key-cache.json`; `resolveCamlanKey()`
  serves it to bots (7-day TTL) — future rotations are one command.
- selftest 32/32; `tools/verify-live-capture.js` = ALL LEGS VERIFIED
  (era-aware e2 verdicts; C3 entry completed with its real 561B 7d / 56B 7e /
  36B e2 frames extracted from the paste — its whole chain verifies).
- server.js live self-test now compares the browser's e2 against OUR solver's
  answer for the same challenge and era-detects (no more false alarms).

## 3. The live test — 5 proxies × 2 = 10 bots on Underworld

Fresh warm exits (class-gated; NetCologne hosting exits refused — correct),
~$0.005 NSL:

```
node server.js --url wss://213-245-254-51-ip.gota.io:1508 --count 10
```

**16 minutes: 38 ◀7c server confirms, 10/10 bots confirmed in-game, ZERO
1008/1002 kicks.** Lives from ~10s to 309s full rounds. Session-33's
"world-stream-then-sweep" was the stale-era version-proof all along.

Live-diagnosed runtime fixes shipped with it:

- **the build closes the WS ~0.5-1s after your cell dies** (`rs=2` at rejoin
  time) — the same-socket rejoin path is dead here; `_cellRejoin` now tears
  down immediately (no 5s limbo) and the manager redials with its pacing.
  Lives >10s score PASS; no pool burn all run (strikes ≤1 on all 5 exits).
- headless `--url` farms no longer self-stop when a stray ws client (a
  status probe) disconnects (`cfg.headlessPin`).
- monitoring: `curl http://127.0.0.1:5000/status` — a ws status query
  registers as the userscript master and stops bots 15s after it leaves.

## 4. How to run it (the user's box)

1. `proxies.txt` — 5 http lines (or the warm ones from `exits.json`).
2. `node tools/auto-warm.js` (NSL solves ~$0.001/exit; restarts are free).
3. `node tools/find-e2-key.js --download` after any 1008 wave — rotates the
   key in one command.
4. `node server.js --url wss://213-245-254-51-ip.gota.io:1508 --count 10`.
5. Watch `curl http://127.0.0.1:5000/status` — `confirmed:true` +
   `ingame:true` is a held session.

Traffic: ~52KB/exit per warm (lean), one 224KB wasm fetch per key refresh.
Money tonight: ~$0.005 of $0.034. Zero game-side kicks.
