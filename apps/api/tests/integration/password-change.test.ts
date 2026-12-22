/* POST /auth/password/change (review finding HC-A-02, 19 December 2026). Every call checks the current password with
   scrypt, which holds the server's only thread for tens of milliseconds, and the route had no limit of its own: one
   signed-in visitor could keep a server with a tenth of a CPU busy until its health check failed. Now:
   - the route has its own limit, like the other password routes: 10 in 10 minutes from one address, then 429;
   - a wrong current password counts toward the account's lockout exactly as a wrong sign-in password does (five lock
     the account for ten minutes, for this route and for signing in; a right one clears the count). Reaching that
     lockout this way needs a session of the account itself, so it is never easier than through the sign-in page,
     which needs only the email: a caller without a session is refused before anything is counted. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, client, DEMO, DEMO_PASSWORDS } from '../helpers.js';

const CHANGE = '/api/auth/password/change';
type Row = { failed_logins: number; locked_until: string | null };

test('the route has its own limit: from one address, the 11th change within ten minutes answers 429', async () => {
  const h = await makeApp({ env: { RATE_LIMITS: 'on' } });
  try {
    const c = client(h.app);
    await c.login(DEMO.member, DEMO_PASSWORDS.member);
    const answers: Array<[number, string | undefined]> = [];
    for (let i = 0; i < 11; i++) {
      const r = await c.post(CHANGE, { currentPassword: DEMO_PASSWORDS.member, newPassword: DEMO_PASSWORDS.member });
      answers.push([r.status, r.json.error?.code]);
    }
    assert.deepEqual(answers.slice(0, 10), Array(10).fill([200, undefined]), 'ten changes go through');
    assert.deepEqual(answers[10], [429, 'RATE_LIMITED'], 'the eleventh is refused');
  } finally { await h.app.close(); h.db.close(); }
});

test('a wrong current password counts toward the account lockout: after five, even the right one waits, and so does signing in', async () => {
  const h = await makeApp();
  try {
    const row = () => h.db.get<Row>('SELECT failed_logins, locked_until FROM users WHERE email = ?', [DEMO.member2])!;
    const c = client(h.app);
    await c.login(DEMO.member2, DEMO_PASSWORDS.member);
    const change = (current: string) => c.post(CHANGE, { currentPassword: current, newPassword: 'Another-long-password-7' });
    for (let i = 1; i <= 5; i++) {
      const r = await change(`wrong-password-${i}`);
      assert.deepEqual([r.status, r.json.error?.code], [401, 'INVALID_CREDENTIALS'], `wrong attempt ${i}`);
      assert.equal(row().failed_logins, i, `attempt ${i} counted`);
    }
    assert.ok(row().locked_until, 'the fifth locks the account');
    const locked = await change(DEMO_PASSWORDS.member);
    assert.deepEqual([locked.status, locked.json.error?.code], [429, 'RATE_LIMITED'], 'while locked, the right password waits too');
    assert.equal(row().failed_logins, 5, 'an attempt while locked is not looked at, so not counted');
    const signIn = await client(h.app).post('/api/auth/login', { email: DEMO.member2, password: DEMO_PASSWORDS.member, workspace: 'member' });
    assert.equal(signIn.status, 429, 'the same lockout as the sign-in page');
    const audited = h.db.get<{ n: number }>("SELECT COUNT(*) n FROM audit_events WHERE action = 'auth.password_change_failed'")!.n;
    assert.equal(audited, 5, 'each wrong current password is audited, as a failed sign-in is');
    // ten minutes later
    h.db.run('UPDATE users SET locked_until = ? WHERE email = ?', [new Date(Date.now() - 1000).toISOString(), DEMO.member2]);
    assert.equal((await change(DEMO_PASSWORDS.member)).status, 200, 'once the lock has passed, the right password works');
    assert.deepEqual({ ...row() }, { failed_logins: 0, locked_until: null }, 'and clears the count');
  } finally { await h.app.close(); h.db.close(); }
});

test('a right current password clears the count, as a right sign-in does', async () => {
  const h = await makeApp();
  try {
    const c = client(h.app);
    await c.login(DEMO.memberNoCoach, DEMO_PASSWORDS.member);
    const change = (current: string) => c.post(CHANGE, { currentPassword: current, newPassword: DEMO_PASSWORDS.member });
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 4; i++) assert.equal((await change(`wrong-${round}-${i}`)).status, 401);
      assert.equal((await change(DEMO_PASSWORDS.member)).status, 200, `round ${round}: four wrong ones lock nothing, the right one goes through`);
    }
  } finally { await h.app.close(); h.db.close(); }
});

test('without a session of the account the route answers 401 and counts nothing', async () => {
  const h = await makeApp();
  try {
    for (let i = 0; i < 6; i++) assert.equal((await client(h.app).post(CHANGE, { currentPassword: `wrong-${i}`, newPassword: 'Another-long-password-7' })).status, 401);
    const counted = h.db.get<{ n: number }>('SELECT COALESCE(SUM(failed_logins), 0) n FROM users')!.n;
    assert.equal(counted, 0, 'no account was charged');
  } finally { await h.app.close(); h.db.close(); }
});
