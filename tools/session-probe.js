#!/usr/bin/env node
'use strict';
/*
 * tools/session-probe.js — ONE exit, ONE session, honest verdict (diagnostic).
 *
 *   node tools/session-probe.js --sid <sticky-session-id>            # fresh name + fresh machine
 *   node tools/session-probe.js --sid <id> --name wolfe --donor      # a farm name + the exit's donors.json machine
 *   node tools/session-probe.js --sid <id> --hold 120                # hold longer (default 45s after the 7c)
 *
 * Prints the timeline (7A/7B/7d/47/7c, world frames, close code) and one of
 * HELD / REFUSED(1008 Invalid session) / IDLE-KICK / NO-7A / ERROR. Nothing is
 * written to exits.json; a fresh machine lives in a temp donors file unless
 * --donor is given. One dial = ~10s on a refused exit, ~hold s on a held one.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Bot } = require('../lib/bot');
const { profileForProxy } = require('../lib/tls-profiles');
const { loadProxyFile } = require('../lib/manager');
const { keyOf } = require('../lib/exits');
const cookies = require('../lib/cookies');

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const ROOT = path.join(__dirname, '..');
const cfg = JSON.parse(fs.readFileSync(arg('config', path.join(ROOT, 'config.json')), 'utf8'));
const SID = arg('sid');
if (!SID) { console.log('need --sid <sticky-session-id>'); process.exit(1); }
const HOLD = Math.max(10, parseInt(arg('hold', '45'), 10)) * 1000;
const USE_DONOR = argv.includes('--donor');
const file = cfg.proxiesFile != null ? String(cfg.proxiesFile) : 'proxies.txt';
const abs = path.isAbsolute(file) ? file : path.join(ROOT, file);
const loaded = loadProxyFile(fs.existsSync(abs) ? abs : path.join(ROOT, 'proxies.txt'));
const proxy = (loaded.proxies || []).find((p) => String(p.username).includes('session-' + SID + '-time'));
if (!proxy) { console.log('no proxy line for session', SID); process.exit(1); }
const key = keyOf(proxy);
const cookieRec = cookies.forProxy(proxy);
if (!cookieRec) { console.log('no cf_clearance record for', SID, '— warm it first'); process.exit(1); }
const NAME = arg('name') || 'p' + Math.random().toString(36).slice(2, 8);
const tlsProfile = profileForProxy(proxy);
const tmpDonors = path.join(os.tmpdir(), `session-probe-donors-${SID}.json`);
// --wander            → inputWander on (default drift)
// --wander '{"radius":1500,"hz":25,"moveMs":[90000,90000],"pauseMs":[0,0]}'  → custom (e.g. full-speed circling)
let wander = false;
if (argv.includes('--wander')) wander = true;
else if (arg('wander')) { try { wander = JSON.parse(arg('wander')); } catch { wander = true; } }
const DUMP = arg('dump');
// --donors-file <path>: wear the per-proxy machine stored in that file (same code path as --donor, different store)
const DONORS_FILE = arg('donors-file');
const botCfg = { ...cfg, botNames: [NAME], inputWander: wander, ...(USE_DONOR ? {} : DONORS_FILE ? { donorsFile: DONORS_FILE } : { donorsFile: tmpDonors }) };
if (!USE_DONOR) { try { fs.unlinkSync(tmpDonors); } catch { /* none */ } }

const t0 = Date.now();
const ts = () => `[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s]`;
let world = 0;
const bot = new Bot({
  id: 9900 + (parseInt(SID.replace(/\D/g, '').slice(-4), 10) || 0), gameUrl: arg('url', 'wss://213-245-254-51-ip.gota.io:1508'), origin: 'https://gota.io',
  userAgent: tlsProfile.ua, tlsProfile, proxy, profile: 'camlan', stdKeys: cfg.stdKeys || null, joinMode: 'instant',
  transport: 'utls', hubTransport: null, cfg: botCfg,
  log: () => {},
});
// --dump <file>: every frame both ways as JSON lines {t, dir, len, hex} (first 96 bytes) — offline world decoding
const frames = [];
let lastWs = null;
const tap = setInterval(() => {
  if (bot.ws && bot.ws !== lastWs) {
    lastWs = bot.ws;
    const t0s = Date.now();
    bot.ws.on('message', (data) => { frames.push({ t: Date.now() - t0s, dir: 'rx', len: data.length, hex: data.toString('hex').slice(0, 192) }); });
    const origSend = bot.ws.send.bind(bot.ws);
    bot.ws.send = (data, ...rest) => { frames.push({ t: Date.now() - t0s, dir: 'tx', len: data.length, hex: data.toString('hex').slice(0, 192) }); return origSend(data, ...rest); };
  }
}, 50);
bot.on('log', (m) => { const s = String(m).replace(/\s+/g, ' '); if (/7A|7B|7d|◀ 47|7c|e5|68|7e|connected|close|kicked|stall|spawn|ingame|wander/i.test(s)) console.log(ts(), s.slice(0, 150)); });
let done = false;
const finish = (verdict, note) => {
  if (done) return; done = true;
  clearTimeout(timer); clearInterval(poll); clearInterval(tap);
  if (DUMP) { fs.writeFileSync(DUMP, frames.map((f) => JSON.stringify(f)).join('\n') + '\n'); console.log(`${frames.length} frames dumped to ${DUMP}`); }
  console.log(`\n${'─'.repeat(50)}\n${ts()} ${SID} name=${NAME} machine=${USE_DONOR ? 'donors.json' : DONORS_FILE ? DONORS_FILE : 'fresh'} → ${verdict}${note ? ' — ' + note : ''} · world frames ${frames.filter((f) => f.dir === 'rx' && f.hex.startsWith('02')).length} · alive ${Math.round((Date.now() - t0) / 1000)}s`);
  try { bot.destroy(); } catch { /* ignore */ }
  setTimeout(() => process.exit(0), 300);
};
bot.on('dead', (b, reason) => {
  const r = String(reason);
  if (/Invalid session/i.test(r)) finish('REFUSED', r.slice(0, 90));
  else if (/idle too long/i.test(r)) finish('IDLE-KICK', r.slice(0, 90));
  else finish(/challenge-timeout|no-challenge/.test(r) ? 'NO-7A' : 'ERROR', r.slice(0, 90));
});
bot.on('state', (st) => { if (st === 'spawned' || st === 'ingame') console.log(ts(), 'state →', st); });
const timer = setTimeout(() => finish('TIMEOUT', 'no verdict'), HOLD + 40000);
const poll = setInterval(() => {
  if (bot._7cAt && Date.now() - bot._7cAt >= HOLD) finish('HELD', `world ${bot._lastWorldAt && Date.now() - bot._lastWorldAt < 3000 ? 'streaming' : 'quiet'}`);
}, 500);
console.log(`${ts()} probing exit ${SID} (${key.slice(0, 60)}) · name ${NAME} · machine ${USE_DONOR ? 'donors.json (as the farm wears it)' : 'FRESH (temp donors file)'} · hold ${HOLD / 1000}s · inputWander ${botCfg.inputWander}`);
bot.start();
