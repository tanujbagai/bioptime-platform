/* Tests of lib/navigation.js: what a page shown by the app may do, against one allowed origin. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../lib/navigation.js');
const { messagePage, connectFormPage } = require('../lib/pages.js');

const LOCAL = 'http://127.0.0.1:3817';
const REMOTE = 'https://demo.example.com';

test('originOf reads http and https addresses only', () => {
  assert.equal(rules.originOf(`${LOCAL}/client?x=1#y`), LOCAL);
  assert.equal(rules.originOf('https://demo.example.com:443/a'), REMOTE);
  for (const other of ['about:blank', 'data:text/html,hi', 'file:///etc/passwd', 'javascript:alert(1)', 'blob:http://127.0.0.1:3817/x', 'nonsense', '', null]) {
    assert.equal(rules.originOf(other), null, String(other));
  }
});

test('the system browser gets https addresses, and plain http only for the app\'s own server', () => {
  assert.equal(rules.mayOpenExternally('https://example.org/help?a=1', LOCAL), true);
  assert.equal(rules.mayOpenExternally(`${LOCAL}/client`, LOCAL), true);
  assert.equal(rules.mayOpenExternally(`${LOCAL}/client`, REMOTE), false);
  assert.equal(rules.mayOpenExternally('http://example.org/', LOCAL), false);
  for (const never of ['otpauth://totp/x?secret=y', 'file:///etc/passwd', 'ms-settings:privacy', 'smb://host/share', 'javascript:alert(1)', 'mailto:a@example.org', 'https://user:pw@example.org/']) {
    assert.equal(rules.mayOpenExternally(never, LOCAL), false, never);
  }
  assert.equal(rules.mayOpenExternally(`https://example.org/${'a'.repeat(2000)}`, LOCAL), false);
  assert.equal(rules.mayOpenExternally(null, LOCAL), false);
});

test('a page may move within its server; https elsewhere goes to the browser; the rest goes nowhere', () => {
  assert.equal(rules.decideNavigation(`${LOCAL}/client`, LOCAL), 'allow');
  assert.equal(rules.decideNavigation('https://example.org/', LOCAL), 'external');
  assert.equal(rules.decideNavigation('http://127.0.0.1:3818/', LOCAL), 'deny');
  assert.equal(rules.decideNavigation('http://localhost:3817/', LOCAL), 'deny'); // same server, another origin
  for (const other of ['http://example.org/', 'file:///etc/passwd', 'data:text/html,hi', 'javascript:alert(1)', 'otpauth://totp/x', 'chrome://settings']) {
    assert.equal(rules.decideNavigation(other, LOCAL), 'deny', other);
  }
  // while one of the app's own pages is up nothing leads anywhere, not even to the browser
  assert.equal(rules.decideNavigation('https://example.org/', null), 'deny');
  assert.equal(rules.decideNavigation(`${LOCAL}/`, null), 'deny');
});

test('frames: empty ones and the server\'s own pages only, never the browser', () => {
  assert.equal(rules.decideFrameNavigation('about:blank', LOCAL), 'allow');
  assert.equal(rules.decideFrameNavigation('about:srcdoc', LOCAL), 'allow');
  assert.equal(rules.decideFrameNavigation(`${LOCAL}/frame`, LOCAL), 'allow');
  assert.equal(rules.decideFrameNavigation('https://example.org/', LOCAL), 'deny');
  assert.equal(rules.decideFrameNavigation('data:text/html,x', LOCAL), 'deny');
  assert.equal(rules.decideFrameNavigation(`${LOCAL}/frame`, null), 'deny');
});

test('a window may show an empty page, the app\'s own pages, and its server', () => {
  assert.equal(rules.mayStay('', LOCAL), true);
  assert.equal(rules.mayStay('about:blank', LOCAL), true);
  assert.equal(rules.mayStay(messagePage('Starting Bioptime', ['a line']), null), true);
  assert.equal(rules.mayStay(connectFormPage(''), null), true);
  assert.equal(rules.mayStay(`${REMOTE}/client`, REMOTE), true);
  assert.equal(rules.mayStay('data:text/html,<script>alert(1)</script>', LOCAL), false);
  assert.equal(rules.mayStay('https://example.org/', LOCAL), false);
  assert.equal(rules.mayStay(`${LOCAL}/`, null), false);
});

test('redirects are followed inside the server only', () => {
  assert.equal(rules.decideRedirect(`${LOCAL}/login`, LOCAL), 'allow');
  assert.equal(rules.decideRedirect('https://example.org/', LOCAL), 'deny');
  assert.equal(rules.decideRedirect('https://demo.example.com/', LOCAL), 'deny');
});

test('new windows: an empty one (the portal opens its documents that way) and the server\'s own pages', () => {
  assert.equal(rules.decideWindowOpen('about:blank', LOCAL), 'allow');
  assert.equal(rules.decideWindowOpen('', LOCAL), 'allow');
  assert.equal(rules.decideWindowOpen(`${LOCAL}/api/reports/file?token=abc`, LOCAL), 'allow');
  assert.equal(rules.decideWindowOpen('https://github.com/x/releases/latest', LOCAL), 'external');
  for (const other of ['http://example.org/', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'otpauth://totp/x']) {
    assert.equal(rules.decideWindowOpen(other, LOCAL), 'deny', other);
  }
  assert.equal(rules.decideWindowOpen('about:blank', null), 'deny');
});

test('permissions: writing to the clipboard, for the server in use, and nothing else', () => {
  assert.equal(rules.decidePermission('clipboard-sanitized-write', `${LOCAL}/client`, LOCAL), true);
  assert.equal(rules.decidePermission('clipboard-sanitized-write', 'https://example.org/', LOCAL), false);
  assert.equal(rules.decidePermission('clipboard-sanitized-write', `${LOCAL}/`, null), false);
  for (const permission of ['clipboard-read', 'media', 'geolocation', 'notifications', 'midi', 'openExternal', 'fullscreen', 'pointerLock', 'hid', 'serial', 'usb', 'display-capture', 'window-management', 'unknown']) {
    assert.equal(rules.decidePermission(permission, `${LOCAL}/`, LOCAL), false, permission);
  }
});

test('network requests: the server in use (and the one being asked), nothing else', () => {
  for (const fine of [`${LOCAL}/api/health`, 'ws://127.0.0.1:3817/socket', 'data:image/png;base64,AA', `blob:${LOCAL}/uuid`, 'about:blank']) {
    assert.equal(rules.decideRequest(fine, [LOCAL, null]), true, fine);
  }
  assert.equal(rules.decideRequest('wss://demo.example.com/socket', [REMOTE]), true);
  assert.equal(rules.decideRequest('https://demo.example.com:443/x', [REMOTE]), true);
  assert.equal(rules.decideRequest('https://demo.example.com/api/health', [null, REMOTE]), true); // the server being asked
  for (const refused of ['http://127.0.0.1:3818/secret', 'http://localhost:3817/', 'https://example.org/', 'http://192.168.1.1/', 'file:///etc/passwd', 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html', 'ftp://example.org/', 'not an address']) {
    assert.equal(rules.decideRequest(refused, [LOCAL]), false, refused);
  }
  assert.equal(rules.decideRequest(`${LOCAL}/`, [null, undefined, '']), false);
  assert.equal(rules.decideRequest(`${LOCAL}/`, undefined), false);
});

test('downloads: files of the server in use only', () => {
  assert.equal(rules.decideDownload(`${LOCAL}/api/files/download?token=x`, LOCAL), true);
  assert.equal(rules.decideDownload(`blob:${LOCAL}/9b2c`, LOCAL), true);
  assert.equal(rules.decideDownload('blob:https://example.org/9b2c', LOCAL), false);
  assert.equal(rules.decideDownload('https://example.org/file.exe', LOCAL), false);
  assert.equal(rules.decideDownload('data:application/octet-stream;base64,AA', LOCAL), false);
  assert.equal(rules.decideDownload(`${LOCAL}/x`, null), false);
});

test('a PDF is turned into a download that keeps its name; nothing else is touched', () => {
  assert.deepEqual(rules.pdfAsDownload({ 'content-type': ['application/pdf'], 'content-disposition': ['inline; filename="report.pdf"'], 'Cache-Control': ['no-store'] }),
    { 'content-type': ['application/pdf'], 'Cache-Control': ['no-store'], 'Content-Disposition': ['attachment; filename="report.pdf"'] });
  assert.deepEqual(rules.pdfAsDownload({ 'Content-Type': ['application/pdf; charset=binary'] }), { 'Content-Type': ['application/pdf; charset=binary'], 'Content-Disposition': ['attachment'] });
  assert.deepEqual(rules.pdfAsDownload({ 'Content-Type': ['application/x-pdf'], 'Content-Disposition': ['attachment; filename=a.pdf'] }), { 'Content-Type': ['application/x-pdf'], 'Content-Disposition': ['attachment; filename=a.pdf'] });
  for (const type of ['text/html', 'application/json', 'image/png', 'application/pdfx', 'text/plain; x=application/pdf']) {
    assert.equal(rules.pdfAsDownload({ 'content-type': [type] }), null, type);
  }
  assert.equal(rules.pdfAsDownload({}), null);
  assert.equal(rules.pdfAsDownload(undefined), null);
});

test('at most three hand-overs to the browser in any ten seconds', () => {
  let t = 0;
  const mayGo = rules.externalLimiter(3, 10_000, () => t);
  assert.deepEqual([mayGo(), mayGo(), mayGo(), mayGo()], [true, true, true, false]);
  t = 9999;
  assert.equal(mayGo(), false);
  t = 10_000;
  assert.equal(mayGo(), true);
});

test('every answer gets the policy "connect to your own origin only", beside whatever policy it had', () => {
  assert.equal(rules.PAGE_POLICY, "connect-src 'self'");
  assert.deepEqual(rules.withPagePolicy({ 'content-type': ['text/html'] }), { 'content-type': ['text/html'], 'Content-Security-Policy': ["connect-src 'self'"] });
  // the server's own policy stays exactly as it was, and both apply
  assert.deepEqual(rules.withPagePolicy({ 'content-security-policy': ["default-src 'self'; frame-ancestors 'none'"], 'X-Other': ['1'] }),
    { 'content-security-policy': ["default-src 'self'; frame-ancestors 'none'", "connect-src 'self'"], 'X-Other': ['1'] });
  assert.deepEqual(rules.withPagePolicy({ 'Content-Security-Policy': 'a single value' }), { 'Content-Security-Policy': ['a single value', "connect-src 'self'"] });
  assert.deepEqual(rules.withPagePolicy(undefined), { 'Content-Security-Policy': ["connect-src 'self'"] });
  // the headers passed in are not changed
  const given = { 'content-security-policy': ['x'] };
  rules.withPagePolicy(given);
  assert.deepEqual(given, { 'content-security-policy': ['x'] });
  // the PDF rule and the policy together, as main.js uses them
  assert.deepEqual(rules.withPagePolicy(rules.pdfAsDownload({ 'content-type': ['application/pdf'] })), { 'content-type': ['application/pdf'], 'Content-Disposition': ['attachment'], 'Content-Security-Policy': ["connect-src 'self'"] });
});

test('the request for a service worker\'s script is recognised by its header, and nothing else is', () => {
  assert.equal(rules.isServiceWorkerScript({ 'Service-Worker': 'script' }), true);
  assert.equal(rules.isServiceWorkerScript({ 'service-worker': ['script'], Accept: '*/*' }), true);
  for (const other of [{}, { Accept: 'text/html' }, { 'Service-Worker-Navigation-Preload': 'true' }, { 'X-Service-Worker': 'script' }, { 'Service-Worker': 'scripted' }, undefined, null, 'Service-Worker: script']) {
    assert.equal(rules.isServiceWorkerScript(other), false, JSON.stringify(other));
  }
});

test('the input that counts as the person doing something: a button or a key going down, a tap, a finger lifted', () => {
  for (const type of ['mouseDown', 'rawKeyDown', 'keyDown', 'gestureTap', 'touchEnd', 'pointerUp']) assert.equal(rules.countsAsGesture({ type }), true, type);
  for (const type of ['mouseMove', 'mouseUp', 'mouseEnter', 'mouseLeave', 'mouseWheel', 'keyUp', 'char', 'contextMenu', 'gestureScrollBegin', 'gestureScrollUpdate', 'touchStart', 'touchMove', 'pointerMove', 'undefined']) {
    assert.equal(rules.countsAsGesture({ type }), false, type);
  }
  assert.equal(rules.countsAsGesture({ type: 'rawKeyDown', keyCode: 'Escape' }), false);
  assert.equal(rules.countsAsGesture({ type: 'keyDown', key: 'Escape' }), false);
  assert.equal(rules.countsAsGesture({ type: 'keyDown', keyCode: 'Enter' }), true);
  assert.equal(rules.countsAsGesture(undefined), false);
});

test('a page hands one address to the browser for each click or key press, within five seconds of it', () => {
  let t = 1000;
  const gestures = rules.gestureTracker(5000, () => t);
  const page = {};
  const other = {};
  // nothing yet: no hand-over, however often a page asks
  assert.equal(gestures.take(page), false);
  gestures.saw(page, { type: 'mouseMove' });
  gestures.saw(page, { type: 'mouseWheel' });
  assert.equal(gestures.take(page), false);
  // a click: one address may go, not two
  gestures.saw(page, { type: 'mouseDown' });
  t += 50;
  assert.equal(gestures.take(other), false, 'a click in one page does not count for another');
  assert.equal(gestures.take(page), true);
  assert.equal(gestures.take(page), false);
  // a key press counts too, for five seconds and not a moment longer
  gestures.saw(page, { type: 'rawKeyDown', keyCode: 'Enter' });
  t += 5000;
  assert.equal(gestures.take(page), true);
  gestures.saw(page, { type: 'mouseDown' });
  t += 5001;
  assert.equal(gestures.take(page), false);
  assert.equal(gestures.take(page), false);
  // a click that took the window to another page counts no more for the page that arrived
  gestures.saw(page, { type: 'mouseDown' });
  gestures.forget(page);
  assert.equal(gestures.take(page), false);
  // nothing goes wrong with something that is not a page
  gestures.saw(null, { type: 'mouseDown' });
  gestures.forget(null);
  assert.equal(gestures.take(null), false);
  assert.equal(gestures.take(undefined), false);
});
