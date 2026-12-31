// fetch-live-build.cjs — pull gota.io/camlan HTML + referenced JS/WASM through ONE warm exit
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
require(path.join(ROOT, 'lib', 'impers-cache'));
(async () => {
  const m = await import('impers');
  await m.isUsingImpersonate();
  const cookies = JSON.load ? null : JSON.parse(fs.readFileSync(path.join(ROOT, 'cookies.json'), 'utf8'));
  const exits = JSON.parse(fs.readFileSync(path.join(ROOT, 'exits.json'), 'utf8')).exits;
  const picks = ['n8ncduqk17', 'z42d7e440ca', '56r2945cxe', 'zc592339358', 'zf4a2c90d1e'];
  const out = process.argv[2] || '/tmp/live-build';
  fs.mkdirSync(out, { recursive: true });
  const { profileForUA } = require(path.join(ROOT, 'lib', 'tls-profiles'));
  for (const sid of picks) {
    const key = Object.keys(cookies).find((k) => k.includes('session-' + sid + '-time'));
    if (!key) continue;
    const rec = cookies[key];
    const user = key.split('@')[1];
    const proxy = `http://${encodeURIComponent(user)}:ea8fb5b6@rst.geekproxy.net:8989`;
    try {
      const get = async (url) => {
        const ck = /^cf_clearance=/.test(rec.cookie) ? rec.cookie : 'cf_clearance=' + rec.cookie;
        const prof = profileForUA(rec.ua);
        const r = await m.fetch(url, { impersonate: prof.target, proxy, timeout: 25, headers: { 'User-Agent': rec.ua, Cookie: ck, Accept: '*/*', 'Accept-Language': 'en-US,en;q=0.9', Referer: 'https://gota.io/' } });
        return { status: r.status, buf: Buffer.from(await r.arrayBuffer()) };
      };
      const html = await get('https://gota.io/camlan/');
      if (html.status !== 200) { console.log(sid, 'html', html.status); continue; }
      fs.writeFileSync(path.join(out, 'camlan.html'), html.buf);
      const refs = [...html.buf.toString('latin1').matchAll(/(?:src|href)="\.\/([A-Za-z0-9_\-]+\.(?:js|wasm))"/g)].map((x) => x[1]);
      console.log(sid, 'html 200', html.buf.length, 'B refs:', refs.join(' '));
      for (const f of refs) {
        const r = await get('https://gota.io/camlan/' + f);
        fs.writeFileSync(path.join(out, f), r.buf);
        console.log('  ', f, r.status, r.buf.length, 'B sha256', require('crypto').createHash('sha256').update(r.buf).digest('hex').slice(0, 16));
      }
      return;
    } catch (e) { console.log(sid, 'ERR', e.message); }
  }
})();
