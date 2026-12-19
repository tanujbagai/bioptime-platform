/* The port of a hosted demo before its server is there (api/hosted/warmup.ts, api/hosted.ts). While the data is
   prepared the warm-up listener answers: the health check with "starting", the API with 503 STARTING and Retry-After,
   any page with a small page that reloads itself; it reads no request body, keeps no connection and leaves the port
   free when it closes. A port that cannot be had is refused in one line. Then the same as a real start: answers from
   the first second, the server itself once the data is ready, and a stop asked for during the seed that ends the
   process at once, also as process 1 of a container (where the kernel delivers a stop only to a program that has a
   handler for it; that part needs `unshare`, so Linux as root). */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { API_ROOT } from '../../src/config.js';
import { Refusal } from '../../src/hosted/environment.js';
import { addressOf, checkPort, openWarmUp } from '../../src/hosted/warmup.js';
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

    // every other address: a small page that says so and reloads itself; no script, nothing fetched from anywhere
    for (const url of ['/', '/portal/', '/login/coach', '/download', '/nothing.png']) {
      const page = await fetch(base + url);
      const text = await page.text();
      assert.deepEqual([page.status, page.headers.get('content-type'), page.headers.get('retry-after'), page.headers.get('cache-control')], [503, 'text/html; charset=utf-8', '5', 'no-store'], url);
      assert.match(text, /<meta http-equiv="refresh" content="5">/);
      assert.match(text, /<h1>Starting, about a minute<\/h1>/);
      assert.doesNotMatch(text, /<script|src=|href=|url\(|@import/i, 'nothing runs and nothing is fetched');
      assert.match(page.headers.get('content-security-policy') ?? '', /^default-src 'none'; style-src 'unsafe-inline';/);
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
