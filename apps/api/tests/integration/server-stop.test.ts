/* A stop ends the server (api/server.ts) within about two seconds, with exit code 0, on every way it is started: the
   ordinary server, the hosted profile and the desktop profile (api/hosted.ts). A browser or a host's proxy opens
   connections ahead of time and may never send a request on them; Node counts such a connection as active, so a stop
   that waits for every connection to end waited for ever, and a host's SIGTERM ended in its SIGKILL before the
   database was closed. A request under way when the stop is asked for still gets its answer, and a second SIGTERM or
   SIGINT during the stop changes nothing. (A stop asked for while a hosted start still prepares its data:
   tests/integration/hosted-start.test.ts.) */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { API_ROOT } from '../../src/config.js';
import { cleanEnv, cleanup, exitWithin, freePort, launch, tempFolder, untilListening } from '../hostedHarness.js';

after(cleanup);

/** A connection on which nothing is ever sent, as a browser or a proxy opens one ahead of time. */
async function unusedConnection(port: number): Promise<net.Socket> {
  const socket = net.connect(port, '127.0.0.1');
  await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  socket.on('error', () => { /* the server ends it */ });
  return socket;
}

/** A request under way: its headers are sent now, its body only once finish() is called. Resolves with the status
 *  line of the answer, or '' when the connection ends without one. */
async function requestUnderWay(port: number): Promise<{ finish: () => void; answer: Promise<string> }> {
  const socket = await unusedConnection(port);
  const body = JSON.stringify({ email: 'nobody@example.com' });
  let received = '';
  socket.on('data', (d) => { received += String(d); });
  const answer = new Promise<string>((resolve) => socket.once('close', () => resolve(received.split('\r\n')[0] ?? '')));
  socket.write(`POST /api/auth/login HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nX-Bioptime-Client: web\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n`);
  await new Promise((resolve) => setTimeout(resolve, 300)); // the headers have arrived: the request is under way
  return { finish: () => { socket.write(body); }, answer };
}

const STARTS: Array<[string, (dir: string) => Record<string, string>]> = [
  ['the ordinary server', (dir) => ({ DATABASE_PATH: path.join(dir, 'bioptime.sqlite'), REPORTS_DIR: path.join(dir, 'reports'), ASSETS_DIR: path.join(dir, 'assets'), PRIVATE_FILES_DIR: path.join(dir, 'private') })],
  ['the hosted profile', (dir) => ({ BIOPTIME_PROFILE: 'hosted', DATA_DIR: dir })],
  ['the desktop profile', (dir) => ({ BIOPTIME_PROFILE: 'desktop', DATA_DIR: dir })],
];

test('a stop ends the server within three seconds with exit code 0, though a client holds a connection it never used; a request under way gets its answer and a second signal changes nothing', { timeout: 240_000 }, async () => {
  await Promise.all(STARTS.map(async ([name, vars]) => {
    const port = await freePort();
    const proc = launch(['--import', 'tsx', 'src/hosted.ts'], { cwd: API_ROOT, env: cleanEnv({ HOST: '127.0.0.1', PORT: String(port), PUBLIC_ORIGIN: `http://127.0.0.1:${port}`, ...vars(tempFolder()) }) });
    await untilListening(proc, `http://127.0.0.1:${port}`, 180_000);
    await unusedConnection(port);
    const underWay = await requestUnderWay(port);
    const asked = Date.now();
    proc.signal('SIGTERM');
    setTimeout(() => { proc.signal('SIGTERM'); proc.signal('SIGINT'); }, 200);
    setTimeout(() => underWay.finish(), 400);
    const code = await exitWithin(proc, 3_000);
    const took = Date.now() - asked;
    assert.equal(code, 0, `${name}:\n${proc.output()}`);
    assert.match(await underWay.answer, /^HTTP\/1\.1 400 /, `${name}: the request under way was answered`);
    assert.doesNotMatch(proc.output(), /stopped \(SIGTERM\) before the server started/, `${name}: the server's own stop ran`);
    assert.ok(took < 3_000, `${name}: the stop took ${took} ms`);
  }));
});
