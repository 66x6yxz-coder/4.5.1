#!/usr/bin/env node
'use strict';
/*
 * tools/verify-donor-per-proxy.js — offline verification of the v4.4.4
 * "donor per proxy" system (one machine identity per exit IP, no browser,
 * no game join). Checks, in order:
 *
 *  1. DISTINCT       — three proxy keys get three pairwise-different machines
 *                       (mx1/mx2/mx3/machineHash/cv/au all differ)
 *  2. PERSISTED      — the identities are in donors.json under perProxy[<key>]
 *                       and a SECOND process/reader sees the same values
 *  3. ROTATION       — rotateProxyIdentity(k2) changes ONLY k2's machine;
 *                       k1/k3 untouched; persisted
 *  4. LEGACY MIGRATE — a v4.4.3 flat-array donors.json loads as the browser
 *                       section; saveDonors adds perProxy without clobbering
 *  5. BOT WIRING     — Bot._resolveIdentityForDial() re-resolves per dial
 *                       (exit rotation → the NEW exit's machine), and
 *                       _donorFP() pins browser donors by PROXY (two bots on
 *                       one exit wear the same donor; the exit's synthetic
 *                       machine backs the over-cap bots)
 *  6. 7D SCHEMA      — buildSessionFingerprint on a per-proxy identity keeps
 *                       the camlan 7d field set intact (mx parts, cv/au/ft,
 *                       dq, salt=t3, checksumRef — full ties are re-checked
 *                       live by tools/fake-server.js in the e2e)
 *
 * Run: node tools/verify-donor-per-proxy.js   (offline, writes only /tmp)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const fp = require('../lib/fp');
const { fnv1a32, buildSynthetic7A } = require('../lib/crypto');

let fails = 0;
const ok = (m) => console.log(`PASS  ${m}`);
const bad = (m) => { fails++; console.log(`FAIL  ${m}`); };

// isolated donors/identity files — never touch the repo's own
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'donors-verify-'));
const donorsFile = path.join(tmp, 'donors.json');
const identityFile = path.join(tmp, 'identities.json');
const cfg = { donorsFile, identityFile, fpTz: 'Europe/Berlin|-60' };

const K1 = 'rst.geekproxy.net:1080@gtp319ad3c3-package-standard';
const K2 = 'rst.geekproxy.net:8989@gtp319ad3c3-session-q0pjctge5s';
const K3 = 'proxy.example.com:3128';

// ---- 1. distinct ----
const i1 = fp.getOrCreateProxyIdentity(K1, cfg);
const i2 = fp.getOrCreateProxyIdentity(K2, cfg);
const i3 = fp.getOrCreateProxyIdentity(K3, cfg);
const all = [i1, i2, i3];
const mxSet = new Set(all.map((it) => `v5|${it.mx1}|${it.mx2}|${it.mx3}|${it.machineHash}`));
mxSet.size === 3 ? ok(`three proxies → three DISTINCT machines (${[...mxSet].join(' · ')})`) : bad(`machines not distinct (${mxSet.size}/3)`);
const fields = ['mx1', 'mx2', 'mx3', 'machineHash', 'cvHash', 'auHash'];
let diffOk = true;
for (const f of fields) {
  const vals = new Set(all.map((it) => it[f]));
  if (vals.size !== 3) { diffOk = false; bad(`field ${f} not pairwise distinct across proxies`); }
}
if (diffOk) ok('mx1/mx2/mx3/machineHash/cv/au pairwise distinct across the three proxies');

// ---- 2. persisted + stable ----
const disk = JSON.parse(fs.readFileSync(donorsFile, 'utf8'));
disk.perProxy && disk.browser ? ok('donors.json is the v4.4.4 object schema {browser, perProxy}') : bad('donors.json schema wrong: ' + JSON.stringify(Object.keys(disk)));
(disk.perProxy[K1] && disk.perProxy[K1].mx1 === i1.mx1) ? ok('per-proxy identity persisted under its exit key') : bad('K1 identity not on disk');
const reread1 = fp.getOrCreateProxyIdentity(K1, cfg);
reread1.mx1 === i1.mx1 && reread1.machineHash === i1.machineHash ? ok('stable on re-read (same machine for the same exit, forever)') : bad('identity re-rolled on re-read');

// ---- 3. rotation ----
const i2rot = fp.rotateProxyIdentity(K2, cfg);
i2rot.mx1 !== i2.mx1 ? ok(`rotateProxyIdentity(k2): machine ${i2.mx1} → ${i2rot.mx1}`) : bad('k2 rotation did not change the machine');
const i1after = fp.getOrCreateProxyIdentity(K1, cfg);
const i3after = fp.getOrCreateProxyIdentity(K3, cfg);
i1after.mx1 === i1.mx1 && i3after.mx1 === i3.mx1 ? ok('rotation touched ONLY k2 — k1/k3 keep their machines') : bad('rotation leaked to other exits');
const disk2 = JSON.parse(fs.readFileSync(donorsFile, 'utf8'));
disk2.perProxy[K2].mx1 === i2rot.mx1 ? ok('rotation persisted') : bad('rotated machine not persisted');

// ---- 4. legacy migration ----
const legacy = [{ blob: { mx: 'v5|LEGACY|AAAA|26CC|MMMMMMM' }, sevenE: 'v:5|h:x|f:0|s:y|p:z|q:q|r:r', at: 1 }];
fs.writeFileSync(donorsFile, JSON.stringify(legacy, null, 2));
const mig = fp.readDonorsFile(cfg);
mig.browser.length === 1 && mig.browser[0].blob.mx === 'v5|LEGACY|AAAA|26CC|MMMMMMM' ? ok('legacy flat-array donors.json loads as the browser section') : bad('legacy array migration broken: ' + JSON.stringify(mig));
const pp = fp.getOrCreateProxyIdentity(K1, cfg); // re-populate perProxy on the legacy file
fp.saveDonors(cfg, [legacy[0]]);
const after = JSON.parse(fs.readFileSync(donorsFile, 'utf8'));
after.browser.length === 1 && after.perProxy[K1] && after.perProxy[K1].mx1 === pp.mx1
  ? ok('saveDonors keeps BOTH sections (browser capture no longer clobbers per-proxy donors)')
  : bad('saveDonors lost a section: browser=' + after.browser.length);

// ---- 5. bot wiring (no network — constructor + methods only, never start()) ----
// note: the constructor keeps the classic per-bot identity; start()'s
// per-dial _resolveIdentityForDial() is what pins the machine to the exit —
// exactly what a real dial does. We call it directly (no socket needed).
const { Bot } = require('../lib/bot');
const botCfg = {
  ...cfg,
  cloneFP: true,
  botsPerDonor: 1,
  _browserFPs: [
    { blob: { mx: 'v5|DONOR1|AAAAAAAA|26CC|MMMMM1' }, sevenE: 'e1', at: 1 },
    { blob: { mx: 'v5|DONOR2|BBBBBBBB|26CC|MMMMM2' }, sevenE: 'e2', at: 2 },
  ],
};
const mkBot = (id, proxy) => new Bot({
  id, gameUrl: 'ws://127.0.0.1:9100', proxy, cfg: botCfg,
  profile: 'camlan', transport: 'direct',
  log: () => {}, joinMode: 'hold',
});
const pA = { host: 'rst.geekproxy.net', port: 1080, username: 'gtp319ad3c3-package-standard' };
const pB = { host: 'rst.geekproxy.net', port: 8989, username: 'gtp319ad3c3-session-q0pjctge5s' };

const b0 = mkBot(0, pA);
const b0again = mkBot(99, pA);
b0._resolveIdentityForDial();
b0again._resolveIdentityForDial();
b0.identity.mx1 === b0again.identity.mx1
  ? ok(`bot wiring: two DIFFERENT bot ids on exit A wear the SAME machine (${b0.identity.mx1}) — the machine belongs to the EXIT`)
  : bad('bot wiring: same exit, different machines');
const b1 = mkBot(1, pB);
b1._resolveIdentityForDial();
b0.identity.mx1 !== b1.identity.mx1 ? ok(`exit B wears a different machine (${b1.identity.mx1})`) : bad('exit B shares exit A\'s machine');

// exit rotation mid-life: the bot moves to exit B → next dial re-resolves
b0.proxy = pB;
b0._resolveIdentityForDial();
b0.identity.mx1 === b1.identity.mx1
  ? ok('exit rotation re-binds the machine on the next dial (the machine never teleports across IPs)')
  : bad('exit rotation did not re-bind identity');

// _donorFP: pinned per proxy — same exit → same browser donor, across bot ids
const bA0 = mkBot(0, pA); // under the 2-donor cap on exit A
const bA1 = mkBot(1, pA); // under the 2-donor cap on exit A
const dA0 = bA0._donorFP();
const dA1 = bA1._donorFP();
const wantA = 'v5|DONOR' + ((fnv1a32('rst.geekproxy.net:1080@gtp319ad3c3-package-standard') % 2) + 1) + '|';
dA0 && dA1 && dA0 === dA1 && dA0.blob.mx.startsWith(wantA)
  ? ok(`clone-mode donors pinned per proxy (both under-cap bots on exit A → donor ${dA0.blob.mx.slice(0, 11)})`)
  : bad('donor pinning per proxy broken: ' + (dA0 && dA0.blob.mx) + ' vs ' + (dA1 && dA1.blob.mx));
// over-cap bots on exit A wear the EXIT's synthetic donor machine (not a shared browser donor)
mkBot(5, pA)._donorFP() === null
  ? ok('over-cap bot: no browser donor (falls back to the exit\'s OWN synthetic donor machine)')
  : bad('over-cap bot still gets a browser donor');

// ---- 6. 50-line scale (the user's 1:1 startup requirement) ----
const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'donors-scale-'));
const cfg2 = { donorsFile: path.join(tmp2, 'donors.json'), identityFile: path.join(tmp2, 'identities.json'), fpTz: 'Europe/Berlin|-60' };
const { profileForProxy } = require('../lib/tls-profiles');
const lines = Array.from({ length: 50 }, (_, i) => ({
  host: 'rst.geekproxy.net', port: 8989, username: `gtp319ad3c3-session-line${i}`,
}));
const donors = lines.map((p) => fp.getOrCreateProxyIdentity(
  `${p.host}:${p.port}@${p.username}`, cfg2));
const mxAll = new Set(donors.map((it) => `v5|${it.mx1}|${it.mx2}|${it.mx3}|${it.machineHash}`));
mxAll.size === 50
  ? ok('50 proxy lines (same gateway, 50 sessions) → 50 DISTINCT machines — the 1:1 startup contract')
  : bad(`50-line scale: only ${mxAll.size}/50 distinct machines`);
const profAll = new Set(lines.map((p) => profileForProxy(p).target));
profAll.size > 1
  ? ok(`50 lines → ${profAll.size} distinct TLS profiles too (same-gateway sessions no longer share one Chrome build)`)
  : bad('TLS profiles collapsed across lines');
const stable = lines.slice(0, 5).map((p) => profileForProxy(p).target).join(',');
const stable2 = lines.slice(0, 5).map((p) => profileForProxy(p).target).join(',');
stable === stable2 ? ok('TLS profile per line stable across calls (same line = same build, forever)') : bad('TLS profile per line unstable');
fs.rmSync(tmp2, { recursive: true, force: true });

// ---- 7. 7d schema on a per-proxy identity ----
const { mulberry32 } = require('../lib/crypto');
const frame7a = buildSynthetic7A(mulberry32(1234));
const built = fp.buildSessionFingerprint(fp.getOrCreateProxyIdentity(K1, cfg), frame7a, { profile: 'camlan' });
const json = JSON.parse(built.json);
const need = ['tv', 'el', 'hv', 'pf', 'mx', 'fp', 'ti', 'dq', 'salt', 'checksumRef', 'b2'];
const missing = need.filter((k) => json[k] == null);
!missing.length && built.mx === json.mx && built.sevenE.startsWith('v:5|h:')
  ? ok(`7d from a per-proxy identity: schema intact (${built.json.length}B, mx=${built.mx.slice(0, 24)}…)`)
  : bad('7d schema broken, missing: ' + missing.join(','));
json.fp.bm && json.fp.bm.ua && json.fp.cv && json.fp.au
  ? ok('7d machine fields (ua/cv/au/ft) present — a donor-shaped blob, synthesized, zero browser')
  : bad('7d machine fields missing');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `\n${fails} check(s) FAILED` : '\nall donor-per-proxy checks passed');
process.exit(fails ? 1 : 0);
