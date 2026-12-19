/* Request bodies (review findings HC-A-01 and HC-OPS-01, 19 December 2026): a host with 512 MB was killed by one
   address sending large bodies, with or without a session, because the server read every body whole before it looked
   at the caller and nothing bounded how many it held at once. Now:
   - a caller who may not use an upload route (no session, or the wrong role) gets the answer before the server reads
     the body, on each of the five routes that take more than the 1 MiB default;
   - a caller who may use it is not answered early, and the largest photo still goes through, two at once included;
   - the bodies the server holds at once are bounded: 16 MiB per address and 32 MiB in all, counted as the bytes arrive;
     one that does not fit is answered 429 SERVER_BUSY with Retry-After (never 502, 503 or 504), and the bytes come
     back when a connection ends or an answer has gone;
   - a connection that announces a body and sends none of it holds nothing, so idle connections refuse nobody;
   - the server stops waiting for a request after ten minutes (minutes, so a 7.5 MB photo from a slow phone connection
     still arrives);
   - with the preview gate on, a stranger's upload is refused before its body is read.
   A real listening server, because the point is what happens while a body is still arriving. Addresses come from
   X-Forwarded-For (TRUST_PROXY names the test's own loopback address), so the test can stand for several visitors. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import Fastify from 'fastify';
import { makeApp, DEMO, DEMO_PASSWORDS } from '../helpers.js';
import { routes as registeredRoutes } from '../../src/http/openapi.js';
import { BodyBudget, registerBodyBudget } from '../../src/http/bodyBudget.js';
import { AppError } from '../../src/lib/errors.js';

const MiB = 1024 * 1024;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** An answer read off a connection; `size` is how many bytes of the connection it took. */
type Answer = { status: number; headers: Record<string, string>; body: string; size: number };
type Harness = Awaited<ReturnType<typeof makeApp>>;

let h: Harness;
let port = 0;
const sockets: net.Socket[] = [];
before(async () => {
  h = await makeApp({ env: { TRUST_PROXY: '127.0.0.1' } });
  await h.app.listen({ host: '127.0.0.1', port: 0 });
  port = (h.app.server.address() as net.AddressInfo).port;
});
after(async () => {
  for (const s of sockets) s.destroy();
  await h.app.close();
  h.db.close();
});

/** The first complete answer in what a connection received so far, or null. */
function parseAnswer(raw: Buffer): Answer | null {
  const end = raw.indexOf('\r\n\r\n');
  if (end < 0) return null;
  const lines = raw.subarray(0, end).toString('latin1').split('\r\n');
  const headers: Record<string, string> = {};
  for (const line of lines.slice(1)) { const i = line.indexOf(':'); headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim(); }
  const length = Number(headers['content-length'] ?? 0);
  if (raw.length < end + 4 + length) return null;
  return { status: Number(/^HTTP\/1\.1 (\d{3})/.exec(lines[0] ?? '')?.[1]), headers, body: raw.subarray(end + 4, end + 4 + length).toString('utf8'), size: end + 4 + length };
}

/** Opens a connection to `toPort`, sends a POST announcing a body of `length` bytes and the first part of it, and keeps
 *  the connection open. answer(ms) is the first answer, or null when none came within ms; rest() sends more;
 *  received() is everything the connection has received so far. */
function startBody(path: string, opts: { length: number; first: Buffer; from: string; headers?: Record<string, string>; toPort?: number }) {
  const socket = net.connect({ host: '127.0.0.1', port: opts.toPort ?? port });
  sockets.push(socket);
  socket.on('error', () => { /* the server may close it; the answer (or its absence) is what the tests read */ });
  let raw = Buffer.alloc(0);
  const answered = new Promise<Answer>((resolve) => {
    socket.on('data', (d: Buffer) => { raw = Buffer.concat([raw, d]); const a = parseAnswer(raw); if (a) resolve(a); });
  });
  const head = [`POST ${path} HTTP/1.1`, 'Host: 127.0.0.1', 'Content-Type: application/json', 'X-Bioptime-Client: web', `X-Forwarded-For: ${opts.from}`,
    `Content-Length: ${opts.length}`, ...Object.entries(opts.headers ?? {}).map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n');
  socket.write(head);
  socket.write(opts.first);
  return {
    socket,
    answer: (ms: number) => Promise.race([answered, sleep(ms).then(() => null)]),
    rest: (more: Buffer) => new Promise<void>((resolve) => socket.write(more, () => resolve())),
    received: () => raw,
  };
}

/** The opening of a JSON body (spaces are valid JSON whitespace), for bodies that are never finished. */
const opening = (bytes: number) => Buffer.alloc(bytes, 0x20);

async function bearer(email: string, password: string, workspace: 'member' | 'admin' = 'member'): Promise<string> {
  const r = await h.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json', 'x-bioptime-client': 'mobile' }, payload: JSON.stringify({ email, password, workspace }) });
  const token = (r.json() as { session?: { token?: string } }).session?.token;
  assert.ok(token, `a session for ${email}: ${r.body.slice(0, 200)}`);
  return token;
}

/** The id of a conversation the member with `token` takes part in. */
async function conversationOf(token: string): Promise<string> {
  const list = await h.app.inject({ method: 'GET', url: '/api/conversations', headers: { authorization: `Bearer ${token}`, 'x-bioptime-client': 'mobile' } });
  const id = /cnv_[a-z0-9]{14}/.exec(list.body)?.[0];
  assert.ok(id, 'the member has a conversation');
  return id;
}

/** A message attachment as the phone app sends it: the largest file the route takes (5 MB, a PNG by its first bytes). */
function largestAttachment(): Buffer {
  const png = Buffer.alloc(5 * MiB - 16, 0x41);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(png, 0);
  return Buffer.from(JSON.stringify({ dataBase64: png.toString('base64'), filename: 'big.png' }));
}

const UPLOADS: Array<[string, number]> = [
  ['/api/admin/assets', 4.5 * MiB], ['/api/conversations/cnv_00000000000000/attachments', 7.5 * MiB], ['/api/me/meal-logs/mlg_00000000000000/photo', 6 * MiB],
  ['/api/me/progress/photos', 7.5 * MiB], ['/api/admin/imports', 3 * MiB],
];

test('a caller who may not use an upload route gets the answer before the server reads the body', async () => {
  for (const [path, limit] of UPLOADS) {
    const r = startBody(path, { length: limit - 1000, first: opening(64 * 1024), from: '198.51.100.1' });
    const a = await r.answer(3000);
    assert.ok(a, `${path}: answered while almost all of the body was still to come`);
    assert.equal(a.status, 401, `${path}: ${a.body}`);
    assert.equal((JSON.parse(a.body) as { error: { code: string } }).error.code, 'UNAUTHORISED', path);
    r.socket.destroy();
  }
  // signed in, but not allowed: a member on the two administrator routes
  const member = await bearer(DEMO.member, DEMO_PASSWORDS.member);
  for (const [path, limit] of UPLOADS.filter(([p]) => p.startsWith('/api/admin/'))) {
    const r = startBody(path, { length: limit - 1000, first: opening(64 * 1024), from: '198.51.100.2', headers: { Authorization: `Bearer ${member}` } });
    const a = await r.answer(3000);
    assert.ok(a, `${path}: a member is answered before the body is read`);
    assert.equal(a.status, 403, `${path}: ${a.body}`);
    r.socket.destroy();
  }
});

test('a caller who may use the route is not answered early, and the largest attachment arrives as before (two at once too)', async () => {
  const token = await bearer(DEMO.member, DEMO_PASSWORDS.member);
  const conversation = await conversationOf(token);
  const body = largestAttachment();
  assert.ok(body.length > 6.9 * 1000 * 1000 && body.length <= 7.5 * MiB, `the body is near the route's limit (${body.length} bytes)`);
  const two = [0, 1].map(() => startBody(`/api/conversations/${conversation}/attachments`, { length: body.length, first: body.subarray(0, 64 * 1024), from: '198.51.100.3', headers: { Authorization: `Bearer ${token}` } }));
  for (const r of two) assert.equal(await r.answer(1500), null, 'no answer while the body is still arriving');
  await Promise.all(two.map((r) => r.rest(body.subarray(64 * 1024))));
  for (const r of two) {
    const a = await r.answer(30_000);
    assert.equal(a?.status, 201, `stored: ${a?.body.slice(0, 200)}`);
    r.socket.destroy();
  }
});

test('the bodies held at once are bounded, 16 MiB per address and 32 MiB in all: what does not fit is answered 429', async () => {
  // /api/notifications/read takes the default 1 MiB and, like every route without a raised limit, reads the body before
  // it looks at the session: the reviewers' route for this. Each body is first sent whole but for its last 2 KiB, so its
  // bytes stay held; sixteen of them fit into one address (16 MiB less 32 KiB), a seventeenth does not
  const ending = Buffer.concat([opening(2048 - 2), Buffer.from('{}')]);
  const open = (from: string) => startBody('/api/notifications/read', { length: MiB, first: opening(MiB - 2048), from });
  const first = Array.from({ length: 20 }, () => open('198.51.100.10'));
  await sleep(3000);
  // a second address has its own 16 MiB, which fills the server's 32 MiB
  const second = Array.from({ length: 16 }, () => open('198.51.100.11'));
  await sleep(1500);
  // a third address, with nothing of its own in flight, finds the server full: answered at once, its body unread
  const third = startBody('/api/notifications/read', { length: MiB, first: opening(64 * 1024), from: '198.51.100.12' });
  const full = await third.answer(3000);
  assert.deepEqual([full?.status, full?.headers['retry-after'], full && (JSON.parse(full.body) as { error: { code: string } }).error.code], [429, '10', 'SERVER_BUSY'], 'the server is full');
  third.socket.destroy();
  // every body now ends: those that were held are read and answered by the route (no session: 401), the others 429
  for (const r of [...first, ...second]) void r.rest(ending);
  const answersOf = async (bodies: typeof first) => (await Promise.all(bodies.map((r) => r.answer(10_000)))).map((a) => a && { status: a.status, code: (JSON.parse(a.body) as { error: { code: string } }).error.code, retryAfter: a.headers['retry-after'] });
  const tally = (answers: Awaited<ReturnType<typeof answersOf>>) => answers.reduce<Record<string, number>>((n, a) => { const key = a ? `${a.status} ${a.code}${a.retryAfter ? ` retry-after ${a.retryAfter}` : ''}` : 'none'; n[key] = (n[key] ?? 0) + 1; return n; }, {});
  assert.deepEqual(tally(await answersOf(first)), { '401 UNAUTHORISED': 16, '429 SERVER_BUSY retry-after 10': 4 }, 'the first address: sixteen held, four refused');
  assert.deepEqual(tally(await answersOf(second)), { '401 UNAUTHORISED': 16 }, 'the second address: all sixteen held');
  // every answer has gone, so every byte is free again: the third address and the first are taken as before
  await sleep(300);
  const again = [open('198.51.100.12'), open('198.51.100.10')];
  for (const r of again) void r.rest(ending);
  assert.deepEqual(tally(await answersOf(again)), { '401 UNAUTHORISED': 2 }, 'room again');
  for (const r of [...first, ...second, ...again]) r.socket.destroy();
});

test('a connection that announces a body and sends none of it holds nothing: forty-eight of them do not stop a sign-in', async () => {
  // what a stranger who read the code would try first: announce 1 MiB on every connection, send nothing, and so keep the
  // whole allowance for nothing (three addresses, sixteen connections each). Only bytes that have arrived count
  const idle = ['198.51.100.40', '198.51.100.41', '198.51.100.42'].flatMap((from) => Array.from({ length: 16 }, () => startBody('/api/notifications/read', { length: MiB, first: Buffer.alloc(0), from })));
  assert.deepEqual((await Promise.all(idle.map((r) => r.answer(1500)))).filter(Boolean), [], 'none is answered: each waits for its body');
  const signIn = (from: string) => fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bioptime-client': 'web', 'x-forwarded-for': from }, body: JSON.stringify({ email: DEMO.member, password: DEMO_PASSWORDS.member, workspace: 'member' }) });
  for (const from of ['198.51.100.43', '198.51.100.40']) {
    const r = await signIn(from);
    assert.equal(r.status, 200, `a sign-in from ${from}: ${(await r.text()).slice(0, 200)}`);
  }
  // and an attachment of the largest size still fits, from an address of its own
  const token = await bearer(DEMO.member, DEMO_PASSWORDS.member);
  const attachment = startBody(`/api/conversations/${await conversationOf(token)}/attachments`, { length: 7 * MiB, first: opening(64 * 1024), from: '198.51.100.44', headers: { Authorization: `Bearer ${token}` } });
  assert.equal(await attachment.answer(1500), null, 'not refused: the idle connections hold nothing');
  attachment.socket.destroy();
  for (const r of idle) r.socket.destroy();
});

test('the count itself, on a server of its own with small allowances: only what has arrived counts, and a body with a part that does not fit is dropped and refused', async () => {
  const KiB = 1024;
  const budget = new BodyBudget(64 * KiB, 96 * KiB);
  const own = Fastify({ bodyLimit: 64 * KiB });
  own.setErrorHandler((err, _req, reply) => (err instanceof AppError ? reply.code(err.status).send(err.toJSON()) : reply.code(500).send({ error: { code: 'OTHER' } })));
  registerBodyBudget(own, budget);
  own.post('/in', async (req) => ({ bytes: Buffer.byteLength(JSON.stringify(req.body)) }));
  own.get('/ping', async () => ({ ok: true }));
  await own.listen({ host: '127.0.0.1', port: 0 });
  const toPort = (own.server.address() as net.AddressInfo).port;
  const send = (length: number, first: Buffer) => startBody('/in', { length, first, from: 'one address', toPort });
  /** Waits until the server holds `bytes` (it counts a part once it has arrived). */
  const holds = async (bytes: number, why: string) => {
    for (let i = 0; i < 500 && budget.inFlight().bytes !== bytes; i++) await sleep(10);
    assert.equal(budget.inFlight().bytes, bytes, why);
  };
  try {
    const a = send(40 * KiB, opening(30 * KiB));
    await holds(30 * KiB, 'what has arrived of a body');
    const b = send(30 * KiB, Buffer.alloc(0));
    await sleep(300);
    assert.equal(await b.answer(10), null, 'a body announced and not yet sent is waited for');
    assert.deepEqual(budget.inFlight(), { bytes: 30 * KiB, addresses: 1 }, 'and holds nothing');
    const c = send(40 * KiB, opening(KiB));
    const atOnce = await c.answer(3000);
    assert.deepEqual([atOnce?.status, atOnce?.headers['retry-after']], [429, '10'], '40 KiB announced with 34 KiB left: refused at once');
    await holds(30 * KiB, 'a body refused at once took nothing');
    await a.rest(opening(9 * KiB));
    await holds(39 * KiB, 'a body grows as it arrives');
    // 30 KiB with 25 KiB left: the part that does not fit is refused and what the body took comes back at once; the
    // rest is read and dropped, and the answer comes when the body has ended, so a caller that is still sending loses
    // nothing (Fastify closes the connection after a body it could not read)
    await b.rest(opening(26 * KiB));
    assert.equal(await b.answer(300), null, 'no answer while the body is still arriving');
    await holds(39 * KiB, 'what the refused body had taken came back at once');
    await b.rest(opening(4 * KiB));
    const midway = await b.answer(3000);
    assert.deepEqual([midway?.status, midway?.headers['retry-after'], midway?.headers.connection, midway && (JSON.parse(midway.body) as { error: { code: string } }).error.code], [429, '10', 'close', 'SERVER_BUSY'], 'refused once it has ended');
    await holds(39 * KiB, 'the dropped rest took nothing');
    // a new connection is answered as before
    const ping = await fetch(`http://127.0.0.1:${toPort}/ping`);
    assert.deepEqual([ping.status, await ping.text()], [200, '{"ok":true}']);
    // a connection that closes half-way gives back what it held
    const d = send(20 * KiB, opening(10 * KiB));
    await holds(49 * KiB, 'another body');
    d.socket.destroy();
    await holds(39 * KiB, 'given back when its connection closed');
    // the first body ends: it is read whole and answered, and gives back everything
    await a.rest(Buffer.concat([opening(KiB - 2), Buffer.from('{}')]));
    const whole = await a.answer(3000);
    assert.deepEqual([whole?.status, whole?.body], [200, '{"bytes":2}']);
    await holds(0, 'nothing held once every answer has gone');
    assert.deepEqual(budget.inFlight(), { bytes: 0, addresses: 0 });
  } finally {
    for (const s of sockets) s.destroy();
    await own.close();
  }
});

test('a body that was read and answered gives its bytes back: forty bodies of 1 MiB in a row from one address', async () => {
  const body = Buffer.from(`{"a":"${'x'.repeat(MiB - 8)}"}`);
  assert.equal(body.length, MiB);
  const statuses: number[] = [];
  for (let i = 0; i < 40; i++) {
    const r = await fetch(`http://127.0.0.1:${port}/api/notifications/read`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bioptime-client': 'web', 'x-forwarded-for': '198.51.100.20' }, body });
    await r.arrayBuffer();
    statuses.push(r.status);
  }
  assert.deepEqual([...new Set(statuses)], [401], 'every one answered by the route (no session), none refused for room');
});

test('the server waits at most ten minutes for a whole request: a body that stops arriving gives its bytes back then', () => {
  assert.equal(h.app.server.requestTimeout, 10 * 60 * 1000);
});

test('the largest body any route takes fits twice into what one address may have in flight', () => {
  const limits = registeredRoutes().map((r) => (r as { bodyLimit?: number }).bodyLimit ?? 0);
  const largest = Math.max(...limits);
  assert.equal(largest, 7.5 * MiB, 'the photo and attachment routes (5 MB files, base64 in JSON)');
  assert.ok(largest * 2 <= 16 * MiB);
});

test('with the preview gate on, a stranger\'s upload is refused before its body is read', async () => {
  const gated = await makeApp({ env: { PREVIEW_GATE_PASSWORD: 'a long enough gate password' } });
  await gated.app.listen({ host: '127.0.0.1', port: 0 });
  try {
    const r = startBody('/api/me/progress/photos', { length: 7 * MiB, first: opening(64 * 1024), from: '198.51.100.30', toPort: (gated.app.server.address() as net.AddressInfo).port });
    const a = await r.answer(3000);
    assert.ok(a, 'answered before the body was read');
    assert.equal(a.status, 401);
    assert.equal((JSON.parse(a.body) as { error: { code: string } }).error.code, 'GATE_EXPIRED');
    r.socket.destroy();
  } finally {
    await gated.app.close();
    gated.db.close();
  }
});
