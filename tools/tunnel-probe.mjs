#!/usr/bin/env node
/*
 * tools/tunnel-probe.mjs — TRANSPORT A/B: the bot's exact protocol bytes
 * carried by a REAL Chromium WebSocket instead of curl-impersonate + ws.
 *
 * Why (2026-12-31): every application-layer variant (join pacing, pl:6 in the
 * 7d, fresh exits + fresh cf_clearance, mouse input after spawn, 68 order)
 * still ate the 1008 "Invalid session" ~9s after the 7c on ~75–100% of
 * sessions. What never varied is the transport: a curl-impersonate
 * ClientHello and Node `ws` upgrade headers. This probe drives the repo's
 * existing browser-tunnel transport (lib/tunnel.js) with Playwright's
 * Chromium through ONE proxy exit: the hub runs the protocol brain, the page
 * only opens the game WebSocket and relays bytes. Traffic = the game WS only
 * (gota.io itself is served locally by route interception — no page, no ads).
 *
 *   node tools/tunnel-probe.mjs --sid <sticky-session-id> [--count 2] [--minutes 3]
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright');

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const SIDS = String(arg('sid')).split(','); const FWDS = String(arg('fwd', '')).split(','); const COUNT = parseInt(arg('count', '2'), 10); const MINUTES = parseFloat(arg('minutes', '3'));
if (!SIDS[0]) { console.log('need --sid'); process.exit(1); }
const cookies = JSON.parse(fs.readFileSync(path.join(ROOT, 'cookies.json'), 'utf8'));
const lanes = [];
for (let i = 0; i < SIDS.length; i++) {
  const SID = SIDS[i];
  const key = Object.keys(cookies).find((k) => k.includes('session-' + SID + '-time'));
  if (!key) { console.log('no cookie record for', SID); process.exit(1); }
  const rec = cookies[key];
  const user = key.split('@')[1];
  const ck = /^cf_clearance=/.test(rec.cookie) ? rec.cookie : 'cf_clearance=' + rec.cookie;
  const UA = rec.ua || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';
  lanes.push({ SID, rec, user, ck, UA, fwd: FWDS[i] || '' });
}
console.log(`[probe] ${lanes.length} exit(s): ${lanes.map((l) => l.SID + '(' + (l.rec.exitIp || '?') + ')').join(', ')} · ${COUNT} bot(s) · ${MINUTES} min`);
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-blink-features=AutomationControlled', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run', '--disable-default-apps', '--disable-extensions', '--mute-audio'],
});
const pages = [];
for (const L of lanes) {
  // --fwd: a local tools/pxfwd.js forwarder per exit (injects the exit's credentials) —
  // Chromium's authenticated-proxy WebSocket never completes its handshake (1006 in <400ms, 2026-12-31)
  const ctx = await browser.newContext({
    userAgent: L.UA, serviceWorkers: 'block',
    ...(L.fwd ? { proxy: { server: 'http://127.0.0.1:' + L.fwd, bypass: '127.0.0.1,localhost' } } : { proxy: { server: 'http://rst.geekproxy.net:8989', username: L.user, password: 'ea8fb5b6', bypass: '127.0.0.1,localhost' } }),
  });
  await ctx.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith('https://gota.io/')) return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>camlan</title><body>probe</body>' });
    return route.abort(); // nothing else leaves the browser: no ads, no fonts, no telemetry
  });
  await ctx.addCookies([{ name: 'cf_clearance', value: L.ck.replace(/^cf_clearance=/, ''), domain: '.gota.io', path: '/', secure: true, httpOnly: false, sameSite: 'Lax' }]);
  const page = await ctx.newPage();
  page.on('console', (m) => { const t = m.text(); if (t.startsWith('[probe]')) console.log(t); });
  await page.goto('https://gota.io/camlan/');
  await page.exposeFunction('probeEvent', (json) => { try { if (hub.readyState === 1) hub.send(json); } catch { /* ignore */ } });
  await page.evaluate((lane) => {
    const games = new Map();
    const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const unhex = (h) => new Uint8Array((h.match(/../g) || []).map((x) => parseInt(x, 16)));
    const emit = (o) => window.probeEvent(JSON.stringify(o));
    window.__tn = {
      open(id, url) {
        const g = new WebSocket(url); g.binaryType = 'arraybuffer';
        const t0 = performance.now();
        g.onopen = () => { games.set(id, g); emit({ t: 'tn-opened', id, ok: true }); console.log(`[probe] lane${lane} #${id} game WS open via Chromium (+${Math.round(performance.now() - t0)}ms)`); };
        g.onmessage = (e) => emit({ t: 'tn-rx', id, hx: hex(e.data) });
        g.onclose = (e) => { console.log(`[probe] lane${lane} #${id} game WS closed code=${e.code} reason=${JSON.stringify(e.reason)} wasClean=${e.wasClean}`); emit({ t: 'tn-closed', id, code: e.code, reason: e.reason }); games.delete(id); };
        g.onerror = () => console.log(`[probe] lane${lane} #${id} game WS error`);
      },
      send(id, hx) { const g = games.get(id); if (g && g.readyState === 1) g.send(unhex(hx)); },
      close(id) { const g = games.get(id); if (g) g.close(1000); },
    };
    console.log(`[probe] lane${lane} relay ready (UA ${navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0]}, webdriver=${navigator.webdriver})`);
  }, pages.length);
  pages.push(page);
}
const WebSocket = require('ws');
const hub = new WebSocket('ws://127.0.0.1:5000');
hub.on('open', () => console.log('[probe] relay attached to hub'));
hub.on('message', async (d) => {
  let m; try { m = JSON.parse(d.toString()); } catch { return; }
  const page = pages[(m.id | 0) % pages.length];
  try {
    if (m.t === 'tn-open') await page.evaluate(([id, url]) => window.__tn.open(id, url), [m.id, m.url]);
    else if (m.t === 'tn-send') await page.evaluate(([id, hx]) => window.__tn.send(id, hx), [m.id, m.hx]);
    else if (m.t === 'tn-close') await page.evaluate(([id]) => window.__tn.close(id), [m.id]);
  } catch (e) { console.log('[probe] relay error', e.message); }
});
hub.on('close', () => console.log('[probe] hub socket closed'));
await new Promise((r) => setTimeout(r, MINUTES * 60 * 1000));
await browser.close();
console.log('[probe] done');
process.exit(0);
