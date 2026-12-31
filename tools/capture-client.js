#!/usr/bin/env node
'use strict';
/*
 * tools/capture-client.js — 2026-12-30: the server build changed and our 7e
 * no longer registers (world-no-7c sweep). This runs the REAL client in a
 * real (headless) Chrome through a WARM EXIT + cf_clearance, hooks its
 * WebSocket, and captures the full handshake the CURRENT build actually
 * performs (7A/7B/e2/7d/7e both directions, hex) to /tmp/client-caps.jsonl.
 *
 * Usage:
 *   node tools/capture-client.js [joinServerName]   (default: Underworld)
 * Requires: pxfwd on 127.0.0.1:8118 → the warm exit (tools/pxfwd.js),
 * cookies.json record for that exit (cf_clearance + UA).
 */
const fs = require('fs');
const path = require('path');

const JOIN = process.argv[2] || 'Underworld';
const { parseProxy } = require('../lib/manager');
const { keyOf } = require('../lib/exits');
const jar = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cookies.json'), 'utf8'));
// the record for the CURRENT first proxies.txt line (the warm exit pxfwd points at)
const raw = fs.readFileSync(path.join(__dirname, '..', 'proxies.txt'), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#'))[0];
const rec = jar[keyOf(parseProxy(raw))];
if (!rec || !rec.cookie || !rec.ua) { console.error('no cookie record for the first proxies.txt line — warm first'); process.exit(1); }
console.log('using clearance captured for exit', rec.exitIp, 'UA Chrome/' + (rec.ua.match(/Chrome\/([\d.]+)/) || [])[1]);
const CLEAR = rec.cookie.split(';').map((s) => s.trim()).filter((s) => s.startsWith('cf_clearance='));
const COOKIE_VALUE = (CLEAR[0] || '').split('=')[1] || '';

const CAPS = '/tmp/client-caps.jsonl';
try { fs.unlinkSync(CAPS); } catch {}

(async () => {
  const { chromium } = require('/home/z/.npm-global/lib/node_modules/playwright');
  const browser = await chromium.launch({
    headless: true,
    proxy: { server: 'http://127.0.0.1:8118' },
    userAgent: rec.ua,
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled', '--window-size=1280,900'],
  });
  const ctx = await browser.newContext({
    userAgent: rec.ua,
    viewport: { width: 1280, height: 900 },
    locale: 'en-US',
  });
  await ctx.addCookies([{
    name: 'cf_clearance', value: COOKIE_VALUE, domain: '.gota.io',
    path: '/', expires: Math.floor(Date.now() / 1000) + 3600 * 24 * 30, httpOnly: true, sameSite: 'None', secure: true,
  }]);
  const page = await ctx.newPage();

  // ---- WebSocket hook: log every frame both directions ----
  await page.addInitScript(() => {
    window.__caps = [];
    const origSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      try {
        const hex = data instanceof ArrayBuffer
          ? Array.prototype.map.call(new Uint8Array(data), (b) => b.toString(16).padStart(2, '0')).join('')
          : String(data);
        console.log('WSTX ' + (this.url || '') + ' ' + hex);
      } catch (e) {}
      return origSend.apply(this, arguments);
    };
    const OrigWS = window.WebSocket;
    window.WebSocket = function (url, protos) {
      const ws = protos ? new OrigWS(url, protos) : new OrigWS(url);
      console.log('WSOPEN ' + url);
      ws.addEventListener('message', (ev) => {
        try {
          const hex = ev.data instanceof ArrayBuffer
            ? Array.prototype.map.call(new Uint8Array(ev.data), (b) => b.toString(16).padStart(2, '0')).join('')
            : String(ev.data);
          console.log('WSRX ' + url + ' ' + hex);
        } catch (e) {}
      });
      return ws;
    };
    window.WebSocket.prototype = OrigWS.prototype;
    Object.defineProperty(window.WebSocket, 'length', { value: OrigWS.length });
  });

  const capLines = [];
  page.on('console', (msg) => {
    const t = msg.text();
    if (t.startsWith('WSOPEN') || t.startsWith('WSTX') || t.startsWith('WSRX')) {
      capLines.push(t);
      if (capLines.length % 20 === 1) console.log('captured ' + capLines.length + ' frames…');
    }
  });

  console.log('loading https://gota.io/camlan/ through the warm exit …');
  await page.goto('https://gota.io/camlan/', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(15000); // menu boot
  const title = await page.title().catch(() => '');
  console.log('page title:', title, '| WS frames so far:', capLines.length);

  // try to click PLAY and pick the target server
  try {
    await page.click('#play-button, .playbutton, [id*=play i]', { timeout: 8000 }).catch(() => {});
  } catch {}
  await page.waitForTimeout(4000);
  // look for the server in the DOM and click it
  try {
    const el = await page.$('*::-text-matches("' + JOIN + '", "i")').catch(() => null)
      || (await page.$$('[class*=server], [class*=room], li, tr')).find(async (e) => {
        const t2 = (await e.textContent().catch(() => '')) || '';
        return t2.toLowerCase().includes(JOIN.toLowerCase()) && t2.length < 80;
      });
    if (el) { await el.click(); console.log('clicked server', JOIN); }
    else console.log('server element not found — waiting anyway');
  } catch (e) { console.log('server click failed:', e.message); }

  // collect for 60s (the join handshake + gameplay start)
  await page.waitForTimeout(60000);
  fs.writeFileSync(CAPS, capLines.join('\n') + '\n');
  console.log('DONE — ' + capLines.length + ' frames captured to /tmp/client-caps.jsonl');
  const has7a = capLines.some((l) => /^WSRX .* 7a/.test(l));
  const has7e = capLines.some((l) => /^WSTX .*7e/.test(l) || /^WSTX .*7e/.test(l));
  console.log('contains 7A challenge:', has7a, '| contains 7e TX:', has7e);
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
