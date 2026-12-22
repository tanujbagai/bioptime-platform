/* The port of a hosted demo before its server is there (api/hosted/warmup.ts, api/hosted.ts). While the data is
   prepared the warm-up listener answers: the health check with "starting", the API with 503 STARTING and Retry-After,
   any page with a small page that loads itself again once the server itself answers (every five seconds without
   scripts); it reads no request body, keeps no connection, leaves the port free when it closes, answers everything
   that waited while the server's set-up held the thread before the set-up goes on, and hands its socket to the server
   without the port ever closing. A port that cannot be had is refused in one line. Then the same as a
   real start: answers from the first second, the server itself once the data is ready, not one connection refused or
   cut in between, and a stop asked for during the seed that ends the process at once, also as process 1 of a
   container (where the kernel delivers a stop only to a program that has a handler for it; that part needs
   `unshare`, so Linux as root). */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { API_ROOT } from '../../src/config.js';
import { Refusal } from '../../src/hosted/environment.js';
import { addressOf, againAt, checkPort, openWarmUp } from '../../src/hosted/warmup.js';
import { cleanEnv, cleanup, exitWithin, freePort, launch, launchCommand, tempFolder, untilListening, untilOutput } from '../hostedHarness.js';

after(cleanup);
const LIMIT = { timeout: 180_000 };
const SEEDING = /\[bioptime-start\] first start: seeding the demo data/;
const STOPPED = '[bioptime-start] stopped (SIGTERM) before the server started; the next start prepares again whatever was not finished';

/** Sends raw bytes and returns everything the server answered before it closed the connection. */
function raw(port: number, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1');
    let got = '';
    s.on('data', (d) => { got += String(d); });
    s.on('close', () => resolve(got));
    s.on('error', (e) => (got ? resolve(got) : reject(e)));
    s.write(request);
  });
}

test('the warm-up listener: "starting" for the health check, 503 STARTING for the API, a page that reloads itself for the rest', async () => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const warm = await openWarmUp({ host: '127.0.0.1', port });
  try {
    for (const url of ['/api/health', '/api/health?from=the-host']) {
      const health = await fetch(base + url);
      assert.deepEqual([health.status, health.headers.get('content-type'), health.headers.get('cache-control'), health.headers.get('connection')], [200, 'application/json; charset=utf-8', 'no-store', 'close'], url);
      assert.deepEqual(await health.json(), { ok: true, starting: true }, url);
    }
    const head = await fetch(`${base}/api/health`, { method: 'HEAD' });
    assert.deepEqual([head.status, await head.text()], [200, '']);

    // the API: the phone app reads 503 as "not reached yet" and looks again by itself
    for (const [method, url] of [['GET', '/api/public/config'], ['POST', '/api/auth/open-preview'], ['POST', '/api/health'], ['GET', '/api'], ['DELETE', '/api/me']]) {
      const r = await fetch(base + url, { method, ...(method === 'POST' ? { body: '{"workspace":"member"}', headers: { 'content-type': 'application/json' } } : {}) });
      assert.deepEqual([r.status, r.headers.get('retry-after'), r.headers.get('cache-control'), r.headers.get('content-type')], [503, '5', 'no-store', 'application/json; charset=utf-8'], `${method} ${url}`);
      assert.deepEqual(await r.json(), { error: { code: 'STARTING', message: 'The server is starting. Try again in a few seconds.' } }, `${method} ${url}`);
    }
    // a request that announces a large body is answered at once: the body is never waited for, nor read
    const announced = await raw(port, 'POST /api/auth/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 50000000\r\n\r\n{"email":');
    assert.match(announced, /^HTTP\/1\.1 503 Service Unavailable\r\n/);
    assert.match(announced, /"code":"STARTING"/);

    // every other address: a small page that says so and loads itself again: its one script, which the page's own
    // policy allows by its hash, asks this server's health check and nothing else (what it does with the answers:
    // the next test); without scripts, every five seconds. Nothing else runs and nothing else is fetched
    for (const url of ['/', '/portal/', '/login/coach', '/download', '/nothing.png']) {
      const page = await fetch(base + url);
      const text = await page.text();
      assert.deepEqual([page.status, page.headers.get('content-type'), page.headers.get('retry-after'), page.headers.get('cache-control')], [503, 'text/html; charset=utf-8', '5', 'no-store'], url);
      assert.ok(text.includes(`<noscript><meta http-equiv="refresh" content="5; url=${url}"></noscript>`), `${url}: without scripts, the same address again (more in the test after next)`);
      assert.equal((text.match(/refresh/g) ?? []).length, 1, 'no other way of loading again');
      assert.match(text, /<h1>Starting, about a minute<\/h1>/);
      const scripts = [...text.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
      assert.equal(scripts.length, 1, 'one script');
      assert.equal((text.match(/<script/gi) ?? []).length, 1, 'and no other script element');
      assert.equal(page.headers.get('content-security-policy'), `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(scripts[0]!).digest('base64')}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`, 'that script and only that script may run, and it may ask only this server');
      assert.deepEqual([...scripts[0]!.matchAll(/'(\/[^']*)'/g)].map((m) => m[1]), ['/api/health'], 'the one address the script asks');
      assert.doesNotMatch(text, /src=|href=|url\(|@import|https?:|\/\/|fetch\(|import\(|eval|new Function|innerHTML|document\.write/i, 'nothing else is fetched or run');
    }
    assert.equal(warm.answered(), 2 + 1 + 5 + 1 + 5);
  } finally {
    // closing: a connection that never sent a request does not hold it up, and the port is free at once
    const idle = net.connect(port, '127.0.0.1');
    await new Promise((resolve) => idle.on('connect', resolve));
    const t = Date.now();
    await warm.close();
    assert.ok(Date.now() - t < 1_000, `closing took ${Date.now() - t} ms`);
    await checkPort({ host: '127.0.0.1', port });
    idle.destroy();
  }
});

test('the "Starting" page loads itself again only once the server itself answers the health check', async () => {
  const port = await freePort();
  const warm = await openWarmUp({ host: '127.0.0.1', port });
  let script = '';
  try { script = /<script>([\s\S]*?)<\/script>/.exec(await (await fetch(`http://127.0.0.1:${port}/download`)).text())![1]!; } finally { await warm.close(); }
  /** The page's script in a browser of the test's own: its requests and timers wait for the test to answer them. */
  const run = (hash: string) => {
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const asked: Array<{ method: string; url: string; timeout: number; answer: (status: number, body: string) => void; fail: (how: 'onerror' | 'ontimeout') => void }> = [];
    const went: string[] = [];
    class FakeRequest {
      status = 0; responseText = ''; timeout = 0; method = ''; url = '';
      onload: (() => void) | null = null; onerror: (() => void) | null = null; ontimeout: (() => void) | null = null;
      open(method: string, url: string) { this.method = method; this.url = url; }
      send() { asked.push({ method: this.method, url: this.url, timeout: this.timeout, answer: (status, body) => { this.status = status; this.responseText = body; this.onload!(); }, fail: (how) => this[how]!() }); }
    }
    const location = { hash, href: `https://demo.example.org/download${hash}`, reload: () => went.push('reload'), replace: (url: string) => went.push(`replace ${url}`) };
    vm.runInNewContext(script, { XMLHttpRequest: FakeRequest, setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }), location, JSON });
    const tick = () => { const t = timers.shift(); assert.ok(t, 'the script asks again'); assert.equal(t.ms, 2000); t.fn(); return asked.at(-1)!; };
    return { tick, went, asked, timers };
  };
  const page = run('');
  // the warm-up's own answer, a refused or timed-out request, a gateway's error page, a page where JSON was expected:
  // the page stays and asks again two seconds later
  page.tick().answer(200, JSON.stringify({ ok: true, starting: true }));
  page.tick().fail('onerror');
  page.tick().fail('ontimeout');
  page.tick().answer(502, '<html><body>Bad Gateway</body></html>');
  page.tick().answer(503, JSON.stringify({ error: { code: 'STARTING' } }));
  page.tick().answer(200, '<!doctype html><title>Something else</title>');
  page.tick().answer(200, JSON.stringify({ ok: false }));
  assert.deepEqual(page.went, [], 'nothing loaded yet');
  // the server itself: the page is loaded again, with GET and in place (a page that answered a form is not sent again)
  page.tick().answer(200, JSON.stringify({ ok: true, mode: 'demo', version: '0.1.0' }));
  assert.deepEqual(page.went, ['replace https://demo.example.org/download']);
  assert.equal(page.timers.length, 0, 'and it stops asking');
  assert.ok(page.asked.every((a) => a.method === 'GET' && a.url === '/api/health' && a.timeout === 10_000), 'only GET /api/health, never waiting longer than ten seconds');
  // a page with a #part is loaded again as it is (going to the same address with a #part would only scroll)
  const part = run('#connect');
  part.tick().answer(200, JSON.stringify({ ok: true, mode: 'demo' }));
  assert.deepEqual(part.went, ['reload']);
});

test('without scripts, the "Starting" page goes again to the address it was asked for, without its #part, and never to another host', async () => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const warm = await openWarmUp({ host: '127.0.0.1', port });
  try {
    // what the request names (sent as it is, not as a browser would tidy it) → where the page goes again
    const cases: Array<[string, string]> = [
      ['/download', '/download'],
      ['/download?from=app&lang=en', '/download?from=app&amp;lang=en'],
      ['/portal/client/reports;x=1,(2)*!$:@~', '/portal/client/reports;x=1,(2)*!$:@~'],
      ['/a%20b/%zz', '/a%20b/%zz'],
      ['/x#frag', '/x'],
      ['/a"b<c>\'d`e\\f{g}|h^i', '/a%22b%3Cc%3E%27d%60e%5Cf%7Bg%7D%7Ch%5Ei'],
      ['//evil.example/x', '/'],
      ['/\\evil.example/x', '/'],
      ['http://evil.example/x', '/'],
      ['*', '/'],
    ];
    for (const [asked, again] of cases) {
      const answer = await raw(port, `GET ${asked} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
      assert.match(answer, /^HTTP\/1\.1 503 /, asked);
      const content = /<noscript><meta http-equiv="refresh" content="([^"]*)"><\/noscript>/.exec(answer)?.[1];
      assert.equal(content, `5; url=${again}`, asked);
      // as the browser reads it on that page, opened from a link with a #part: this server, and a page that is loaded
      // again rather than scrolled
      const target = new URL(again.replaceAll('&amp;', '&'), `${base}${asked.startsWith('/') ? asked.split('#')[0] : '/'}#connect`);
      assert.deepEqual([target.origin, target.hash], [base, ''], asked);
    }
    assert.equal(againAt(undefined), '/');
    assert.equal(againAt('/caf\u00e9/\u{1F600}'), '/caf%C3%A9/%F0%9F%98%80', 'anything beyond ASCII (a browser never sends it raw)');
  } finally {
    await warm.close();
  }
});

test('the warm-up listener hands its socket to the server: the port never closes, and closing the listener afterwards leaves the server alone', async () => {
  const port = await freePort();
  const at = { host: '127.0.0.1', port };
  const warm = await openWarmUp(at);
  let stop = false;
  const failures: string[] = [];
  const answers = { starting: 0, server: 0 };
  // fresh connections all the time, from four callers at once
  const ask = () => new Promise<void>((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', agent: false }, (res) => {
      let body = '';
      res.on('data', (d) => { body += String(d); });
      res.on('end', () => { if (body.includes('"starting":true')) answers.starting++; else if (body === 'the server') answers.server++; else failures.push(`${res.statusCode} ${body}`); resolve(); });
      res.on('error', (e) => { failures.push(String((e as NodeJS.ErrnoException).code ?? e)); resolve(); });
    });
    req.on('error', (e) => { failures.push(String((e as NodeJS.ErrnoException).code ?? e)); resolve(); });
  });
  const callers = Array.from({ length: 4 }, async () => { while (!stop) await ask(); });
  const server = http.createServer((_req, res) => res.end('the server'));
  try {
    await new Promise((resolve) => setTimeout(resolve, 200));
    // a busy moment just before, as the server's own set-up is: connections wait in the port's queue meanwhile
    const busy = Date.now() + 50;
    while (Date.now() < busy) { /* the thread is held */ }
    await warm.handOver(server, at);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await warm.close(); // nothing once the socket is the server's
    await warm.drain(); // nor this
    await new Promise((resolve) => setTimeout(resolve, 200));
    stop = true;
    await Promise.all(callers);
    assert.deepEqual(failures, [], 'no connection refused or cut, nothing but the two answers');
    assert.ok(answers.starting > 0 && answers.server > 0, JSON.stringify(answers));
    assert.deepEqual(server.address(), { address: '127.0.0.1', family: 'IPv4', port });
  } finally {
    stop = true;
    await Promise.all(callers);
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    await warm.close();
  }
  await checkPort(at); // the server's close frees the port

  // a server that is to listen elsewhere: the listener closes and the server opens its own port
  const elsewhere = { host: '127.0.0.1', port: await freePort() };
  const warm2 = await openWarmUp(at);
  const other = http.createServer((_req, res) => res.end('the server'));
  try {
    await warm2.handOver(other, elsewhere);
    await checkPort(at);
    assert.equal(await (await fetch(`http://127.0.0.1:${elsewhere.port}/`)).text(), 'the server');
  } finally {
    if (other.listening) await new Promise((resolve) => other.close(resolve));
    await warm2.close();
  }
});

/** A client in a process of its own (the test's thread is held meanwhile): it opens `count` connections at once and
 *  sends a health check on each, says in the file `flag` that it has sent them all, and prints the first line of each
 *  answer, with "starting" when the answer says so. */
const WAITING_CLIENT = `
const net = require('node:net');
const fs = require('node:fs');
const [port, count, flag] = process.argv.slice(1).map((a, i) => (i < 2 ? Number(a) : a));
let sent = 0;
const got = [];
for (let i = 0; i < count; i++) {
  let data = '';
  const s = net.connect(port, '127.0.0.1', () => s.write('GET /api/health HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\n\\r\\n', () => {
    if (++sent === count) setTimeout(() => fs.writeFileSync(flag, 'sent'), 50);
  }));
  s.on('data', (d) => { data += d; });
  s.on('error', (e) => { data += ' ' + e.code; });
  s.on('close', () => {
    got.push(data.split('\\r\\n')[0] + (data.includes('"starting":true') ? ' starting' : ''));
    if (got.length === count) console.log(JSON.stringify(got));
  });
}`;

test('between two steps of the server\'s set-up, the warm-up listener answers every request that waited meanwhile, and the set-up goes on at once when none waits', async () => {
  const port = await freePort();
  const warm = await openWarmUp({ host: '127.0.0.1', port });
  const flag = path.join(tempFolder(), 'sent');
  const client = launch(['-e', WAITING_CLIENT, String(port), '12', flag], { cwd: API_ROOT, env: cleanEnv({}) });
  try {
    // a step of the set-up holds this thread: twelve health checks arrive meanwhile and wait in the port's queue
    const until = Date.now() + 30_000;
    while (!fs.existsSync(flag)) if (Date.now() > until) assert.fail(`the client did not send its requests:\n${client.output()}`);
    const before = warm.answered();
    await warm.drain();
    assert.equal(warm.answered() - before, 12, 'every one is answered before the next step holds the thread again');
    assert.equal(await exitWithin(client, 10_000), 0, client.output());
    assert.deepEqual(JSON.parse(client.output().trim().split('\n').at(-1)!), Array.from({ length: 12 }, () => 'HTTP/1.1 200 OK starting'));
    // nothing waiting: the set-up goes on after a turn or two
    const t = Date.now();
    await warm.drain();
    assert.ok(Date.now() - t < 500, `an idle drain took ${Date.now() - t} ms`);
    assert.equal(warm.answered() - before, 12);
  } finally {
    await warm.close();
  }
});

test('the server\'s set-up stops for the warm-up listener between each of its steps, and a hosted start hands it the listener\'s drain', LIMIT, async () => {
  const dir = tempFolder();
  const port = await freePort();
  // the server started as api/hosted.ts starts it, with a stand-in for the warm-up listener that notes each turn
  const start = path.join(dir, 'start.mts');
  fs.writeFileSync(start, [
    `import { startServer } from ${JSON.stringify(pathToFileURL(path.join(API_ROOT, 'src', 'serve.ts')).href)};`,
    'let turns = 0;',
    'await startServer({',
    '  between: async () => { turns++; console.log(`[test] between ${turns}`); },',
    '  takeOver: async (server, at) => { console.log(`[test] take over after ${turns}`); await new Promise((resolve) => server.listen(at.port, at.host, resolve)); },',
    '});',
    "console.log('[test] started');",
  ].join('\n'));
  const proc = launch(['--import', 'tsx', start], { cwd: API_ROOT, env: cleanEnv({ HOST: '127.0.0.1', PORT: String(port), PUBLIC_ORIGIN: `http://127.0.0.1:${port}`, DATABASE_PATH: path.join(dir, 'bioptime.sqlite'), REPORTS_DIR: path.join(dir, 'reports'), ASSETS_DIR: path.join(dir, 'assets'), PRIVATE_FILES_DIR: path.join(dir, 'private') }) });
  await untilOutput(proc, /\[test\] started/, 120_000);
  // before the configuration and the database, before building the app, after it, and once it is ready
  assert.deepEqual(proc.output().split('\n').filter((l) => l.startsWith('[test] ')), ['[test] between 1', '[test] between 2', '[test] between 3', '[test] between 4', '[test] take over after 4', '[test] started']);
  const health = (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as Record<string, unknown>;
  assert.deepEqual([health.ok, 'starting' in health], [true, false]);
  assert.equal(await proc.stop(), 0, proc.output());
  // and a hosted start hands it the warm-up listener's own
  assert.match(fs.readFileSync(path.join(API_ROOT, 'src', 'hosted.ts'), 'utf8'), /await startServer\(\{ takeOver: \(server, at\) => warmUp\.handOver\(server, at\), between: \(\) => warmUp\.drain\(\) \}\);/);
});

test('a port that cannot be had is refused in one line, by the warm-up listener and by the check alike', async () => {
  const port = await freePort();
  const holder = net.createServer();
  await new Promise<void>((resolve) => holder.listen(port, '127.0.0.1', resolve));
  try {
    const busy = (e: unknown) => e instanceof Refusal && e.message === `port ${port} on 127.0.0.1 is already in use by another program: stop that program, or choose another PORT`;
    await assert.rejects(openWarmUp({ host: '127.0.0.1', port }), busy);
    await assert.rejects(checkPort({ host: '127.0.0.1', port }), busy);
  } finally { await new Promise((resolve) => holder.close(resolve)); }
  // an address that is not one of this computer's (192.0.2.1 is reserved for documentation)
  await assert.rejects(checkPort({ host: '192.0.2.1', port }), (e) => e instanceof Refusal && e.message === 'HOST=192.0.2.1 is not an address of this computer: set HOST to one of its addresses, or to 0.0.0.0 for all of them');
  // where the server will listen, read as the configuration reads it; no address when PORT is not a port
  assert.deepEqual(addressOf({}), { host: '127.0.0.1', port: 3000 });
  assert.deepEqual(addressOf({ HOST: '0.0.0.0', PORT: '10000' }), { host: '0.0.0.0', port: 10000 });
  for (const bad of ['0', '65536', 'eighty', '80.5', '-1']) assert.equal(addressOf({ PORT: bad }), null, bad);
  assert.equal(await checkPort(null), undefined, 'no address: nothing to check (the configuration names the setting)');
});

test('a hosted demo answers from its first second: "starting" while the data is prepared, then the server itself', LIMIT, async () => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = launch(['--import', 'tsx', 'src/hosted.ts'], { cwd: API_ROOT, env: cleanEnv({ HOST: '127.0.0.1', PORT: String(port), BIOPTIME_PROFILE: 'hosted', DATA_DIR: path.join(tempFolder(), 'data') }) });
  await untilOutput(proc, SEEDING);
  const health = await fetch(`${base}/api/health`);
  assert.deepEqual([health.status, await health.json()], [200, { ok: true, starting: true }]);
  const config = await fetch(`${base}/api/public/config`);
  assert.deepEqual([config.status, config.headers.get('retry-after'), ((await config.json()) as { error: { code: string } }).error.code], [503, '5', 'STARTING']);
  assert.equal((await fetch(`${base}/`)).status, 503);

  await untilListening(proc, base);
  const real = (await (await fetch(`${base}/api/health`)).json()) as Record<string, unknown>;
  assert.deepEqual([real.ok, real.mode, 'starting' in real], [true, 'demo', false]);
  assert.equal((await fetch(`${base}/api/public/config`)).status, 200);
  assert.equal(await proc.stop(), 0, proc.output());
  assert.match(proc.output(), /\[bioptime-start\] the data was prepared in \d+\.\d s; meanwhile the port answered \d+ requests? with "starting"/);
});

test('from its first answer on, a hosted start never refuses or cuts a connection, and its only 5xx answers are the warm-up\'s own', LIMIT, async () => {
  const port = await freePort();
  const proc = launch(['--import', 'tsx', 'src/hosted.ts'], { cwd: API_ROOT, env: cleanEnv({ HOST: '127.0.0.1', PORT: String(port), BIOPTIME_PROFILE: 'hosted', DATA_DIR: path.join(tempFolder(), 'data') }) });
  let ended = false;
  void proc.exit.then(() => { ended = true; });
  type Seen = { path: string; at: number; status?: number; code?: string; starting?: boolean; error?: string };
  const seen: Seen[] = [];
  // when each request was started, to a fraction of a millisecond: one started in the same millisecond as the first
  // that was answered, but before the port opened, did not start after it
  const t0 = performance.now();
  let serverSince = 0;
  /** One request on a connection of its own, as a browser, a phone or a host's health check opens them. */
  const once = (p: string) => new Promise<Seen>((resolve) => {
    const at = performance.now() - t0;
    const req = http.get({ host: '127.0.0.1', port, path: p, agent: false, timeout: 10_000 }, (res) => {
      let body = '';
      res.on('data', (d) => { body += String(d); });
      res.on('end', () => resolve({ path: p, at, status: res.statusCode, code: /"code":"([A-Z_]+)"/.exec(body)?.[1], starting: body.includes('"starting":true') || body.includes('<title>Bioptime is starting</title>') }));
      res.on('error', (e) => resolve({ path: p, at, error: String((e as NodeJS.ErrnoException).code ?? e) }));
    });
    req.on('timeout', () => req.destroy(new Error('no answer within ten seconds')));
    req.on('error', (e) => resolve({ path: p, at, error: String((e as NodeJS.ErrnoException).code ?? e) }));
  });
  // the host's health check, a page and the API, from the start until the server itself has answered for a while
  const watch = async (p: string, pause: number) => {
    while (!ended && !(serverSince && Date.now() - serverSince > 1_500) && performance.now() - t0 < 170_000) {
      const s = await once(p);
      seen.push(s);
      if (p === '/api/health' && s.status === 200 && !s.starting && !serverSince) serverSince = Date.now();
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  };
  await Promise.all([watch('/api/health', 3), watch('/', 20), watch('/api/public/config', 20)]);
  assert.ok(serverSince, `the server itself never answered:\n${proc.output()}`);
  const first = Math.min(...seen.filter((s) => s.status !== undefined).map((s) => s.at));
  const after = seen.filter((s) => s.at >= first);
  // the warm-up's own: 503 STARTING for the API, the "Starting" page for pages
  const warmUps = after.filter((s) => s.status === 503 && (s.path === '/' ? s.starting : s.code === 'STARTING'));
  const wrong = after.filter((s) => s.error !== undefined || (s.status! >= 500 && !warmUps.includes(s)));
  assert.deepEqual(wrong, [], `refused, cut or failed after the first answer (at ${first.toFixed(3)} ms):\n${proc.output()}`);
  assert.ok(warmUps.length > 0 && after.some((s) => s.path === '/api/health' && s.starting), 'the warm-up answered first');
  for (const p of ['/', '/api/public/config']) assert.ok(after.some((s) => s.path === p && s.status === 200), `then the server itself answered ${p}`);
  assert.equal(await proc.stop(), 0, proc.output());
});

/* As process 1 of a container: a new process-id namespace makes the started program process 1 in it, as `docker run`
   does. The stop is sent from outside, as the container runtime sends it. */
const unshare = ['--pid', '--fork', '--mount-proc', '--kill-child'];
const asProcessOne = process.platform === 'linux' && spawnSync('unshare', [...unshare, 'true']).status === 0;

/** The process id, on this side, of the program unshare started (unshare's only child). */
function childOf(pid: number): number | null {
  try { return Number(fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(/\s+/)[0]) || null; } catch { /* a kernel without that file */ }
  for (const entry of fs.readdirSync('/proc').filter((e) => /^\d+$/.test(e))) {
    try { if (new RegExp(`^PPid:\\s+${pid}$`, 'm').test(fs.readFileSync(`/proc/${entry}/status`, 'utf8'))) return Number(entry); } catch { /* it ended */ }
  }
  return null;
}

test('as process 1 of a container, a stop asked for during the first seed ends the process at once', { ...LIMIT, skip: !asProcessOne && 'needs unshare with a new process-id namespace (Linux, as root)' }, async () => {
  const port = await freePort();
  const proc = launchCommand('unshare', [...unshare, process.execPath, '--import', 'tsx', 'src/hosted.ts'], { cwd: API_ROOT, env: cleanEnv({ HOST: '127.0.0.1', PORT: String(port), BIOPTIME_PROFILE: 'hosted', DATA_DIR: path.join(tempFolder(), 'data') }) });
  await untilOutput(proc, SEEDING);
  const server = childOf(proc.pid);
  assert.ok(server, 'the program unshare started');
  assert.match(fs.readFileSync(`/proc/${server}/status`, 'utf8'), new RegExp(`^NSpid:\\s+${server}\\s+1$`, 'm'), 'it is process 1 in its namespace');
  const asked = Date.now();
  process.kill(server, 'SIGTERM'); // a process this test started (through unshare)
  const code = await exitWithin(proc, 30_000);
  const took = Date.now() - asked;
  assert.equal(code, 0, proc.output());
  assert.ok(took < 5_000, `the stop took ${took} ms`);
  assert.ok(proc.output().split('\n').includes(STOPPED), proc.output());
  assert.doesNotMatch(proc.output(), /bioptime-api|Server listening/);
});
