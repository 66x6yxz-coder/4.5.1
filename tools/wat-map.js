#!/usr/bin/env node
'use strict';
/* wat-map.js — map strings in the WAT data segment to linear addresses,
 * then find the code that references those addresses (the 7e builder hunt). */
const fs = require('fs');
const file = process.argv[2];
const lines = fs.readFileSync(file, 'utf8').split('\n');

// ---- parse one (data (i32.const N) "...") line into bytes ----
function parseDataLine(line) {
  const m = /\(data \(i32\.const (\d+)\) "((?:\\[0-9a-fA-F]{2}|\\n|\\t|\\\\|[^"])*)"\s*\)/.exec(line);
  if (!m) return null;
  const base = parseInt(m[1], 10);
  const raw = m[2];
  const bytes = [];
  let i = 0;
  while (i < raw.length) {
    const c = raw[i];
    if (c === '\\') {
      const two = raw.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(two)) { bytes.push(parseInt(two, 16)); i += 3; continue; }
      if (raw[i + 1] === 'n') { bytes.push(10); i += 2; continue; }
      if (raw[i + 1] === 't') { bytes.push(9); i += 2; continue; }
      if (raw[i + 1] === '\\') { bytes.push(92); i += 2; continue; }
      if (raw[i + 1] === '"') { bytes.push(34); i += 2; continue; }
      i++; continue;
    }
    bytes.push(raw.charCodeAt(i) & 0xff);
    i++;
  }
  return { base, bytes: Buffer.from(bytes) };
}

// ---- collect all data segments ----
const segs = [];
for (const line of lines) {
  if (line.includes('(data (i32.const')) {
    const d = parseDataLine(line.trim());
    if (d) segs.push(d);
  }
}
console.error(`data segments: ${segs.length}, total ${segs.reduce((a, s) => a + s.bytes.length, 0)} bytes`);

// ---- find the 7e separator strings and their addresses ----
const targets = {};
for (const seg of segs) {
  for (const s of ['|h:', '|f:', '|s:', '|p:', '|q:', '|r:', 'v:', '|t', '|f', '|s', '~', '#', '.']) {
    let idx = seg.bytes.indexOf(Buffer.from(s, 'latin1'));
    while (idx >= 0) {
      targets[s] = targets[s] || [];
      targets[s].push(seg.base + idx);
      idx = seg.bytes.indexOf(Buffer.from(s, 'latin1'), idx + 1);
      if ((targets[s]).length > 6) break;
    }
  }
}
for (const [s, addrs] of Object.entries(targets)) {
  console.error(JSON.stringify(s) + ' @ ' + addrs.join(', '));
}

// ---- dump the strings around each |h: occurrence (context map) ----
for (const seg of segs) {
  let idx = seg.bytes.indexOf(Buffer.from('|h:', 'latin1'));
  if (idx < 0) continue;
  // dump 120 bytes before/after as a string map with addresses
  const lo = Math.max(0, idx - 80);
  const hi = Math.min(seg.bytes.length, idx + 120);
  let out = '';
  for (let i = lo; i < hi; i++) {
    const b = seg.bytes[i];
    out += (b >= 0x20 && b < 0x7f) ? String.fromCharCode(b) : `[${seg.base + i}:\\x${b.toString(16)}]`;
  }
  console.error(`--- context @ ${seg.base + idx} ---`);
  console.error(out);
  break;
}

// ---- find code referencing the |h: address ----
const hAddrs = targets['|h:'] || [];
if (hAddrs.length) {
  const addr = hAddrs[0];
  console.error(`\nsearching code for i32.const ${addr} (the |h: address) …`);
  const hits = [];
  lines.forEach((l, ln) => {
    if (l.includes(`i32.const ${addr}`) || l.includes(`i32.const ${addr + 1}`)) hits.push(ln);
  });
  console.error('reference lines: ' + hits.join(', '));
}
