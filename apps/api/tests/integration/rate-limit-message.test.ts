/* A request refused by a rate limit is told truly how long to wait. The message is worked out from the limiter's own
   wait, as Retry-After is, so a route limited per ten minutes no longer says "a minute" while Retry-After says 600
   seconds. The answer keeps its shape: 429 { error: { code: 'RATE_LIMITED', message } }. */
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, client } from '../helpers.js';

let h: Awaited<ReturnType<typeof makeApp>>;
before(async () => { h = await makeApp({ env: { RATE_LIMITS: 'on' } }); });
after(async () => { mock.timers.reset(); await h.app.close(); h.db.close(); });

type Refusal = { status: number; json: Record<string, unknown> & { error?: { code: string; message: string } }; headers: Record<string, unknown> };

/** Checks the shape of a rate-limit refusal and returns [seconds in Retry-After, the message]. */
function refusal(r: Refusal): [number, string] {
  assert.equal(r.status, 429);
  assert.deepEqual(Object.keys(r.json), ['error']);
  assert.deepEqual(Object.keys(r.json.error!), ['code', 'message']);
  assert.equal(r.json.error!.code, 'RATE_LIMITED');
  return [Number(r.headers['retry-after']), r.json.error!.message];
}

test('a route limited per ten minutes says how many minutes are left, as Retry-After does in seconds', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const visitor = client(h.app);
    const forgot = () => visitor.post('/api/auth/password/forgot', { email: 'nobody@example.com' }); // 5 in 10 minutes
    for (let i = 0; i < 5; i++) assert.equal((await forgot()).status, 200);
    const [wait, message] = refusal(await forgot());
    assert.equal(wait, 600);
    assert.equal(message, 'Too many requests. Try again in 10 minutes.');
    // four and a half minutes later the limiter's wait is five and a half minutes: the message rounds up
    mock.timers.tick(270_000);
    const [later, laterMessage] = refusal(await forgot());
    assert.equal(later, 330);
    assert.equal(laterMessage, 'Too many requests. Try again in 6 minutes.');
    // and once the ten minutes are over the route answers again
    mock.timers.tick(330_000);
    assert.equal((await forgot()).status, 200);
  } finally { mock.timers.reset(); }
});

test('a route limited per minute says a minute', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const visitor = client(h.app);
    const token = () => visitor.post('/api/files/fil_00000000000000/token'); // 120 in a minute; counted before the sign-in check
    for (let i = 0; i < 120; i++) assert.equal((await token()).status, 401);
    const [wait, message] = refusal(await token());
    assert.equal(wait, 60);
    assert.equal(message, 'Too many requests. Try again in a minute.');
    mock.timers.tick(45_000);
    const [later, laterMessage] = refusal(await token());
    assert.equal(later, 15);
    assert.equal(laterMessage, 'Too many requests. Try again in a minute.');
  } finally { mock.timers.reset(); }
});
