/* The hosted entry point (api/hosted.ts) as a real process, with real requests. A hosted start seeds once, generates its
   secrets once and closes the staff accounts: no credential the repository publishes signs in to an administrator or
   owner account. A second start keeps the data and the secrets, and DEMO_ADMIN_PASSWORD opens administrator sign-in.
   Values the operator set win, empty values count as unset, a mode other than demo never seeds or touches an account,
   a first start that never finished is seeded again, a setting that would open the administrator workspace to
   everyone is refused, and without BIOPTIME_PROFILE the ordinary server starts with nothing prepared.

   Then what a host or a slip does to a start: a second start on the same data while the first prepares it refuses
   and touches nothing; a start killed in the middle of its seed is seeded again by the next one; a stop asked for
   during the seed ends the process at once; a port another program holds is refused in one line before anything is
   prepared. (The warm-up listener that answers while the data is prepared: tests/integration/hosted-warmup.test.ts.)

   Every start here is given HOST=127.0.0.1, so a test never listens beyond this machine; that the hosted profile
   chooses 0.0.0.0 by itself is checked on the plan (tests/unit/hosted-environment.test.ts). */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { API_ROOT } from '../../src/config.js';
import { hmacHex, totpCode, verifyPassword } from '../../src/lib/crypto.js';
import { PUBLISHED_SECRETS } from '../../src/hosted/environment.js';
import { DEMO_PASSWORDS, DEMO_MFA_SECRET } from '../../src/seed/seed.js';
import { OPEN_PREVIEW_ACCOUNTS } from '../../src/auth/openPreview.js';
import { readHolder } from '../../src/hosted/claim.js';
import { cleanEnv, cleanup, exitWithin, fileLink, freePort, http, launch, publishedCredentials, rows, tempFolder, untilListening, untilOutput } from '../hostedHarness.js';

after(cleanup);

const STAFF: Array<[string, string]> = [['admin@demo.bioptime.test', DEMO_PASSWORDS.admin], ['owner@demo.bioptime.test', DEMO_PASSWORDS.owner], ['rohan@demo.bioptime.test', DEMO_PASSWORDS.rohan], ['avinash@demo.bioptime.test', DEMO_PASSWORDS.avinash]];
const CHOSEN = 'the operators own passphrase 7';
const GATE_PASSWORD = 'a password for the preview gate';
const OPERATOR_TOKEN_SECRET = 'a-token-secret-the-operator-set';
const DEFAULT_TOKEN_SECRET = 'demo-token-secret-not-for-production'; // the default in api/config.ts
const PLACEHOLDER_TOKEN_SECRET = 'change-me-token-secret'; // the placeholder in .env.example

const root = tempFolder();
const data = path.join(root, 'data'); // shared by the first three starts: they are one server's life
const database = path.join(data, 'bioptime.sqlite');
const secretsFile = path.join(data, 'hosted-secrets.json');
const site = path.join(root, 'site');
fs.mkdirSync(site);
fs.writeFileSync(path.join(site, 'index.html'), '<!doctype html><title>Test site</title><p>the test site index</p>');

async function start(vars: Record<string, string>) {
  const port = await freePort();
  const proc = launch(['--import', 'tsx', 'src/hosted.ts'], { cwd: API_ROOT, env: cleanEnv({ HOST: '127.0.0.1', PORT: String(port), ...vars }) });
  const base = `http://127.0.0.1:${port}`;
  await untilListening(proc, base);
  return { proc, port, api: http(base) };
}
/** No test here waits for ever: a start that neither answers nor ends is a failure. */
const LIMIT = { timeout: 180_000 };
const startLines = (output: string) => output.split('\n').filter((l) => l.startsWith('[bioptime-start] ')).map((l) => l.slice('[bioptime-start] '.length));
const signIn = (api: ReturnType<typeof http>, email: string, password: string, headers?: Record<string, string>) => api.post('/api/auth/login', { email, password, workspace: 'admin', mfaCode: totpCode(DEMO_MFA_SECRET) }, headers);
const openPreview = (api: ReturnType<typeof http>, workspace: string) => api.post('/api/auth/open-preview', { workspace });
type StaffRow = { id: string; email: string; password_hash: string };
const staffRows = (file: string) => rows<StaffRow>(file, "SELECT id, email, password_hash FROM users WHERE role IN ('admin', 'owner') ORDER BY email");
const count = (file: string, sql: string) => rows<{ n: number }>(file, sql)[0]!.n;
const lockdowns = (file: string) => count(file, "SELECT COUNT(*) n FROM audit_events WHERE action = 'auth.staff_lockdown'");

let seededStaff: StaffRow[] = [];
let seededUsers = 0;
let savedSecrets = '';

test('hosted, first start: seeds, generates its secrets, opens member and coach, and no published credential opens a staff account', LIMIT, async () => {
  const { proc, port, api } = await start({
    BIOPTIME_PROFILE: 'hosted', DATA_DIR: data,
    // what a host's dashboard saves for fields left blank: empty, or a space someone typed. (The server itself reads a
    // blank workspace list as all three workspaces and a blank helper setting as on.)
    DEMO_ADMIN_PASSWORD: '', PUBLIC_ORIGIN: '', DATABASE_PATH: '', SESSION_SECRET: '', WEBSITE_DIR: '', DASHBOARD_DIR: '', OPEN_PREVIEW: '', OPEN_PREVIEW_WORKSPACES: ' ', DEMO_STAFF_HELPERS: ' ', CORS_ORIGINS: '', TRUST_PROXY: '',
    PREVIEW_GATE_PASSWORD: '',
    // and a secret copied from .env.example
    TOKEN_SECRET: PLACEHOLDER_TOKEN_SECRET,
  });
  const health = await api.get('/api/health');
  assert.deepEqual([health.status, health.json.mode], [200, 'demo']);
  // the shared-link settings
  const config = (await api.get('/api/public/config')).json;
  assert.deepEqual([config.openPreview, config.openPreviewWorkspaces, config.demoStaffHelpers], [true, ['member', 'coach'], false]);
  const member = await openPreview(api, 'member');
  assert.equal(member.status, 200, member.text);
  const me = await api.get('/api/auth/me', { cookie: member.cookie });
  assert.equal((me.json.user as { email: string }).email, OPEN_PREVIEW_ACCOUNTS.member);
  assert.equal((await openPreview(api, 'coach')).status, 200);
  const admin = await openPreview(api, 'admin');
  assert.deepEqual([admin.status, admin.json.error?.code], [403, 'OPEN_PREVIEW_WORKSPACE_OFF']);
  // no helper hands out a staff code or reset link
  const helper = await api.get('/api/auth/demo/totp?email=owner@demo.bioptime.test');
  assert.deepEqual([helper.status, helper.json.error?.code], [403, 'DEMO_STAFF_HELPER_OFF']);
  const forgot = await api.post('/api/auth/password/forgot', { email: 'owner@demo.bioptime.test' });
  assert.deepEqual([forgot.status, 'demoToken' in forgot.json], [200, false]);
  // the published password of each staff account, with a right code from the published authenticator key: refused
  for (const [email, password] of STAFF) {
    const r = await signIn(api, email, password);
    assert.deepEqual([r.status, r.json.error?.code], [401, 'INVALID_CREDENTIALS'], email);
  }
  // the secrets: generated, private, and in use; nothing published signs a link, the copied placeholder included
  const saved = JSON.parse(fs.readFileSync(secretsFile, 'utf8')) as Record<string, string>;
  const values = ['SESSION_SECRET', 'TOKEN_SECRET', 'PAYMENT_WEBHOOK_SECRET', 'LABSTACK_WEBHOOK_VALUE'].map((name) => saved[name]!);
  for (const v of values) assert.match(v, /^[0-9a-f]{64}$/);
  assert.equal(new Set(values).size, 4);
  if (process.platform !== 'win32') assert.equal(fs.statSync(secretsFile).mode & 0o777, 0o600);
  assert.ok(PUBLISHED_SECRETS.includes(DEFAULT_TOKEN_SECRET) && PUBLISHED_SECRETS.includes(PLACEHOLDER_TOKEN_SECRET) && PUBLISHED_SECRETS.length === 8);
  for (const published of PUBLISHED_SECRETS) {
    const forged = await api.get(fileLink(published));
    assert.deepEqual([forged.status, forged.json.error?.code], [403, 'LINK_EXPIRED'], `a link signed with ${published}`);
  }
  assert.deepEqual([(await api.get(fileLink(saved.TOKEN_SECRET!))).json.error?.code], ['NOT_FOUND'], 'the generated secret is the one in use (the file named does not exist)');
  // the other two secrets that open a door: the value the laboratory's webhook carries, and the key that signs a
  // payment event (both name an order that does not exist, so nothing changes when they are let in)
  const labEvent = { orderId: 'none', referenceId: 'BP-NONE', orderStatus: 'COMPLETED', events: [] };
  const payEvent = { eventId: 'evt_none', checkoutId: 'chk_none', orderReference: 'BP-NONE', status: 'captured', amountPaise: 1, currency: 'INR', providerRef: 'none', occurredAt: new Date().toISOString() };
  const signedWith = (secret: string) => ({ 'x-signature': hmacHex(secret, JSON.stringify(payEvent)) });
  for (const published of PUBLISHED_SECRETS) {
    const lab = await api.post('/api/integrations/labstack/webhook', labEvent, { key: published });
    assert.deepEqual([lab.status, lab.json.error?.code], [401, 'BAD_WEBHOOK_HEADER'], `a laboratory update carrying ${published}`);
    const pay = await api.post('/api/integrations/payments/webhook', payEvent, signedWith(published));
    assert.deepEqual([pay.status, pay.json.error?.code], [401, 'BAD_SIGNATURE'], `a payment event signed with ${published}`);
  }
  assert.deepEqual([(await api.post('/api/integrations/labstack/webhook', labEvent, { key: saved.LABSTACK_WEBHOOK_VALUE! })).json.outcome], ['unknown_order'], 'the generated value is the one in use');
  assert.deepEqual([(await api.post('/api/integrations/payments/webhook', payEvent, signedWith(saved.PAYMENT_WEBHOOK_SECRET!))).json.outcome], ['unknown_checkout'], 'the generated secret is the one in use');
  // an empty folder setting is not read as apps/api itself: nothing of the program is served
  for (const url of ['/package.json', '/portal/package.json', '/src/config.ts', '/data/hosted-secrets.json']) assert.ok(!/@bioptime\/api|loadConfig|SESSION_SECRET/.test((await api.get(url)).text), `${url} serves nothing of apps/api`);
  // no other origin is trusted
  const preflight = await fetch(`http://127.0.0.1:${port}/api/health`, { method: 'OPTIONS', headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'GET' } });
  assert.equal(preflight.headers.get('access-control-allow-origin'), null);

  assert.equal(await proc.stop(), 0, proc.output());
  const output = proc.output();
  const lines = startLines(output);
  for (const line of ['profile hosted (demo mode)', `public origin http://localhost:${port}`, `data folder ${data}`, 'data: fresh, the demo data was seeded at this start', 'preview gate: off', 'open without signing in: member, coach',
    'administrator sign-in: closed (the demo passwords in the README do not work here); set DEMO_ADMIN_PASSWORD to open it', `generated SESSION_SECRET, TOKEN_SECRET, PAYMENT_WEBHOOK_SECRET, LABSTACK_WEBHOOK_VALUE (kept in ${secretsFile})`,
    'note: TOKEN_SECRET: the value set is published in the repository and is replaced by a generated one']) assert.ok(lines.includes(line), `the start-up block says "${line}":\n${lines.join('\n')}`);
  // nothing secret reaches the log: not the generated values, and not the seed's summary with the published passwords
  for (const v of values) assert.ok(!output.includes(v), 'a generated secret is in the log');
  for (const published of [...Object.values(DEMO_PASSWORDS), DEMO_MFA_SECRET]) assert.ok(!output.includes(published), `${published} is in the log`);
  // the data: seeded once, the marker of an unfinished seed gone, the four staff rows on one hash that nothing published matches
  assert.equal(fs.existsSync(`${database}.seeding`), false);
  seededStaff = staffRows(database);
  seededUsers = count(database, 'SELECT COUNT(*) n FROM users');
  assert.deepEqual(seededStaff.map((r) => r.email), STAFF.map(([email]) => email).sort());
  assert.ok(seededUsers > 4, 'members and coaches were seeded too');
  assert.equal(new Set(seededStaff.map((r) => r.password_hash)).size, 1);
  for (const candidate of publishedCredentials()) assert.equal(verifyPassword(candidate, seededStaff[0]!.password_hash), false, `${candidate} must not verify`);
  assert.equal(lockdowns(database), 1);
  savedSecrets = fs.readFileSync(secretsFile, 'utf8');
});

test('hosted, second start: keeps the data and the secrets; DEMO_ADMIN_PASSWORD signs in with a code from the seeded key; what the operator set wins', LIMIT, async () => {
  assert.ok(savedSecrets, 'the first start ran');
  const { proc, api } = await start({
    BIOPTIME_PROFILE: 'hosted', DATA_DIR: data, DEMO_ADMIN_PASSWORD: CHOSEN, RENDER_EXTERNAL_URL: 'https://bioptime-demo.onrender.com/',
    // the operator's own choices
    TOKEN_SECRET: OPERATOR_TOKEN_SECRET, OPEN_PREVIEW_WORKSPACES: 'member', WEBSITE_DIR: site,
  });
  // the chosen password, with a code computed from the seeded authenticator key, signs every staff account in
  for (const [i, [email]] of STAFF.entries()) {
    const r = await signIn(api, email, CHOSEN, i === 0 ? { 'x-forwarded-for': '203.0.113.9' } : undefined);
    assert.equal(r.status, 200, `${email}: ${r.text}`);
    assert.equal((r.json.user as { email: string }).email, email);
  }
  // the published password still does not
  const published = await signIn(api, STAFF[1]![0], STAFF[1]![1]);
  assert.deepEqual([published.status, published.json.error?.code], [401, 'INVALID_CREDENTIALS']);
  // what the operator set is used as it is: their workspaces, their website folder, their secret
  assert.deepEqual((await api.get('/api/public/config')).json.openPreviewWorkspaces, ['member']);
  assert.equal((await openPreview(api, 'member')).status, 200);
  assert.equal((await openPreview(api, 'coach')).json.error?.code, 'OPEN_PREVIEW_WORKSPACE_OFF');
  assert.match((await api.get('/')).text, /the test site index/);
  assert.equal((await api.get(fileLink(OPERATOR_TOKEN_SECRET))).json.error?.code, 'NOT_FOUND', 'the operator\'s secret is the one in use');
  const generated = (JSON.parse(savedSecrets) as Record<string, string>).TOKEN_SECRET!;
  assert.equal((await api.get(fileLink(generated))).json.error?.code, 'LINK_EXPIRED', 'and the generated one is not');

  assert.equal(await proc.stop(), 0, proc.output());
  const output = proc.output();
  const lines = startLines(output);
  for (const line of ['public origin https://bioptime-demo.onrender.com', 'data: existing, kept as it was', 'open without signing in: member',
    'administrator sign-in: enabled, with the password in DEMO_ADMIN_PASSWORD and the authenticator key in the README', 'note: PUBLIC_ORIGIN comes from RENDER_EXTERNAL_URL']) assert.ok(lines.includes(line), `the start-up block says "${line}":\n${lines.join('\n')}`);
  assert.ok(!lines.some((l) => /seeding|^generated /.test(l)), 'nothing was seeded or generated');
  assert.ok(!output.includes(CHOSEN) && !output.includes(OPERATOR_TOKEN_SECRET), 'neither the password nor the operator\'s secret is in the log');
  // not reseeded: the same accounts (a seed gives every account a new id); the secrets file untouched, the operator's secret not written to it
  const staff = staffRows(database);
  assert.deepEqual(staff.map((r) => r.id), seededStaff.map((r) => r.id));
  assert.equal(count(database, 'SELECT COUNT(*) n FROM users'), seededUsers);
  assert.equal(fs.readFileSync(secretsFile, 'utf8'), savedSecrets);
  assert.equal(new Set(staff.map((r) => r.password_hash)).size, 1);
  assert.equal(verifyPassword(CHOSEN, staff[0]!.password_hash), true);
  assert.equal(lockdowns(database), 2, 'the lockdown runs at every start');
  // behind the platform's proxy the visitor's address is the forwarded one (TRUST_PROXY was set from the platform's variable)
  const addresses = rows<{ ip: string }>(database, "SELECT ip FROM audit_events WHERE action = 'auth.login' AND ip IS NOT NULL").map((r) => r.ip);
  assert.ok(addresses.includes('203.0.113.9'), JSON.stringify(addresses));
});

test('a mode other than demo: nothing is seeded and no account is touched, on fresh data and on seeded data', LIMIT, async () => {
  // fresh data: the server makes its empty database, and that is all
  const freshData = path.join(root, 'development data');
  const fresh = await start({ BIOPTIME_PROFILE: 'hosted', BIOPTIME_MODE: 'development', DATA_DIR: freshData, DEMO_ADMIN_PASSWORD: CHOSEN, WEBSITE_DIR: site });
  assert.equal((await fresh.api.get('/api/health')).json.mode, 'development');
  assert.equal('openPreview' in (await fresh.api.get('/api/public/config')).json, false, 'the open preview is not switched on');
  assert.equal((await fresh.api.get(fileLink(DEFAULT_TOKEN_SECRET))).json.error?.code, 'LINK_EXPIRED', 'the published secret is not left in use outside demo mode either');
  assert.equal(await fresh.proc.stop(), 0, fresh.proc.output());
  const freshLines = startLines(fresh.proc.output());
  assert.ok(freshLines.includes('profile hosted (not demo mode)') && freshLines.includes('note: BIOPTIME_MODE=development: only the address, the data folder and the secrets are prepared; nothing is seeded and no account is touched'), freshLines.join('\n'));
  assert.ok(!freshLines.some((l) => /seeding|^data:|administrator sign-in/.test(l)));
  const freshDb = path.join(freshData, 'bioptime.sqlite');
  assert.equal(count(freshDb, 'SELECT COUNT(*) n FROM users'), 0, 'no account was seeded');
  assert.equal(lockdowns(freshDb), 0);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(freshData, 'hosted-secrets.json'), 'utf8')) as object).filter((k) => k !== 'about').length, 4);

  // seeded data, with the marker of an unfinished seed beside it (demo mode would seed again): everything stays as it is
  assert.ok(seededStaff.length, 'the first start ran');
  // (the staff sessions are the four sign-ins of the second start; the server itself ends open-preview sessions when the preview is off)
  const staffSessions = "SELECT COUNT(*) n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.role IN ('admin', 'owner') AND s.revoked_at IS NULL";
  const before = { staff: staffRows(database), lockdowns: lockdowns(database), sessions: count(database, staffSessions) };
  assert.equal(before.sessions, 4);
  fs.writeFileSync(`${database}.seeding`, 'left by the test');
  const kept = await start({ BIOPTIME_PROFILE: 'hosted', BIOPTIME_MODE: 'development', DATA_DIR: data, WEBSITE_DIR: site });
  assert.equal((await kept.api.get('/api/health')).json.mode, 'development');
  assert.equal(await kept.proc.stop(), 0, kept.proc.output());
  assert.deepEqual(staffRows(database), before.staff, 'the same accounts with the same password hashes');
  assert.deepEqual([lockdowns(database), count(database, staffSessions)], [before.lockdowns, before.sessions], 'no lockdown ran and no staff session was ended');
  assert.equal(fs.existsSync(`${database}.seeding`), true, 'the marker was not even looked at');
  fs.rmSync(`${database}.seeding`);
});

test('hosted: a first start that never finished is seeded again from nothing; behind the preview gate the administrator workspace is the operator\'s to open', LIMIT, async () => {
  assert.ok(seededStaff.length, 'the first start ran');
  // what a start that was cut off leaves behind: its marker beside the database, and uploads that belong to that data
  fs.writeFileSync(`${database}.seeding`, 'left by the test');
  const assets = path.join(data, 'assets');
  fs.mkdirSync(assets, { recursive: true });
  fs.writeFileSync(path.join(assets, 'ast_0123456789abcd.png'), 'an upload of the earlier data');
  fs.writeFileSync(path.join(assets, 'notes.txt'), 'not a file of this product');
  const { proc } = await start({ BIOPTIME_PROFILE: 'hosted', DATA_DIR: data, OPEN_PREVIEW_WORKSPACES: 'member,coach,admin', PREVIEW_GATE_PASSWORD: GATE_PASSWORD });
  // (it answered the health check, the one address the preview gate leaves open; nothing else is asked here, so this
  // holds with the gate in place)
  assert.equal(await proc.stop(), 0, proc.output());
  const output = proc.output();
  const lines = startLines(output);
  for (const line of ['first start: seeding the demo data (a few seconds; up to a minute on a small host)', 'removed 1 uploaded file that belonged to earlier data', 'data: fresh, the demo data was seeded at this start',
    'preview gate: on', 'open without signing in: member, coach, admin', 'warning: OPEN_PREVIEW_WORKSPACES lists admin, so everyone who passes the preview gate gets the administrator workspace without a password']) assert.ok(lines.includes(line), `the start-up block says "${line}":\n${lines.join('\n')}`);
  assert.ok(!output.includes(GATE_PASSWORD), 'the gate password is not in the log');
  // seeded again: new accounts (a seed gives every account a new id), locked again, the marker gone, the secrets as they were
  const staff = staffRows(database);
  assert.equal(staff.length, 4);
  for (const row of staff) assert.ok(!seededStaff.some((earlier) => earlier.id === row.id), 'the accounts are new ones');
  assert.equal(count(database, 'SELECT COUNT(*) n FROM users'), seededUsers);
  assert.equal(lockdowns(database), 1, 'one lockdown, in the new database');
  for (const candidate of publishedCredentials()) assert.equal(verifyPassword(candidate, staff[0]!.password_hash), false);
  assert.equal(fs.existsSync(`${database}.seeding`), false);
  assert.deepEqual(fs.readdirSync(assets), ['notes.txt'], 'the upload went with its data; a file of another kind stays');
  assert.equal(fs.readFileSync(secretsFile, 'utf8'), savedSecrets);
});

test('without BIOPTIME_PROFILE: one line, then the ordinary server with the environment as it is', LIMIT, async () => {
  const dir = path.join(root, 'plain');
  const neverUsed = path.join(dir, 'data-dir-of-a-profile');
  const db = path.join(dir, 'plain.sqlite');
  const port = await freePort();
  const proc = launch(['--import', 'tsx', 'src/hosted.ts'], { cwd: API_ROOT, env: cleanEnv({
    BIOPTIME_MODE: 'demo', HOST: '127.0.0.1', PORT: String(port), PUBLIC_ORIGIN: `http://localhost:${port}`, DATABASE_PATH: db, REPORTS_DIR: path.join(dir, 'reports'), ASSETS_DIR: path.join(dir, 'assets'), PRIVATE_FILES_DIR: path.join(dir, 'private'),
    WEBSITE_DIR: site, JOBS_ENABLED: 'false', OPEN_PREVIEW: '', OPEN_PREVIEW_WORKSPACES: '', DEMO_STAFF_HELPERS: '',
    // everything a profile would act on is here, and none of it is acted on
    DATA_DIR: neverUsed, RENDER_EXTERNAL_URL: 'https://bioptime-demo.onrender.com', DEMO_ADMIN_PASSWORD: 'short', TOKEN_SECRET: DEFAULT_TOKEN_SECRET, SESSION_SECRET: 'change-me-session-secret',
  }) });
  const api = http(`http://127.0.0.1:${port}`);
  await untilListening(proc, `http://127.0.0.1:${port}`);
  const config = (await api.get('/api/public/config')).json;
  assert.deepEqual([config.mode, 'openPreview' in config, config.demoStaffHelpers], ['demo', false, true], 'the server\'s own defaults: no open preview, the demo helpers on');
  assert.equal((await api.get(fileLink(DEFAULT_TOKEN_SECRET))).json.error?.code, 'NOT_FOUND', 'the secret it was given is in use, published or not');
  assert.equal(await proc.stop(), 0, proc.output());
  const output = proc.output();
  assert.deepEqual(startLines(output), ['BIOPTIME_PROFILE is not set: starting the server with the environment as it is (hosted or desktop prepares one)']);
  assert.ok(output.startsWith('[bioptime-start] '), 'it is the first thing printed');
  assert.match(output, new RegExp(`\\[bioptime-api\\] website http://localhost:${port}/ `), 'the platform\'s address was not taken');
  assert.equal(count(db, 'SELECT COUNT(*) n FROM users'), 0, 'nothing was seeded');
  assert.equal(fs.existsSync(neverUsed), false, 'no data folder was made');
  assert.deepEqual((fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => /hosted-secrets|seeding/.test(f)), [], 'no secret was generated');
});

test('a start that cannot be prepared is refused in one line: exit code 1, nothing listening, nothing written, no password repeated', LIMIT, async () => {
  const refused = async (vars: Record<string, string>) => {
    const port = await freePort();
    const proc = launch(['--import', 'tsx', 'src/hosted.ts'], { cwd: API_ROOT, env: cleanEnv({ HOST: '127.0.0.1', PORT: String(port), ...vars }) });
    // it must end by itself; a start that serves instead fails the test at once rather than keeping it waiting
    await assert.rejects(untilListening(proc, `http://127.0.0.1:${port}`), /the process ended before it listened/, `it must not serve: ${JSON.stringify(vars)}`);
    const code = await proc.exit;
    const listening = await new Promise<boolean>((resolve) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); resolve(true); }); s.on('error', () => resolve(false)); });
    return { code, output: proc.output(), listening };
  };
  const dataOf = (name: string) => path.join(root, 'refused', name);
  const aFile = path.join(root, 'a file where the data folder should be');
  fs.writeFileSync(aFile, 'not a folder');
  const cases: Array<[Record<string, string>, RegExp, string?]> = [
    [{ BIOPTIME_PROFILE: 'render' }, /BIOPTIME_PROFILE=render is not understood: set it to hosted or desktop/],
    [{ BIOPTIME_PROFILE: 'desktop' }, /BIOPTIME_PROFILE=desktop needs DATA_DIR/],
    [{ BIOPTIME_PROFILE: 'hosted', DATA_DIR: dataOf('short'), DEMO_ADMIN_PASSWORD: 'short-1' }, /DEMO_ADMIN_PASSWORD was refused \(Use at least 10 characters\)/, 'short-1'],
    [{ BIOPTIME_PROFILE: 'hosted', DATA_DIR: dataOf('published'), DEMO_ADMIN_PASSWORD: DEMO_PASSWORDS.owner }, /DEMO_ADMIN_PASSWORD was refused \(it is one of the demo passwords the README publishes\)/, DEMO_PASSWORDS.owner],
    // the administrator workspace open to everyone who has the address: never without the preview gate
    [{ BIOPTIME_PROFILE: 'hosted', DATA_DIR: dataOf('admin'), OPEN_PREVIEW_WORKSPACES: 'member,coach,admin', DEMO_ADMIN_PASSWORD: CHOSEN }, /OPEN_PREVIEW_WORKSPACES lists admin, .* or set PREVIEW_GATE_PASSWORD/, CHOSEN],
    [{ BIOPTIME_PROFILE: 'hosted', DATA_DIR: dataOf('helpers'), DEMO_STAFF_HELPERS: '1', PREVIEW_GATE_PASSWORD: ' ' }, /DEMO_STAFF_HELPERS=1 hands an administrator's reset link and authenticator code to anyone who has the address/],
    // a data folder that cannot be one, and a setting the server will not take (these two are found once the secrets
    // are generated: the folder cannot hold them, or the configuration is read with them in it)
    [{ BIOPTIME_PROFILE: 'hosted', DATA_DIR: aFile }, /the generated secrets could not be saved in .*: give the server a data folder it can write to \(DATA_DIR\)/],
    [{ BIOPTIME_PROFILE: 'hosted', DATA_DIR: dataOf('setting'), LABSTACK_MODE: 'real' }, /Invalid configuration: LABSTACK_MODE: /],
  ];
  const foundWhilePreparing = (vars: Record<string, string>) => vars.DATA_DIR === aFile || 'LABSTACK_MODE' in vars;
  const results = await Promise.all(cases.map(([vars]) => refused(vars)));
  for (const [i, [vars, message, password]] of cases.entries()) {
    const r = results[i]!;
    assert.equal(r.code, 1, r.output);
    assert.equal(r.listening, false);
    const lines = r.output.split('\n').filter((l) => l.startsWith('[bioptime-start] '));
    assert.equal(lines.length, 1, r.output);
    assert.match(lines[0]!, /^\[bioptime-start\] the server was not started: /);
    assert.match(lines[0]!, message);
    assert.doesNotMatch(r.output, /^\s+at /m, 'no stack trace for a refusal the operator can act on');
    assert.doesNotMatch(r.output, /Server listening|bioptime-api/);
    if (password) assert.ok(!r.output.includes(password), 'the password is not repeated');
    if (vars.DATA_DIR && !foundWhilePreparing(vars)) assert.equal(fs.existsSync(vars.DATA_DIR), false, 'refused before anything was written');
    if (vars.DATA_DIR && fs.existsSync(vars.DATA_DIR) && fs.statSync(vars.DATA_DIR).isDirectory()) assert.deepEqual(fs.readdirSync(vars.DATA_DIR), ['hosted-secrets.json'], 'no database was made');
  }
});

/** A free port below the kernel's range for automatically chosen ports (32768 and up on Linux, where CI runs): the test
 *  below knocks on a port nobody should hold, and a port from freePort() could meanwhile be handed to a server that
 *  another test file, running at the same time, starts with its own freePort(); a knock would then reach that server
 *  and count as this start answering (seen once in a full run, 21 December 2026). */
async function portNoOtherTestDraws(): Promise<number> {
  for (let tries = 0; tries < 100; tries++) {
    const candidate = 20000 + Math.floor(Math.random() * 10000);
    const free = await new Promise<boolean>((resolve) => {
      const s = net.createServer();
      s.once('error', () => resolve(false));
      s.listen(candidate, '127.0.0.1', () => s.close(() => resolve(true)));
    });
    if (free) return candidate;
  }
  throw new Error('no free port between 20000 and 29999');
}

test('a hosted demo that will be refused is refused before its port answers anything, so that no host ever sees it healthy', LIMIT, async () => {
  const aFile = path.join(root, 'another file where the data folder should be');
  fs.writeFileSync(aFile, 'not a folder');
  const cases: Array<[string, Record<string, string>, RegExp]> = [
    ['a published administrator password', { DEMO_ADMIN_PASSWORD: ` ${DEMO_PASSWORDS.admin} ` }, /DEMO_ADMIN_PASSWORD was refused \(it is one of the demo passwords the README publishes\)/],
    ['a data folder that cannot hold the generated secrets', { DATA_DIR: aFile }, /the generated secrets could not be saved in .*: give the server a data folder it can write to \(DATA_DIR\)/],
    ['a preview password that is too short', { PREVIEW_GATE_PASSWORD: 'short1' }, /PREVIEW_GATE_PASSWORD is shorter than 12 characters/],
    ['a setting the server will not take', { LABSTACK_STANDIN_SPEED: 'fastest' }, /Invalid configuration: LABSTACK_STANDIN_SPEED: /],
    ['a database the server would never see', { DATABASE_PATH: ':memory:' }, /DATABASE_PATH=:memory: cannot be prepared/],
  ];
  await Promise.all(cases.map(async ([name, vars, message]) => {
    const port = await portNoOtherTestDraws();
    const proc = launch(['--import', 'tsx', 'src/hosted.ts'], { cwd: API_ROOT, env: cleanEnv({ HOST: '127.0.0.1', PORT: String(port), BIOPTIME_PROFILE: 'hosted', DATA_DIR: path.join(root, 'refused before the port', name), ...vars }) });
    let ended = false;
    void proc.exit.then(() => { ended = true; });
    // knock on the port all the time, from the start of the process until it has ended
    let answered = 0;
    while (!ended) {
      const open = await new Promise<boolean>((resolve) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); resolve(true); }); s.on('error', () => resolve(false)); });
      if (open) answered++;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(await proc.exit, 1, `${name}:\n${proc.output()}`);
    assert.equal(answered, 0, `${name}: the port answered ${answered} times before the refusal:\n${proc.output()}`);
    const lines = proc.output().split('\n').filter((l) => l.startsWith('[bioptime-start] '));
    assert.equal(lines.length, 1, `${name}:\n${proc.output()}`);
    assert.match(lines[0]!, /^\[bioptime-start\] the server was not started: /, name);
    assert.match(lines[0]!, message, name);
    assert.doesNotMatch(proc.output(), /^\s+at /m, `${name}: no stack trace`);
    assert.ok(!proc.output().includes(DEMO_PASSWORDS.admin), `${name}: the password is not repeated`);
  }));
});

/* ---------- what a host or a slip does to a start ---------- */

const SEEDING = /\[bioptime-start\] first start: seeding the demo data/;
const launchHosted = (dir: string, port: number) => launch(['--import', 'tsx', 'src/hosted.ts'], { cwd: API_ROOT, env: cleanEnv({ HOST: '127.0.0.1', PORT: String(port), BIOPTIME_PROFILE: 'hosted', DATA_DIR: dir }) });
const leftovers = (dir: string) => fs.readdirSync(dir).filter((f) => /\.(seeding|preparing)/.test(f));
const ONE_LINE = (output: string) => output.split('\n').filter((l) => l.startsWith('[bioptime-start] '));

/** Resolves once a process held with SIGSTOP has really stopped. kill() returns as soon as the signal is sent, while
 *  a thread of the process can still be running, and the thread that seeds goes on writing the database's journal
 *  files for that moment. On Linux this waits until every thread of the process is in state T; elsewhere until the
 *  data folder has stayed the same for half a second. */
async function untilStopped(pid: number, dir: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
  if (process.platform === 'linux') {
    // the state is the field after the thread's name, which is in parentheses; a thread that has ended changes nothing
    const state = (task: string) => { try { return fs.readFileSync(`/proc/${pid}/task/${task}/stat`, 'utf8').replace(/^.*\) /s, '')[0]; } catch { return 'T'; } };
    while (!fs.readdirSync(`/proc/${pid}/task`).every((task) => state(task) === 'T')) { assert.ok(Date.now() < deadline, 'the first start did not stop'); await pause(); }
    return;
  }
  let seen = fs.readdirSync(dir).sort().join('\n');
  let since = Date.now();
  while (Date.now() - since < 500) {
    assert.ok(Date.now() < deadline, 'the data folder of the first start kept changing');
    await pause();
    const now = fs.readdirSync(dir).sort().join('\n');
    if (now !== seen) { seen = now; since = Date.now(); }
  }
}

test('two starts on one data folder: while the first prepares the data the second refuses in one line and touches nothing; the first then serves all of it', { ...LIMIT, skip: process.platform === 'win32' && 'the first start is held with SIGSTOP' }, async () => {
  assert.ok(seededUsers, 'the first start ran');
  const dir = path.join(root, 'two starts');
  const db = path.join(dir, 'bioptime.sqlite');
  const portA = await freePort();
  const a = launchHosted(dir, portA);
  await untilOutput(a, SEEDING);
  // the first start, held in the middle of its preparation, as a slow host holds it
  a.signal('SIGSTOP');
  try {
    await untilStopped(a.pid, dir);
    const before = fs.readdirSync(dir).sort();
    const b = launchHosted(dir, await freePort());
    assert.equal(await exitWithin(b, 90_000), 1, b.output());
    assert.deepEqual(ONE_LINE(b.output()), [`[bioptime-start] the server was not started: another Bioptime server (process ${a.pid}) is preparing the data in ${dir}: let it finish, or stop it, then start this one again`]);
    assert.doesNotMatch(b.output(), /^\s+at /m, 'no stack trace');
    assert.deepEqual(fs.readdirSync(dir).sort(), before, 'the second start made, moved and removed nothing');
    assert.equal(readHolder(`${db}.preparing`)?.pid, a.pid, 'the claim is still the first start\'s');
  } finally { a.signal('SIGCONT'); }
  await untilListening(a, `http://127.0.0.1:${portA}`);
  assert.equal((await openPreview(http(`http://127.0.0.1:${portA}`), 'member')).status, 200);
  assert.equal(await a.stop(), 0, a.output());
  assert.equal(count(db, 'SELECT COUNT(*) n FROM users'), seededUsers, 'all of the demo is in the database the first start served');
  assert.deepEqual(leftovers(dir), [], 'no marker and no claim are left');
});

test('a start killed in the middle of its first seed leaves its marker, and the next start seeds again from nothing', LIMIT, async () => {
  assert.ok(seededUsers, 'the first start ran');
  const dir = path.join(root, 'killed start');
  const db = path.join(dir, 'bioptime.sqlite');
  const first = launchHosted(dir, await freePort());
  await untilOutput(first, SEEDING);
  // the seed has begun to write the database: now the start is cut off, as a host's hard stop or a power cut does it
  const deadline = Date.now() + 90_000;
  while (!fs.existsSync(db)) { assert.ok(Date.now() < deadline, first.output()); await new Promise((r) => setTimeout(r, 5)); }
  first.signal('SIGKILL');
  assert.equal(await first.exit, null, 'it was killed');
  assert.doesNotMatch(first.output(), /data: fresh/, 'it was cut off before the data was ready');
  assert.equal(fs.existsSync(`${db}.seeding`), true, 'the marker of the unfinished seed is still there');
  // the next start: the abandoned claim is taken over, and all of the demo is seeded again
  const { proc, api } = await start({ BIOPTIME_PROFILE: 'hosted', DATA_DIR: dir });
  assert.equal((await openPreview(api, 'member')).status, 200);
  assert.equal(await proc.stop(), 0, proc.output());
  const lines = startLines(proc.output());
  for (const line of ['first start: seeding the demo data (a few seconds; up to a minute on a small host)', 'data: fresh, the demo data was seeded at this start']) assert.ok(lines.includes(line), `the start-up block says "${line}":\n${lines.join('\n')}`);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM users'), seededUsers);
  assert.deepEqual(leftovers(dir), []);
});

test('hosted: a stop asked for during the first seed ends the process at once, before the server starts', LIMIT, async () => {
  const dir = path.join(root, 'stopped start');
  const proc = launchHosted(dir, await freePort());
  await untilOutput(proc, SEEDING);
  const asked = Date.now();
  proc.signal('SIGTERM');
  const code = await exitWithin(proc, 30_000);
  const took = Date.now() - asked;
  assert.equal(code, 0, proc.output());
  assert.ok(took < 5_000, `the stop took ${took} ms`);
  assert.ok(startLines(proc.output()).includes('stopped (SIGTERM) before the server started; the next start prepares again whatever was not finished'), proc.output());
  assert.doesNotMatch(proc.output(), /bioptime-api|Server listening/);
  assert.equal(fs.existsSync(path.join(dir, 'bioptime.sqlite.seeding')), true, 'the marker stays: the next start seeds again');
});

test('a port another program holds is refused in one line before anything is prepared, on every profile', LIMIT, async () => {
  const port = await freePort();
  const holder = net.createServer();
  await new Promise<void>((resolve) => holder.listen(port, '127.0.0.1', resolve));
  try {
    for (const vars of [{ BIOPTIME_PROFILE: 'hosted' }, { BIOPTIME_PROFILE: 'hosted', BIOPTIME_MODE: 'development' }, { BIOPTIME_PROFILE: 'desktop' }] as Array<Record<string, string>>) {
      const dir = path.join(root, 'busy port', Object.values(vars).join(' '));
      const proc = launch(['--import', 'tsx', 'src/hosted.ts'], { cwd: API_ROOT, env: cleanEnv({ HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir, ...vars }) });
      assert.equal(await exitWithin(proc, 90_000), 1, proc.output());
      assert.deepEqual(ONE_LINE(proc.output()), [`[bioptime-start] the server was not started: port ${port} on 127.0.0.1 is already in use by another program: stop that program, or choose another PORT`], JSON.stringify(vars));
      assert.doesNotMatch(proc.output(), /^\s+at /m, 'no stack trace');
      assert.equal(fs.existsSync(dir), false, 'nothing was prepared');
    }
  } finally { await new Promise((resolve) => holder.close(resolve)); }
});
