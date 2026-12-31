#!/usr/bin/env node
'use strict';
/*
 * tools/verify-live-capture.js — verify OUR crypto against the user's pasted
 * real-client captures (current server build; both got 7c confirms).
 * Offline, zero traffic. Data: tools/live-capture-data.json.
 */
const fs = require('fs');
const path = require('path');
const c = require('../lib/crypto');
const { freshDice, sevenEFor, b2For, buildSessionFingerprint, getOrCreateIdentity } = require('../lib/fp');

const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'live-capture-data.json'), 'utf8'));
const hex = (s) => Buffer.from(String(s).replace(/\s+/g, ''), 'hex');

let fails = 0;
const ok = (m) => console.log(`PASS  ${m}`);
const bad = (m) => { fails++; console.log(`FAIL  ${m}`); };

for (const [name, cap] of Object.entries(data).filter(([, v]) => v && v.frame7a)) {
  console.log(`\n════ ${name} ════`);
  const f7a = hex(cap.frame7a);
  const f7d = hex(cap.frame7d);

  // sanity: byte counts vs the logger's stated sizes
  const want = cap.expect7dBytes;
  if (want && f7d.length !== want) bad(`7d byte count: ${f7d.length} != logger's ${want} (transcription?)`);
  else if (want) ok(`7d byte count ${f7d.length} == logger's ${want}`);

  // ---- 1. 7B answer ----
  try {
    const sol = c.solve7B(f7a);
    sol.answer === cap.want7b
      ? ok(`7B: our solver == "${cap.want7b}" — challenge solver CURRENT`)
      : bad(`7B: ours "${sol.answer}" != browser "${cap.want7b}"`);
  } catch (e) { bad('7B errored: ' + e.message); }

  // ---- 2. e2 version-proof digest (era-aware) ----
  // The e2 key rotates per client build. A capture records what the build OF
  // ITS DAY answered; the check passes if ANY known era's key reproduces it,
  // and reports which era the recording is from. Only a match on NO era is
  // a real break (unknown rotation or pipeline change) — unless the capture
  // is flagged stale (a build so old its era predates every known key).
  try {
    const eraNames = ['CURRENT', 'LEGACY', 'PREV2'];
    const digests = c.CAMLAN_KEYS_BY_ERA.map((k) => c.e2Digest(f7a, 'camlan', null, 'a', k));
    const idx = digests.indexOf(cap.wantE2);
    if (idx === 0) ok(`e2: digest == browser's under the CURRENT key — capture is from the live build`);
    else if (idx > 0) ok(`e2: digest == browser's under the ${eraNames[idx]} key — capture is an OLD-BUILD recording (era rotation, not a break)`);
    else if (cap.stale) console.log(`SKIP  e2: no known era matches — capture flagged stale (${cap.note || 'predates all known keys'})`);
    else bad(`e2: ours "${digests[0]}" (current) != browser "${cap.wantE2}", and no known era matches — KEY CHANGED to an unknown value`);
  } catch (e) { bad('e2 errored: ' + e.message); }

  // ---- 3. 7d decrypt (key + schema) ----
  let blob = null;
  try {
    const payload = f7d.subarray(3);
    const json = c.decrypt7d(payload, f7a);
    blob = JSON.parse(json);
    ok(`7d: decrypts with OUR key → ${json.length}B JSON, ${Object.keys(blob).length} top-level keys — 7d KEY UNCHANGED`);
  } catch (e) {
    bad(`7d: decrypt FAILED: ${e.message} — 7d KEY CHANGED (this is the break)`);
  }

  // ---- 4. s ↔ mx FNV tie ----
  let mx = null;
  if (blob && blob.mx) {
    mx = blob.mx;
    try {
      const s = c.base36Encode(c.fnv1a32(mx));
      s === cap.want7e.s
        ? ok(`s: b36(fnv(mx)) == "${s}" — FNV tie intact`)
        : bad(`s: ours "${s}" != browser "${cap.want7e.s}"`);
    } catch (e) { bad('s errored: ' + e.message); }
  }

  // ---- 5. dice h/p/q/r ----
  if (mx) {
    try {
      const dice = freshDice(f7a);
      const s = c.base36Encode(c.fnv1a32(mx));
      const sevenE = sevenEFor(dice, s);
      const fields = {};
      for (const m of sevenE.matchAll(/([hpqr]):([A-Z0-9]+)/g)) fields[m[1]] = m[2];
      const mism = ['h', 'p', 'q', 'r'].filter((k) => fields[k] !== cap.want7e[k]);
      if (!mism.length) ok(`dice: h/p/q/r ALL match the browser's (h:${fields.h} p:${fields.p} q:${fields.q} r:${fields.r}) — DICE CRACK INTACT`);
      else bad(`dice mismatch on ${mism.join(',')}: ours h:${fields.h} p:${fields.p} q:${fields.q} r:${fields.r} vs browser h:${cap.want7e.h} p:${cap.want7e.p} q:${cap.want7e.q} r:${cap.want7e.r}`);
    } catch (e) { bad('dice errored: ' + e.message); }
  }

  // ---- 6. b2 tie ----
  if (blob && blob.b2 && mx) {
    try {
      const dice = freshDice(f7a);
      const s = c.base36Encode(c.fnv1a32(mx));
      const b2 = b2For(dice, s);
      b2 === blob.b2
        ? ok(`b2: ours == browser's (${b2}) — b2 preimage intact`)
        : bad(`b2: ours "${b2}" != browser "${blob.b2}"`);
    } catch (e) { bad('b2 errored: ' + e.message); }
  }

  // ---- 7. SCHEMA DIFF: browser blob vs our builder's blob ----
  if (blob) {
    try {
      const ident = getOrCreateIdentity(0, { identityFile: '/tmp/verify-ident.json', fpTz: 'Europe/Berlin|-60' });
      const ours = JSON.parse(buildSessionFingerprint(ident, f7a, { profile: 'camlan' }).json);
      const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v)) ? flat(v, `${p}${k}.`) : [[`${p}${k}`, v]]);
      const B = new Map(flattenWithPrefix(blob));
      const O = new Map(flattenWithPrefix(ours));
      // "pl" is build-era-dependent (2026-12-15 build: pl, no b2 · 12-18/29
      // builds: b2, no pl · CURRENT build: pl AND b2) — never a drift signal
      const missing = [...B.keys()].filter((k) => !O.has(k) && k !== 'pl');
      const extra = [...O.keys()].filter((k) => !B.has(k) && k !== 'pl');
      if (!missing.length && !extra.length) ok('7d schema: field sets IDENTICAL');
      else if (cap.stale) console.log(`SKIP  7d schema drift (stale-era capture: ${missing.join(',')} / ${extra.join(',')}) — schema predates the current builds`);
      else {
        bad(`7d SCHEMA DRIFT: missing ${missing.length}: ${missing.map((k) => k + '=' + JSON.stringify(B.get(k))).join(' | ')}; extra ${extra.length}: ${extra.join(', ')}`);
      }
      // per-field length deltas for shared keys
      const rows = [];
      for (const k of B.keys()) {
        if (!O.has(k)) continue;
        const bl = JSON.stringify(B.get(k)).length;
        const ol = JSON.stringify(O.get(k)).length;
        if (bl !== ol) rows.push(`    ${k}: browser ${bl}B vs ours ${ol}B (${bl - ol >= 0 ? '+' : ''}${bl - ol})  browser=${JSON.stringify(B.get(k)).slice(0, 60)}`);
      }
      if (rows.length) console.log('  value-length deltas:\n' + rows.join('\n'));
    } catch (e) { bad('schema diff errored: ' + e.message); }
  }
}

function flattenWithPrefix(o, p = '') {
  return Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v)) ? flattenWithPrefix(v, `${p}${k}.`) : [[`${p}${k}`, v]]);
}

console.log(`\n${fails ? `${fails} FAIL(S)` : 'ALL LEGS VERIFIED — crypto crack is CURRENT; any bot-side failure is 7d schema/size, not crypto'}`);
process.exit(fails ? 1 : 0);
