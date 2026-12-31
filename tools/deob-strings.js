#!/usr/bin/env node
'use strict';
/* deob-strings.js — decode the obfuscated string array of DPdS31Or.js
 * (javascript-obfuscator string-array rotation) in a bare VM sandbox,
 * then grep the decoded strings for the game-crypto markers. */
const fs = require('fs');
const vm = require('vm');
const file = process.argv[2];
const src = fs.readFileSync(file, 'utf8');

// ---- extract a function by name via brace matching ----
function extractFn(name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`no ${name}`);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(`unbalanced ${name}`);
}
const b4 = extractFn('b4');
const b5 = extractFn('b5');
// the rotation IIFE: first top-level (function(...){...}(b4, 0x...));
const iifeStart = src.indexOf('(function(b1, b2)');
const iifeEnd = src.indexOf(';', src.indexOf('}(b4,'));
const iife = src.slice(iifeStart, iifeEnd + 1);

const sandbox = { parseInt, String, Math, Number, console };
vm.createContext(sandbox);
vm.runInContext(b4 + '\n' + b5 + '\n' + iife + '\n', sandbox);

const strings = vm.runInContext(`
  (() => { const out = []; for (let i = 0xe7; i < 0xe7 + 3000; i++) { try { const v = b5(i); if (typeof v === 'string') out.push([i, v]); } catch (e) {} } return out; })()
`, sandbox);
console.error(`decoded ${strings.length} strings`);
fs.writeFileSync('/tmp/deob-strings.json', JSON.stringify(strings.map(([i, s]) => [i.toString(16), s]), null, 0));

// ---- search for crypto markers ----
const markers = ['v:5', '|h:', 'version', 'proof', 'mx', 'salt', 'checksum', '3167554722', 'v5|t', 'f0|s', 'Gota', 'wss', 'WebSocket', 'session', 'b2', 'tv', 'e2', '7e'];
for (const mk of markers) {
  const hits = strings.filter(([, s]) => s && s.includes(mk)).slice(0, 8);
  if (hits.length) console.log(`★ ${mk}: ` + hits.map(([i, s]) => `0x${i.toString(16)}=${JSON.stringify(s.slice(0, 90))}`).join(' · '));
}
