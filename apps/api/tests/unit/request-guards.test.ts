/* The pieces of the two request guards, one at a time and without a server: the host-name guard's comparison
   (api/http/hostGuard.ts), and of the preview gate (api/http/previewGate.ts) the always-open list with its near misses,
   the rule for where the password page may lead, the cookie's signature and its end, the count of wrong attempts and
   the password page itself. Then the three configuration keys (api/config.ts): what turns each guard on, and what
   refuses to start. The guards inside the running app are in tests/integration/preview-gate.test.ts and
   request-guards.test.ts; the bound on request bodies in flight (api/http/bodyBudget.ts) is at the end of this file and
   in tests/integration/request-bodies.test.ts. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from '../../src/config.js';
import { hostAllowed, registerHostGuard } from '../../src/http/hostGuard.js';
import { BodyBudget, announcedBodyBytes } from '../../src/http/bodyBudget.js';
import { GATE_PATH, ICON_NAME, WrongAttempts, addressKey, alwaysOpen, basicCredentials, gateCookieKey, gateCookieValid, gatePage, gatePagePolicy, registerPreviewGate, safeNext, signGateCookie, type OpenFiles } from '../../src/http/previewGate.js';

/** An app that only counts what is registered on it. */
function countingApp() {
  const seen = { hooks: [] as string[], routes: [] as string[] };
  const app = {
    addHook: (name: string) => { seen.hooks.push(name); return app; },
    post: (url: string) => { seen.routes.push(`POST ${url}`); return app; },
    get: (url: string) => { seen.routes.push(`GET ${url}`); return app; },
    hasRoute: () => false,
  };
  return { app: app as unknown as FastifyInstance, seen };
}

/* ---------- the host-name guard ---------- */

test('host guard: only a Host header that is on the list passes, compared whole and without regard to case', () => {
  const allowed = ['127.0.0.1:3817', 'localhost:3817'];
  for (const host of ['127.0.0.1:3817', 'localhost:3817', 'LOCALHOST:3817', 'LocalHost:3817', ' localhost:3817 ']) assert.equal(hostAllowed(host, allowed), true, host);
  for (const host of [undefined, '', 'localhost', 'localhost:3818', '127.0.0.1:3818', '127.0.0.1', 'evil.example', 'evil.example:3817', 'localhost:3817.evil.example', 'localhost.:3817', '[::1]:3817',
    'localhost:3817,evil.example', 'evil.example localhost:3817', 'localhost:03817', '127.0.0.1:3817:3817', 'xlocalhost:3817']) assert.equal(hostAllowed(host, allowed), false, String(host));
  assert.equal(hostAllowed('demo.example.org', ['demo.example.org']), true, 'an entry without a port is matched as it stands');
  assert.equal(hostAllowed('demo.example.org:443', ['demo.example.org']), false);
});

test('host guard: an empty list registers no hook; a list registers exactly one', () => {
  const off = countingApp();
  assert.equal(registerHostGuard(off.app, []), false);
  assert.deepEqual(off.seen.hooks, []);
  const on = countingApp();
  assert.equal(registerHostGuard(on.app, ['localhost:3817']), true);
  assert.deepEqual(on.seen.hooks, ['onRequest']);
});

/* ---------- the preview gate: the always-open list ---------- */

const EVERYTHING: OpenFiles = { favicon: () => true, manifest: () => true, icon: (name) => ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'].includes(name) };

test('gate: the always-open list is exactly the health check, the favicon, the manifest, the icon files and the form', () => {
  const open: Array<[string, string]> = [
    ['GET', '/api/health'], ['HEAD', '/api/health'], ['GET', '/api/health?probe=1'], ['GET', '/api/health?'],
    ['GET', '/favicon.ico'], ['HEAD', '/favicon.ico'], ['GET', '/favicon.ico?v=2'],
    ['GET', '/portal/manifest.webmanifest'], ['HEAD', '/portal/manifest.webmanifest'],
    ['GET', '/portal/icons/icon-192.png'], ['GET', '/portal/icons/icon-512.png'], ['GET', '/portal/icons/icon-maskable-512.png'], ['HEAD', '/portal/icons/apple-touch-icon.png'], ['GET', '/portal/icons/icon-192.png?v=1'],
    ['POST', GATE_PATH], ['POST', `${GATE_PATH}?from=form`],
  ];
  for (const [method, url] of open) assert.equal(alwaysOpen(method, url, EVERYTHING), true, `${method} ${url}`);
});

test('gate: nothing near the always-open list is open', () => {
  const closed: Array<[string, string]> = [
    // the health check: another spelling, another method, a longer or shorter path
    ['GET', '/api/health/'], ['GET', '/api/health/../auth/me'], ['GET', '/API/HEALTH'], ['GET', '/Api/Health'], ['GET', '//api/health'], ['GET', '/api//health'], ['GET', '/api/health//'],
    ['GET', '/api/he%61lth'], ['GET', '/%61pi/health'], ['GET', '/api%2Fhealth'], ['GET', '/api/health%20'], ['GET', '/api/health%3F'], ['GET', '/api/health%00'], ['GET', '/api/health/%2e%2e/auth/me'],
    ['GET', '/api/health;x'], ['GET', '/api/health#x'], ['GET', '/api/health.json'], ['GET', '/api/healthz'], ['GET', '/api/health/x'], ['GET', '/api/healt'], ['GET', 'api/health'],
    ['GET', '\\api\\health'], ['GET', '/api\\health'], ['GET', '/api/health\\'], ['GET', '/./api/health'], ['GET', '/api/./health'], ['GET', '/x/../api/health'],
    ['GET', 'http://127.0.0.1/api/health'], ['GET', 'http://evil.example/api/health'], ['GET', '*'], ['GET', ''], ['GET', '?/api/health'], ['GET', '/?/api/health'], ['GET', '/api/auth/me?/api/health'], ['GET', '/api/auth/me?x=/../health'],
    ['POST', '/api/health'], ['PUT', '/api/health'], ['PATCH', '/api/health'], ['DELETE', '/api/health'], ['OPTIONS', '/api/health'], ['TRACE', '/api/health'], ['get', '/api/health'],
    // the favicon and the manifest
    ['GET', '/favicon.ico/'], ['GET', '/favicon.icon'], ['GET', '/FAVICON.ICO'], ['GET', '/x/favicon.ico'], ['GET', '/favicon.ico%00.html'], ['POST', '/favicon.ico'], ['DELETE', '/favicon.ico'],
    ['GET', '/portal/manifest.webmanifest/'], ['GET', '/portal/manifest.webmanifest.map'], ['GET', '/portal//manifest.webmanifest'], ['GET', '/portal/Manifest.webmanifest'], ['GET', '/manifest.webmanifest'],
    ['GET', '/portal/x/../manifest.webmanifest'], ['GET', '/portal/manifest%2Ewebmanifest'], ['POST', '/portal/manifest.webmanifest'], ['GET', '/portal/manifest.json'],
    // the icons: only a file name of the pattern, directly in the folder, that is one of the folder's files
    ['GET', '/portal/icons/'], ['GET', '/portal/icons'], ['GET', '/portal/icons/../index.html'], ['GET', '/portal/icons/..'], ['GET', '/portal/icons/../icons/icon-192.png'], ['GET', '/portal/icons/./icon-192.png'],
    ['GET', '/portal/icons/sub/icon-192.png'], ['GET', '/portal/icons/icon-192.png/'], ['GET', '/portal/icons/icon-192.png/x'], ['GET', '/portal/icons//icon-192.png'], ['GET', '/portal/icons/icon-192.PNG'], ['GET', '/portal/icons/Icon-192.png'],
    ['GET', '/portal/icons/icon_192.png'], ['GET', '/portal/icons/icon 192.png'], ['GET', '/portal/icons/icon-192.png%00'], ['GET', '/portal/icons/icon-192%2Epng'], ['GET', '/portal/icons/.png'], ['GET', '/portal/icons/icon-192.png.map'],
    ['GET', '/portal/icons/icon-192.svg'], ['GET', '/portal/icons/index.html'], ['GET', '/portal/icons\\icon-192.png'], ['GET', '/PORTAL/icons/icon-192.png'], ['GET', '/portal/icons/missing.png'], ['GET', '/portal/icons/anything.png'],
    ['POST', '/portal/icons/icon-192.png'], ['DELETE', '/portal/icons/icon-192.png'],
    // the form: the POST and nothing else
    ['GET', GATE_PATH], ['HEAD', GATE_PATH], ['PUT', GATE_PATH], ['DELETE', GATE_PATH], ['OPTIONS', GATE_PATH], ['POST', `${GATE_PATH}/`], ['POST', `${GATE_PATH}/x`], ['POST', `/${GATE_PATH}`], ['POST', '/PREVIEW-GATE'], ['POST', '/preview%2Dgate'],
    ['POST', `${GATE_PATH}/../api/auth/login`], ['POST', '/api/auth/login'], ['POST', '/'],
    // everything else
    ['GET', '/'], ['GET', '/login'], ['GET', '/portal/'], ['GET', '/portal/index.html'], ['GET', '/portal/assets/index-abcd1234.js'], ['GET', '/api/public/config'], ['GET', '/assets/site.css'], ['GET', '/robots.txt'],
  ];
  for (const [method, url] of closed) assert.equal(alwaysOpen(method, url, EVERYTHING), false, `${method} ${url}`);
});

test('gate: a favicon, a manifest or an icon the server does not have is not open, and no path from a request reaches the disk', () => {
  const asked: string[] = [];
  const nothing: OpenFiles = { favicon: () => false, manifest: () => false, icon: (name) => { asked.push(name); return false; } };
  for (const url of ['/favicon.ico', '/portal/manifest.webmanifest', '/portal/icons/icon-192.png']) assert.equal(alwaysOpen('GET', url, nothing), false, url);
  assert.equal(alwaysOpen('GET', '/api/health', nothing), true, 'the health check needs no file');
  assert.equal(alwaysOpen('POST', GATE_PATH, nothing), true);
  // whatever is asked for under /portal/icons/, the folder is only ever asked about a plain file name of the pattern
  for (const url of ['/portal/icons/../index.html', '/portal/icons/sub/x.png', '/portal/icons/%2e%2e/x.png', '/portal/icons/x.png/../../index.html', '/portal/icons/..\\x.png', '/portal/icons/a.png?b=/../c.png', '/portal/icons/ok-name.png']) alwaysOpen('GET', url, nothing);
  assert.deepEqual(asked, ['icon-192.png', 'a.png', 'ok-name.png']);
  for (const name of asked) assert.match(name, ICON_NAME);
});

/* ---------- where the password page may lead ---------- */

test('gate: next is honoured only when it is a path on this server', () => {
  for (const ok of ['/', '/login', '/client/home', '/login/coach?from=mail&x=1', '/a%20b', '/reports/2026#top', '/x?next=//evil.example', '/api/reports/file?token=abc', '/preview-gateway', '/preview-gate/x']) assert.equal(safeNext(ok), ok, ok);
  const hostile: unknown[] = [undefined, null, 5, {}, ['/x'], '', 'x', 'login', 'evil.example', 'http://evil.example', 'https://evil.example/', 'HTTPS://evil.example', '//evil.example', '///evil.example', '/\\evil.example', '\\\\evil.example', '\\/evil.example',
    'javascript:alert(1)', 'data:text/html,x', ' /x', '\t/x', '/x\n', '/\t/evil.example', '/\n/evil.example', '/\r/evil.example', '/x\r\nSet-Cookie: bp_gate=1', '/x\u0000', '/x\u007f', '/x\u0085', '/caf\u00e9', '/\u202e', '/\u3000',
    `/${'a'.repeat(2000)}`, GATE_PATH, `${GATE_PATH}?next=/x`];
  for (const bad of hostile) assert.equal(safeNext(bad), '/', JSON.stringify(bad));
  // whatever comes out, a browser stays on this origin with it (the same rules browsers use: the URL standard)
  const tricky = ['/.//evil.example', '/x\\evil.example', '/ /evil.example', '/%2f%2fevil.example', '/%5cevil.example', '/@evil.example', '/x/../..//evil.example', '/?//evil.example', '/#//evil.example', '/;//evil.example', '/x:y@evil.example', '/.\\evil.example', '/..//evil.example'];
  for (const value of [...hostile, ...tricky]) {
    const next = safeNext(value);
    assert.equal(new URL(next, 'https://gate.example').origin, 'https://gate.example', JSON.stringify(value));
    assert.match(next, /^\/(?![/\\])[\x20-\x7e]*$/, JSON.stringify(value));
  }
});

/* ---------- credentials and the cookie ---------- */

test('gate: a Basic credential is read as user and password; anything else is not one', () => {
  const basic = (text: string) => `Basic ${Buffer.from(text, 'utf8').toString('base64')}`;
  assert.deepEqual(basicCredentials(basic('bioptime:a long password')), { user: 'bioptime', password: 'a long password' });
  assert.deepEqual(basicCredentials(basic('bioptime:with:colons:in it')), { user: 'bioptime', password: 'with:colons:in it' });
  assert.deepEqual(basicCredentials(basic('tester:pässwörd ü')), { user: 'tester', password: 'pässwörd ü' }, 'UTF-8, as the phone app encodes it');
  assert.deepEqual(basicCredentials(`basic   ${Buffer.from('a:b').toString('base64')}  `), { user: 'a', password: 'b' });
  assert.deepEqual(basicCredentials(basic(':only a password')), { user: '', password: 'only a password' });
  for (const not of ['', 'Basic', 'Basic ', basic('no colon here'), 'Bearer abc.def', 'Basic !!!', `Basic ${Buffer.from('a:b').toString('base64')} extra`, 'Digest username="a"', Buffer.from('a:b').toString('base64')]) assert.equal(basicCredentials(not), null, not);
});

test('gate cookie: only a value this server signed, with this password and secret, and only until its end', () => {
  const now = Date.UTC(2026, 11, 19, 12, 0, 0);
  const end = Math.floor(now / 1000) + 30 * 24 * 60 * 60;
  const key = gateCookieKey('the session secret', 'bioptime', 'the gate password');
  const value = signGateCookie(key, end);
  assert.match(value, /^\d{10}\.[A-Za-z0-9_-]{43}$/);
  assert.equal(gateCookieValid(key, value, now), true);
  assert.equal(gateCookieValid(key, value, (end - 1) * 1000), true, 'the last second');
  assert.equal(gateCookieValid(key, value, end * 1000), false, 'its end has come');
  assert.equal(gateCookieValid(key, value, (end + 3600) * 1000), false);
  // a change of the password, the user name or the session secret ends every gate sign-in
  for (const other of [gateCookieKey('the session secret', 'bioptime', 'another gate password'), gateCookieKey('another session secret', 'bioptime', 'the gate password'), gateCookieKey('the session secret', 'tester', 'the gate password')]) {
    assert.equal(gateCookieValid(other, value, now), false);
    assert.notEqual(signGateCookie(other, end), value);
  }
  // forgeries: a later end under the old signature, a changed signature, another shape
  const [, mac = ''] = value.split('.');
  const flipped = mac.slice(0, -1) + (mac.endsWith('A') ? 'B' : 'A');
  for (const forged of [`${end + 86400}.${mac}`, `${end}.${flipped}`, `${end}.${mac.slice(0, 42)}`, `${end}.${mac}A`, `0${end}.${mac}`, `${end}.0.${mac}`, ` ${value}`, `${value} `, `${end}`, `${end}.`, `.${mac}`, mac, '', 'true', '1', `${end}.${'A'.repeat(43)}`,
    `-${end}.${mac}`, `${end}e0.${mac}`, `99999999999.${mac}`, signGateCookie(Buffer.alloc(32), end), signGateCookie(Buffer.from('the session secret'), end), `${end}.${createHash('sha256').update(String(end)).digest('base64url')}`]) {
    assert.equal(gateCookieValid(key, forged, now), false, forged);
  }
  // an expired value stays refused however far its end is pushed by hand: the signature covers the end
  const old = signGateCookie(key, Math.floor(now / 1000) - 1);
  assert.equal(gateCookieValid(key, old, now), false);
  assert.equal(gateCookieValid(key, `${end}.${old.split('.')[1]}`, now), false);
});

/* ---------- wrong attempts ---------- */

const MINUTE = 60_000;

test('wrong attempts: ten different wrong values in ten minutes lock an address until the oldest is ten minutes old', () => {
  const attempts = new WrongAttempts();
  const start = 1_000_000_000_000;
  for (let i = 0; i < 9; i++) { assert.equal(attempts.lockedFor('203.0.113.7', start + i * 1000), 0, `before wrong value ${i + 1}`); attempts.record('203.0.113.7', `wrong-${i}`, start + i * 1000); }
  assert.equal(attempts.lockedFor('203.0.113.7', start + 9000), 0, 'nine wrong values: still open');
  attempts.record('203.0.113.7', 'wrong-9', start + 9000);
  assert.equal(attempts.lockedFor('203.0.113.7', start + 9000), 591, 'locked until the first one is ten minutes old');
  assert.equal(attempts.lockedFor('203.0.113.7', start + 5 * MINUTE), 300);
  assert.equal(attempts.lockedFor('203.0.113.7', start + 10 * MINUTE - 1), 1, 'the last millisecond still waits a second');
  assert.equal(attempts.lockedFor('198.51.100.1', start + 9000), 0, 'another address is not touched');
  // more tries while locked change nothing: the lock is not extended and nothing more is kept
  for (let i = 0; i < 50; i++) attempts.record('203.0.113.7', `more-${i}`, start + 2 * MINUTE);
  assert.equal(attempts.lockedFor('203.0.113.7', start + 5 * MINUTE), 300);
  // the window passes for the first value: one more try is taken, and a wrong one locks again until the second is old
  assert.equal(attempts.lockedFor('203.0.113.7', start + 10 * MINUTE), 0);
  attempts.record('203.0.113.7', 'wrong-again', start + 10 * MINUTE);
  assert.equal(attempts.lockedFor('203.0.113.7', start + 10 * MINUTE), 1);
  assert.equal(attempts.lockedFor('203.0.113.7', start + 10 * MINUTE + 1000), 0, 'the second one is old now');
  // left alone for ten minutes, the address is forgotten
  assert.equal(attempts.lockedFor('203.0.113.7', start + 25 * MINUTE), 0);
  assert.equal(attempts.addresses, 0);
});

test('wrong attempts: the same wrong value sent again is one attempt, however often it comes', () => {
  const attempts = new WrongAttempts();
  const start = 1_000_000_000_000;
  for (let i = 0; i < 500; i++) attempts.record('203.0.113.7', 'the-phone-apps-saved-typo', start + i * 100);
  assert.equal(attempts.lockedFor('203.0.113.7', start + 50_000), 0, 'one mistyped password, sent with every request, locks nobody');
  for (let i = 0; i < 8; i++) attempts.record('203.0.113.7', `other-${i}`, start + 60_000);
  assert.equal(attempts.lockedFor('203.0.113.7', start + 60_000), 0, 'nine different ones');
  attempts.record('203.0.113.7', 'the-tenth', start + 60_000);
  assert.ok(attempts.lockedFor('203.0.113.7', start + 60_000) > 0, 'ten different ones');
  // once the value has left the window it counts again
  const later = new WrongAttempts();
  later.record('203.0.113.7', 'same', start);
  later.record('203.0.113.7', 'same', start + 11 * MINUTE);
  for (let i = 0; i < 9; i++) later.record('203.0.113.7', `other-${i}`, start + 11 * MINUTE);
  assert.ok(later.lockedFor('203.0.113.7', start + 11 * MINUTE) > 0);
});

test('wrong attempts: the list of addresses is bounded, a full list takes no new address, and filling it frees nobody', () => {
  const attempts = new WrongAttempts(10, 10 * MINUTE, 50);
  const start = 1_000_000_000_000;
  for (let i = 0; i < 10; i++) attempts.record('203.0.113.7', `wrong-${i}`, start);
  assert.ok(attempts.lockedFor('203.0.113.7', start) > 0, 'the attacker is locked');
  // the attacker fills the list from 5000 other addresses
  for (let i = 0; i < 5000; i++) attempts.record(`198.51.${Math.floor(i / 250)}.${i % 250}`, 'one-wrong-value', start + 1000 + i);
  assert.equal(attempts.addresses, 50, 'never more than the bound');
  assert.ok(attempts.lockedFor('203.0.113.7', start + 8000) > 0, 'still locked: nothing was pushed out to make room');
  assert.equal(attempts.lockedFor('198.51.0.3', start + 8000), 0, 'an address on the list with attempts left may still try');
  assert.equal(attempts.lockedFor('192.0.2.200', start + 8000), 60, 'an address that is not on the full list is refused for now');
  attempts.record('192.0.2.200', 'x', start + 8000);
  assert.equal(attempts.addresses, 50);
  // ten minutes later the entries have run out and there is room again
  assert.equal(attempts.lockedFor('192.0.2.200', start + 11 * MINUTE), 0);
  attempts.record('192.0.2.200', 'x', start + 11 * MINUTE);
  assert.ok(attempts.addresses <= 50 && attempts.addresses >= 1);
  assert.equal(attempts.lockedFor('203.0.113.7', start + 11 * MINUTE), 0, 'and the first lock has run out by its own time');
});

test('wrong attempts: a clock that is set back does not keep an address locked', () => {
  const attempts = new WrongAttempts();
  const start = 1_000_000_000_000;
  for (let i = 0; i < 10; i++) attempts.record('203.0.113.7', `wrong-${i}`, start);
  assert.ok(attempts.lockedFor('203.0.113.7', start) > 0);
  assert.equal(attempts.lockedFor('203.0.113.7', start - 60 * MINUTE), 0, 'attempts from a time that has not come yet are dropped');
});

test('wrong attempts are counted by address: IPv4 as it is, IPv6 by its /64 network', () => {
  assert.equal(addressKey('203.0.113.7'), '203.0.113.7');
  assert.equal(addressKey('::ffff:203.0.113.7'), '203.0.113.7', 'an IPv4 address in IPv6 clothing');
  assert.equal(addressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
  assert.equal(addressKey('2001:db8:1:2::1'), '2001:db8:1:2::/64');
  assert.equal(addressKey('2001:0DB8:0001:0002:ffff:ffff:ffff:ffff'), '2001:db8:1:2::/64', 'one network, however it is written');
  assert.notEqual(addressKey('2001:db8:1:3::1'), addressKey('2001:db8:1:2::1'));
  assert.equal(addressKey('::1'), '0:0:0:0::/64');
  assert.equal(addressKey('fe80::1%eth0'), 'fe80:0:0:0::/64');
  assert.equal(addressKey('2001:db8::'), '2001:db8:0:0::/64');
  // not an address at all (a proxy may hand anything on): no error, and nothing long is kept
  for (const odd of ['', 'unknown', 'not an address', ':::::', '::g', 'x'.repeat(5000), `${'f:'.repeat(4000)}f`]) assert.ok(addressKey(odd).length <= 64, odd.slice(0, 20));
});

/* ---------- the password page ---------- */

test('gate page: one form, the Bioptime name, no script and nothing fetched from anywhere', () => {
  const page = gatePage('/client/home?tab=plan');
  assert.match(page, /^<!doctype html>\n<html lang="en-GB">/);
  assert.match(page, /<title>Preview password · Bioptime<\/title>/);
  assert.match(page, /<p class="name">Bioptime<\/p>/);
  assert.match(page, /<form method="post" action="\/preview-gate">/);
  assert.match(page, /<input type="hidden" name="next" value="\/client\/home\?tab=plan">/);
  assert.match(page, /<label for="password">Preview password<\/label>\n<input id="password" name="password" type="password" autocomplete="current-password" required autofocus>/);
  assert.match(page, /<button type="submit">Continue<\/button>/);
  assert.equal((page.match(/<form/g) ?? []).length, 1);
  assert.equal(page.includes('role="alert"'), false, 'no problem line unless there is a problem');
  // nothing that runs, and nothing that is fetched: no script, no handler attribute, no link, image, frame, import or address
  for (const never of [/<script/i, /\son[a-z]+\s*=/i, /<link/i, /<img/i, /<iframe/i, /<object/i, /<embed/i, /<base/i, /<meta[^>]+http-equiv/i, /@import/i, /url\(/i, /https?:/i, /src\s*=/i, /href\s*=/i, /javascript:/i]) assert.doesNotMatch(page, never);
  // the policy the page is sent with allows its one style block by its hash, its own form, and nothing else
  const style = /<style>([\s\S]*?)<\/style>/.exec(page)![1]!;
  const policy = gatePagePolicy();
  assert.equal(policy, `default-src 'none'; img-src 'self'; style-src 'sha256-${createHash('sha256').update(style).digest('base64')}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
  assert.doesNotMatch(policy, /unsafe|script-src|\*|https?:/);
  assert.equal(page.includes('style='), false, 'no style attribute: the policy would refuse it');
  // the brand's three colours, and white at 64 per cent for the quieter text and the field's edge
  assert.deepEqual([...new Set(style.match(/#[0-9A-Fa-f]{3,8}\b/g))].sort(), ['#000000', '#EE3324', '#FFFFFF']);
  assert.deepEqual([...new Set(style.match(/rgba?\([^)]*\)/g))], ['rgba(255,255,255,0.64)']);
  assert.doesNotMatch(page, /gradient|shadow/);
});

test('gate page: what a visitor or an attacker put into next, and the problem line, are written as text', () => {
  const page = gatePage('/x"><script>alert(1)</script><a href=\'//evil.example\'>&amp;', 'Wrong <b>again</b> & "again"');
  assert.doesNotMatch(page, /<script|<a |<b>/);
  assert.match(page, /value="\/x&#34;&#62;&#60;script&#62;alert\(1\)&#60;\/script&#62;&#60;a href=&#39;\/\/evil\.example&#39;&#62;&#38;amp;">/);
  assert.match(page, /<p class="problem" role="alert">Wrong &#60;b&#62;again&#60;\/b&#62; &#38; &#34;again&#34;<\/p>/);
  // and a next that leads away never reaches the page at all
  for (const away of ['//evil.example', 'https://evil.example', '/\\evil.example', '/x\nSet-Cookie: a=b']) assert.match(gatePage(away), /name="next" value="\/">/);
});

/* ---------- registration ---------- */

test('gate: without a preview password nothing is registered, neither a hook nor a route', () => {
  const off = countingApp();
  assert.equal(registerPreviewGate(off.app, { previewGate: null, SESSION_SECRET: 'a session secret', PUBLIC_ORIGIN: 'http://localhost:3000', dashboardDir: '/nonexistent-dashboard' }), null);
  assert.deepEqual(off.seen, { hooks: [], routes: [] });
  const on = countingApp();
  const gate = registerPreviewGate(on.app, { previewGate: { user: 'bioptime', password: 'a long password' }, SESSION_SECRET: 'a session secret', PUBLIC_ORIGIN: 'http://localhost:3000', dashboardDir: '/nonexistent-dashboard' });
  assert.ok(gate);
  assert.deepEqual(on.seen, { hooks: ['onRequest', 'onReady'], routes: [] }, 'the gate itself first; its form and headers when the app says so');
  gate.finish();
  gate.finish();
  assert.deepEqual(on.seen, { hooks: ['onRequest', 'onReady', 'onSend'], routes: [`POST ${GATE_PATH}`, `GET ${GATE_PATH}`] }, 'once, however often it is called');
});

/* ---------- the configuration keys ---------- */

type Overrides = Parameters<typeof loadConfig>[0];
const BASE = { BIOPTIME_MODE: 'demo', HOST: '127.0.0.1', DATABASE_PATH: ':memory:', PREVIEW_GATE_PASSWORD: undefined, PREVIEW_GATE_USER: undefined, ALLOWED_HOSTS: undefined };
const config = (env: Record<string, string | undefined> = {}) => loadConfig({ ...BASE, ...env } as Overrides);
const refusal = (env: Record<string, string | undefined>): string => { try { config(env); } catch (e) { return (e as Error).message; } return ''; };

test('configuration: both guards are off unless their variable is set; a blank preview password is no password', () => {
  const plain = config();
  assert.equal(plain.previewGate, null);
  assert.deepEqual(plain.allowedHosts, []);
  for (const blank of ['', ' ', '   ', '\t', ' \n ']) assert.equal(config({ PREVIEW_GATE_PASSWORD: blank, PREVIEW_GATE_USER: 'someone' }).previewGate, null, JSON.stringify(blank));
  assert.equal(config({ PREVIEW_GATE_USER: 'someone' }).previewGate, null, 'a user name alone turns nothing on');
  assert.deepEqual(config({ PREVIEW_GATE_PASSWORD: 'twelve chars' }).previewGate, { user: 'bioptime', password: 'twelve chars' }, 'twelve characters, and the user name the documents give');
  assert.deepEqual(config({ PREVIEW_GATE_PASSWORD: '  a password with spaces around it \n', PREVIEW_GATE_USER: '  tester ' }).previewGate, { user: 'tester', password: 'a password with spaces around it' });
  for (const blank of ['', '   ']) assert.equal(config({ PREVIEW_GATE_PASSWORD: 'a long password', PREVIEW_GATE_USER: blank }).previewGate?.user, 'bioptime', 'a blank user name is the usual one');
});

test('configuration: a preview password shorter than 12 characters refuses to start, and no message repeats a password', () => {
  // (a one-character password that is not a digit: the message names the minimum, 12)
  for (const short of ['#', 'seven77', ' seven77 ', 'e\u0301e\u0301e\u0301e\u0301abc', '\u{1F512}\u{1F512}\u{1F512}\u{1F512}\u{1F512}\u{1F512}\u{1F512}', 'eleven char', '  eleven char \n', 'e\u0301e\u0301e\u0301e\u0301abcdefg', '\u{1F512}'.repeat(11)]) {
    const said = refusal({ PREVIEW_GATE_PASSWORD: short });
    assert.match(said, /^PREVIEW_GATE_PASSWORD is shorter than 12 characters: /, JSON.stringify(short));
    assert.equal(said.includes(short.trim()), false, 'the password is not in the message');
  }
  const broken = refusal({ PREVIEW_GATE_PASSWORD: 'two lines\nof password' });
  assert.match(broken, /^PREVIEW_GATE_PASSWORD contains a line break, a tab or another control character/);
  assert.equal(/two lines|of password/.test(broken), false);
  for (const user of ['with:colon', 'two\tparts', ':']) {
    const said = refusal({ PREVIEW_GATE_PASSWORD: 'a secret gate password', PREVIEW_GATE_USER: user });
    assert.match(said, /^PREVIEW_GATE_USER must not contain a colon or a control character/, JSON.stringify(user));
    assert.equal(said.includes('a secret gate password'), false);
  }
  assert.equal(refusal({ PREVIEW_GATE_USER: 'with:colon' }), '', 'without a password the user name is not read at all');
});

test('configuration: ALLOWED_HOSTS is a list of host:port values, and anything else refuses to start', () => {
  assert.deepEqual(config({ ALLOWED_HOSTS: '127.0.0.1:3817,localhost:3817' }).allowedHosts, ['127.0.0.1:3817', 'localhost:3817'], 'as the desktop profile sets it');
  assert.deepEqual(config({ ALLOWED_HOSTS: ' LocalHost:3817 , 127.0.0.1:3817,, localhost:3817 ,' }).allowedHosts, ['localhost:3817', '127.0.0.1:3817'], 'lower case, no spaces, each once');
  assert.deepEqual(config({ ALLOWED_HOSTS: 'demo.example.org,[::1]:3817,a-b.example:8080' }).allowedHosts, ['demo.example.org', '[::1]:3817', 'a-b.example:8080']);
  for (const blank of ['', '   ']) assert.deepEqual(config({ ALLOWED_HOSTS: blank }).allowedHosts, [], 'blank is off');
  for (const [value, named] of [['http://localhost:3817', 'http://localhost:3817'], ['localhost:3817/', 'localhost:3817/'], ['localhost:3817,local host:1', 'local host:1'], ['*', '*'], ['*.example.org', '*.example.org'], ['localhost:', 'localhost:'], [':3817', ':3817'],
    ['localhost:123456', 'localhost:123456'], ['localhost:38x7', 'localhost:38x7'], ['user@localhost:3817', 'user@localhost:3817'], ['localhost:3817;evil.example', 'localhost:3817;evil.example'], ['-bad.example', '-bad.example']] as const) {
    assert.match(refusal({ ALLOWED_HOSTS: value }), new RegExp(`^ALLOWED_HOSTS=.* is not understood \\(${named.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\): list the host names this server answers to as host:port`), value);
  }
  for (const none of [',', ' , ,']) assert.match(refusal({ ALLOWED_HOSTS: none }), /^ALLOWED_HOSTS=.* names no host/, JSON.stringify(none));
});

test('configuration: demo mode on a public address warns on a plain start, and not under the hosted profile', () => {
  const before = process.env.BIOPTIME_PROFILE;
  const warn = console.warn;
  const warned: string[] = [];
  console.warn = (...args: unknown[]) => { warned.push(args.join(' ')); };
  try {
    delete process.env.BIOPTIME_PROFILE;
    config({ HOST: '0.0.0.0' });
    assert.equal(warned.length, 1);
    assert.match(warned[0]!, /^\[config\] demo mode on HOST=0\.0\.0\.0: activation and reset links are returned in API responses/);
    process.env.BIOPTIME_PROFILE = 'desktop';
    config({ HOST: '0.0.0.0' });
    assert.equal(warned.length, 2, 'the desktop profile listens on this computer only: a public address under it still warns');
    for (const hosted of ['hosted', ' hosted ']) { process.env.BIOPTIME_PROFILE = hosted; config({ HOST: '0.0.0.0' }); }
    assert.equal(warned.length, 2, 'the hosted profile says in its own start-up block what is open');
    config({ HOST: '127.0.0.1' });
    assert.equal(warned.length, 2);
  } finally {
    console.warn = warn;
    if (before === undefined) delete process.env.BIOPTIME_PROFILE; else process.env.BIOPTIME_PROFILE = before;
  }
});

/* ---------- request bodies in flight (api/http/bodyBudget.ts) ---------- */

test('body budget: an address may hold 16 MiB and the server 32 MiB; what does not fit takes nothing; what is given back is free again', () => {
  const MiB = 1024 * 1024;
  const budget = new BodyBudget();
  assert.deepEqual([budget.perAddress, budget.inAll], [16 * MiB, 32 * MiB]);
  assert.ok(budget.fits('a', 16 * MiB) && !budget.fits('a', 16 * MiB + 1), 'an address may hold 16 MiB');
  assert.deepEqual(budget.inFlight(), { bytes: 0, addresses: 0 }, 'asking whether something fits takes nothing');
  assert.ok(budget.take('a', 7.5 * MiB) && budget.take('a', 7.5 * MiB), 'two of the largest bodies from one address');
  assert.equal(budget.fits('a', 1.5 * MiB), false);
  assert.equal(budget.take('a', 1.5 * MiB), false, 'a third would pass the address\'s 16 MiB');
  assert.ok(budget.take('a', MiB), 'a smaller one still fits');
  assert.ok(budget.take('b', 16 * MiB - MiB), 'another address has its own share');
  assert.deepEqual(budget.inFlight(), { bytes: 31 * MiB, addresses: 2 });
  assert.equal(budget.fits('c', 2 * MiB), false, 'the server is full for everybody');
  assert.equal(budget.take('c', 2 * MiB), false);
  assert.ok(budget.take('c', MiB), 'up to the last byte');
  assert.equal(budget.take('d', 1), false);
  budget.give('a', 7.5 * MiB);
  assert.ok(budget.take('d', 7.5 * MiB), 'given back, free again');
  for (const [address, bytes] of [['a', 7.5 * MiB], ['a', MiB], ['b', 15 * MiB], ['c', MiB], ['d', 7.5 * MiB]] as const) budget.give(address, bytes);
  assert.deepEqual(budget.inFlight(), { bytes: 0, addresses: 0 }, 'nothing left behind: no address stays on the list');
});

test('body budget: the bytes a request announces', () => {
  const limit = 1024 * 1024;
  assert.equal(announcedBodyBytes('POST', { 'content-length': '1200' }, limit), 1200);
  assert.equal(announcedBodyBytes('POST', { 'content-length': String(5 * limit) }, limit), limit, 'at most the route\'s limit (Fastify refuses more, unread)');
  assert.equal(announcedBodyBytes('PATCH', { 'transfer-encoding': 'chunked' }, limit), limit, 'a chunked body may bring the whole limit');
  for (const none of [{}, { 'content-length': '0' }, { 'content-length': 'x' }, { 'content-length': '-5' }]) assert.equal(announcedBodyBytes('POST', none, limit), 0, JSON.stringify(none));
  for (const method of ['GET', 'HEAD']) assert.equal(announcedBodyBytes(method, { 'content-length': '500' }, limit), 0, `${method}: never read`);
});
