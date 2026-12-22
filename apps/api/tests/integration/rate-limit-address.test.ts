/* Every rate limit counts a caller as the preview gate and the body allowance count one (api/http/previewGate.ts
   addressKey): by IPv4 address, and by the /64 network of an IPv6 address, which a provider hands one customer whole.
   Changing addresses inside one /64 never starts a new count, however the address is written; another network, or
   another IPv4 address, has a count of its own. This holds for the 600-a-minute limit of the whole API and for each
   route's own limit (sign-in, registration). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from '../helpers.js';

let h: Awaited<ReturnType<typeof makeApp>>;
before(async () => { h = await makeApp({ env: { RATE_LIMITS: 'on' } }); });
after(async () => { await h.app.close(); h.db.close(); });

const post = (url: string, from: string, body: unknown) => h.app.inject({ method: 'POST', url, remoteAddress: from, headers: { 'content-type': 'application/json', 'x-bioptime-client': 'web' }, payload: JSON.stringify(body) });
const signIn = (from: string) => post('/api/auth/login', from, { email: 'nobody@example.com', password: 'not the password', workspace: 'member' });
/** A different address of the same /64 network each time, written in the ways an address can be written. */
const inNetwork = (prefix: string, i: number) => [`${prefix}::${(i + 1).toString(16)}`, `${prefix}:${(i * 7919).toString(16)}:0:0:${i.toString(16)}`, `${prefix}:ffff:${i.toString(16)}::1`][i % 3]!;

test('sign-in: twenty in ten minutes from one IPv6 /64, whichever of its addresses each comes from; another network counts on its own', async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 25; i++) statuses.push((await signIn(inNetwork('2001:db8:1:2', i))).statusCode);
  assert.deepEqual(statuses, [...Array<number>(20).fill(401), ...Array<number>(5).fill(429)]);
  // the same network written in full, with leading zeros and capitals: the same count
  assert.equal((await signIn('2001:0DB8:0001:0002:0000:0000:0000:00AB')).statusCode, 429);
  // the network beside it, and an IPv4 caller, have their own
  assert.equal((await signIn('2001:db8:1:3::1')).statusCode, 401);
  assert.equal((await signIn('198.51.100.7')).statusCode, 401);
});

test('IPv4: one address is one count, written plainly or as an IPv4 address inside IPv6; its neighbour counts on its own', async () => {
  for (let i = 0; i < 20; i++) assert.equal((await signIn(i % 2 ? '203.0.113.20' : '::ffff:203.0.113.20')).statusCode, 401, `attempt ${i + 1}`);
  assert.equal((await signIn('203.0.113.20')).statusCode, 429);
  assert.equal((await signIn('::ffff:203.0.113.20')).statusCode, 429);
  assert.equal((await signIn('203.0.113.21')).statusCode, 401);
});

test('registration: ten in ten minutes from one IPv6 /64', async () => {
  const termsVersion = (await h.app.inject({ method: 'GET', url: '/api/public/config', remoteAddress: '192.0.2.99' })).json().termsVersion as string;
  const register = (i: number) => post('/api/auth/register', inNetwork('2001:db8:5:6', i), { name: 'Rate Limit Tester', email: `rate.limit.${i}@example.com`, password: 'made-up-password-7', acceptTerms: true, acceptPrivacy: true, termsVersion });
  const statuses: number[] = [];
  for (let i = 0; i < 12; i++) statuses.push((await register(i)).statusCode);
  assert.deepEqual(statuses, [...Array<number>(10).fill(201), 429, 429]);
});

test('the whole API: 600 a minute from one IPv6 /64', async () => {
  const get = (from: string) => h.app.inject({ method: 'GET', url: '/api/public/config', remoteAddress: from });
  for (let i = 0; i < 600; i++) assert.equal((await get(inNetwork('2001:db8:9:a', i))).statusCode, 200, `request ${i + 1}`);
  assert.equal((await get(inNetwork('2001:db8:9:a', 600))).statusCode, 429);
  assert.equal((await get('2001:db8:9:b::1')).statusCode, 200, 'another network');
});
