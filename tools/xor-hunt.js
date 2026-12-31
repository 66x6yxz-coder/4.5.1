#!/usr/bin/env node
'use strict';
/* xor-hunt.js — scan a WAT-text wasm's escaped data chunks for XOR-hidden
 * crypto markers (single-byte keys). Diagnostic for the 2026-12-30 build. */
const fs = require('fs');
const file = process.argv[2];
const src = fs.readFileSync(file, 'utf8');
const chunks = [];
for (const m of src.matchAll(/"((?:\\[0-9a-fA-F]{2})+)"/g)) {
  const raw = m[1];
  const bytes = [];
  for (let i = 0; i + 3 <= raw.length + 1; i += 3) {
    const hex = raw.slice(i + 1, i + 3);
    if (/^[0-9a-fA-F]{2}$/.test(hex)) bytes.push(parseInt(hex, 16));
  }
  if (bytes.length > 8) chunks.push(Buffer.from(bytes));
}
console.log('data chunks:', chunks.length, 'total', chunks.reduce((a, c) => a + c.length, 0), 'bytes');
const markers = ['gota', 'version', 'proof', 'v5|', 'v6|', 'f0|s', '3167554722', 'session', 'checksum', 'v:5|h', 'Invalid'];
let found = 0;
for (const c of chunks) {
  for (let k = 1; k < 256; k++) {
    const dec = Buffer.alloc(c.length);
    for (let i = 0; i < c.length; i++) dec[i] = c[i] ^ k;
    const s = dec.toString('latin1');
    for (const mk of markers) {
      const idx = s.indexOf(mk);
      if (idx >= 0) {
        console.log(`XOR key ${k} chunk(len ${c.length}): ${JSON.stringify(s.slice(Math.max(0, idx - 40), idx + 80))}`);
        found++;
        break;
      }
    }
  }
}
console.log(found ? `${found} hit(s)` : 'no single-byte XOR hits');
