#!/usr/bin/env node
'use strict';
/* wat-strings.js — dump all strings from a WAT-text wasm's data segments. */
const fs = require('fs');
const file = process.argv[2];
const lines = fs.readFileSync(file, 'utf8').split('\n');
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
let total = 0;
for (const line of lines) {
  if (!line.includes('(data (i32.const')) continue;
  const d = parseDataLine(line.trim());
  if (!d) continue;
  total += d.bytes.length;
  // decode as (len,bytes) pairs AND raw printable runs
  const runs = [];
  let i = 0;
  while (i < d.bytes.length) {
    if (d.bytes[i] >= 0x20 && d.bytes[i] < 0x7f) {
      let j = i;
      while (j < d.bytes.length && d.bytes[j] >= 0x20 && d.bytes[j] < 0x7f) j++;
      if (j - i >= 2) runs.push({ at: d.base + i, s: d.bytes.slice(i, j).toString('latin1') });
      i = j;
    } else i++;
  }
  for (const r of runs) console.log(`${String(r.at).padStart(8)} ${JSON.stringify(r.s.length > 90 ? r.s.slice(0, 90) + '…' : r.s)}`);
}
console.error(`total data bytes: ${total}`);
