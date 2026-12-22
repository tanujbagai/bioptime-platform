/* The request guards in the real app, apart from the preview gate (tests/integration/preview-gate.test.ts):
   - the host-name guard (ALLOWED_HOSTS, api/http/hostGuard.ts): what it lets through, what it refuses with 421 and
     that nothing else has run by then;
   - the session cookie on an https origin (Secure in every mode) and on a plain http one (as before);
   - the health check outside the visitor limiter, so a host's check is never answered 429;
   - the portal's web-app manifest: its content type, and the file itself with its icons, which the preview gate's
     always-open list and a browser's Install button both depend on. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { makeApp, client, DEMO, DEMO_PASSWORDS } from '../helpers.js';
import { PLATFORM_ROOT } from '../../src/config.js';
import { ICON_NAME } from '../../src/http/previewGate.js';

const put = (dir: string, rel: string, body: string | Buffer) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`;
/** Bytes on a socket: a request without a Host header is one no HTTP client sends. */
function send(port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let out = '';
    const giveUp = setTimeout(() => socket.destroy(), 5000);
    socket.on('data', (d) => { out += String(d); });
    socket.on('close', () => { clearTimeout(giveUp); resolve(out); });
    socket.on('error', reject);
    socket.write(text);
  });
}

/* ---------- the host-name guard ---------- */

test('host-name guard: only the listed names are answered; any other Host gets 421 and nothing else runs', async () => {
  // the list as the desktop profile writes it (api/hosted/environment.ts)
  const h = await makeApp({ env: { ALLOWED_HOSTS: '127.0.0.1:3931,localhost:3931' } });
  try {
    const ask = (host: string | undefined, url = '/api/health', method: 'GET' | 'POST' | 'HEAD' | 'OPTIONS' = 'GET', extra: Record<string, string> = {}, payload?: string) =>
      h.app.inject({ method, url, headers: { ...(host === undefined ? {} : { host }), ...extra }, ...(payload !== undefined ? { payload } : {}) });
    for (const host of ['127.0.0.1:3931', 'localhost:3931', 'LOCALHOST:3931', 'LocalHost:3931']) {
      const r = await ask(host);
      assert.deepEqual([r.statusCode, r.json().ok], [200, true], host);
    }
    const sessionsBefore = h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sessions')!.n;
    for (const host of [
      'evil.example', 'evil.example:3931', '127.0.0.1', 'localhost', '127.0.0.1:3930', '127.0.0.1:80', 'localhost:39310', '127.0.0.1:3931.evil.example', 'localhost:3931.evil.example', 'evil.example.localhost:3931',
      'xlocalhost:3931', 'localhost.:3931', '127.0.0.1.:3931', '127.1:3931', '2130706433:3931', '0.0.0.0:3931', '[::1]:3931', 'localhost:3931@evil.example', 'evil.example@localhost:3931', 'localhost:3931/', 'localhost:03931',
      'localhost:3931,evil.example', '127.0.0.1:3931, localhost:3931', 'localhost :3931', 'http://localhost:3931', '',
    ]) {
      const r = await ask(host);
      assert.equal(r.statusCode, 421, JSON.stringify(host));
      assert.deepEqual(r.json(), { error: { code: 'HOST_NOT_ALLOWED', message: 'This server does not answer to that host name.' } }, JSON.stringify(host));
      assert.equal(r.headers['cache-control'], 'no-store');
    }
    // every kind of address and method is refused alike: the health check, pages, files, sign-in, a preflight
    for (const [method, url] of [['GET', '/'], ['GET', '/login/coach'], ['GET', '/api/public/config'], ['HEAD', '/api/health'], ['GET', '/nothing'], ['OPTIONS', '/api/auth/login'], ['GET', '/favicon.ico']] as Array<['GET' | 'HEAD' | 'OPTIONS', string]>) {
      const r = await ask('evil.example:3931', url, method, method === 'OPTIONS' ? { origin: 'http://evil.example:3931', 'access-control-request-method': 'POST' } : {});
      assert.equal(r.statusCode, 421, `${method} ${url}`);
      assert.deepEqual([r.headers['access-control-allow-origin'], r.headers['set-cookie'], r.headers['x-ratelimit-limit']], [undefined, undefined, undefined], `${method} ${url}`);
    }
    // nothing ran behind the guard: the right account password under a foreign name signs nobody in
    const signIn = await ask('evil.example:3931', '/api/auth/login', 'POST', { 'content-type': 'application/json', 'x-bioptime-client': 'web' }, JSON.stringify({ email: DEMO.member, password: DEMO_PASSWORDS.member, workspace: 'member' }));
    assert.deepEqual([signIn.statusCode, signIn.headers['set-cookie']], [421, undefined]);
    assert.equal(h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sessions')!.n, sessionsBefore, 'no session was opened');
    // the same sign-in under an allowed name works: the guard changes nothing for the right caller
    const ok = await ask('localhost:3931', '/api/auth/login', 'POST', { 'content-type': 'application/json', 'x-bioptime-client': 'web' }, JSON.stringify({ email: DEMO.member, password: DEMO_PASSWORDS.member, workspace: 'member' }));
    assert.equal(ok.statusCode, 200, ok.body);
    // a name a proxy would pass on is not the Host header: it neither opens nor closes anything
    assert.equal((await ask('evil.example', '/api/health', 'GET', { 'x-forwarded-host': 'localhost:3931', forwarded: 'host=localhost:3931', 'x-host': 'localhost:3931' })).statusCode, 421);
    assert.equal((await ask('localhost:3931', '/api/health', 'GET', { 'x-forwarded-host': 'evil.example' })).statusCode, 200);
  } finally { await h.app.close(); h.db.close(); }
});

test('host-name guard: a request without a Host header is refused, and a forwarded name counts for nothing behind a trusted proxy', async () => {
  const h = await makeApp({ seed: false, env: { ALLOWED_HOSTS: 'localhost:3931', TRUST_PROXY: 'true' } });
  try {
    await h.app.listen({ port: 0, host: '127.0.0.1' });
    const port = (h.app.server.address() as net.AddressInfo).port;
    const head = (answer: string) => answer.split('\r\n')[0];
    const none = await send(port, 'GET /api/health HTTP/1.0\r\n\r\n');
    assert.equal(head(none), 'HTTP/1.1 421 Misdirected Request');
    assert.match(none, /"code":"HOST_NOT_ALLOWED"/);
    assert.equal(head(await send(port, 'GET /api/health HTTP/1.1\r\nHost: evil.example\r\nX-Forwarded-Host: localhost:3931\r\nConnection: close\r\n\r\n')), 'HTTP/1.1 421 Misdirected Request');
    // the request line's own name does not count either: only the Host header is compared
    assert.equal(head(await send(port, 'GET http://localhost:3931/api/health HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n')), 'HTTP/1.1 421 Misdirected Request');
    const allowed = await send(port, 'GET /api/health HTTP/1.1\r\nHost: localhost:3931\r\nConnection: close\r\n\r\n');
    assert.equal(head(allowed), 'HTTP/1.1 200 OK');
    // two Host headers: the server reads the first, as it does everywhere else
    assert.equal(head(await send(port, 'GET /api/health HTTP/1.1\r\nHost: evil.example\r\nHost: localhost:3931\r\nConnection: close\r\n\r\n')), 'HTTP/1.1 421 Misdirected Request');
  } finally { await h.app.close(); h.db.close(); }
});

test('host-name guard: it runs before the preview gate, and it is off while ALLOWED_HOSTS is unset', async () => {
  const PASSWORD = 'a preview password';
  const both = await makeApp({ seed: false, env: { ALLOWED_HOSTS: 'demo.example.org', PREVIEW_GATE_PASSWORD: PASSWORD } });
  try {
    const ask = (host: string, url: string, headers: Record<string, string> = {}) => both.app.inject({ method: 'GET', url, headers: { host, ...headers } });
    // a foreign name is refused whatever it brings: the open health check, the right gate password
    assert.equal((await ask('evil.example', '/api/health')).statusCode, 421);
    const withPassword = await ask('evil.example', '/api/public/config', { 'x-bioptime-gate': basic('bioptime', PASSWORD) });
    assert.deepEqual([withPassword.statusCode, withPassword.json().error?.code, withPassword.headers['www-authenticate']], [421, 'HOST_NOT_ALLOWED', undefined]);
    // a wrong password under a foreign name is not looked at, so it is not counted either
    for (let i = 0; i < 12; i++) assert.equal((await ask('evil.example', '/api/public/config', { 'x-bioptime-gate': basic('bioptime', `guess ${i}`) })).statusCode, 421);
    assert.equal((await ask('demo.example.org', '/api/public/config', { 'x-bioptime-gate': basic('bioptime', PASSWORD) })).statusCode, 200);
    // under the right name the gate answers as it does alone
    const gate = await ask('demo.example.org', '/api/public/config');
    assert.deepEqual([gate.statusCode, gate.json().error?.code], [401, 'GATE_EXPIRED']);
    assert.equal((await ask('demo.example.org', '/api/health')).statusCode, 200);
  } finally { await both.app.close(); both.db.close(); }

  const off = await makeApp({ seed: false });
  try {
    assert.deepEqual(off.config.allowedHosts, []);
    for (const host of ['evil.example', 'localhost:3000', 'anything:1']) assert.equal((await off.app.inject({ method: 'GET', url: '/api/health', headers: { host } })).statusCode, 200, host);
  } finally { await off.app.close(); off.db.close(); }
});

/* ---------- the session cookie ---------- */

test('session cookie: Secure whenever the public origin is https, in demo mode too; a plain http origin keeps it as it was', async () => {
  const cookiesOf = async (env: Record<string, string>) => {
    const h = await makeApp({ env });
    try {
      const c = client(h.app);
      const r = await c.post('/api/auth/login', { email: DEMO.member, password: DEMO_PASSWORDS.member, workspace: 'member' });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      const cookies = ([] as string[]).concat(r.headers['set-cookie'] ?? []);
      // the cookie still signs the browser in, and signing out still ends the session
      assert.equal((await c.get('/api/auth/me')).status, 200);
      assert.equal((await c.post('/api/auth/logout')).status, 200);
      assert.equal((await c.get('/api/auth/me')).status, 401);
      return { session: cookies.find((x) => x.startsWith('bp_session='))!, hint: cookies.find((x) => x.startsWith('bp_signed_in='))! };
    } finally { await h.app.close(); h.db.close(); }
  };
  const attributes = (cookie: string) => cookie.split('; ').slice(1).filter((a) => !a.startsWith('Expires=')).sort();
  const https = await cookiesOf({ PUBLIC_ORIGIN: 'https://demo.example.org' });
  assert.deepEqual(attributes(https.session), ['HttpOnly', 'Path=/', 'SameSite=Lax', 'Secure']);
  assert.deepEqual(attributes(https.hint), ['Path=/', 'SameSite=Lax', 'Secure']);
  assert.deepEqual(attributes((await cookiesOf({ PUBLIC_ORIGIN: 'HTTPS://Demo.Example.org' })).session), ['HttpOnly', 'Path=/', 'SameSite=Lax', 'Secure'], 'the scheme in any letter case');
  // http: a laptop, the desktop app, a host name that only looks like https
  for (const origin of ['http://localhost:3000', 'http://https.example.org']) {
    const http = await cookiesOf({ PUBLIC_ORIGIN: origin });
    assert.deepEqual(attributes(http.session), ['HttpOnly', 'Path=/', 'SameSite=Lax'], origin);
    assert.deepEqual(attributes(http.hint), ['Path=/', 'SameSite=Lax'], origin);
  }
});

/* ---------- the health check and the visitor limiter ---------- */

test('health check: never counted by the visitor limiter, so 700 in a row answer 200 while request 601 to another API path answers 429', async () => {
  const h = await makeApp({ seed: false, env: { RATE_LIMITS: 'on' } });
  try {
    const from = { remoteAddress: '203.0.113.9' };
    const statusOf = async (method: 'GET' | 'HEAD', url: string) => (await h.app.inject({ method, url, ...from })).statusCode;
    const health: number[] = [];
    for (let i = 0; i < 700; i++) health.push(await statusOf(i % 7 === 3 ? 'HEAD' : 'GET', i % 5 === 2 ? '/api/health?probe=1' : '/api/health'));
    assert.deepEqual([...new Set(health)], [200], '700 health checks from one address');
    assert.equal((await h.app.inject({ method: 'GET', url: '/api/health', ...from })).headers['x-ratelimit-limit'], undefined, 'not counted at all');
    // the same address has its whole allowance left for everything else: 600 answers, then the limit
    const other: number[] = [];
    for (let i = 0; i < 601; i++) other.push(await statusOf('GET', '/api/public/config'));
    assert.deepEqual([...new Set(other.slice(0, 600))], [200], 'requests 1 to 600 to another API path');
    assert.equal(other[600], 429, 'request 601');
    // and the health check still answers for an address that is over the limit: a host must not restart a healthy server
    assert.equal(await statusOf('GET', '/api/health'), 200);
    assert.equal(await statusOf('HEAD', '/api/health'), 200);
    assert.equal(await statusOf('GET', '/api/public/config'), 429);
    // only that exact spelling is left out: the same route reached by another spelling is counted like every API route
    for (const url of ['/api/he%61lth', '/%61pi/health', '/api/packages', '/api/openapi.json']) assert.equal((await h.app.inject({ method: 'GET', url, ...from })).statusCode, 429, url);
    // another address is untouched
    assert.equal((await h.app.inject({ method: 'GET', url: '/api/public/config', remoteAddress: '203.0.113.10' })).statusCode, 200);
  } finally { await h.app.close(); h.db.close(); }
});

/* ---------- the web-app manifest ---------- */

test('manifest: served as application/manifest+json, by a portal build that was there at start and by one that appeared later', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-manifest-'));
  const early = path.join(dir, 'early');
  const late = path.join(dir, 'late');
  put(early, 'index.html', '<!doctype html><div id="root"></div>');
  put(early, 'manifest.webmanifest', '{"name":"Bioptime"}');
  const there = await makeApp({ seed: false, env: { DASHBOARD_DIR: early } });
  const later = await makeApp({ seed: false, env: { DASHBOARD_DIR: late } });
  try {
    put(late, 'index.html', '<!doctype html><div id="root"></div>');
    put(late, 'manifest.webmanifest', '{"name":"Bioptime"}');
    for (const [name, h] of [['there at start', there], ['appeared later', later]] as const) {
      for (const method of ['GET', 'HEAD'] as const) {
        const r = await h.app.inject({ method, url: '/portal/manifest.webmanifest' });
        assert.deepEqual([r.statusCode, r.headers['content-type']], [200, 'application/manifest+json'], `${name}, ${method}`);
        if (method === 'GET') assert.equal(r.body, '{"name":"Bioptime"}', name);
      }
    }
  } finally { await there.app.close(); there.db.close(); await later.app.close(); later.db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('manifest: the portal\'s own file names an installable app whose icons exist, are PNG files of the size they declare, and fit the preview gate\'s open list', () => {
  const dashboard = path.join(PLATFORM_ROOT, 'apps', 'dashboard');
  const manifest = JSON.parse(fs.readFileSync(path.join(dashboard, 'public', 'manifest.webmanifest'), 'utf8')) as { name: string; id: string; start_url: string; scope: string; display: string; icons: Array<{ src: string; sizes: string; type: string }> };
  assert.deepEqual([manifest.name, manifest.id, manifest.start_url, manifest.scope, manifest.display], ['Bioptime', '/', '/login', '/', 'standalone']);
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2, 'at least the two sizes a browser asks for');
  /** The width and height a PNG file states in its first chunk (IHDR), or null when the file is not a PNG. */
  const pngSize = (file: string): string | null => {
    const bytes = fs.readFileSync(file);
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || bytes.toString('latin1', 12, 16) !== 'IHDR') return null;
    return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
  };
  const iconsDir = path.join(dashboard, 'public', 'icons');
  const sizes: string[] = [];
  for (const icon of manifest.icons) {
    assert.ok(icon.src.startsWith('/portal/icons/'), `${icon.src} is under /portal/icons/`);
    const name = icon.src.slice('/portal/icons/'.length);
    assert.match(name, ICON_NAME, `${name} fits the names the preview gate leaves open`);
    const file = path.join(iconsDir, name);
    assert.ok(fs.existsSync(file) && fs.statSync(file).isFile(), `${name} is a file of apps/dashboard/public/icons`);
    assert.equal(icon.type, 'image/png', name);
    assert.equal(pngSize(file), icon.sizes, `${name} is a PNG of the size the manifest declares`);
    sizes.push(icon.sizes);
  }
  for (const size of ['192x192', '512x512']) assert.ok(sizes.includes(size), `an icon of ${size}`);
  // the page: it links the manifest at the address the gate leaves open, its icon links are files that fit the same
  // pattern, and it has no script of its own inside the page (the portal's content policy would refuse one)
  const page = fs.readFileSync(path.join(dashboard, 'index.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  assert.match(page, /<link\s+rel="manifest"\s+href="\/portal\/manifest\.webmanifest"\s*\/?>/);
  const linked = [...page.matchAll(/href="\/portal\/icons\/([^"]+)"/g)].map((m) => m[1]!);
  assert.ok(linked.length >= 1, 'the page links an icon for the home screen');
  for (const name of linked) {
    assert.match(name, ICON_NAME, `${name} fits the names the preview gate leaves open`);
    assert.notEqual(pngSize(path.join(iconsDir, name)), null, `${name} is a PNG file of apps/dashboard/public/icons`);
  }
  const scripts = [...page.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
  assert.ok(scripts.length >= 1, 'the page loads the portal');
  for (const tag of scripts) assert.match(tag, /\ssrc="[^"]+"/, `${tag} loads a file`);
  // every file of the icons folder is one the gate would leave open: nothing else may be put there
  for (const name of fs.readdirSync(iconsDir)) assert.match(name, ICON_NAME, `${name} in apps/dashboard/public/icons`);
});
