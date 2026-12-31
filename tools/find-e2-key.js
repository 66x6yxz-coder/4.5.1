#!/usr/bin/env node
'use strict';
/*
 * tools/find-e2-key.js — e2 version-proof key extraction (rotation-proof).
 *
 * HOW IT WORKS (2026-12-30, oracle-verified): the 128B camlan e2 key sits at
 * a FIXED STRUCTURAL position in the client wasm BjuVKUOp.wasm — right after
 * the 42-byte "gota.version-proof.v1" digit-pair table (pair (lo,hi) encodes
 * char c = hi + 36*lo) and 3 zero pad bytes. Verified position-independent
 * across the deployed build (table@211152) and an independent WAT
 * recompilation (table@209631). No captured digest is needed.
 *
 *   node tools/find-e2-key.js                     # structural extract from client-BjuVKUOp.wasm
 *   node tools/find-e2-key.js --wasm <file>       # ... from any wasm binary
 *   node tools/find-e2-key.js --download           # fetch the LIVE wasm through a proxy, extract, cache
 *   node tools/find-e2-key.js --verify             # + cross-verify vs live-capture-data.json (brute check)
 *
 * --download writes tools/e2-key-cache.json; lib/crypto.js resolveCamlanKey()
 * picks it up on the next start (7-day TTL) so bots track build rotations
 * automatically. --download needs a proxy (proxies.txt) and warm cf_clearance
 * (tools/auto-warm.js) — one ~224KB fetch, then zero traffic.
 */
const fs = require('fs');
const path = require('path');
const c = require('../lib/crypto');

const argv = process.argv.slice(2);
const ROOT = path.join(__dirname, '..');
const CACHE = path.join(__dirname, 'e2-key-cache.json');
const DEFAULT_WASM = path.join(ROOT, 'client-BjuVKUOp.wasm');
const LIVE_WASM_URL = 'https://gota.io/camlan/BjuVKUOp.wasm';

function report(found, src) {
  if (!found) { console.log(`✗ no version-proof table in ${src} — not a camlan client wasm?`); process.exit(1); }
  console.log(`★ ${src}`);
  console.log(`  table @${found.tableOffset}, key @${found.offset} (128B)`);
  const era = c.CAMLAN_KEYS_BY_ERA.indexOf(found.keyHex);
  console.log(`  era: ${era === -1 ? 'NEW — key rotated since the baked-in eras' : `matches baked-in era #${era} (${['CURRENT', 'LEGACY', 'PREV2'][era]})`}`);
  if (found.keyHex === c.CAMLAN_KEY_HEX) console.log('  == the key baked into lib/crypto.js (no change needed)');
  else console.log(`\nNEW CAMLAN_KEY_HEX:\n${found.keyHex}\n(update lib/crypto.js or rely on the cache below)`);
  return found;
}

function writeCache(found, src) {
  fs.writeFileSync(CACHE, JSON.stringify({
    keyHex: found.keyHex, keyOffset: found.offset, source: src,
    extractedAt: Date.now(),
  }, null, 2) + '\n');
  console.log(`  cache written: ${path.relative(ROOT, CACHE)} (bots pick it up via resolveCamlanKey)`);
}

function verifyAgainstCaptures(keyHex) {
  // cross-check: every capture whose recorded digest this key reproduces
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'live-capture-data.json'), 'utf8'));
  const hex = (s) => Buffer.from(String(s).replace(/\s+/g, ''), 'hex');
  let matched = 0, total = 0;
  for (const [name, cap] of Object.entries(data)) {
    if (!cap || !cap.frame7a) continue;
    total++;
    const d = c.e2Digest(hex(cap.frame7a), 'camlan', null, 'a', keyHex);
    if (d === cap.wantE2) { matched++; console.log(`  ✓ reproduces ${name}'s recorded digest ${cap.wantE2}`); }
  }
  if (!matched) console.log(`  (no recorded capture matches this key — expected for a brand-new era)`);
  console.log(`  cross-check: ${matched}/${total} recorded digests reproduced`);
}

async function downloadLiveWasm() {
  // same fetch discipline as the bots: vendored libcurl-impersonate first,
  // chrome ClientHello, through a proxy from the pool, with warm cf_clearance
  require('../lib/impers-cache');
  const m = await import('impers');
  await m.isUsingImpersonate();
  const { parseProxies, loadProxyFile } = require('../lib/manager');
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const seen = new Set(parseProxies(cfg.proxies).map((p) => `${p.host}:${p.port}`));
  const file = cfg.proxiesFile != null ? String(cfg.proxiesFile) : 'proxies.txt';
  const abs = path.isAbsolute(file) ? file : path.join(ROOT, file);
  const loaded = loadProxyFile(abs);
  const pool = [...parseProxies(cfg.proxies), ...((loaded && loaded.proxies) || []).filter((p) => !seen.has(`${p.host}:${p.port}`))];
  if (!pool.length) { console.log('no proxies in the pool — cannot download; use the structural mode on a local wasm instead'); process.exit(1); }

  // warm cf_clearance from the registry, if any (tools/auto-warm.js output)
  let cookie = '';
  try {
    const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'exit-health.json'), 'utf8'));
    const warm = Object.values(reg).find((e) => e && e.cf_clearance);
    if (warm) cookie = `cf_clearance=${warm.cf_clearance}`;
  } catch { /* no registry yet — try without */ }

  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const last = { err: null };
  for (let i = 0; i < Math.min(pool.length, 3); i++) { // try at most 3 exits — one 224KB fetch each
    const p = pool[i];
    const proxy = `http://${encodeURIComponent(p.username || '')}:${encodeURIComponent(p.password || '')}@${p.host}:${p.port}`;
    try {
      const r = await m.fetch(LIVE_WASM_URL, {
        impersonate: 'chrome131', proxy, timeout: 20,
        headers: { 'User-Agent': UA, ...(cookie ? { Cookie: cookie } : {}) },
      });
      if (r.status !== 200) { last.err = `HTTP ${r.status}`; continue; }
      const buf = Buffer.from(await r.arrayBuffer());
      console.log(`fetched live wasm: ${buf.length}B via ${p.host}:${p.port} (through-exit traffic only)`);
      fs.writeFileSync(DEFAULT_WASM, buf);
      return DEFAULT_WASM;
    } catch (e) { last.err = e.message; }
  }
  console.log(`download failed (${last.err || 'no exit worked'}); falling back to the local ${path.basename(DEFAULT_WASM)}`);
  return fs.existsSync(DEFAULT_WASM) ? DEFAULT_WASM : null;
}

(async () => {
  let wasmPath = null;
  if (argv.includes('--download')) wasmPath = await downloadLiveWasm();
  else if (argv.includes('--wasm')) wasmPath = argv[argv.indexOf('--wasm') + 1];
  else wasmPath = DEFAULT_WASM;

  if (!wasmPath || !fs.existsSync(wasmPath)) {
    console.log(`wasm not found (${wasmPath}) — run with --download, or drop a client-BjuVKUOp.wasm in the repo root`);
    process.exit(1);
  }
  const found = c.extractE2Key(fs.readFileSync(wasmPath));
  report(found, wasmPath);
  if (argv.includes('--download') || argv.includes('--cache')) writeCache(found, wasmPath);
  if (argv.includes('--verify')) verifyAgainstCaptures(found.keyHex);
})();
