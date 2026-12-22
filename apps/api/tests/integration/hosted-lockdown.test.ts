/* The staff lockdown of a hosted demo (api/hosted/staff.ts) and the guards beside it (api/hosted/prepare.ts, and the
   published-password check of api/hosted/environment.ts). After the lockdown no password that README.md or the seed
   publishes signs in to an administrator or owner account, with or without a code from the published authenticator
   key; with DEMO_ADMIN_PASSWORD the chosen password does, and only with a code. Members and coaches, whose workspaces
   the shared link opens anyway, are left as seeded. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeApp, client, DEMO, DEMO_PASSWORDS, DEMO_MFA_SECRET, userId } from '../helpers.js';
import { publishedCredentials } from '../hostedHarness.js';
import { totpCode, verifyPassword, sha256 } from '../../src/lib/crypto.js';
import { lockStaffAccounts } from '../../src/hosted/staff.js';
import { removeUploads } from '../../src/hosted/prepare.js';
import { isPublishedPassword } from '../../src/hosted/environment.js';

type App = Awaited<ReturnType<typeof makeApp>>;
let h: App;
before(async () => { h = await makeApp(); });
after(async () => { await h.app.close(); h.db.close(); });

/** The four seeded staff accounts with the password the README gives each. */
const STAFF: Array<[string, string]> = [[DEMO.admin, DEMO_PASSWORDS.admin], [DEMO.owner, DEMO_PASSWORDS.owner], ['rohan@demo.bioptime.test', DEMO_PASSWORDS.rohan], ['avinash@demo.bioptime.test', DEMO_PASSWORDS.avinash]];
const CHOSEN = 'the operators own passphrase 7';

type StaffRow = { email: string; password_hash: string; failed_logins: number; locked_until: string | null; mfa_enabled: number; mfa_secret: string | null };
const staffRows = () => h.db.all<StaffRow>("SELECT email, password_hash, failed_logins, locked_until, mfa_enabled, mfa_secret FROM users WHERE role IN ('admin', 'owner') ORDER BY email");
const othersRows = () => h.db.all<{ email: string; password_hash: string | null; updated_at: string }>("SELECT email, password_hash, updated_at FROM users WHERE role NOT IN ('admin', 'owner') ORDER BY email");
const signIn = (email: string, password: string, code?: string) => client(h.app).post('/api/auth/login', { email, password, workspace: 'admin', ...(code === undefined ? {} : { mfaCode: code }) });

test('before the lockdown the published staff credentials sign in (so the refusals below mean something)', async () => {
  assert.deepEqual(staffRows().map((r) => r.email), STAFF.map(([email]) => email).sort(), 'the seed has exactly these four administrator and owner accounts');
  for (const [email, password] of STAFF) {
    const r = await signIn(email, password, totpCode(DEMO_MFA_SECRET));
    assert.equal(r.status, 200, `${email}: ${JSON.stringify(r.json)}`);
  }
  assert.ok(publishedCredentials().length >= 7, 'the six passwords and the authenticator key are found');
  for (const [, password] of STAFF) assert.ok(publishedCredentials().includes(password));
});

test('lockdown without a password: no published credential opens a staff account, sessions and reset links end, the lockout is cleared', async () => {
  // a signed-in owner, a locked administrator, a reset link and a half-finished authenticator set-up from before
  const owner = client(h.app);
  await owner.login(DEMO.owner, DEMO_PASSWORDS.owner, 'dashboard', true);
  assert.equal((await owner.get('/api/auth/me')).status, 200);
  h.db.run('UPDATE users SET failed_logins = 5, locked_until = ? WHERE email = ?', ['2999-01-01T00:00:00.000Z', DEMO.admin]);
  const forgot = await client(h.app).post('/api/auth/password/forgot', { email: 'rohan@demo.bioptime.test' });
  const resetToken = String(forgot.json.demoToken ?? '');
  assert.ok(resetToken.length > 20, 'the demo hands out a reset token for a staff account while its helpers are on');
  const avinash = userId(h.ctx, 'avinash@demo.bioptime.test');
  h.db.insert('mfa_enrolments', { id: 'mfe_test0000000001', user_id: avinash, token_hash: sha256('an enrolment token from before'), attempts: 0, started_at: null, expires_at: '2999-01-01T00:00:00.000Z', used_at: null, created_at: h.ctx.now() });
  const before = staffRows();
  const others = othersRows();
  const sessionsBefore = h.db.get<{ n: number }>("SELECT COUNT(*) n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.role IN ('admin', 'owner') AND s.revoked_at IS NULL")!.n;
  assert.ok(sessionsBefore >= 5);

  const result = lockStaffAccounts(h.ctx, null);

  assert.deepEqual(result, { accounts: 4, sessionsEnded: sessionsBefore });
  const rows = staffRows();
  assert.equal(new Set(rows.map((r) => r.password_hash)).size, 1, 'the password is hashed once: the four rows share the hash');
  assert.ok(!before.some((b) => b.password_hash === rows[0]!.password_hash), 'and it is none of the seeded hashes');
  for (const r of rows) assert.deepEqual([r.failed_logins, r.locked_until, r.mfa_enabled, r.mfa_secret], [0, null, 1, DEMO_MFA_SECRET], `${r.email}: unlocked, authenticator enrolment as seeded`);
  // nothing the repository publishes is the password, for any of the four
  for (const candidate of publishedCredentials()) assert.equal(verifyPassword(candidate, rows[0]!.password_hash), false, `${candidate} must not verify`);
  // and the server says so: with a right authenticator code, and without one (no "code needed" that would confirm the password)
  for (const [email, password] of STAFF) {
    const withCode = await signIn(email, password, totpCode(DEMO_MFA_SECRET));
    assert.deepEqual([withCode.status, withCode.json.error?.code], [401, 'INVALID_CREDENTIALS'], email);
    const noCode = await signIn(email, password);
    assert.deepEqual([noCode.status, noCode.json.error?.code], [401, 'INVALID_CREDENTIALS'], email);
  }
  // the owner's session from before is over
  assert.equal((await owner.get('/api/auth/me')).status, 401);
  assert.equal(h.db.get<{ n: number }>("SELECT COUNT(*) n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.role IN ('admin', 'owner') AND s.revoked_at IS NULL")!.n, 0);
  // the reset link from before no longer sets a password, and the set-up step is used up
  const reset = await client(h.app).post('/api/auth/password/reset', { token: resetToken, password: 'an attackers new password 1' });
  assert.deepEqual([reset.status, reset.json.error?.code], [400, 'TOKEN_USED']);
  assert.equal(verifyPassword('an attackers new password 1', staffRows()[0]!.password_hash), false);
  assert.ok(h.db.get<{ used_at: string | null }>("SELECT used_at FROM mfa_enrolments WHERE id = 'mfe_test0000000001'")!.used_at, 'the half-finished set-up cannot be completed');
  // members and coaches are as they were, and their published passwords still work (their workspaces are open anyway)
  assert.deepEqual(othersRows(), others);
  await client(h.app).login(DEMO.member, DEMO_PASSWORDS.member);
  await client(h.app).login(DEMO.coach, DEMO_PASSWORDS.coach, 'dashboard');
  // one audit row, with the counts and nothing of the password
  const audits = h.db.all<{ actor_role: string; reason: string; data: string }>("SELECT actor_role, reason, data FROM audit_events WHERE action = 'auth.staff_lockdown'");
  assert.equal(audits.length, 1);
  assert.equal(audits[0]!.actor_role, 'system');
  assert.match(audits[0]!.reason, /administrator sign-in is closed \(DEMO_ADMIN_PASSWORD is not set\)/);
  assert.deepEqual(JSON.parse(audits[0]!.data), { accounts: 4, sessionsEnded: sessionsBefore });
  assert.ok(!JSON.stringify(audits).includes('scrypt'), 'no hash in the audit row');
});

test('lockdown with DEMO_ADMIN_PASSWORD: the chosen password signs in with a code from the seeded key; the published one does not', async () => {
  const result = lockStaffAccounts(h.ctx, CHOSEN);
  assert.equal(result.accounts, 4);
  const rows = staffRows();
  assert.equal(new Set(rows.map((r) => r.password_hash)).size, 1, 'hashed once for the four rows');
  assert.equal(verifyPassword(CHOSEN, rows[0]!.password_hash), true);
  for (const candidate of publishedCredentials()) assert.equal(verifyPassword(candidate, rows[0]!.password_hash), false, `${candidate} must not verify`);
  const signedIn: Array<ReturnType<typeof client>> = [];
  for (const [email, published] of STAFF) {
    // the authenticator is still required: the password alone opens nothing, and a wrong code is refused
    const noCode = await signIn(email, CHOSEN);
    assert.deepEqual([noCode.status, noCode.json.error?.code], [401, 'MFA_REQUIRED'], email);
    const refused = await signIn(email, published, totpCode(DEMO_MFA_SECRET));
    assert.deepEqual([refused.status, refused.json.error?.code], [401, 'INVALID_CREDENTIALS'], email);
    const c = client(h.app);
    const ok = await c.post('/api/auth/login', { email, password: CHOSEN, workspace: 'admin', mfaCode: totpCode(DEMO_MFA_SECRET) });
    assert.equal(ok.status, 200, `${email}: ${JSON.stringify(ok.json)}`);
    assert.equal((ok.json.user as { email: string }).email, email);
    assert.equal((await c.get('/api/auth/me')).status, 200);
    signedIn.push(c);
  }
  assert.ok(!JSON.stringify(h.db.all("SELECT reason, data FROM audit_events WHERE action = 'auth.staff_lockdown'")).includes(CHOSEN), 'the audit rows never hold the password');
  // the next start with another password: the earlier one stops working and those sessions end
  assert.equal(lockStaffAccounts(h.ctx, 'another passphrase entirely 8').sessionsEnded, 4);
  for (const c of signedIn) assert.equal((await c.get('/api/auth/me')).status, 401);
  const old = await signIn(DEMO.owner, CHOSEN, totpCode(DEMO_MFA_SECRET));
  assert.deepEqual([old.status, old.json.error?.code], [401, 'INVALID_CREDENTIALS']);
  // and closing it again closes it
  lockStaffAccounts(h.ctx, null);
  const closed = await signIn(DEMO.owner, 'another passphrase entirely 8', totpCode(DEMO_MFA_SECRET));
  assert.deepEqual([closed.status, closed.json.error?.code], [401, 'INVALID_CREDENTIALS']);
});

test('lockdown touches only the seeded staff accounts: an administrator made by hand keeps their own password', async () => {
  const now = h.ctx.now();
  const own = 'scrypt$not-a-real-hash';
  h.db.insert('users', { id: 'usr_handmade000001', email: 'operations@example.org', password_hash: own, role: 'admin', state: 'active', name: 'A real administrator', created_at: now, updated_at: now });
  assert.equal(lockStaffAccounts(h.ctx, null).accounts, 4);
  assert.equal(h.db.get<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = 'usr_handmade000001'")!.password_hash, own);
  h.db.run("DELETE FROM users WHERE id = 'usr_handmade000001'");
});

test('a published demo password is not accepted as DEMO_ADMIN_PASSWORD, in any spelling sign-in would treat as the same', () => {
  for (const published of Object.values(DEMO_PASSWORDS)) assert.equal(isPublishedPassword(published), true, published);
  for (const published of publishedCredentials().filter((c) => /^Demo-/.test(c))) assert.equal(isPublishedPassword(published), true, published);
  assert.equal(isPublishedPassword('Demo-Admin-2026\uFF01'), true, 'a full-width exclamation mark is the same password to sign-in (NFKC)');
  assert.equal(isPublishedPassword(CHOSEN), false);
  assert.equal(isPublishedPassword('Demo-Admin-2026!!'), false);
});

test('uploads of earlier data: only files named as the product names them are removed, and nothing outside the two folders', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bioptime-uploads-'));
  try {
    const assetsDir = path.join(root, 'assets'), privateFilesDir = path.join(root, 'private'), outside = path.join(root, 'outside');
    for (const d of [assetsDir, path.join(privateFilesDir, 'meal_photo'), path.join(privateFilesDir, 'export'), path.join(privateFilesDir, 'Not A Kind'), outside]) fs.mkdirSync(d, { recursive: true });
    const write = (...parts: string[]) => { const f = path.join(...parts); fs.writeFileSync(f, 'x'); return f; };
    const gone = [write(assetsDir, 'ast_0123456789abcd.png'), write(assetsDir, 'ast_zzzzzzzzzzzzzz.webp'), write(privateFilesDir, 'meal_photo', 'fil_0123456789abcd.jpg'), write(privateFilesDir, 'export', 'fil_abcdefghjkmnpq.json')];
    const kept = [
      write(assetsDir, 'family-photo.png'), write(assetsDir, 'ast_short.png'), write(assetsDir, 'fil_0123456789abcd.jpg'), write(assetsDir, 'ast_0123456789abcd.png.bak'),
      write(privateFilesDir, 'fil_0123456789abcd.jpg'), write(privateFilesDir, 'meal_photo', 'notes.txt'), write(privateFilesDir, 'Not A Kind', 'fil_0123456789abcd.jpg'), write(outside, 'ast_0123456789abcd.png'),
    ];
    if (process.platform !== 'win32') { fs.symlinkSync(path.join(outside, 'ast_0123456789abcd.png'), path.join(assetsDir, 'ast_aaaaaaaaaaaaaa.png')); fs.symlinkSync(outside, path.join(privateFilesDir, 'linked')); }
    assert.equal(removeUploads({ assetsDir, privateFilesDir }), gone.length);
    for (const f of gone) assert.equal(fs.existsSync(f), false, f);
    for (const f of kept) assert.equal(fs.existsSync(f), true, f);
    assert.equal(fs.existsSync(path.join(privateFilesDir, 'export')), false, 'an emptied kind folder goes');
    assert.equal(fs.existsSync(path.join(privateFilesDir, 'meal_photo')), true, 'one that still holds something stays');
    assert.equal(removeUploads({ assetsDir: path.join(root, 'no-such-folder'), privateFilesDir: path.join(root, 'nor-this-one') }), 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
