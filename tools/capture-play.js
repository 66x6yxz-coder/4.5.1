#!/usr/bin/env node
'use strict';
/*
 * tools/capture-play.js — run the REAL client (headless Chromium) through ONE
 * warm exit, join, then move the mouse in a known pattern while capturing every
 * WebSocket frame (payloads) to /tmp/client-play.jsonl. Purpose (2026-12-31):
 * learn the current build's 0x10 mouse encoding and whatever else a playing
 * client sends — our fixed 9-byte mouse packet does not stop the server's
 * 300s "Kicked for being idle too long".
 *
 *   node tools/pxfwd.js 8118 http "<proxy user>" ea8fb5b6 rst.geekproxy.net 8989 &
 *   node tools/capture-play.js --sid zf4a2c90d1e [--minutes 6.5] [--still-after 60]
 *
 * Only *.gota.io requests are allowed through (ads/analytics are aborted).
 */
const fs = require('fs');
const path = require('path');
const { loadProxyFile } = require('../lib/manager');
const cookies = require('../lib/cookies');

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const SID = arg('sid');
if (!SID) { console.log('need --sid <sticky-session-id>'); process.exit(1); }
const MINUTES = parseFloat(arg('minutes', '6.5'));
const STILL_AFTER = parseFloat(arg('still-after', '1e9')); // seconds of movement, then keep still
const PORT = parseInt(arg('port', '8118'), 10);
const ROOT = path.join(__dirname, '..');
const file = path.join(ROOT, 'proxies.txt');
const loaded = loadProxyFile(fs.existsSync(file) ? file : path.join(ROOT, 'proxies.txt'));
const proxy = (loaded.proxies || []).find((p) => String(p.username).includes('session-' + SID + '-time'));
if (!proxy) { console.log('no proxy line for', SID); process.exit(1); }
const rec = cookies.forProxy(proxy);
if (!rec || !rec.cookie || !rec.ua) { console.log('no cookie record for', SID); process.exit(1); }
const COOKIE_VALUE = (rec.cookie.split(';').map((s) => s.trim()).find((s) => s.startsWith('cf_clearance=')) || '').split('=')[1] || (rec.cookie.startsWith('cf_clearance=') ? rec.cookie.slice(13) : rec.cookie);
const CAPS = arg('out', '/tmp/client-play.jsonl');
try { fs.unlinkSync(CAPS); } catch { /* none */ }
const T0 = Date.now();

(async () => {
  const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright');
  const browser = await chromium.launch({
    headless: true,
    proxy: { server: 'http://127.0.0.1:' + PORT },
    userAgent: rec.ua,
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled', '--window-size=1280,900', '--mute-audio'],
  });
  const ctx = await browser.newContext({ userAgent: rec.ua, viewport: { width: 1280, height: 900 }, locale: 'en-US', serviceWorkers: 'block' });
  let blocked = 0;
  await ctx.route('**/*', (route) => {
    const u = route.request().url();
    if (/^https?:\/\/([a-z0-9-]+\.)*gota\.io\//.test(u) || u.startsWith('data:') || u.startsWith('blob:')) return route.continue();
    blocked++; return route.abort();
  });
  await ctx.addCookies([{ name: 'cf_clearance', value: COOKIE_VALUE, domain: '.gota.io', path: '/', expires: Math.floor(Date.now() / 1000) + 3600 * 24 * 30, httpOnly: true, sameSite: 'None', secure: true }]);
  const page = await ctx.newPage();
  // CDP-level WebSocket capture (the shield keeps pristine WebSocket references from a
  // hidden iframe, so page-level JS hooks are bypassed; Playwright's events are not)
  const hex = (b) => Buffer.from(b).toString('hex');
  page.on('websocket', (ws) => {
    out.write(JSON.stringify({ t: Date.now() - T0, l: 'WSOPEN ' + ws.url() }) + '\n');
    ws.on('framesent', (f) => out.write(JSON.stringify({ t: Date.now() - T0, l: 'WSTX ' + (f.payload instanceof Buffer ? hex(f.payload) : 'T:' + String(f.payload)) }) + '\n'));
    ws.on('framereceived', (f) => out.write(JSON.stringify({ t: Date.now() - T0, l: 'WSRX ' + (f.payload instanceof Buffer ? hex(f.payload).slice(0, 400) : 'T:' + String(f.payload)) }) + '\n'));
    ws.on('close', () => out.write(JSON.stringify({ t: Date.now() - T0, l: 'WSCLOSE (cdp)' }) + '\n'));
  });
  page.on('console', (msg) => { const t = msg.text(); if (/kick|Invalid|idle/i.test(t)) console.log('[page]', t.slice(0, 160)); });
  const out = fs.createWriteStream(CAPS);
  console.log(`[cap] exit ${SID} (${rec.exitIp || '?'}) · UA ${rec.ua.match(/Chrome\/[\d.]+/)} · ${MINUTES} min · mouse circle for ${STILL_AFTER}s`);
  await page.goto('https://gota.io/camlan/', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(15000);
  console.log('[cap] title:', await page.title().catch(() => ''), '· blocked requests', blocked);
  // menu: hide the "updated!" changelog modal + cookie banner (DOM-level), name, server, Play
  const hidden = await page.evaluate(() => {
    const out = [];
    const panel = document.querySelector('.popup-container .popup-panel');
    if (panel) {
      panel.scrollTop = panel.scrollHeight;
      const b = Array.from(panel.querySelectorAll('button')).find((x) => !/^(Accept|Decline)$/i.test((x.textContent || '').trim()));
      if (b) { b.click(); out.push('clicked:' + (b.textContent || '').trim().slice(0, 20)); }
    }
    for (const e of Array.from(document.querySelectorAll('body *'))) if (e.children.length === 0 && /^Decline$/.test((e.textContent || '').trim())) { e.click(); out.push('decline'); break; }
    const main = document.querySelector('#main');
    if (main && getComputedStyle(main).display === 'none') { // the popup did not release the menu
      const c = document.querySelector('.popup-container'); if (c) c.style.display = 'none';
      main.style.display = 'flex'; out.push('forced #main');
    }
    return out;
  }).catch((e) => [String(e)]);
  console.log('[cap] menu:', JSON.stringify(hidden));
  await page.waitForTimeout(800);
  await page.fill('#name-box', arg('name', 'cap' + Math.floor(Math.random() * 900 + 100))).catch((e) => console.log('[cap] name fill:', e.message));
  const servers = await page.$$('*::-text-matches("Underworld", "i")').catch(() => []);
  console.log('[cap] Underworld matches:', servers.length);
  if (servers.length) { await servers[0].scrollIntoViewIfNeeded().catch(() => {}); await servers[0].click({ force: true }).catch(() => {}); console.log('[cap] clicked Underworld'); }
  await page.waitForTimeout(800);
  await page.click('#btn-play', { timeout: 8000, force: true }).catch((e) => console.log('[cap] play click:', e.message));
  await page.waitForTimeout(2500);
  await page.screenshot({ path: '/tmp/render/cap-after-click.png' }).catch(() => {});
  const joinedAt = Date.now();
  // in-page synthetic mousemove on the canvas at 40 Hz (CDP mouse.move stopped
  // producing frames after ~15s in the first run) — a slow circle around the center
  await page.evaluate((secs) => {
    const t0 = performance.now();
    window.__mm = setInterval(() => {
      if (performance.now() - t0 > secs * 1000) { clearInterval(window.__mm); return; }
      const t = performance.now() / 1000;
      const x = 640 + Math.round(Math.cos(t * 1.2) * 220), y = 450 + Math.round(Math.sin(t * 1.2) * 160);
      const ev = new MouseEvent('mousemove', { clientX: x, clientY: y, screenX: x, screenY: y, bubbles: true });
      for (const el of [document.querySelector('canvas'), document.body, document]) { try { el.dispatchEvent(ev); } catch (e) { /* ignore */ } }
    }, 25);
  }, STILL_AFTER).catch(() => {});
  const mon = setInterval(async () => {
    const st = await page.evaluate(() => (window.__st = (window.__st || 0) + 1)).catch(() => -1);
  }, 1000);
  for (let m = 1; m <= Math.ceil(MINUTES); m++) {
    await page.waitForTimeout(60000);
    const last = fs.readFileSync(CAPS, 'utf8').trim().split('\n').filter(Boolean).length;
    console.log(`[cap] +${m} min · frames ${last} · blocked ${blocked}`);
    const closed = (await fs.readFileSync(CAPS, 'utf8')).includes('WSCLOSE');
    if (closed) { console.log('[cap] WS closed — stopping'); break; }
  }
  clearInterval(timer); clearInterval(mon);
  await page.waitForTimeout(1500);
  out.end();
  await browser.close();
  const lines = fs.readFileSync(CAPS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).l);
  const tx = lines.filter((l) => l.startsWith('WSTX ')).map((l) => l.slice(5));
  const lens = {};
  for (const h of tx) { const L = h.length / 2; lens[L] = (lens[L] || 0) + 1; }
  console.log('[cap] DONE · TX frames', tx.length, '· lengths', JSON.stringify(lens), '· closes:', lines.filter((l) => l.startsWith('WSCLOSE')).join(' | ') || 'none');
  console.log('[cap] first 0x10 frames:', tx.filter((h) => h.startsWith('10')).slice(0, 12).join(' '));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
