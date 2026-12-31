#!/usr/bin/env node
'use strict';
/*
 * tools/admission-probe.js — v4.5.0 EXIT ADMISSION: find which exit IPs the
 * game server currently ACCEPTS, before the farm burns time on the rest.
 *
 * Why (2026-12-31, proven live): the game refuses sessions per EXIT IP with
 * "1008 You were kicked. Invalid session" — decided ~0.5–9s after the 7c
 * (or instantly at connect), independent of our fingerprint, cookie, input,
 * pacing and even of the transport (the same bytes over a real Chromium
 * socket are kicked on refused exits and held on accepted ones). On the
 * shared residential pool roughly 7 of 10 never-dialed exits were refused on
 * FIRST contact; a refused exit stays refused for 40+ min, and re-dialing it
 * earns an instant 1008 at connect. So: probe each exit ONCE, keep the exits
 * that hold, shelve the rest.
 *
 *   node tools/admission-probe.js                 # probe every exit in proxies.txt
 *   node tools/admission-probe.js --lanes 3       # parallel probes (default 3)
 *   node tools/admission-probe.js --window 25     # seconds to hold after 7c (default 25)
 *   node tools/admission-probe.js --url wss://…   # game server (default Underworld)
 *
 * Writes proxies-clean.txt (the accepted exits, in probe order) and records
 * verdicts in exits.json (flagged exits are shelved for exitFlagCooldownMs;
 * accepted exits are marked warm). Exits without a cf_clearance record are
 * skipped (warm them first: node tools/auto-warm.js). One bot per exit, one
 * dial per exit — a refused exit costs ~10s, an accepted one ~window seconds.
 */
const fs = require('fs');
const path = require('path');
const { Bot } = require('../lib/bot');
const { profileForProxy } = require('../lib/tls-profiles');
const { parseProxies, loadProxyFile } = require('../lib/manager');
const { ExitRegistry, keyOf, shortKey } = require('../lib/exits');
const cookies = require('../lib/cookies');

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const ROOT = path.join(__dirname, '..');
const cfg = JSON.parse(fs.readFileSync(arg('config', path.join(ROOT, 'config.json')), 'utf8'));
const LANES = Math.max(1, parseInt(arg('lanes', '3'), 10));
const WINDOW = Math.max(10, parseInt(arg('window', '25'), 10)) * 1000;
const GAP = Math.max(0, parseInt(arg('gap', '6000'), 10));
const GAME_URL = arg('url', 'wss://213-245-254-51-ip.gota.io:1508');
const limit = arg('limit') ? parseInt(arg('limit'), 10) : Infinity;

const seen = new Set(parseProxies(cfg.proxies).map((p) => `${p.host}:${p.port}@${p.username}`));
const file = cfg.proxiesFile != null ? String(cfg.proxiesFile) : 'proxies.txt';
const abs = path.isAbsolute(file) ? file : path.join(ROOT, file);
const loaded = loadProxyFile(fs.existsSync(abs) ? abs : path.join(ROOT, 'proxies.txt'));
const pool = [...parseProxies(cfg.proxies), ...((loaded && loaded.proxies) || []).filter((p) => !seen.has(`${p.host}:${p.port}@${p.username}`))].slice(0, limit);
if (!pool.length) { console.log('no proxies in the pool'); process.exit(1); }

const log = (m) => console.log(m);
const exits = new ExitRegistry(cfg, (m) => { if (!/^\[exits\] .* (skipped|BURNED)/.test(m)) console.log(m); });
exits.ensure(pool);
const results = [];
let next = 0;
let lastDialAt = 0;

function probeOne(proxy, idx) {
  return new Promise((resolve) => {
    const key = keyOf(proxy);
    const rec = exits.rec(key);
    if (!cookies.forProxy(proxy)) { results.push({ idx, key, verdict: 'NO-COOKIE', note: 'warm it first' }); return resolve(); }
    if (rec && rec.state === 'burned') { results.push({ idx, key, verdict: 'SKIPPED', note: 'burned' }); return resolve(); }
    if (rec && rec.state === 'flagged' && Date.now() - (rec.flaggedAt || 0) < exits.flagCooldownMs) { results.push({ idx, key, verdict: 'SKIPPED', note: 'flagged ' + Math.round((Date.now() - rec.flaggedAt) / 60000) + 'm ago' }); return resolve(); }
    const wait = Math.max(0, lastDialAt + GAP - Date.now());
    lastDialAt = Date.now() + wait;
    const tlsProfile = profileForProxy(proxy);
    const t0 = Date.now();
    let done = false;
    const finish = (verdict, note) => {
      if (done) return; done = true;
      clearTimeout(timer); clearInterval(poll);
      try { bot.destroy(); } catch { /* ignore */ }
      if (verdict === 'FLAGGED') exits.record(key, 'flagged', note);
      else if (verdict === 'ACCEPTED') exits.record(key, 'pass', `admission: held ${Math.round((Date.now() - (bot._7cAt || t0)) / 1000)}s after 7c`);
      results.push({ idx, key, verdict, note, secs: Math.round((Date.now() - t0) / 1000), ip: (exits.rec(key) || {}).exitIp || '?' });
      console.log(`  [${idx + 1}/${pool.length}] ${shortKey(key)} ${(exits.rec(key) || {}).exitIp || ''} → ${verdict}${note ? ' (' + note + ')' : ''} ${Math.round((Date.now() - t0) / 1000)}s`);
      resolve();
    };
    const bot = new Bot({
      id: idx, gameUrl: GAME_URL, origin: 'https://gota.io', userAgent: tlsProfile.ua, tlsProfile, proxy,
      profile: 'camlan', stdKeys: cfg.stdKeys || null, joinMode: 'instant', transport: 'utls', hubTransport: null,
      cfg: { ...cfg, inputWander: false }, log: () => {},
    });
    bot.on('dead', (b, reason) => {
      const v = ExitRegistry.classify(reason);
      if (v === 'flagged') finish('FLAGGED', String(reason).slice(0, 70));
      else finish(/challenge-timeout|no-challenge/.test(reason) ? 'NO-7A' : 'ERROR', String(reason).slice(0, 60));
    });
    const timer = setTimeout(() => finish('TIMEOUT', 'no verdict within ' + (WINDOW + 20000) / 1000 + 's'), WINDOW + 20000);
    const poll = setInterval(() => {
      if (bot._7cAt && Date.now() - bot._7cAt >= WINDOW) {
        const fresh = bot._lastWorldAt && Date.now() - bot._lastWorldAt < 3000;
        finish('ACCEPTED', fresh ? 'world streaming' : 'alive (world quiet)');
      }
    }, 500);
    setTimeout(() => bot.start(), wait);
  });
}

(async () => {
  console.log(`admission probe: ${pool.length} exit(s) · ${LANES} lane(s) · ${GAP}ms gap · hold ${WINDOW / 1000}s after 7c · ${GAME_URL}`);
  console.log('verdicts: ACCEPTED = held ' + WINDOW / 1000 + 's after the 7c · FLAGGED = 1008 "Invalid session" (exit IP refused) · NO-7A = no challenge (rate limit — inconclusive, re-probe later)');
  const t0 = Date.now();
  await Promise.all(Array.from({ length: LANES }, async () => {
    while (next < pool.length) { const i = next++; await probeOne(pool[i], i); }
  }));
  const acc = results.filter((r) => r.verdict === 'ACCEPTED');
  const flg = results.filter((r) => r.verdict === 'FLAGGED');
  const no7 = results.filter((r) => r.verdict === 'NO-7A');
  const err = results.filter((r) => r.verdict === 'ERROR' || r.verdict === 'TIMEOUT');
  console.log(`\n${'─'.repeat(60)}\nadmission: ${acc.length} ACCEPTED · ${flg.length} FLAGGED · ${no7.length} NO-7A · ${err.length} ERROR/TIMEOUT · ${results.filter((r) => r.verdict === 'SKIPPED' || r.verdict === 'NO-COOKIE').length} skipped — ${Math.round((Date.now() - t0) / 1000)}s`);
  const lineOf = (p) => `${p.protocol === 'auto' ? 'http' : p.protocol}://${encodeURIComponent(p.username || '')}:${encodeURIComponent(p.password || '')}@${p.host}:${p.port}`;
  const cleanLines = acc.map((r) => lineOf(pool[r.idx]));
  fs.writeFileSync(path.join(ROOT, 'proxies-clean.txt'), cleanLines.length ? cleanLines.join('\n') + '\n' : '');
  console.log(`accepted exits written to proxies-clean.txt (${cleanLines.length} line(s)) — farm capacity right now: ${cleanLines.length} exit(s) × botsPerProxy ${cfg.botsPerProxy || 1} = ${cleanLines.length * (cfg.botsPerProxy || 1)} bot(s)`);
  if (no7.length) console.log('note: NO-7A exits were not judged (the edge throttled the probe) — run again later to classify them');
  process.exit(0);
})();
