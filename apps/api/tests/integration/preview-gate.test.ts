/* The preview gate (api/http/previewGate.ts) in front of the real app, as someone without the password meets it.
   A server with a website and a portal build of the test's own listens on this machine, beside a twin without the
   gate, so that addresses can be sent exactly as typed ("..", doubled slashes, percent signs), which the in-process
   client would tidy up first. The tests walk one address of every kind the server answers (API, portal pages and
   files, site pages and files, media, uploaded files, redirects, "not found") and expect nothing of the server behind
   any of them; then every way in, every shape of refusal as the phone app and a browser read it, the always-open list
   and what is missing from it, where the password page may lead, the cookie, the count of wrong attempts, and that
   nothing at all changes while PREVIEW_GATE_PASSWORD is unset. The pieces alone are in tests/unit/request-guards.test.ts. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { makeApp, client, DEMO, DEMO_PASSWORDS } from '../helpers.js';
import { GATE_CHALLENGE, GATE_COOKIE, GATE_PATH, gateCookieKey, gatePagePolicy, signGateCookie } from '../../src/http/previewGate.js';
import { signToken } from '../../src/lib/crypto.js';
import { MODULES } from '../../src/modules/index.js';

/* ---------- a website and a portal build of the test's own ---------- */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-gate-'));
const put = (dir: string, rel: string, body: string | Buffer) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const site = path.join(root, 'site');
const portal = path.join(root, 'portal');
// every file says BEHIND-THE-GATE: the words must never reach a caller without the password
put(site, 'index.html', '<!doctype html><title>Home</title><p>BEHIND-THE-GATE site home</p>');
put(site, 'about.html', '<!doctype html><title>About</title><p>BEHIND-THE-GATE site about</p>');
put(site, 'login.html', '<!doctype html><title>Sign in</title><p>BEHIND-THE-GATE site sign-in chooser</p>');
put(site, '404.html', '<!doctype html><title>Missing</title><p>BEHIND-THE-GATE site not found</p>');
put(site, 'assets/site.css', 'body { color: red } /* BEHIND-THE-GATE site style */');
put(site, 'assets/notes.txt', 'BEHIND-THE-GATE site text');
put(site, 'favicon.ico', Buffer.concat([Buffer.from([0, 0, 1, 0]), Buffer.alloc(64, 7)]));
put(portal, 'index.html', '<!doctype html><title>Portal</title><div id="root">BEHIND-THE-GATE portal shell</div>');
put(portal, 'manifest.webmanifest', JSON.stringify({ name: 'Bioptime', icons: [{ src: '/portal/icons/icon-192.png', sizes: '192x192', type: 'image/png' }] }));
put(portal, 'icons/icon-192.png', PNG_1x1);
put(portal, 'icons/notes.txt', 'BEHIND-THE-GATE a file beside the icons');
put(portal, 'icons/Not-An-Icon.png', PNG_1x1);
put(portal, 'assets/index-AbCd1234.js', 'console.log("BEHIND-THE-GATE portal script")');

/* ---------- the two servers ---------- */

const USER = 'bioptime';
const PASSWORD = 'pässwort: lang genug'; // a letter outside ASCII and a colon: the encodings must agree, and only the first colon divides
const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`;
const GATE = { 'x-bioptime-gate': basic(USER, PASSWORD) };
/** What a browser sends when a person opens a page. */
const OPENING_A_PAGE = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-user': '?1' };
/** What a browser sends when a page of this site asks the API. */
const PAGE_ASKING = { accept: '*/*', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', 'x-bioptime-client': 'web' };
/** What the phone app sends (apps/mobile/src/lib/api.ts). */
const PHONE_APP = { accept: 'application/json', 'x-bioptime-client': 'mobile' };

let gated: Awaited<ReturnType<typeof makeApp>>;
let open: Awaited<ReturnType<typeof makeApp>>;
let gatedPort = 0;
let openPort = 0;
before(async () => {
  gated = await makeApp({ env: { WEBSITE_DIR: site, DASHBOARD_DIR: portal, PREVIEW_GATE_PASSWORD: PASSWORD } });
  open = await makeApp({ env: { WEBSITE_DIR: site, DASHBOARD_DIR: portal } });
  await gated.app.listen({ port: 0, host: '127.0.0.1' });
  await open.app.listen({ port: 0, host: '127.0.0.1' });
  gatedPort = (gated.app.server.address() as net.AddressInfo).port;
  openPort = (open.app.server.address() as net.AddressInfo).port;
});
after(async () => {
  await gated.app.close(); gated.db.close();
  await open.app.close(); open.db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

type Answer = { status: number; headers: http.IncomingHttpHeaders; body: string };
/** One request with the address exactly as written here; nothing is followed and nothing is tidied. */
function ask(port: number, method: string, target: string, headers: Record<string, string> = {}, body?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: target, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
/** Bytes on a socket, for what no HTTP client would send. Returns everything the server wrote back: until it closes
 *  the connection, or until it has been silent for a moment after an answer (a connection it would keep open). */
function send(port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let out = '';
    let quiet: NodeJS.Timeout | undefined;
    const giveUp = setTimeout(() => socket.destroy(), 5000);
    socket.on('data', (d) => { out += String(d); clearTimeout(quiet); quiet = setTimeout(() => socket.destroy(), 400); });
    socket.on('close', () => { clearTimeout(quiet); clearTimeout(giveUp); resolve(out); });
    socket.on('error', reject);
    socket.write(text);
  });
}
const errorCode = (a: { body: string }): string | undefined => { try { return (JSON.parse(a.body) as { error?: { code?: string } }).error?.code; } catch { return undefined; } };
const isJson = (a: Answer) => /^application\/json\b/.test(String(a.headers['content-type']));
const isHtml = (a: Answer) => /^text\/html\b/.test(String(a.headers['content-type']));
/** The in-process client, for tests that choose the caller's address. */
const inject = (method: 'GET' | 'POST' | 'HEAD' | 'DELETE', url: string, headers: Record<string, string> = {}, opts: { from?: string; payload?: string } = {}) =>
  gated.app.inject({ method, url, headers, ...(opts.from ? { remoteAddress: opts.from } : {}), ...(opts.payload !== undefined ? { payload: opts.payload } : {}) });
const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();
const FORM = { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html,application/xhtml+xml', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
const gateCookie = (a: { headers: Record<string, unknown> }): string => ([] as string[]).concat((a.headers['set-cookie'] as string | string[] | undefined) ?? []).find((c) => c.startsWith(`${GATE_COOKIE}=`)) ?? '';

/** What the phone app makes of an answer: apps/mobile/src/lib/api.ts previewGateRefusal and notFromServer, and
 *  lib/config.ts answers, written out again here so that a change of the gate that the app would misread fails. */
function phoneAppReads(a: { statusCode?: number; status?: number; headers: Record<string, unknown>; body: string }): 'enter the preview password' | 'the preview password is wrong' | 'service not reached' | 'session ended' | 'an answer of the server' {
  const status = a.statusCode ?? a.status ?? 0;
  let json: unknown = null;
  try { json = a.body ? JSON.parse(a.body) : null; } catch { json = null; }
  const code = json && typeof json === 'object' ? (json as { error?: { code?: unknown } }).error?.code : undefined;
  // previewGateRefusal: the server was never asked, the session is kept
  if (status === 401 && code === 'GATE_CREDENTIALS') return 'the preview password is wrong';
  if (status === 401 && /^basic\b/i.test(String(a.headers['www-authenticate'] ?? ''))) return 'enter the preview password';
  // notFromServer: a gateway's status without the API's error body, or a page where JSON was expected
  if (typeof code !== 'string') {
    if ([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 530].includes(status)) return 'service not reached';
    if (json === null && (/\btext\/html\b/i.test(String(a.headers['content-type'] ?? '')) || /^\s*</.test(a.body))) return 'service not reached';
  }
  // refused: any other 401 ends the session on the phone
  if (status === 401 && code !== 'INVALID_CREDENTIALS') return 'session ended';
  return 'an answer of the server';
}

/* ---------- nothing is answered without the password ---------- */

// one address (or more) of every kind the server answers: [method, address as sent, kind]. 'api' is answered by the API,
// 'page' by the site or the portal, and 'spelt like the API' by the site although its letters say /api: the gate must
// not hand such a caller the password page either
const WALK: Array<[string, string, 'api' | 'page' | 'spelt like the API']> = [
  // the API: public, signed-in, administrator, the reference, sign-in, webhooks, and what it does not have
  ['GET', '/api/public/config', 'api'], ['GET', '/api/public/status', 'api'], ['GET', '/api/packages', 'api'], ['GET', '/api/auth/me', 'api'], ['GET', '/api/me', 'api'], ['GET', '/api/admin/settings', 'api'],
  ['GET', '/api/openapi.json', 'api'], ['POST', '/api/auth/login', 'api'], ['POST', '/api/auth/open-preview', 'api'], ['POST', '/api/integrations/labstack/webhook', 'api'], ['POST', '/api/auth/logout', 'api'],
  ['GET', '/api', 'api'], ['GET', '/api/', 'api'], ['GET', '/api/nothing', 'api'], ['DELETE', '/api/nothing', 'api'], ['GET', '/api/health/', 'api'], ['GET', '/api/health/x', 'api'], ['POST', '/api/health', 'api'], ['OPTIONS', '/api/health', 'api'],
  ['OPTIONS', '/api/public/config', 'api'], ['HEAD', '/api/public/config', 'api'], ['PUT', '/api/me', 'api'], ['PATCH', '/api/me', 'api'],
  // media and uploaded files
  ['GET', '/api/public/media/exercises/clip.mp4', 'api'], ['GET', '/api/public/assets/ast_0123456789abcd', 'api'], ['GET', '/api/files/download?token=abc', 'api'], ['GET', '/api/reports/file?token=abc', 'api'],
  ['GET', '/api/billing/documents/file?token=abc', 'api'],
  // the portal: its pages, its files, a missing file, a file beside the icons, a missing icon
  ['GET', '/login/client', 'page'], ['GET', '/login/coach', 'page'], ['GET', '/login/admin', 'page'], ['GET', '/client', 'page'], ['GET', '/coach/clients', 'page'], ['GET', '/admin', 'page'], ['GET', '/dashboard', 'page'],
  ['GET', '/portal/', 'page'], ['GET', '/portal/index.html', 'page'], ['GET', '/portal/assets/index-AbCd1234.js', 'page'], ['GET', '/portal/assets/missing-00000000.js', 'page'], ['GET', '/portal/anything', 'page'],
  ['GET', '/portal/icons/', 'page'], ['GET', '/portal/icons', 'page'], ['GET', '/portal/icons/notes.txt', 'page'], ['GET', '/portal/icons/missing.png', 'page'], ['GET', '/portal/icons/Not-An-Icon.png', 'page'],
  ['GET', '/portal/manifest.webmanifest.map', 'page'], ['GET', '/portal/manifest.webmanifest/', 'page'], ['POST', '/portal/manifest.webmanifest', 'page'],
  // the site: pages, files, clean-URL redirects, the form's own address
  ['GET', '/', 'page'], ['HEAD', '/', 'page'], ['GET', '/about', 'page'], ['GET', '/about.html', 'page'], ['GET', '/index.html', 'page'], ['GET', '/login', 'page'], ['GET', '/login/', 'page'], ['GET', '/account', 'page'],
  ['GET', '/assets/site.css', 'page'], ['GET', '/assets/notes.txt', 'page'], ['GET', '/assets/', 'page'], ['POST', '/', 'page'], ['POST', '/favicon.ico', 'page'], ['GET', GATE_PATH, 'page'], ['HEAD', GATE_PATH, 'page'],
  // "not found"
  ['GET', '/nothing-here', 'page'], ['GET', '/nothing/here.html', 'page'], ['GET', '/.env', 'page'], ['GET', '/.git/config', 'page'], ['GET', '/API/public/config', 'spelt like the API'], ['GET', '/favicon.ico/', 'page'],
  // the always-open addresses, misspelt
  ['GET', '/api/health/../auth/me', 'api'], ['GET', '/api/health/../public/config', 'api'], ['GET', '//api/health', 'spelt like the API'], ['GET', '/api//health', 'api'], ['GET', '/API/HEALTH', 'spelt like the API'],
  ['GET', '/api/he%61lth', 'api'], ['GET', '/%61pi/health', 'api'], ['GET', '/api/health%2f..%2fpublic%2fconfig', 'api'], ['GET', '/api/health/%2e%2e/public/config', 'api'], ['GET', '/api/health;.css', 'api'],
  ['GET', '/api/health/.', 'api'], ['GET', '/./api/health', 'page'], ['GET', '/api/health\\', 'api'], ['GET', '/api\\health', 'spelt like the API'], ['GET', '/api/health#x', 'api'], ['GET', '/x/../api/health', 'page'],
  ['GET', '/portal/icons/../index.html', 'page'], ['GET', '/portal/icons/%2e%2e/index.html', 'page'], ['GET', '/portal/icons/icon-192.png/../../index.html', 'page'], ['GET', '/portal/icons/icon-192.png/', 'page'],
  ['GET', '/portal/icons/icon-192.png%00', 'page'], ['GET', '/portal/icons//icon-192.png', 'page'], ['GET', '/portal//icons/icon-192.png', 'page'], ['GET', '/portal/icons/ICON-192.PNG', 'page'], ['GET', '/portal/icons/icon-192%2epng', 'page'],
  ['GET', '/portal/manifest%2ewebmanifest', 'page'], ['GET', '/portal/./manifest.webmanifest', 'page'], ['GET', '//portal/manifest.webmanifest', 'page'], ['GET', '/favicon%2eico', 'page'], ['GET', '//favicon.ico', 'page'],
  ['POST', `${GATE_PATH}/../api/auth/login`, 'page'], ['POST', `/${GATE_PATH}`, 'page'], ['POST', '/preview%2dgate', 'page'], ['POST', `${GATE_PATH}/`, 'page'],
];

test('without the password every address of every kind answers 401 and nothing of the server, however it is spelt', async () => {
  for (const [method, target, kind] of WALK) {
    const label = `${method} ${target}`;
    const body = method === 'POST' || method === 'PUT' || method === 'PATCH' ? '{}' : undefined;
    // a program with no password: the JSON refusal and the Basic challenge the phone app looks for
    const none = await ask(gatedPort, method, target, body ? { 'content-type': 'application/json' } : {}, body);
    assert.equal(none.status, 401, label);
    assert.equal(none.headers['www-authenticate'], GATE_CHALLENGE, label);
    assert.equal(none.headers['cache-control'], 'no-store', label);
    assert.equal(none.headers['set-cookie'], undefined, label);
    if (method !== 'HEAD') { assert.ok(isJson(none), label); assert.equal(errorCode(none), 'GATE_EXPIRED', label); }
    assert.doesNotMatch(none.body, /BEHIND-THE-GATE|"mode"|openapi|NOT_FOUND|No route/i, label);
    // a browser opening the address: the password page, or JSON under /api/; never the challenge that raises its own box
    const browser = await ask(gatedPort, method, target, { ...OPENING_A_PAGE, ...(body ? { 'content-type': 'application/json' } : {}) }, body);
    assert.equal(browser.status, 401, `${label} (browser)`);
    assert.equal(browser.headers['www-authenticate'], undefined, `${label} (browser)`);
    assert.doesNotMatch(browser.body, /BEHIND-THE-GATE|"mode"|openapi|NOT_FOUND|No route/i, `${label} (browser)`);
    if (method === 'GET' && kind === 'page') { assert.ok(isHtml(browser), `${label}: the password page`); assert.match(browser.body, /<form method="post" action="\/preview-gate">/, label); }
    else if (method !== 'HEAD') { assert.ok(isJson(browser), `${label}: never a page here`); assert.equal(errorCode(browser), 'GATE_EXPIRED', label); }
    else assert.equal(browser.body, '', label);
    // and with the password the gate changes nothing: the same answer as the server without a gate gives
    const passed = await ask(gatedPort, method, target, { ...GATE, ...(body ? { 'content-type': 'application/json' } : {}) }, body);
    const plain = await ask(openPort, method, target, body ? { 'content-type': 'application/json' } : {}, body);
    // the one address the gate adds: past the gate it has nothing to show and leads to the front page, and its form,
    // sent without a password (the router reads %2d as the hyphen), asks for one
    if (target === GATE_PATH) { assert.deepEqual([passed.status, passed.headers.location, passed.body, plain.status], [303, '/', '', 404], label); continue; }
    if (target === '/preview%2dgate') { assert.deepEqual([passed.status, errorCode(passed), passed.headers['set-cookie'], plain.status], [401, 'GATE_EXPIRED', undefined, 404], label); continue; }
    assert.deepEqual([passed.status, passed.headers['content-type'], passed.headers.location], [plain.status, plain.headers['content-type'], plain.headers.location], `${label}: as without the gate`);
    // pages and files are the same bytes on both servers; the two databases are seeded apart, so API answers are compared by their error code
    if (kind !== 'api') assert.equal(passed.body, plain.body, `${label}: the same body`);
    else assert.equal(errorCode(passed), errorCode(plain), `${label}: the same API answer`);
    assert.notEqual(errorCode(passed)?.startsWith('GATE_'), true, label);
  }
  // the control: the words the refusals must not carry are there once the password is given
  assert.match((await ask(gatedPort, 'GET', '/', GATE)).body, /BEHIND-THE-GATE site home/);
  assert.match((await ask(gatedPort, 'GET', '/login/coach', GATE)).body, /BEHIND-THE-GATE portal shell/);
  assert.match((await ask(gatedPort, 'GET', '/nothing-here', GATE)).body, /BEHIND-THE-GATE site not found/);
  assert.match((await ask(gatedPort, 'GET', '/portal/icons/missing.png', GATE)).body, /BEHIND-THE-GATE portal shell/, 'a missing icon is answered with the portal page: it must stay behind the gate');
  assert.match((await ask(gatedPort, 'GET', '/api/public/config', GATE)).body, /"mode":"demo"/);
});

test('requests no HTTP client would send are refused too, and the two answers the framework gives before any hook carry nothing', async () => {
  const head = (answer: string) => answer.split('\r\n')[0];
  for (const request of [
    'PROPFIND / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n', 'TRACE /api/public/config HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n', 'OPTIONS * HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n',
    'GET http://evil.example/api/health HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n', 'GET http://127.0.0.1/api/health HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n', 'GET / HTTP/1.0\r\n\r\n', 'GET /api/public/config HTTP/1.0\r\n\r\n',
    'GET /api/health#/../public/config HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n', 'GET /api/health?x HTTP/1.1\r\nHost: x\r\nX-HTTP-Method-Override: POST\r\nX-Original-URL: /api/public/config\r\nX-Rewrite-URL: /api/public/config\r\nConnection: close\r\n\r\n'.replace('/api/health?x', '/api/public/config'),
  ]) {
    const answer = await send(gatedPort, request);
    assert.equal(head(answer), 'HTTP/1.1 401 Unauthorized', request.split('\r\n')[0]);
    assert.doesNotMatch(answer, /BEHIND-THE-GATE|"mode"/);
  }
  // a connection is not a sign-in: after a request that gave the password, the next one on the same connection is asked again
  const two = await send(gatedPort, `GET /api/public/config HTTP/1.1\r\nHost: x\r\nX-Bioptime-Gate: ${basic(USER, PASSWORD)}\r\n\r\nGET /api/public/config HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
  assert.deepEqual(two.match(/HTTP\/1\.1 \d{3}/g), ['HTTP/1.1 200', 'HTTP/1.1 401'], 'the second answer starts right behind the first one\'s body');
  assert.match(two.split('HTTP/1.1 401')[0]!, /"mode":"demo"/);
  assert.deepEqual([/"mode"/.test(two.split('HTTP/1.1 401')[1]!), /GATE_EXPIRED/.test(two.split('HTTP/1.1 401')[1]!)], [false, true]);
  // a request to change protocol is a request like any other (its key is the sample nonce of RFC 6455, encoded here
  // rather than written out, because the secret scan takes the written-out value for a credential)
  const upgrade = await send(gatedPort, `GET /api/public/config HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.from('the sample nonce').toString('base64')}\r\n\r\n`);
  assert.equal(head(upgrade), 'HTTP/1.1 401 Unauthorized');
  // headers that some proxies read as "the real address" change nothing: the health check stays the health check
  const rewritten = await ask(gatedPort, 'GET', '/api/health', { 'x-original-url': '/api/public/config', 'x-rewrite-url': '/api/public/config', 'x-forwarded-uri': '/api/public/config', 'x-http-method-override': 'POST' });
  assert.deepEqual([rewritten.status, Object.keys(JSON.parse(rewritten.body) as object).sort()], [200, ['demo', 'mode', 'ok', 'time', 'version']]);
  // an address that cannot be decoded, and a request line with a space in it: refused before any hook, with nothing of the server in the answer
  for (const request of ['GET /%zz HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n', 'GET /api/%ff%fe HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n', 'GET /a b HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n']) {
    const answer = await send(gatedPort, request);
    assert.equal(head(answer), 'HTTP/1.1 400 Bad Request', request.split('\r\n')[0]);
    assert.doesNotMatch(answer, /BEHIND-THE-GATE|"mode"|set-cookie/i);
  }
});

/* ---------- the always-open list ---------- */

test('always open: the health check, the favicon, the manifest and its icon answer without the password, as themselves', async () => {
  for (const method of ['GET', 'HEAD']) {
    const health = await ask(gatedPort, method, '/api/health');
    assert.deepEqual([health.status, health.headers['content-type']], [200, 'application/json; charset=utf-8'], `${method} /api/health`);
    const icon = await ask(gatedPort, method, '/portal/icons/icon-192.png');
    assert.deepEqual([icon.status, icon.headers['content-type']], [200, 'image/png'], `${method} icon`);
    const manifest = await ask(gatedPort, method, '/portal/manifest.webmanifest');
    assert.deepEqual([manifest.status, manifest.headers['content-type']], [200, 'application/manifest+json'], `${method} manifest`);
    const favicon = await ask(gatedPort, method, '/favicon.ico');
    assert.deepEqual([favicon.status, favicon.headers['content-type']], [200, 'image/x-icon'], `${method} favicon`);
  }
  assert.deepEqual(JSON.parse((await ask(gatedPort, 'GET', '/api/health?from=the-host')).body).ok, true, 'a query string does not close it');
  assert.equal((await ask(gatedPort, 'GET', '/portal/manifest.webmanifest')).body, fs.readFileSync(path.join(portal, 'manifest.webmanifest'), 'utf8'));
  assert.equal((await ask(gatedPort, 'GET', '/portal/icons/icon-192.png', { cookie: 'unrelated=1' })).status, 200, 'a browser fetches these without the gate cookie');
  // open answers keep their own cache policy; they are the same for everybody
  assert.equal((await ask(gatedPort, 'GET', '/portal/icons/icon-192.png')).headers['cache-control'], 'public, max-age=86400');
  // the open addresses answer nothing else: the same bytes as the server without a gate
  for (const target of ['/portal/icons/icon-192.png', '/portal/manifest.webmanifest', '/favicon.ico']) assert.equal((await ask(gatedPort, 'GET', target)).body, (await ask(openPort, 'GET', target)).body, target);
});

test('always open only where the server has the file: without a favicon, a manifest or the icon, the address stays behind the gate', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-gate-bare-'));
  const bareSite = path.join(dir, 'site');
  const latePortal = path.join(dir, 'portal'); // not there when the server starts
  put(bareSite, 'index.html', '<!doctype html><p>BEHIND-THE-GATE bare site</p>');
  put(bareSite, '404.html', '<!doctype html><p>BEHIND-THE-GATE bare not found</p>');
  const h = await makeApp({ seed: false, env: { WEBSITE_DIR: bareSite, DASHBOARD_DIR: latePortal, PREVIEW_GATE_PASSWORD: PASSWORD } });
  try {
    const get = (url: string, headers: Record<string, string> = {}) => h.app.inject({ method: 'GET', url, headers });
    for (const url of ['/favicon.ico', '/portal/manifest.webmanifest', '/portal/icons/icon-192.png']) {
      const r = await get(url);
      assert.deepEqual([r.statusCode, r.json().error?.code], [401, 'GATE_EXPIRED'], url);
      assert.doesNotMatch(r.body, /BEHIND-THE-GATE/);
    }
    assert.match((await get('/favicon.ico', GATE)).body, /BEHIND-THE-GATE bare not found/, 'what the open address would have handed out');
    assert.equal((await get('/api/health')).statusCode, 200);
    // the portal build arrives while the server runs (the app serves it from disk): the manifest and the icon that
    // are files now open, with their own types; a name that is not a file of the folder stays shut
    put(latePortal, 'index.html', '<!doctype html><div id="root">BEHIND-THE-GATE late portal shell</div>');
    put(latePortal, 'manifest.webmanifest', '{"name":"Bioptime"}');
    put(latePortal, 'icons/icon-512.png', PNG_1x1);
    fs.mkdirSync(path.join(latePortal, 'icons', 'folder.png'));
    const manifest = await get('/portal/manifest.webmanifest');
    assert.deepEqual([manifest.statusCode, manifest.headers['content-type'], manifest.body], [200, 'application/manifest+json', '{"name":"Bioptime"}']);
    const icon = await get('/portal/icons/icon-512.png');
    assert.deepEqual([icon.statusCode, icon.headers['content-type']], [200, 'image/png']);
    for (const url of ['/portal/icons/icon-192.png', '/portal/icons/folder.png', '/portal/icons/anything.png', '/portal/icons/index.html', '/portal/index.html', '/portal/', '/favicon.ico']) {
      const r = await get(url);
      assert.equal(r.statusCode, 401, url);
      assert.doesNotMatch(r.body, /BEHIND-THE-GATE/, url);
    }
    assert.match((await get('/portal/icons/anything.png', GATE)).body, /BEHIND-THE-GATE late portal shell/, 'with the password: the portal page, which is why the name is not open');
  } finally { await h.app.close(); h.db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

/* ---------- ways in ---------- */

test('ways in: the phone app\'s header, Authorization: Basic, and the cookie; each needs the right user name and the right password', async () => {
  const config = (headers: Record<string, string>) => inject('GET', '/api/public/config', headers, { from: '198.51.100.10' });
  for (const [name, headers] of [
    ['X-Bioptime-Gate', { 'x-bioptime-gate': basic(USER, PASSWORD) }], ['Authorization: Basic', { authorization: basic(USER, PASSWORD) }], ['basic in lower case', { authorization: basic(USER, PASSWORD).replace('Basic', 'basic') }],
    ['spaces a person typed around the password', { 'x-bioptime-gate': basic(` ${USER} `, `  ${PASSWORD} `) }], ['the gate header beside a session token', { ...GATE, authorization: 'Bearer not-a-session-token' }],
    ['the gate header wins over a wrong Authorization: Basic', { ...GATE, authorization: basic(USER, 'not the password') }],
  ] as Array<[string, Record<string, string>]>) {
    const r = await config(headers);
    assert.deepEqual([r.statusCode, r.json().mode], [200, 'demo'], name);
  }
  for (const [name, headers, code] of [
    ['a wrong password', { 'x-bioptime-gate': basic(USER, 'not the password') }, 'GATE_CREDENTIALS'], ['the right password with a wrong user name', { 'x-bioptime-gate': basic('someone', PASSWORD) }, 'GATE_CREDENTIALS'],
    ['user name and password swapped', { authorization: basic(PASSWORD, USER) }, 'GATE_CREDENTIALS'], ['the password alone, no user name', { authorization: `Basic ${Buffer.from(PASSWORD).toString('base64')}` }, 'GATE_CREDENTIALS'],
    ['the password in another letter case', { authorization: basic(USER, PASSWORD.toUpperCase()) }, 'GATE_CREDENTIALS'], ['a password that only starts right', { authorization: basic(USER, PASSWORD.slice(0, -1)) }, 'GATE_CREDENTIALS'],
    ['the right password with more after it', { authorization: basic(USER, `${PASSWORD}x`) }, 'GATE_CREDENTIALS'], ['an empty password', { authorization: basic(USER, '') }, 'GATE_CREDENTIALS'],
    ['a session token is not a gate password', { authorization: 'Bearer anything' }, 'GATE_EXPIRED'], ['the password as a bearer token', { authorization: `Bearer ${PASSWORD}` }, 'GATE_EXPIRED'],
    ['a wrong gate header beside the right Authorization: Basic', { 'x-bioptime-gate': basic(USER, 'no'), authorization: basic(USER, PASSWORD) }, 'GATE_CREDENTIALS'],
    ['the password as a query string', {}, 'GATE_EXPIRED'], ['an empty gate header', { 'x-bioptime-gate': '' }, 'GATE_EXPIRED'],
  ] as Array<[string, Record<string, string>, string]>) {
    const r = name === 'the password as a query string' ? await inject('GET', `/api/public/config?password=${encodeURIComponent(PASSWORD)}&x-bioptime-gate=${encodeURIComponent(basic(USER, PASSWORD))}`, {}, { from: '198.51.100.10' }) : await config(headers);
    assert.deepEqual([r.statusCode, r.json().error?.code], [401, code], name);
  }
});

test('ways in: the gate leaves sessions alone, on the phone (bearer token beside the gate header) and in a browser (two cookies)', async () => {
  // the phone app: its gate header on every request, its session token in Authorization
  const signIn = await inject('POST', '/api/auth/login', { ...PHONE_APP, ...GATE, 'content-type': 'application/json' }, { payload: JSON.stringify({ email: DEMO.member, password: DEMO_PASSWORDS.member, workspace: 'member' }) });
  assert.equal(signIn.statusCode, 200, signIn.body);
  const token = (signIn.json() as { session: { token: string } }).session.token;
  const me = await inject('GET', '/api/auth/me', { ...PHONE_APP, ...GATE, authorization: `Bearer ${token}` });
  assert.deepEqual([me.statusCode, (me.json() as { user: { email: string } }).user.email], [200, DEMO.member]);
  const noGate = await inject('GET', '/api/auth/me', { ...PHONE_APP, authorization: `Bearer ${token}` });
  assert.deepEqual([noGate.statusCode, phoneAppReads(noGate)], [401, 'enter the preview password'], 'the session token alone does not pass, and the app keeps its session');
  // a browser: the gate cookie from the form, then the session cookie beside it; Authorization: Basic does not disturb the session either
  const entered = await inject('POST', GATE_PATH, FORM, { payload: form({ password: PASSWORD }) });
  const gate = gateCookie(entered).split(';')[0]!;
  const web = await inject('POST', '/api/auth/login', { cookie: gate, 'content-type': 'application/json', 'x-bioptime-client': 'web' }, { payload: JSON.stringify({ email: DEMO.member, password: DEMO_PASSWORDS.member, workspace: 'member' }) });
  assert.equal(web.statusCode, 200, web.body);
  const session = ([] as string[]).concat(web.headers['set-cookie'] ?? []).find((c) => c.startsWith('bp_session='))!.split(';')[0]!;
  for (const cookie of [`${gate}; ${session}`, `${session}; other=1; ${gate}`]) {
    const r = await inject('GET', '/api/auth/me', { cookie, ...PAGE_ASKING });
    assert.deepEqual([r.statusCode, (r.json() as { user: { email: string } }).user.email], [200, DEMO.member], cookie.replace(/=[^;]+/g, '=…'));
  }
  const viaBasic = await inject('GET', '/api/auth/me', { cookie: session, authorization: basic(USER, PASSWORD) });
  assert.deepEqual([viaBasic.statusCode, (viaBasic.json() as { user: { email: string } }).user.email], [200, DEMO.member]);
  const sessionOnly = await inject('GET', '/api/auth/me', { cookie: session, ...PAGE_ASKING });
  assert.deepEqual([sessionOnly.statusCode, sessionOnly.json().error?.code], [401, 'GATE_EXPIRED'], 'a session without the gate cookie is asked for the preview password, not signed out');
  // a refused request reached nothing: the right account password behind a missing gate password signs nobody in
  const refused = await inject('POST', '/api/auth/login', { 'content-type': 'application/json', 'x-bioptime-client': 'web' }, { payload: JSON.stringify({ email: DEMO.member, password: DEMO_PASSWORDS.member, workspace: 'member' }) });
  assert.deepEqual([refused.statusCode, refused.headers['set-cookie'], refused.headers['x-ratelimit-limit']], [401, undefined, undefined]);
});

/* ---------- the documents the phone app opens in its browser ---------- */

test('a document the phone app opens in its browser opens on its link alone, with GET or HEAD; nothing else passes on a link', async () => {
  // the phone app, signed in through the gate, asks for each kind of link as its screens do (apps/mobile: a report,
  // a billing document, a file on a message; the data export and private files are links of the same kind)
  const signIn = await inject('POST', '/api/auth/login', { ...PHONE_APP, ...GATE, 'content-type': 'application/json' }, { payload: JSON.stringify({ email: DEMO.member, password: DEMO_PASSWORDS.member, workspace: 'member' }) });
  const session = { ...PHONE_APP, ...GATE, authorization: `Bearer ${(signIn.json() as { session: { token: string } }).session.token}` };
  const asTheApp = async (method: 'GET' | 'POST', url: string, body?: unknown) => {
    const r = await inject(method, url, { ...session, 'content-type': 'application/json' }, { payload: JSON.stringify(body ?? {}) });
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body}`);
    return r.json() as Record<string, unknown>;
  };
  const report = ((await asTheApp('GET', '/api/me/reports')).items as Array<{ id: string }>)[0]!;
  const doc = ((await asTheApp('GET', '/api/me/billing')).documents as Array<{ id: string }>)[0]!;
  const conversation = ((await asTheApp('GET', '/api/conversations')).items as Array<{ id: string }>)[0]!;
  const attachment = await asTheApp('POST', `/api/conversations/${conversation.id}/attachments`, { dataBase64: PNG_1x1.toString('base64'), filename: 'scan.png' });
  const links: Array<[string, string, RegExp]> = [
    ['report', `/api/reports/file?token=${encodeURIComponent((await asTheApp('POST', `/api/reports/${report.id}/file-token`)).token as string)}`, /^text\/html/],
    ['billing document', `/api/billing/documents/file?token=${encodeURIComponent((await asTheApp('POST', `/api/me/billing/documents/${doc.id}/file-token`)).token as string)}`, /^text\/html/],
    ['file', (await asTheApp('POST', `/api/attachments/${attachment.id as string}/file-token`)).url as string, /^image\/png/],
  ];
  // as the phone's browser opens them: a page, with neither the gate header nor the gate cookie, and no session
  for (const [kind, link, type] of links) {
    const opened = await ask(gatedPort, 'GET', link, OPENING_A_PAGE);
    assert.equal(opened.status, 200, `${kind}: ${opened.status} ${opened.body.slice(0, 200)}`);
    assert.match(String(opened.headers['content-type']), type, kind);
    assert.match(String(opened.headers['cache-control']), /no-store/, `${kind}: kept by no cache`);
    const head = await ask(gatedPort, 'HEAD', link, OPENING_A_PAGE);
    assert.deepEqual([head.status, head.body], [200, ''], `${kind}: HEAD`);
  }

  // nothing else passes on a link
  const tokenOf = (link: string) => new URL(link, 'http://x').searchParams.get('token')!;
  const reportToken = tokenOf(links[0]![1]);
  const fileToken = tokenOf(links[2]![1]);
  const payloadOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString('utf8')) as { u: string; f?: string };
  const user = payloadOf(reportToken).u;
  const secret = gated.config.TOKEN_SECRET;
  const signedFile = (key: string, payload: object) => { const body = Buffer.from(JSON.stringify(payload)).toString('base64url'); return `${body}.${createHmac('sha256', key).update(`file:${body}`).digest('base64url')}`; };
  const q = encodeURIComponent;
  const refused: Array<[string, string, string]> = [
    // the right link with another method
    ['POST', links[0]![1], 'POST'], ['DELETE', links[2]![1], 'DELETE'], ['PUT', links[1]![1], 'PUT'], ['OPTIONS', links[0]![1], 'OPTIONS'],
    // the address spelt in another way the router would also take
    ['GET', `/api/reports/file/?token=${q(reportToken)}`, 'a slash at the end'], ['GET', `/api//reports/file?token=${q(reportToken)}`, 'two slashes'], ['GET', `/API/reports/file?token=${q(reportToken)}`, 'capitals'],
    ['GET', `/api/reports/%66ile?token=${q(reportToken)}`, 'a percent sign'], ['GET', `/api/x/../reports/file?token=${q(reportToken)}`, 'dots'], ['GET', `/api/files/download;x?token=${q(fileToken)}`, 'a semicolon'],
    // a link of one kind at the address of another
    ['GET', `/api/files/download?token=${q(reportToken)}`, 'a report link at the file address'], ['GET', `/api/billing/documents/file?token=${q(reportToken)}`, 'a report link at the billing address'],
    ['GET', `/api/reports/file?token=${q(fileToken)}`, 'a file link at the report address'], ['GET', `/api/billing/documents/file?token=${q(fileToken)}`, 'a file link at the billing address'],
    // a link that counts, at any other address
    ['GET', `/api/me?token=${q(reportToken)}`, 'another API address'], ['GET', `/api/reports/${report.id}?token=${q(reportToken)}`, 'the report itself'], ['GET', `/client?token=${q(reportToken)}`, 'a page'],
    ['GET', `/api/auth/me?token=${q(fileToken)}`, 'another API address, a file link'],
    // no link, an empty one, two of them, one in the wrong parameter
    ['GET', '/api/reports/file', 'no link'], ['GET', '/api/reports/file?token=', 'an empty link'], ['GET', `/api/reports/file?token=${q(reportToken)}&token=${q(reportToken)}`, 'two links'],
    ['GET', `/api/reports/file?tokens=${q(reportToken)}`, 'another parameter'],
    // a link that no longer counts, or that this server never signed
    ['GET', `/api/reports/file?token=${q(signToken(secret, { r: report.id, u: user }, -60))}`, 'an expired report link'],
    ['GET', `/api/billing/documents/file?token=${q(signToken(secret, { k: 'billing', d: doc.id, u: user }, -60))}`, 'an expired billing link'],
    ['GET', `/api/files/download?token=${q(signedFile(secret, { k: 'file', f: payloadOf(fileToken).f, u: user, exp: Math.floor(Date.now() / 1000) - 60 }))}`, 'an expired file link'],
    ['GET', `/api/reports/file?token=${q(signToken('a key this server does not have', { r: report.id, u: user }, 300))}`, 'a report link signed with another key'],
    ['GET', `/api/billing/documents/file?token=${q(signToken('a key this server does not have', { k: 'billing', d: doc.id, u: user }, 300))}`, 'a billing link signed with another key'],
    ['GET', `/api/files/download?token=${q(signedFile('a key this server does not have', { k: 'file', f: payloadOf(fileToken).f, u: user, exp: Math.floor(Date.now() / 1000) + 300 }))}`, 'a file link signed with another key'],
    ['GET', `/api/reports/file?token=${q(`${reportToken.split('.')[0]}.${'A'.repeat(43)}`)}`, 'a report link with another signature'],
  ];
  for (const [method, target, label] of refused) {
    const r = await ask(gatedPort, method, target, method === 'GET' ? OPENING_A_PAGE : { 'x-bioptime-client': 'web' }, method === 'GET' ? undefined : '');
    assert.equal(r.status, 401, `${label}: ${r.status}`);
    assert.doesNotMatch(r.body, /BEHIND-THE-GATE|bioptime-report|Report reference|PNG|IHDR/i, label);
    if (target.startsWith('/api/')) assert.equal(errorCode(r), 'GATE_EXPIRED', label);
  }
});

test('with the gate on, the server does not start while a document link it lets through names no route', async () => {
  await assert.rejects(makeApp({ seed: false, env: { PREVIEW_GATE_PASSWORD: PASSWORD }, modules: MODULES.filter((m) => m.key !== 'billing') }), /preview gate: the document links it lets through name routes that do not exist \(\/api\/billing\/documents\/file\); update api\/http\/signedLinks\.ts/);
  // the same server without the gate starts: the list matters only to the gate
  const off = await makeApp({ seed: false, modules: MODULES.filter((m) => m.key !== 'billing') });
  await off.app.close(); off.db.close();
});

/* ---------- the shapes of a refusal ---------- */

test('refusals: a browser opening a page gets the password page with its own policy; everything else gets JSON', async () => {
  const page = await inject('GET', '/client/home?tab=plan&x=%22%3E', OPENING_A_PAGE);
  assert.equal(page.statusCode, 401);
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(page.headers['content-security-policy'], gatePagePolicy(), 'its own policy, not the site\'s');
  assert.deepEqual([page.headers['cache-control'], page.headers['x-frame-options'], page.headers['x-content-type-options'], page.headers['referrer-policy'], page.headers['x-robots-tag']], ['no-store', 'DENY', 'nosniff', 'no-referrer', 'noindex, nofollow']);
  assert.deepEqual([page.headers['www-authenticate'], page.headers['set-cookie'], page.headers.location], [undefined, undefined, undefined]);
  assert.match(page.body, /<input type="hidden" name="next" value="\/client\/home\?tab=plan&#38;x=%22%3E">/, 'the form returns the visitor to the page they asked for');
  assert.match(page.body, /<p class="name">Bioptime<\/p>/);
  // the same for a browser too old to say where a request comes from, and for a program that asks for a page: never the challenge with a page
  for (const headers of [{ accept: 'text/html' }, { accept: 'TEXT/HTML;q=0.9' }, { accept: 'application/xml, text/html' }]) {
    const r = await inject('GET', '/', headers);
    assert.deepEqual([r.statusCode, r.headers['content-type'], r.headers['www-authenticate']], [401, 'text/html; charset=utf-8', undefined], JSON.stringify(headers));
  }
  // JSON: anything that is not a GET for a page
  for (const [method, url, headers] of [['GET', '/', { accept: 'application/json' }], ['GET', '/', {}], ['GET', '/assets/site.css', { accept: 'text/css,*/*;q=0.1', 'sec-fetch-dest': 'style', 'sec-fetch-site': 'same-origin' }],
    ['POST', '/', { accept: 'text/html' }], ['DELETE', '/', { accept: 'text/html' }], ['HEAD', '/', { accept: 'text/html' }]] as Array<['GET' | 'POST' | 'DELETE' | 'HEAD', string, Record<string, string>]>) {
    const r = await inject(method, url, headers);
    assert.deepEqual([r.statusCode, r.headers['content-type']], [401, 'application/json; charset=utf-8'], `${method} ${url} ${JSON.stringify(headers)}`);
    assert.equal(r.body.includes('<form'), false);
  }
  // never a page under /api/, whatever is asked for and however the address is spelt
  for (const url of ['/api/public/config', '/api', '/api/', '/api/nothing', '/api/reports/file?token=abc', '/API/public/config', '/Api/x', '/%61pi/public/config', '/api%2Fpublic%2Fconfig', '//api/public/config', '/api//x', '/api\\x', '/api#x']) {
    const r = await ask(gatedPort, 'GET', url, OPENING_A_PAGE);
    assert.deepEqual([r.status, isJson(r), errorCode(r)], [401, true, 'GATE_EXPIRED'], url);
  }
  // a gate answer of any shape carries the gate's headers and nothing of a session
  const json = await inject('GET', '/api/auth/me', PAGE_ASKING);
  assert.deepEqual([json.headers['cache-control'], json.headers['x-content-type-options'], json.headers['x-frame-options'], json.headers['set-cookie']], ['no-store', 'nosniff', 'DENY', undefined]);
  assert.deepEqual(Object.keys(json.json()), ['error']);
  assert.deepEqual(Object.keys(json.json().error).sort(), ['code', 'message'], 'the API\'s error shape');
});

test('refusals as the clients read them: the phone app sees a gate, never a dead session or "Service not reached"; a browser never gets the Basic challenge', async () => {
  const from = { from: '198.51.100.20' };
  // the app's first question to a server (lib/config.ts answers): no password yet
  const probe = await inject('GET', '/api/public/config', PHONE_APP, from);
  assert.deepEqual([probe.statusCode, probe.headers['www-authenticate'], probe.json().error?.code, phoneAppReads(probe)], [401, GATE_CHALLENGE, 'GATE_EXPIRED', 'enter the preview password']);
  // a wrong password saved in the app
  const wrong = await inject('GET', '/api/me', { ...PHONE_APP, 'x-bioptime-gate': basic(USER, 'a mistyped password'), authorization: 'Bearer a-session-token' }, from);
  assert.deepEqual([wrong.statusCode, wrong.json().error?.code, phoneAppReads(wrong)], [401, 'GATE_CREDENTIALS', 'the preview password is wrong']);
  // every kind of request the app makes, without and with a wrong password: always JSON, always read as the gate
  for (const [method, url] of [['GET', '/api/public/config'], ['POST', '/api/auth/login'], ['POST', '/api/auth/open-preview'], ['GET', '/api/me'], ['GET', '/api/public/media/exercises/clip.mp4'], ['GET', '/api/nothing'], ['DELETE', '/api/auth/sessions/x']] as Array<['GET' | 'POST' | 'DELETE', string]>) {
    for (const headers of [PHONE_APP, { ...PHONE_APP, accept: '*/*' }, { ...PHONE_APP, 'x-bioptime-gate': basic(USER, 'a mistyped password') }]) {
      const r = await inject(method, url, { ...headers, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) }, { ...from, ...(method === 'POST' ? { payload: '{}' } : {}) });
      assert.equal(r.statusCode, 401, `${method} ${url}`);
      assert.equal(r.headers['content-type'], 'application/json; charset=utf-8', `${method} ${url}`);
      assert.match(phoneAppReads(r), /^(enter the preview password|the preview password is wrong)$/, `${method} ${url}`);
    }
  }
  // a page of the portal or the site asking the API after the gate cookie has gone: GATE_EXPIRED (both reload on it), and no challenge
  for (const headers of [PAGE_ASKING, { ...PAGE_ASKING, 'sec-fetch-site': 'same-site' }, { ...PAGE_ASKING, 'sec-fetch-site': 'cross-site' }, { ...PAGE_ASKING, cookie: `${GATE_COOKIE}=expired-or-forged` }]) {
    const r = await inject('GET', '/api/auth/me', headers, from);
    assert.deepEqual([r.statusCode, r.json().error?.code, r.headers['www-authenticate']], [401, 'GATE_EXPIRED', undefined], JSON.stringify(headers));
  }
  const wrongInBrowser = await inject('GET', '/api/auth/me', { ...PAGE_ASKING, authorization: basic(USER, 'typed into a browser box') }, from);
  assert.deepEqual([wrongInBrowser.statusCode, wrongInBrowser.json().error?.code, wrongInBrowser.headers['www-authenticate']], [401, 'GATE_CREDENTIALS', undefined]);
  // a program gets the challenge with a wrong password too, as a 401 should carry one
  const script = await inject('GET', '/api/auth/me', { authorization: basic(USER, 'typed into a script') }, from);
  assert.deepEqual([script.statusCode, script.json().error?.code, script.headers['www-authenticate']], [401, 'GATE_CREDENTIALS', GATE_CHALLENGE]);
});

/* ---------- the password page's form ---------- */

test('the form: the right password sets the cookie and leads to next when next is a path on this server, else to the front page', async () => {
  const entered = await inject('POST', GATE_PATH, FORM, { payload: form({ password: PASSWORD, next: '/client/home?tab=plan&x=1' }) });
  assert.deepEqual([entered.statusCode, entered.headers.location, entered.body], [303, '/client/home?tab=plan&x=1', '']);
  const cookie = gateCookie(entered);
  assert.match(cookie, /^bp_gate=\d{10}\.[A-Za-z0-9_-]{43}; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax$/, 'thirty days, not readable by script, sent on a link from elsewhere, no Secure on a plain http origin');
  assert.equal(entered.headers['cache-control'], 'no-store');
  // the cookie passes everything from then on
  const jar = cookie.split(';')[0]!;
  for (const [url, expected] of [['/', /BEHIND-THE-GATE site home/], ['/login/coach', /BEHIND-THE-GATE portal shell/], ['/api/public/config', /"mode":"demo"/], ['/nothing', /BEHIND-THE-GATE site not found/]] as Array<[string, RegExp]>) assert.match((await inject('GET', url, { cookie: jar })).body, expected, url);
  // where it leads: only ever a path here
  for (const [next, to] of [['/', '/'], ['/login/coach', '/login/coach'], ['/a%20b?c=d', '/a%20b?c=d'], ['/api/reports/file?token=abc', '/api/reports/file?token=abc'],
    ['//evil.example', '/'], ['https://evil.example/', '/'], ['/\\evil.example', '/'], ['\\\\evil.example', '/'], ['evil.example', '/'], ['javascript:alert(1)', '/'], ['/x\r\nSet-Cookie: bp_session=stolen', '/'], ['/\t/evil.example', '/'], ['/caf\u00e9', '/'],
    [GATE_PATH, '/'], [`${GATE_PATH}?next=//evil.example`, '/'], ['', '/']] as Array<[string, string]>) {
    const r = await inject('POST', GATE_PATH, FORM, { payload: form({ password: PASSWORD, next }) });
    assert.deepEqual([r.statusCode, r.headers.location], [303, to], JSON.stringify(next));
    assert.equal(([] as string[]).concat(r.headers['set-cookie'] ?? []).length, 1, 'one cookie, whatever next carried');
    assert.equal(new URL(String(r.headers.location), 'https://gate.example').origin, 'https://gate.example');
  }
  const noNext = await inject('POST', GATE_PATH, FORM, { payload: form({ password: PASSWORD }) });
  assert.deepEqual([noNext.statusCode, noNext.headers.location], [303, '/']);
  // the user name is optional on the form; given, it must be the right one. Spaces around a pasted password do not matter
  assert.equal((await inject('POST', GATE_PATH, FORM, { payload: form({ password: `  ${PASSWORD} `, user: USER }) })).statusCode, 303);
  const wrongUser = await inject('POST', GATE_PATH, FORM, { from: '198.51.100.30', payload: form({ password: PASSWORD, user: 'someone' }) });
  assert.deepEqual([wrongUser.statusCode, gateCookie(wrongUser)], [401, '']);
  // a program may post JSON and reads JSON back
  const json = await inject('POST', GATE_PATH, { 'content-type': 'application/json', accept: 'application/json' }, { payload: JSON.stringify({ password: PASSWORD, next: '/client' }) });
  assert.deepEqual([json.statusCode, json.json(), gateCookie(json) !== ''], [200, { ok: true, next: '/client' }, true]);
  // the form's own address has nothing to show: past the gate it leads to the front page, before it to the password page
  const own = await inject('GET', GATE_PATH, { cookie: jar, ...OPENING_A_PAGE });
  assert.deepEqual([own.statusCode, own.headers.location], [303, '/']);
  const ownClosed = await inject('GET', `${GATE_PATH}?next=/x`, OPENING_A_PAGE);
  assert.equal(ownClosed.statusCode, 401);
  assert.match(ownClosed.body, /name="next" value="\/">/);
});

test('the form: a wrong password shows the page again with one line about it, keeps next, sets nothing; odd bodies sign nobody in', async () => {
  const from = { from: '198.51.100.40' };
  const wrong = await inject('POST', GATE_PATH, FORM, { ...from, payload: form({ password: 'not the password', next: '/client/home' }) });
  assert.deepEqual([wrong.statusCode, wrong.headers['content-type'], wrong.headers['set-cookie'], wrong.headers.location, wrong.headers['www-authenticate']], [401, 'text/html; charset=utf-8', undefined, undefined, undefined]);
  assert.match(wrong.body, /<p class="problem" role="alert">That password is not right\. Check it and try again\.<\/p>/);
  assert.match(wrong.body, /name="next" value="\/client\/home">/);
  assert.equal(wrong.headers['content-security-policy'], gatePagePolicy());
  assert.equal(wrong.body.includes('not the password'), false, 'what was typed is not written back');
  const wrongJson = await inject('POST', GATE_PATH, { 'content-type': 'application/json' }, { ...from, payload: JSON.stringify({ password: 'not the password' }) });
  assert.deepEqual([wrongJson.statusCode, wrongJson.json().error?.code, wrongJson.headers['set-cookie']], [401, 'GATE_CREDENTIALS', undefined]);
  // no password at all is not an attempt: the page again (or the JSON refusal), without a problem line
  for (const payload of [form({}), form({ password: '' }), form({ password: '   ' }), form({ next: '/x' }), form({ user: USER })]) {
    const r = await inject('POST', GATE_PATH, FORM, { ...from, payload });
    assert.deepEqual([r.statusCode, gateCookie(r), r.body.includes('role="alert"')], [401, '', false], payload);
  }
  // bodies that are not the form: no sign-in, no error page of the server's inside
  for (const [type, payload] of [['application/json', '[]'], ['application/json', 'null'], ['application/json', '"x"'], ['application/json', JSON.stringify({ password: { $ne: '' } })], ['application/json', JSON.stringify({ password: [PASSWORD] })],
    ['application/json', JSON.stringify({ password: true, next: 5 })], ['application/x-www-form-urlencoded', 'password[]=x&password[$ne]='], ['text/plain', `password=${PASSWORD}`], ['multipart/form-data; boundary=x', `--x\r\ncontent-disposition: form-data; name="password"\r\n\r\n${PASSWORD}\r\n--x--\r\n`],
    ['application/json', '{"password":'], ['application/x-www-form-urlencoded', `password=${'x'.repeat(70_000)}`]] as Array<[string, string]>) {
    const r = await inject('POST', GATE_PATH, { 'content-type': type }, { ...from, payload });
    assert.ok([400, 401, 413, 415].includes(r.statusCode), `${type} ${payload.slice(0, 40)}: ${r.statusCode}`);
    assert.deepEqual([gateCookie(r), /BEHIND-THE-GATE/.test(r.body)], ['', false], `${type} ${payload.slice(0, 40)}`);
  }
  // the same field twice: the app's form parser keeps the last value, and that one value is compared as a whole
  const twice = await inject('POST', GATE_PATH, FORM, { ...from, payload: `password=${encodeURIComponent(PASSWORD)}&password=wrong+last` });
  assert.deepEqual([twice.statusCode, gateCookie(twice)], [401, '']);
  // a form sent from another site is refused unread, right password or not
  for (const site of ['cross-site', 'same-site']) {
    const r = await inject('POST', GATE_PATH, { ...FORM, 'sec-fetch-site': site }, { ...from, payload: form({ password: PASSWORD, next: '/client' }) });
    assert.deepEqual([r.statusCode, gateCookie(r), r.headers.location], [403, '', undefined], site);
    assert.match(r.body, /Enter the password on this page\./);
  }
  const elsewhereJson = await inject('POST', GATE_PATH, { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }, { ...from, payload: JSON.stringify({ password: PASSWORD }) });
  assert.deepEqual([elsewhereJson.statusCode, elsewhereJson.json().error?.code, gateCookie(elsewhereJson)], [403, 'GATE_CROSS_SITE', '']);
});

test('on an https origin the gate cookie is Secure and gate answers ask for https from then on', async () => {
  const h = await makeApp({ seed: false, env: { PUBLIC_ORIGIN: 'https://demo.example.org', PREVIEW_GATE_PASSWORD: PASSWORD } });
  try {
    const entered = await h.app.inject({ method: 'POST', url: GATE_PATH, headers: FORM, payload: form({ password: PASSWORD }) });
    assert.match(gateCookie(entered), /^bp_gate=\d{10}\.[A-Za-z0-9_-]{43}; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
    const page = await h.app.inject({ method: 'GET', url: '/', headers: OPENING_A_PAGE });
    assert.deepEqual([page.statusCode, page.headers['strict-transport-security']], [401, 'max-age=31536000; includeSubDomains']);
  } finally { await h.app.close(); h.db.close(); }
});

/* ---------- the cookie ---------- */

test('the cookie: forged, expired, signed for another password or another secret, or mangled, it opens nothing', async () => {
  const key = gateCookieKey(gated.config.SESSION_SECRET, USER, PASSWORD);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const good = signGateCookie(key, nowSeconds + 3600);
  const withCookie = (cookie: string) => inject('GET', '/api/public/config', { cookie, ...PAGE_ASKING });
  assert.equal((await withCookie(`${GATE_COOKIE}=${good}`)).statusCode, 200, 'the control: a value signed as the server signs it passes');
  const mac = good.split('.')[1]!;
  const refused: Array<[string, string]> = [
    ['its end has passed', signGateCookie(key, nowSeconds - 1)], ['its end passed long ago', signGateCookie(key, nowSeconds - 40 * 24 * 3600)], ['a later end under the old signature', `${nowSeconds + 999_999}.${mac}`],
    ['signed for another password', signGateCookie(gateCookieKey(gated.config.SESSION_SECRET, USER, 'another password'), nowSeconds + 3600)],
    ['signed with another session secret', signGateCookie(gateCookieKey('another-session-secret', USER, PASSWORD), nowSeconds + 3600)],
    ['signed with the published demo secret alone', signGateCookie(Buffer.from('demo-session-secret-not-for-production'), nowSeconds + 3600)],
    ['signed for another user name', signGateCookie(gateCookieKey(gated.config.SESSION_SECRET, 'someone', PASSWORD), nowSeconds + 3600)],
    ['one character of the signature changed', `${good.slice(0, -1)}${good.endsWith('A') ? 'B' : 'A'}`], ['the signature cut short', good.slice(0, -2)], ['no signature', `${nowSeconds + 3600}.`], ['no end', `.${mac}`],
    ['the password itself', PASSWORD], ['the password, encoded', encodeURIComponent(PASSWORD)], ['the Basic value', basic(USER, PASSWORD)], ['true', 'true'], ['1', '1'], ['empty', ''], ['in quotes', `"${good}"`], ['encoded', encodeURIComponent(good).replace('.', '%2E')],
  ];
  for (const [name, value] of refused) {
    const r = await withCookie(`${GATE_COOKIE}=${value}`);
    assert.deepEqual([r.statusCode, r.json().error?.code], [401, 'GATE_EXPIRED'], name);
  }
  // under another name, or as a prefix of another name, a good value opens nothing
  for (const cookie of [`x${GATE_COOKIE}=${good}`, `${GATE_COOKIE}x=${good}`, `${GATE_COOKIE.toUpperCase()}=${good}`, `bp_session=${good}`, `other=${GATE_COOKIE}=${good}`]) assert.equal((await withCookie(cookie)).statusCode, 401, cookie.replace(good, '<good>'));
  // among other cookies, and behind a forged one of the same name, a good value still counts
  for (const cookie of [`a=1; ${GATE_COOKIE}=${good}; b=2`, `${GATE_COOKIE}=forged; ${GATE_COOKIE}=${good}`, `bp_session=x;${GATE_COOKIE}=${good}`]) assert.equal((await withCookie(cookie)).statusCode, 200, cookie.replace(good, '<good>'));
  // a cookie never counts as an attempt: a hundred forged ones lock nobody
  for (let i = 0; i < 100; i++) await inject('GET', '/api/public/config', { cookie: `${GATE_COOKIE}=${nowSeconds + i}.${mac}` }, { from: '198.51.100.50' });
  assert.equal((await inject('GET', '/api/public/config', GATE, { from: '198.51.100.50' })).statusCode, 200);
});

test('the cookie ends with the password: a server started with another password, or another session secret, refuses it', async () => {
  const entered = await inject('POST', GATE_PATH, FORM, { payload: form({ password: PASSWORD }) });
  const jar = gateCookie(entered).split(';')[0]!;
  assert.equal((await inject('GET', '/api/public/config', { cookie: jar })).statusCode, 200);
  const others: Array<Record<string, string>> = [{ PREVIEW_GATE_PASSWORD: 'another password!' }, { PREVIEW_GATE_PASSWORD: PASSWORD, SESSION_SECRET: 'another-session-secret' }, { PREVIEW_GATE_PASSWORD: PASSWORD, PREVIEW_GATE_USER: 'someone' }];
  for (const env of others) {
    const other = await makeApp({ seed: false, env });
    try { assert.equal((await other.app.inject({ method: 'GET', url: '/api/public/config', headers: { cookie: jar } })).statusCode, 401, JSON.stringify(Object.keys(env))); } finally { await other.app.close(); other.db.close(); }
  }
  const same = await makeApp({ seed: false, env: { PREVIEW_GATE_PASSWORD: PASSWORD } });
  try { assert.equal((await same.app.inject({ method: 'GET', url: '/api/public/config', headers: { cookie: jar } })).statusCode, 200, 'the same password and secret: a restart keeps everyone in'); } finally { await same.app.close(); same.db.close(); }
});

/* ---------- wrong attempts ---------- */

test('wrong attempts: ten different wrong passwords from one address lock it, the right one included; cookies and other addresses go on', async () => {
  const attacker = { from: '203.0.113.66' };
  const entered = await inject('POST', GATE_PATH, FORM, { ...attacker, payload: form({ password: PASSWORD }) });
  const jar = gateCookie(entered).split(';')[0]!;
  // by header, by Authorization and by the form: one count
  for (let i = 0; i < 10; i++) {
    const r = i % 3 === 0 ? await inject('GET', '/api/public/config', { 'x-bioptime-gate': basic(USER, `guess number ${i}`) }, attacker)
      : i % 3 === 1 ? await inject('GET', '/', { authorization: basic(USER, `guess number ${i}`) }, attacker)
        : await inject('POST', GATE_PATH, FORM, { ...attacker, payload: form({ password: `guess number ${i}` }) });
    assert.equal(r.statusCode, 401, `wrong password ${i + 1} is answered as wrong`);
  }
  const locked = await inject('GET', '/api/public/config', GATE, attacker);
  assert.deepEqual([locked.statusCode, locked.json().error?.code, locked.headers['content-type'], locked.headers['www-authenticate']], [429, 'GATE_LOCKED', 'application/json; charset=utf-8', undefined], 'the right password is not looked at any more');
  const wait = Number(locked.headers['retry-after']);
  assert.ok(wait > 590 && wait <= 600, `Retry-After says when: ${locked.headers['retry-after']}`);
  assert.match(locked.json().error.message, /^Too many wrong preview passwords\. Try again in 10 minutes\.$/);
  assert.equal(phoneAppReads(locked), 'an answer of the server', 'not a dead session, and not a gateway\'s page');
  for (const r of [await inject('GET', '/api/public/config', { authorization: basic(USER, PASSWORD) }, attacker), await inject('GET', '/api/public/config', { 'x-bioptime-gate': basic(USER, 'guess number 11') }, attacker)]) assert.equal(r.statusCode, 429);
  // the form, locked: the page says so, in place of looking at the password
  const lockedForm = await inject('POST', GATE_PATH, FORM, { ...attacker, payload: form({ password: PASSWORD, next: '/client' }) });
  assert.deepEqual([lockedForm.statusCode, lockedForm.headers['content-type'], gateCookie(lockedForm), lockedForm.headers.location], [429, 'text/html; charset=utf-8', '', undefined]);
  assert.match(lockedForm.body, /<p class="problem" role="alert">Too many wrong passwords\. Try again in 10 minutes\.<\/p>/);
  const lockedJsonForm = await inject('POST', GATE_PATH, { 'content-type': 'application/json' }, { ...attacker, payload: JSON.stringify({ password: PASSWORD }) });
  assert.deepEqual([lockedJsonForm.statusCode, lockedJsonForm.json().error?.code, gateCookie(lockedJsonForm)], [429, 'GATE_LOCKED', '']);
  // a locked address without a password is asked for it as before; with a cookie it passes; the open list stays open
  assert.equal((await inject('GET', '/', OPENING_A_PAGE, attacker)).statusCode, 401);
  assert.equal((await inject('GET', '/api/public/config', {}, attacker)).statusCode, 401);
  assert.equal((await inject('GET', '/api/public/config', { cookie: jar }, attacker)).statusCode, 200, 'someone who was in already stays in');
  assert.equal((await inject('GET', '/api/health', {}, attacker)).statusCode, 200);
  // everyone else is untouched
  assert.equal((await inject('GET', '/api/public/config', GATE, { from: '203.0.113.67' })).statusCode, 200);
  assert.equal((await inject('POST', GATE_PATH, FORM, { from: '203.0.113.67', payload: form({ password: PASSWORD }) })).statusCode, 303);
});

test('wrong attempts: right ones never count, a repeated wrong one counts once, and an IPv6 network counts as one address', async () => {
  const office = { from: '203.0.113.80' };
  // a phone with a mistyped password saved sends it with every request; beside it, people who know the password
  for (let i = 0; i < 40; i++) {
    assert.equal((await inject('GET', '/api/public/config', { ...PHONE_APP, 'x-bioptime-gate': basic(USER, 'the mistyped one') }, office)).statusCode, 401);
    assert.equal((await inject('GET', '/api/public/config', GATE, office)).statusCode, 200, `right password, round ${i}`);
  }
  // eight more different wrong ones: nine in all, still open
  for (let i = 0; i < 8; i++) await inject('GET', '/api/public/config', { 'x-bioptime-gate': basic(USER, `another wrong one ${i}`) }, office);
  assert.equal((await inject('GET', '/api/public/config', GATE, office)).statusCode, 200, 'nine different wrong passwords do not lock');
  // the same wrong value through the form and with spaces around it is still the same attempt
  await inject('POST', GATE_PATH, FORM, { ...office, payload: form({ password: ' the mistyped one ' }) });
  assert.equal((await inject('GET', '/api/public/config', GATE, office)).statusCode, 200);
  // a header that is not a Basic credential at all is a wrong attempt like any other: the tenth
  const garbage = await inject('GET', '/api/public/config', { 'x-bioptime-gate': 'let me in' }, office);
  assert.deepEqual([garbage.statusCode, garbage.json().error?.code], [401, 'GATE_CREDENTIALS']);
  assert.equal((await inject('GET', '/api/public/config', GATE, office)).statusCode, 429, 'ten different wrong ones');
  // IPv6: changing the address inside one /64 does not buy new guesses; the next network is someone else
  for (let i = 0; i < 10; i++) await inject('GET', '/api/public/config', { 'x-bioptime-gate': basic(USER, `v6 guess ${i}`) }, { from: `2001:db8:77:1::${(i + 1).toString(16)}` });
  assert.equal((await inject('GET', '/api/public/config', GATE, { from: '2001:db8:77:1:ffff:ffff:ffff:ffff' })).statusCode, 429);
  assert.equal((await inject('GET', '/api/public/config', GATE, { from: '2001:db8:77:2::1' })).statusCode, 200);
});

test('wrong attempts: while 10,000 addresses are on the count, every other one is turned away a minute at a time, the right password included; a browser that passed and an address on the count go on (docs/HOSTING.md)', async () => {
  // a server of its own: the count of this file's gated server must stay as the other tests leave it
  const full = await makeApp({ seed: false, env: { PREVIEW_GATE_PASSWORD: PASSWORD } });
  try {
    const ask = (method: 'GET' | 'POST', url: string, headers: Record<string, string>, from: string, payload?: string) =>
      full.app.inject({ method, url, headers, remoteAddress: from, ...(payload !== undefined ? { payload } : {}) });
    const network = (i: number) => `2001:db8:${(i >> 16).toString(16)}:${(i & 0xffff).toString(16)}::1`;
    const phone = { ...PHONE_APP, ...GATE };
    // before: a phone and a browser get in, each from a network of its own
    assert.equal((await ask('GET', '/api/public/config', phone, '2001:db8:ffff:1::1')).statusCode, 200);
    const entered = await ask('POST', GATE_PATH, FORM, '2001:db8:ffff:2::1', form({ password: PASSWORD }));
    assert.equal(entered.statusCode, 303);
    const jar = gateCookie(entered).split(';')[0]!;
    // one wrong password from each of 10,000 networks: each is answered as wrong, and the count is then full
    for (let i = 0; i < 10_000; i++) {
      const r = await ask('GET', '/api/public/config', { ...PHONE_APP, 'x-bioptime-gate': basic(USER, `wrong number ${i}`) }, network(i));
      if (r.statusCode !== 401) assert.fail(`wrong password from network ${i + 1}: ${r.statusCode} ${r.body}`);
    }
    // the right password from any other address waits a minute: a new phone, the phone that got in before, IPv4
    for (const from of ['2001:db8:ffff:3::1', '2001:db8:ffff:1::1', '198.51.100.20']) {
      const r = await ask('GET', '/api/public/config', phone, from);
      assert.deepEqual([r.statusCode, r.json().error?.code, r.headers['retry-after'], r.json().error?.message], [429, 'GATE_LOCKED', '60', 'Too many wrong preview passwords. Try again in 1 minute.'], from);
    }
    // and so does a browser that has not passed the password page yet
    const formLocked = await ask('POST', GATE_PATH, FORM, '2001:db8:ffff:4::1', form({ password: PASSWORD }));
    assert.deepEqual([formLocked.statusCode, gateCookie(formLocked), formLocked.headers['retry-after']], [429, '', '60']);
    assert.match(formLocked.body, /<p class="problem" role="alert">Too many wrong passwords\. Try again in 1 minute\.<\/p>/);
    // a browser that passed before, an address on the count with tries left, and the health check go on
    assert.equal((await ask('GET', '/api/public/config', { ...PAGE_ASKING, cookie: jar }, '2001:db8:ffff:5::1')).statusCode, 200, 'a browser that passed keeps working');
    assert.equal((await ask('GET', '/api/public/config', phone, network(5))).statusCode, 200, 'an address on the count may still try');
    assert.equal((await ask('GET', '/api/health', {}, '2001:db8:ffff:6::1')).statusCode, 200);
  } finally {
    await full.app.close();
    full.db.close();
  }
});

/* ---------- what passes is private; what is off changes nothing ---------- */

test('what the gate lets through is marked private, so no cache between the server and a visitor hands it to someone else', async () => {
  for (const [url, gatedPolicy, openPolicy] of [
    ['/portal/assets/index-AbCd1234.js', 'private, max-age=31536000, immutable', 'public, max-age=31536000, immutable'], ['/assets/site.css', 'private, max-age=0', 'public, max-age=0'], ['/', 'private, max-age=0', 'public, max-age=0'],
    ['/login/coach', 'private, no-cache', 'no-cache'], ['/nothing-here', 'private', undefined], ['/about.html', 'private', undefined], ['/api/public/config', 'no-store', 'no-store'], ['/api/nothing', 'no-store', 'no-store'],
  ] as Array<[string, string, string | undefined]>) {
    assert.equal((await ask(gatedPort, 'GET', url, GATE)).headers['cache-control'], gatedPolicy, `${url} behind the gate`);
    assert.equal((await ask(openPort, 'GET', url)).headers['cache-control'], openPolicy, `${url} without a gate: as it always was`);
  }
  const revalidated = await ask(gatedPort, 'GET', '/assets/site.css', { ...GATE, 'if-none-match': String((await ask(gatedPort, 'GET', '/assets/site.css', GATE)).headers.etag) });
  assert.deepEqual([revalidated.status, revalidated.headers['cache-control']], [304, 'private, max-age=0']);
});

test('without PREVIEW_GATE_PASSWORD nothing changes: no refusal, no form, no cookie, no private marking', async () => {
  for (const [method, target, status] of [['GET', '/', 200], ['GET', '/api/public/config', 200], ['GET', '/login/coach', 200], ['GET', '/nothing-here', 404], ['POST', GATE_PATH, 404], ['GET', GATE_PATH, 404]] as Array<[string, string, number]>) {
    const r = await ask(openPort, method, target, method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}, method === 'POST' ? form({ password: PASSWORD }) : undefined);
    assert.equal(r.status, status, `${method} ${target}`);
    assert.deepEqual([r.headers['set-cookie'], r.headers['www-authenticate'], r.headers['x-robots-tag']], [undefined, undefined, undefined], `${method} ${target}`);
  }
  assert.equal(open.config.previewGate, null);
  // a gate cookie, a gate header or Basic credentials sent to a server without a gate are simply not read
  const c = client(open.app);
  assert.equal((await c.get('/api/public/config', { ...GATE, authorization: basic(USER, 'anything'), cookie: `${GATE_COOKIE}=forged` })).status, 200);
  // blank values are "unset": the app starts and serves, as a host dashboard's empty field must
  for (const blank of ['', '   ']) {
    const h = await makeApp({ seed: false, env: { PREVIEW_GATE_PASSWORD: blank } });
    try { assert.equal((await h.app.inject({ method: 'GET', url: '/api/public/config' })).statusCode, 200, JSON.stringify(blank)); } finally { await h.app.close(); h.db.close(); }
  }
  // and a password too short to be one refuses to start rather than starting without a gate
  await assert.rejects(makeApp({ seed: false, env: { PREVIEW_GATE_PASSWORD: 'short' } }), /PREVIEW_GATE_PASSWORD is shorter than 12 characters/);
});
