/* The server bundle (`npm run api:bundle`, api/scripts/bundle.mjs): built into a temporary tree laid out like the
   repository, with no node_modules anywhere above it, and started there as the desktop app starts it
   (BIOPTIME_PROFILE=desktop). It must answer, open the preview for a member and serve the portal's index. Skipped
   only where esbuild cannot be loaded. The website and portal folders are stand-ins of the test's own, so the test
   does not depend on apps/home or on a dashboard build.

   The same tree then shows what a first start does when it cannot finish: its migrations are the test's own copies,
   so one more can be put beside them to make the seed, or the staff lockdown, fail. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { API_ROOT } from '../../src/config.js';
import { MIGRATIONS_DIR } from '../../src/db/db.js';
import { DEMO_PASSWORDS } from '../../src/seed/seed.js';
import { OPEN_PREVIEW_ACCOUNTS } from '../../src/auth/openPreview.js';
import { cleanEnv, cleanup, fileLink, freePort, http, launch, rows, tempFolder, untilListening } from '../hostedHarness.js';

after(cleanup);
const esbuildMissing = await import('esbuild').then(() => false, () => true);

// a tree laid out like the repository: apps/api/dist (the bundle), apps/dashboard/dist (the portal) and apps/home (the
// site). It sits two folders deep, so that the place where the server looks for a website by default (a folder named
// drive, four levels above apps/api) is inside the temporary folder too, where a decoy can be put
const outside = tempFolder();
const tree = path.join(outside, 'installed', 'resources', 'payload');
const decoy = path.join(outside, 'installed', 'drive');
const dist = path.join(tree, 'apps', 'api', 'dist');
const bundle = path.join(dist, 'server.mjs');
let built = false;

test('the bundle starts with the desktop profile from a tree without node_modules: health, the open preview for a member, the portal index', { skip: esbuildMissing && 'esbuild is not installed', timeout: 30_000 }, async () => {
  const portal = path.join(tree, 'apps', 'dashboard', 'dist');
  const home = path.join(tree, 'apps', 'home');
  for (const dir of [portal, home, decoy]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(portal, 'index.html'), '<!doctype html><title>Portal</title><p>the stand-in portal index</p>');
  fs.writeFileSync(path.join(home, 'index.html'), '<!doctype html><title>Site</title><p>the stand-in site index</p>');
  fs.writeFileSync(path.join(decoy, 'index.html'), '<!doctype html><title>Decoy</title><p>a folder of that name on this computer</p>');

  const build = launch([path.join(API_ROOT, 'scripts', 'bundle.mjs'), '--outdir', dist], { cwd: tree, env: cleanEnv({}) });
  assert.equal(await build.exit, 0, build.output());
  built = true;
  assert.ok(fs.statSync(bundle).size > 1_000_000, 'one file with the dependencies in it');
  const sql = (dir: string) => fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  assert.deepEqual(sql(path.join(dist, 'migrations')), sql(MIGRATIONS_DIR), 'every migration is beside the bundle');
  assert.deepEqual(fs.readdirSync(dist).sort(), ['migrations', 'server.mjs']);

  // the data folder of a person's computer: a space and a letter outside ASCII in its name
  const data = path.join(tree, 'Bioptime data é');
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const desktop = cleanEnv({ BIOPTIME_PROFILE: 'desktop', PORT: String(port), PUBLIC_ORIGIN: base, DATA_DIR: data });
  const proc = launch([bundle], { cwd: tree, env: desktop });
  await untilListening(proc, base, 25_000);
  const api = http(base);

  const health = await api.get('/api/health');
  assert.deepEqual([health.status, health.json.ok, health.json.mode], [200, true, 'demo']);
  // the open preview for a member: a session as the preview's member account, with the member home behind it
  const config = (await api.get('/api/public/config')).json;
  assert.deepEqual([config.openPreview, config.openPreviewWorkspaces, config.demoStaffHelpers], [true, ['member', 'coach', 'admin'], true]);
  const opened = await api.post('/api/auth/open-preview', { workspace: 'member' });
  assert.equal(opened.status, 200, opened.text);
  const me = await api.get('/api/auth/me', { cookie: opened.cookie });
  assert.deepEqual([me.status, (me.json.user as { email: string; role: string }).email, (me.json.user as { role: string }).role], [200, OPEN_PREVIEW_ACCOUNTS.member, 'member']);
  assert.equal((await api.get('/api/me', { cookie: opened.cookie })).status, 200, 'the seeded member home answers');
  // the portal index, at the portal's own address and at a workspace's sign-in page; the site index at the root
  for (const url of ['/portal/', '/login/client']) {
    const page = await api.get(url);
    assert.equal(page.status, 200, url);
    assert.match(page.text, /the stand-in portal index/, url);
  }
  assert.match((await api.get('/')).text, /the stand-in site index/);
  // this is one person's own computer: every workspace opens, the demo's staff passwords work, the helpers answer
  assert.equal((await api.post('/api/auth/open-preview', { workspace: 'admin' })).status, 200);
  const code = (await api.get('/api/auth/demo/totp?email=owner@demo.bioptime.test')).json.code;
  const owner = await api.post('/api/auth/login', { email: 'owner@demo.bioptime.test', password: DEMO_PASSWORDS.owner, workspace: 'admin', mfaCode: code });
  assert.equal(owner.status, 200, owner.text);
  // and only its own pages may read its answers: a page served from another address of this computer, the development
  // servers' localhost:5173 and :8081 included, is given no leave to read one, so it cannot open the administrator
  // workspace and read the session that comes back
  const preflight = (origin: string) => fetch(`${base}/api/auth/open-preview`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-bioptime-client' } });
  for (const origin of ['http://localhost:5173', 'http://localhost:8081', 'http://127.0.0.1:5173']) {
    assert.equal((await preflight(origin)).headers.get('access-control-allow-origin'), null, origin);
    const read = await fetch(`${base}/api/public/config`, { headers: { origin } });
    assert.deepEqual([read.status, read.headers.get('access-control-allow-origin'), read.headers.get('access-control-allow-credentials')], [200, null, null], origin);
  }
  assert.equal((await preflight(base)).headers.get('access-control-allow-origin'), base, 'its own pages may');
  // but the secrets are its own: nothing published signs a link
  assert.equal((await api.get(fileLink('demo-token-secret-not-for-production'))).json.error?.code, 'LINK_EXPIRED');
  const saved = JSON.parse(fs.readFileSync(path.join(data, 'hosted-secrets.json'), 'utf8')) as Record<string, string>;
  assert.equal((await api.get(fileLink(saved.TOKEN_SECRET!))).json.error?.code, 'NOT_FOUND');

  // it stops cleanly when asked, and everything it wrote is in the data folder
  assert.equal(await proc.stop(), 0, proc.output());
  assert.deepEqual(fs.readdirSync(data).sort(), ['bioptime.sqlite', 'hosted-secrets.json']);
  assert.deepEqual(fs.readdirSync(path.join(tree, 'apps', 'api')), ['dist'], 'nothing was written beside the program');
  assert.match(proc.output(), /\[bioptime-start\] profile desktop \(demo mode\)/);
  assert.match(proc.output(), new RegExp(`\\[bioptime-api\\] website ${base}/ `));

  // a program that came without its site serves no site at all: never the folder the server looks for by default,
  // which lies outside the program
  fs.renameSync(home, `${home}-away`);
  const bare = launch([bundle], { cwd: tree, env: desktop });
  await untilListening(bare, base, 25_000);
  const front = await api.get('/');
  assert.equal(front.status, 404, front.text);
  assert.doesNotMatch(front.text, /a folder of that name on this computer/);
  assert.match((await api.get('/portal/')).text, /the stand-in portal index/, 'the portal is still there');
  assert.equal(await bare.stop(), 0, bare.output());
  fs.renameSync(`${home}-away`, home);
});

test('a first start that cannot finish ends with a failure and keeps no database, so the next start seeds again; data that was there before is never removed', { skip: esbuildMissing && 'esbuild is not installed', timeout: 120_000 }, async () => {
  assert.ok(built, 'the bundle was built by the test above');
  const migrations = path.join(dist, 'migrations');
  const data = path.join(tree, 'hosted data');
  const database = path.join(data, 'bioptime.sqlite');
  const launchHosted = async () => {
    const port = await freePort();
    const proc = launch([bundle], { cwd: tree, env: cleanEnv({ BIOPTIME_PROFILE: 'hosted', HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data }) });
    return { proc, base: `http://127.0.0.1:${port}` };
  };
  /** A start that must end by itself, without ever answering the health check. Returns what it printed. */
  const failedStart = async (): Promise<string> => {
    const { proc, base } = await launchHosted();
    await assert.rejects(untilListening(proc, base), /the process ended before it listened/, 'it must not serve');
    assert.equal(await proc.exit, 1, proc.output());
    assert.match(proc.output(), /\[bioptime-start\] the server was not started: /);
    assert.doesNotMatch(proc.output(), /bioptime-api|Server listening/);
    return proc.output();
  };
  const broken = path.join(migrations, '9998_broken.sql');
  const noLockdown = path.join(migrations, '9999_no_lockdown.sql');
  const stopLockdown = "CREATE TRIGGER test_no_lockdown BEFORE UPDATE OF password_hash ON users WHEN OLD.role IN ('admin', 'owner') BEGIN SELECT RAISE(ABORT, 'the test stops the staff lockdown'); END;";

  // the seed throws: one more migration that cannot be applied, after the real ones have made the database
  fs.writeFileSync(broken, 'CREATE TABLE this is not SQL;');
  let output = await failedStart();
  assert.match(output, /\[bioptime-start\] first start: seeding the demo data/);
  assert.match(output, /\[bioptime-start\] the first start did not finish: nothing of its database is kept, and the next start seeds again/);
  assert.deepEqual(fs.readdirSync(data), ['hosted-secrets.json'], 'no database, no journal file and no marker are left');
  fs.rmSync(broken);

  // the seed works and the staff lockdown throws: the database holds the whole demo, with the README's passwords still good
  fs.writeFileSync(noLockdown, stopLockdown);
  output = await failedStart();
  assert.match(output, /the test stops the staff lockdown/);
  assert.match(output, /lockStaffAccounts/, 'it was the lockdown that failed, not the seed');
  assert.match(output, /the first start did not finish: nothing of its database is kept/);
  assert.deepEqual(fs.readdirSync(data), ['hosted-secrets.json']);
  fs.rmSync(noLockdown);

  // the next start seeds again and serves the demo (the bundle prepares it on its worker thread, as in the image)
  const { proc, base } = await launchHosted();
  await untilListening(proc, base);
  const opened = await http(base).post('/api/auth/open-preview', { workspace: 'member' });
  assert.equal(opened.status, 200, opened.text);
  assert.equal(await proc.stop(), 0, proc.output());
  assert.match(proc.output(), /\[bioptime-start\] the data was prepared in \d+\.\d s; meanwhile the port answered \d+ requests? with "starting"/);
  const users = () => rows<{ n: number }>(database, 'SELECT COUNT(*) n FROM users')[0]!.n;
  const seeded = users();
  assert.ok(seeded > 4);

  // a later start that fails (here: a newer build whose lockdown cannot run) ends with a failure too, and the data stays
  fs.writeFileSync(noLockdown, stopLockdown);
  output = await failedStart();
  assert.match(output, /the test stops the staff lockdown/);
  assert.doesNotMatch(output, /the first start did not finish/);
  assert.equal(users(), seeded, 'the data that was there is still there');
});
