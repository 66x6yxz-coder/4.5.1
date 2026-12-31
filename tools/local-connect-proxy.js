#!/usr/bin/env node
'use strict';
/*
 * tools/local-connect-proxy.js — a MINIMAL local HTTP CONNECT forwarder for
 * OFFLINE tests (v4.4.4): no upstream, no auth — it connects to whatever
 * host:port the CONNECT asks for, directly from this machine. Point a proxy
 * line at it (http://127.0.0.1:3128) and the full bot stack dials "through
 * a proxy" — the per-proxy donor identity path (donors.json perProxy),
 * HttpsProxyAgent CONNECT tunneling, the exit-keyed TLS table — against
 * tools/fake-server.js on the loopback, with zero external traffic.
 *
 * (tools/pxfwd.js is the production cousin: same CONNECT relay, but to an
 * AUTHENTICATED upstream residential proxy. This one exists so the
 * donor-per-proxy wiring is testable offline.)
 *
 * Run: node tools/local-connect-proxy.js [--port 3128]
 */

const http = require('http');
const net = require('net');

const argv = process.argv.slice(2);
const port = (() => {
  const i = argv.indexOf('--port');
  return i >= 0 ? parseInt(argv[i + 1], 10) : 3128;
})();

const server = http.createServer((req, res) => {
  if (req.method === 'CONNECT') {
    // handled by the 'connect' event below
    res.writeHead(405).end('CONNECT only');
    return;
  }
  res.writeHead(403).end('this is a CONNECT-only test relay');
});

server.on('connect', (req, clientSock, head) => {
  const [host, portStr] = req.url.split(':');
  const p = parseInt(portStr, 10) || 80;
  const up = net.connect({ host, port: p }, () => {
    clientSock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) up.write(head);
    up.pipe(clientSock);
    clientSock.pipe(up);
  });
  const kill = () => { try { up.destroy(); clientSock.destroy(); } catch { /* ignore */ } };
  up.on('error', () => { try { clientSock.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch { /* ignore */ } kill(); });
  clientSock.on('error', kill);
  up.on('close', () => { try { clientSock.destroy(); } catch { /* ignore */ } });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`local CONNECT relay: http://127.0.0.1:${port} (no auth, offline tests — pair with tools/fake-server.js)`);
});
