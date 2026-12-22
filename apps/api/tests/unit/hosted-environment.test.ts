/* The environment of a hosted or desktop start (api/hosted/environment.ts) and its generated secrets
   (api/hosted/secrets.ts): what each profile sets, that a value the operator set always wins, that an empty value
   counts as not set, that a published secret is never left in use, that nothing opens the administrator workspace of
   a hosted demo to the whole internet, and that without a profile nothing is planned. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { API_ROOT, PLATFORM_ROOT } from '../../src/config.js';
import { openAdminDoor, planEnvironment, startupLines, PUBLISHED_SECRETS, SECRET_NAMES, HOSTED_TRUST_PROXY, type Plan, type Probes, type StartFacts } from '../../src/hosted/environment.js';
import { generatedSecrets, SECRETS_FILE } from '../../src/hosted/secrets.js';
import { DEMO_PASSWORDS } from '../../src/seed/seed.js';

type Env = Record<string, string>;
const ROOT = path.resolve('/srv/bioptime');
const API = path.join(ROOT, 'apps', 'api');
const HOME = path.join(ROOT, 'apps', 'home');
const DATA = path.join(API, 'data');
/** Probes of a machine where exactly these folders exist (and these are writable). */
const probes = (dirs: string[] = [HOME], writable: string[] = []): Probes => ({ apiRoot: API, platformRoot: ROOT, isDir: (d) => dirs.includes(d), isWritableDir: (d) => writable.includes(d) });
const plan = (env: Env, p: Probes = probes()): Plan => planEnvironment(env, p);
const dataPaths = (dir: string) => ({ DATABASE_PATH: path.join(dir, 'bioptime.sqlite'), REPORTS_DIR: path.join(dir, 'reports'), ASSETS_DIR: path.join(dir, 'assets'), PRIVATE_FILES_DIR: path.join(dir, 'private') });

const HOSTED_DEFAULTS = {
  BIOPTIME_MODE: 'demo', HOST: '0.0.0.0', PORT: '3000', PUBLIC_ORIGIN: 'http://localhost:3000', ...dataPaths(DATA),
  CORS_ORIGINS: '', OPEN_PREVIEW: '1', OPEN_PREVIEW_WORKSPACES: 'member,coach', DEMO_STAFF_HELPERS: '0', WEBSITE_DIR: HOME,
};
const DESKTOP = { BIOPTIME_PROFILE: 'desktop', DATA_DIR: path.resolve('/home/tester/Bioptime data') };
const DESKTOP_DEFAULTS = {
  BIOPTIME_MODE: 'demo', HOST: '127.0.0.1', PORT: '3817', PUBLIC_ORIGIN: 'http://127.0.0.1:3817', ...dataPaths(DESKTOP.DATA_DIR),
  ALLOWED_HOSTS: '127.0.0.1:3817,localhost:3817', CORS_ORIGINS: '', OPEN_PREVIEW: '1', WEBSITE_DIR: HOME,
};
/** A value an operator might set for a variable: valid where the plan itself reads the value. */
const operatorValue = (name: string): string => ({ BIOPTIME_MODE: 'demo', PORT: '8080', PUBLIC_ORIGIN: 'https://demo.example.org', OPEN_PREVIEW: '1', OPEN_PREVIEW_WORKSPACES: 'coach,admin', DEMO_STAFF_HELPERS: '1' } as Env)[name] ?? `set-by-the-operator-for-${name.toLowerCase()}`;
const GATE = { PREVIEW_GATE_PASSWORD: 'a password for the gate' };

/* ---------- no profile ---------- */

test('without BIOPTIME_PROFILE nothing is planned, whatever else the environment holds', () => {
  const nothing = { profile: null, refusal: null, demo: false, set: {}, unset: [], generate: [], dataDir: '', lockStaff: false, adminPassword: null, gate: false, notes: [] };
  assert.deepEqual(plan({}), nothing);
  assert.deepEqual(plan({ BIOPTIME_PROFILE: '' }), nothing, 'an empty profile is no profile');
  assert.deepEqual(plan({ BIOPTIME_PROFILE: '  ' }), nothing, 'nor is one of spaces only');
  // a host's variables, a data folder, published secrets and empty folders change nothing on their own
  assert.deepEqual(plan({ PORT: '10000', RENDER_EXTERNAL_URL: 'https://x.onrender.com', DATA_DIR: '/data', DEMO_ADMIN_PASSWORD: 'a-long-enough-password', SESSION_SECRET: 'change-me-session-secret', WEBSITE_DIR: '', BIOPTIME_MODE: 'development', OPEN_PREVIEW_WORKSPACES: 'admin', ...GATE }, probes([HOME, '/data'], ['/data'])), nothing);
});

test('a profile other than hosted or desktop is refused in one line, and nothing is planned', () => {
  for (const value of ['Hosted', 'production', 'host ed', 'desktop,hosted']) {
    const p = plan({ BIOPTIME_PROFILE: value });
    assert.match(p.refusal ?? '', /^BIOPTIME_PROFILE=.* is not understood: set it to hosted or desktop/);
    assert.ok(p.refusal!.includes(value) && !p.refusal!.includes('\n'));
    assert.deepEqual([p.profile, p.set, p.unset, p.generate], [null, {}, [], []]);
  }
  // a space typed after the name is not another profile (it cannot be seen in a dashboard field)
  assert.deepEqual([plan({ BIOPTIME_PROFILE: 'hosted ' }).profile, plan({ ...DESKTOP, BIOPTIME_PROFILE: ' desktop' }).profile], ['hosted', 'desktop']);
});

/* ---------- hosted ---------- */

test('hosted: a bare environment gets the shared-link settings, the data folder beside the program and four secrets to generate', () => {
  const p = plan({ BIOPTIME_PROFILE: 'hosted' });
  assert.equal(p.refusal, null);
  assert.deepEqual(p.set, HOSTED_DEFAULTS);
  assert.deepEqual([p.profile, p.demo, p.lockStaff, p.adminPassword, p.dataDir, p.unset], ['hosted', true, true, null, DATA, []]);
  assert.deepEqual(p.generate, [...SECRET_NAMES]);
  assert.ok(!('TRUST_PROXY' in p.set), 'no platform was recognised: the proxy setting stays as it is');
  assert.ok(p.notes.some((n) => /PUBLIC_ORIGIN is http:\/\/localhost:3000; set PUBLIC_ORIGIN/.test(n)), 'the log says the address is a guess');
  assert.ok(p.notes.some((n) => /TRUST_PROXY stays unset/.test(n)));
});

test('hosted: the port and the public address come from the platform, the proxy is trusted by private range and never as "true"', () => {
  const cases: Array<[Env, string, string]> = [
    [{ RENDER_EXTERNAL_URL: 'https://bioptime-demo.onrender.com' }, 'https://bioptime-demo.onrender.com', 'RENDER_EXTERNAL_URL'],
    [{ RENDER_EXTERNAL_URL: 'https://bioptime-demo.onrender.com/' }, 'https://bioptime-demo.onrender.com', 'RENDER_EXTERNAL_URL'],
    [{ RAILWAY_PUBLIC_DOMAIN: 'bioptime-demo.up.railway.app' }, 'https://bioptime-demo.up.railway.app', 'RAILWAY_PUBLIC_DOMAIN'],
    [{ RAILWAY_PUBLIC_DOMAIN: 'https://bioptime-demo.up.railway.app/' }, 'https://bioptime-demo.up.railway.app', 'RAILWAY_PUBLIC_DOMAIN'],
    [{ FLY_APP_NAME: 'bioptime-demo' }, 'https://bioptime-demo.fly.dev', 'FLY_APP_NAME'],
    [{ KOYEB_PUBLIC_DOMAIN: 'bioptime-demo-org.koyeb.app' }, 'https://bioptime-demo-org.koyeb.app', 'KOYEB_PUBLIC_DOMAIN'],
    // several at once: the first in the list that holds a usable address
    [{ KOYEB_PUBLIC_DOMAIN: 'k.koyeb.app', FLY_APP_NAME: 'f', RAILWAY_PUBLIC_DOMAIN: 'r.up.railway.app' }, 'https://r.up.railway.app', 'RAILWAY_PUBLIC_DOMAIN'],
    [{ RENDER_EXTERNAL_URL: 'not an address', KOYEB_PUBLIC_DOMAIN: 'k.koyeb.app' }, 'https://k.koyeb.app', 'KOYEB_PUBLIC_DOMAIN'],
  ];
  for (const [vars, origin, from] of cases) {
    const p = plan({ BIOPTIME_PROFILE: 'hosted', PORT: '10000', ...vars });
    assert.equal(p.set.PUBLIC_ORIGIN, origin, JSON.stringify(vars));
    assert.ok(p.notes.includes(`PUBLIC_ORIGIN comes from ${from}`), JSON.stringify(p.notes));
    assert.equal(p.set.TRUST_PROXY, HOSTED_TRUST_PROXY);
    assert.ok(!('PORT' in p.set), 'the platform set the port');
  }
  assert.equal(HOSTED_TRUST_PROXY, 'loopback,linklocal,uniquelocal');
  // a value that is not a plain address is ignored and said so; the proxy is still there
  for (const bad of [{ RENDER_EXTERNAL_URL: 'ftp://x.onrender.com' }, { RENDER_EXTERNAL_URL: 'https://x.onrender.com/some/path' }, { FLY_APP_NAME: 'a/b' }, { RAILWAY_PUBLIC_DOMAIN: 'user:word@r.up.railway.app' }, { KOYEB_PUBLIC_DOMAIN: 'two words' }] as Env[]) {
    const p = plan({ BIOPTIME_PROFILE: 'hosted', PORT: '10000', ...bad });
    assert.equal(p.set.PUBLIC_ORIGIN, 'http://localhost:10000', JSON.stringify(bad));
    assert.ok(p.notes.some((n) => n === `${Object.keys(bad)[0]} does not hold a usable address and was ignored`), JSON.stringify(p.notes));
    assert.equal(p.set.TRUST_PROXY, HOSTED_TRUST_PROXY);
  }
  // an operator's own proxy setting stays, and "true" is called out
  const own = plan({ BIOPTIME_PROFILE: 'hosted', RENDER_EXTERNAL_URL: 'https://x.onrender.com', TRUST_PROXY: 'true' });
  assert.ok(!('TRUST_PROXY' in own.set));
  assert.ok(own.notes.some((n) => /TRUST_PROXY=true lets every visitor choose their own address/.test(n)));
});

test('hosted: the data folder is DATA_DIR, else /data when it can be written to, else the folder beside the program', () => {
  assert.equal(plan({ BIOPTIME_PROFILE: 'hosted' }, probes([HOME, '/data'], ['/data'])).dataDir, '/data');
  assert.deepEqual(plan({ BIOPTIME_PROFILE: 'hosted' }, probes([HOME, '/data'], ['/data'])).set.DATABASE_PATH, path.join('/data', 'bioptime.sqlite'));
  assert.equal(plan({ BIOPTIME_PROFILE: 'hosted' }, probes([HOME, '/data'], [API])).dataDir, DATA, '/data exists but cannot be written to');
  const own = path.resolve('/var/lib/bioptime');
  const explicit = plan({ BIOPTIME_PROFILE: 'hosted', DATA_DIR: own }, probes([HOME, '/data'], ['/data']));
  assert.equal(explicit.dataDir, own);
  assert.deepEqual(Object.fromEntries(Object.entries(explicit.set).filter(([k]) => k in dataPaths(''))), dataPaths(own));
  assert.equal(plan({ BIOPTIME_PROFILE: 'hosted', DATA_DIR: 'storage/demo' }).dataDir, path.join(API, 'storage', 'demo'), 'a relative folder is taken from apps/api, as every path setting is');
  assert.equal(plan({ BIOPTIME_PROFILE: 'hosted', DATA_DIR: '' }).dataDir, DATA, 'an empty DATA_DIR is no DATA_DIR');
});

test('hosted: a /data the server\'s user cannot write to is named in the log, and in the refusal when the folder beside the program cannot be written either', () => {
  const passedOver = `/data cannot be written to by this server's user, so the data is kept in ${DATA} instead: give that user write access to /data to keep the data there`;
  const refused = `/data cannot be written to by this server's user, and neither can ${DATA}, the folder used in its place: give that user write access to /data, or set DATA_DIR to a folder it can write to`;
  // a disk or volume of the system's main user at /data, and a program folder the server's user may write to (or a
  // data folder there already): the start goes on beside the program, and the log says why /data was not used
  for (const p of [probes([HOME, '/data'], [API]), probes([HOME, '/data', DATA], [DATA])]) {
    const beside = plan({ BIOPTIME_PROFILE: 'hosted' }, p);
    assert.deepEqual([beside.refusal, beside.dataDir], [null, DATA]);
    assert.ok(beside.notes.includes(passedOver), beside.notes.join('\n'));
    assert.ok(startupLines(beside, { publicOrigin: 'http://localhost:3000', databasePath: path.join(DATA, 'bioptime.sqlite'), seeded: true, migrated: [], openWorkspaces: ['member', 'coach'], staffHelpers: false, staffAccounts: 4, secretsCreated: [], secretsFile: path.join(DATA, 'hosted-secrets.json') }).includes(`note: ${passedOver}`));
  }
  // as in the image, where the program folder belongs to the system's main user too: refused in one line naming /data,
  // before anything is written
  for (const env of [{ BIOPTIME_PROFILE: 'hosted' }, { BIOPTIME_PROFILE: 'hosted', BIOPTIME_MODE: 'development' }, { BIOPTIME_PROFILE: 'hosted', DATABASE_PATH: '/var/lib/bioptime.sqlite' }] as Env[]) {
    const p = plan(env, probes([HOME, '/data'], []));
    assert.equal(p.refusal, refused, JSON.stringify(env));
    assert.deepEqual([p.profile, p.set, p.generate], [null, {}, []]);
  }
  // nothing changes where /data is not in the way: it is written to, it does not exist, or DATA_DIR names the folder
  assert.ok(!plan({ BIOPTIME_PROFILE: 'hosted' }, probes([HOME, '/data'], ['/data'])).notes.some((n) => n.startsWith('/data')));
  assert.ok(!plan({ BIOPTIME_PROFILE: 'hosted' }, probes([HOME], [API])).notes.some((n) => n.startsWith('/data')));
  const own = path.resolve('/var/lib/bioptime');
  assert.deepEqual([plan({ BIOPTIME_PROFILE: 'hosted', DATA_DIR: own }, probes([HOME, '/data'], [])).refusal, plan({ BIOPTIME_PROFILE: 'hosted', DATA_DIR: own }, probes([HOME, '/data'], [])).dataDir], [null, own]);
  // nor where the data folder holds nothing: every data path and every secret set by the operator
  const everything = { BIOPTIME_PROFILE: 'hosted', DATABASE_PATH: '/srv/db/bioptime.sqlite', REPORTS_DIR: '/srv/reports', ASSETS_DIR: '/srv/assets', PRIVATE_FILES_DIR: '/srv/private', ...Object.fromEntries(SECRET_NAMES.map((name) => [name, `an operator secret for ${name}`])) };
  const unused = plan(everything, probes([HOME, '/data'], []));
  assert.deepEqual([unused.refusal, unused.generate], [null, []]);
  assert.ok(!unused.notes.some((n) => n.startsWith('/data')));
});

test('a space pasted before or after DATA_DIR is not part of the folder (it cannot be seen in a host\'s settings)', () => {
  const own = path.resolve('/var/lib/bioptime');
  for (const value of [`${own} `, ` ${own}`, `\t${own}  `, ` ${own}\n`]) {
    for (const profile of ['hosted', 'desktop']) {
      const p = plan({ BIOPTIME_PROFILE: profile, DATA_DIR: value }, probes([HOME, '/data'], ['/data']));
      assert.equal(p.dataDir, own, `${profile} ${JSON.stringify(value)}`);
      assert.deepEqual(Object.fromEntries(Object.entries(p.set).filter(([k]) => k in dataPaths(''))), dataPaths(own), `${profile} ${JSON.stringify(value)}`);
    }
  }
  assert.equal(plan({ BIOPTIME_PROFILE: 'hosted', DATA_DIR: ' storage/demo ' }).dataDir, path.join(API, 'storage', 'demo'), 'a relative folder too');
});

test('hosted: the built-in site is used only when its folder exists and the real website folder is not there', () => {
  const realSite = path.resolve(API, '../../../../drive');
  assert.equal(plan({ BIOPTIME_PROFILE: 'hosted' }).set.WEBSITE_DIR, HOME);
  const both = plan({ BIOPTIME_PROFILE: 'hosted' }, probes([HOME, realSite]));
  assert.ok(!('WEBSITE_DIR' in both.set), 'the real website wins');
  const neither = plan({ BIOPTIME_PROFILE: 'hosted' }, probes([]));
  assert.ok(!('WEBSITE_DIR' in neither.set), 'a missing folder is never named');
  assert.ok(neither.notes.some((n) => n.includes(HOME) && /is missing/.test(n)));
});

test('a value the operator set is never planned over, in either profile', () => {
  // (the hosted one behind the preview gate, where even the settings that open the administrator workspace are the
  // operator's to choose; without the gate those two are refused, see below)
  const bases: Array<[Env, Record<string, string>]> = [
    [{ BIOPTIME_PROFILE: 'hosted', FLY_APP_NAME: 'bioptime-demo', ...GATE }, { ...HOSTED_DEFAULTS, PUBLIC_ORIGIN: 'https://bioptime-demo.fly.dev', TRUST_PROXY: HOSTED_TRUST_PROXY }],
    [DESKTOP, DESKTOP_DEFAULTS],
  ];
  for (const [base, defaults] of bases) {
    assert.deepEqual(plan(base).set, defaults);
    for (const name of Object.keys(defaults)) {
      const p = plan({ ...base, [name]: operatorValue(name) });
      assert.equal(p.refusal, null, name);
      assert.ok(!(name in p.set), `${base.BIOPTIME_PROFILE}: ${name} was set by the operator and is planned over`);
    }
    // all of them at once: nothing is left to plan
    const all = plan({ ...base, ...Object.fromEntries(Object.keys(defaults).map((name) => [name, operatorValue(name)])) });
    assert.deepEqual(all.set, {}, `${base.BIOPTIME_PROFILE}: every variable set by the operator`);
  }
  // a secret of the operator's own is not replaced either
  const secrets = Object.fromEntries(SECRET_NAMES.map((name) => [name, `the-operators-own-${name.toLowerCase()}`]));
  assert.deepEqual(plan({ BIOPTIME_PROFILE: 'hosted', ...secrets }).generate, []);
  assert.deepEqual(plan({ ...DESKTOP, SESSION_SECRET: secrets.SESSION_SECRET! }).generate, SECRET_NAMES.filter((n) => n !== 'SESSION_SECRET'));
});

test('an empty value, or one of spaces only, counts as not set: the plan is the one of an environment without the variable', () => {
  const bases: Array<[Env, Record<string, string>]> = [[{ BIOPTIME_PROFILE: 'hosted' }, HOSTED_DEFAULTS], [DESKTOP, DESKTOP_DEFAULTS]];
  for (const [base, defaults] of bases) {
    for (const blank of ['', ' ', ' \t ']) {
      const blanks = Object.fromEntries([...Object.keys(defaults), ...SECRET_NAMES, 'TRUST_PROXY', 'DEMO_ADMIN_PASSWORD', 'PREVIEW_GATE_PASSWORD', 'RENDER_EXTERNAL_URL', 'FLY_APP_NAME', 'DASHBOARD_DIR', 'EXERCISE_MEDIA_DIR'].map((name) => [name, blank]));
      const p = plan({ ...blanks, ...base });
      const bare = plan(base);
      assert.deepEqual(p.set, defaults, `${base.BIOPTIME_PROFILE} with "${blank}"`);
      assert.deepEqual([p.generate, p.adminPassword, p.dataDir, p.lockStaff, p.gate, p.refusal], [bare.generate, null, bare.dataDir, bare.lockStaff, false, null]);
      // an empty folder setting would be read as apps/api itself and served: it is taken out of the environment
      assert.deepEqual(p.unset, ['DASHBOARD_DIR', 'EXERCISE_MEDIA_DIR'], 'WEBSITE_DIR is given a value; the other two are removed');
    }
  }
  const noSite = plan({ BIOPTIME_PROFILE: 'hosted', WEBSITE_DIR: '' }, probes([]));
  assert.deepEqual(noSite.unset, ['WEBSITE_DIR'], 'with no built-in site to name, the empty WEBSITE_DIR is removed too');
  assert.deepEqual(plan({ BIOPTIME_PROFILE: 'hosted' }).unset, [], 'a variable that is not there is not removed');
});

/* ---------- the administrator workspace of a hosted demo ---------- */

test('hosted: a setting that opens the administrator workspace without a password is refused, unless the preview gate is on', () => {
  const refused = (vars: Env, names: RegExp) => {
    const p = plan({ BIOPTIME_PROFILE: 'hosted', ...vars });
    assert.match(p.refusal ?? '', names, JSON.stringify(vars));
    assert.match(p.refusal!, /PREVIEW_GATE_PASSWORD/, 'the line names the way to allow it');
    assert.ok(!p.refusal!.includes('\n'));
    assert.deepEqual([p.profile, p.set, p.generate, p.lockStaff], [null, {}, [], false], 'and nothing is planned');
  };
  // the open preview for the administrator workspace: the owner account opens with no password at all
  for (const list of ['admin', 'member,coach,admin', ' member , admin ', 'admin,admin']) {
    refused({ OPEN_PREVIEW_WORKSPACES: list }, /^OPEN_PREVIEW_WORKSPACES lists admin/);
    refused({ OPEN_PREVIEW_WORKSPACES: list, OPEN_PREVIEW: ' 1 ' }, /^OPEN_PREVIEW_WORKSPACES lists admin/);
    refused({ OPEN_PREVIEW_WORKSPACES: list, PREVIEW_GATE_PASSWORD: '' }, /^OPEN_PREVIEW_WORKSPACES lists admin/);
    refused({ OPEN_PREVIEW_WORKSPACES: list, PREVIEW_GATE_PASSWORD: '   ' }, /^OPEN_PREVIEW_WORKSPACES lists admin/);
    refused({ OPEN_PREVIEW_WORKSPACES: list, DEMO_ADMIN_PASSWORD: 'a passphrase the operator chose' }, /^OPEN_PREVIEW_WORKSPACES lists admin/);
  }
  // the demo helpers of staff accounts: a reset link and an authenticator code for whoever asks
  for (const on of ['1', ' 1 ']) refused({ DEMO_STAFF_HELPERS: on }, /^DEMO_STAFF_HELPERS=1 hands/);
  // behind the gate both are the operator's choice, and theirs is the value in use
  const gated = plan({ BIOPTIME_PROFILE: 'hosted', OPEN_PREVIEW_WORKSPACES: 'member,coach,admin', DEMO_STAFF_HELPERS: '1', ...GATE });
  assert.deepEqual([gated.refusal, gated.gate, gated.lockStaff], [null, true, true]);
  assert.ok(!('OPEN_PREVIEW_WORKSPACES' in gated.set) && !('DEMO_STAFF_HELPERS' in gated.set));
  assert.ok(!JSON.stringify(gated).includes(GATE.PREVIEW_GATE_PASSWORD), 'the gate password itself is never in the plan');
  // nothing opens when the open preview is off, and the other workspaces are not the administrator one
  for (const fine of [{ OPEN_PREVIEW_WORKSPACES: 'admin', OPEN_PREVIEW: '0' }, { OPEN_PREVIEW_WORKSPACES: 'member' }, { OPEN_PREVIEW_WORKSPACES: 'coach,member' }, { DEMO_STAFF_HELPERS: '0' }, { OPEN_PREVIEW: '1' }] as Env[]) {
    assert.equal(plan({ BIOPTIME_PROFILE: 'hosted', ...fine }).refusal, null, JSON.stringify(fine));
  }
  // a field left blank (even with a space in it) opens nothing: config.ts would read a blank list as all three
  // workspaces and a blank helper setting as on, so the profile's own values are put there
  const blank = plan({ BIOPTIME_PROFILE: 'hosted', OPEN_PREVIEW_WORKSPACES: ' ', DEMO_STAFF_HELPERS: ' ', OPEN_PREVIEW: ' ' });
  assert.deepEqual([blank.refusal, blank.set.OPEN_PREVIEW, blank.set.OPEN_PREVIEW_WORKSPACES, blank.set.DEMO_STAFF_HELPERS], [null, '1', 'member,coach', '0']);
  // on one person's own computer, and outside demo mode (where neither setting exists), nothing is refused
  assert.equal(plan({ ...DESKTOP, OPEN_PREVIEW_WORKSPACES: 'member,coach,admin', DEMO_STAFF_HELPERS: '1' }).refusal, null);
  assert.equal(plan(DESKTOP).refusal, null, 'the desktop opens all three by leaving the list unset');
  assert.equal(plan({ BIOPTIME_PROFILE: 'hosted', BIOPTIME_MODE: 'development', OPEN_PREVIEW_WORKSPACES: 'admin', DEMO_STAFF_HELPERS: '1' }).refusal, null);
});

test('the check on what the server will really open: the administrator workspace or the staff helpers, without the gate', () => {
  assert.match(openAdminDoor({ workspaces: ['member', 'coach', 'admin'], staffHelpers: false }, false) ?? '', /^OPEN_PREVIEW_WORKSPACES lists admin/);
  assert.match(openAdminDoor({ workspaces: ['member'], staffHelpers: true }, false) ?? '', /^DEMO_STAFF_HELPERS=1 hands/);
  assert.equal(openAdminDoor({ workspaces: ['member', 'coach'], staffHelpers: false }, false), null);
  assert.equal(openAdminDoor({ workspaces: [], staffHelpers: false }, false), null);
  assert.equal(openAdminDoor({ workspaces: ['member', 'coach', 'admin'], staffHelpers: true }, true), null, 'behind the gate it is the operator\'s choice');
});

/* ---------- secrets ---------- */

test('a secret that is unset, empty or published in the repository is generated, under either profile and in any mode', () => {
  for (const base of [{ BIOPTIME_PROFILE: 'hosted' }, DESKTOP, { BIOPTIME_PROFILE: 'hosted', BIOPTIME_MODE: 'development' }, { ...DESKTOP, BIOPTIME_MODE: 'development' }] as Env[]) {
    assert.deepEqual(plan(base).generate, [...SECRET_NAMES]);
    for (const published of PUBLISHED_SECRETS) {
      for (const name of SECRET_NAMES) {
        const p = plan({ ...base, [name]: published });
        assert.deepEqual(p.generate, [...SECRET_NAMES], `${name}=${published} is replaced`);
        assert.ok(p.notes.some((n) => n.startsWith(`${name}: the value set is published in the repository`)), 'and the log says so');
        assert.ok(!(name in p.set), 'the generated value comes from the secrets file, not from the plan');
        assert.deepEqual(plan({ ...base, [name]: ` ${published} ` }).generate, [...SECRET_NAMES], 'a space around it does not make it private');
      }
    }
  }
});

test('the published secrets are exactly the defaults of config.ts and the placeholders of .env.example', () => {
  const config = fs.readFileSync(path.join(API_ROOT, 'src', 'config.ts'), 'utf8');
  const example = fs.readFileSync(path.join(PLATFORM_ROOT, '.env.example'), 'utf8');
  const found: string[] = [];
  for (const name of SECRET_NAMES) {
    const inConfig = new RegExp(`^\\s+${name}: z\\.string\\(\\)[^\\n]*\\.default\\('([^']+)'\\)`, 'm').exec(config)?.[1];
    const inExample = new RegExp(`^${name}=(.+)$`, 'm').exec(example)?.[1];
    assert.ok(inConfig, `config.ts has a default for ${name}`);
    assert.ok(inExample, `.env.example has a placeholder for ${name}`);
    found.push(inConfig!, inExample!);
  }
  assert.deepEqual([...PUBLISHED_SECRETS].sort(), [...new Set(found)].sort());
});

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bioptime-secrets-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test('generated secrets: 32 random bytes each, kept in a file only the server can read, and reused at the next start', { skip: process.platform === 'win32' && 'file modes are not kept on Windows' }, () => {
  const dir = path.join(scratch, 'first', 'data folder');
  const first = generatedSecrets(dir, SECRET_NAMES);
  assert.equal(first.file, path.join(dir, SECRETS_FILE));
  assert.deepEqual(first.created, [...SECRET_NAMES]);
  const values = SECRET_NAMES.map((name) => first.values[name]!);
  for (const v of values) assert.match(v, /^[0-9a-f]{64}$/);
  assert.equal(new Set(values).size, 4, 'four different values');
  for (const v of values) assert.ok(!PUBLISHED_SECRETS.includes(v));
  assert.equal(fs.statSync(first.file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir), [SECRETS_FILE], 'no temporary file is left');
  const bytes = fs.readFileSync(first.file, 'utf8');
  // the next start: the same values, nothing generated, the file as it was
  fs.chmodSync(first.file, 0o644); // an operator's copy or restore may have widened it
  const second = generatedSecrets(dir, SECRET_NAMES);
  assert.deepEqual(second.values, first.values);
  assert.deepEqual(second.created, []);
  assert.equal(fs.readFileSync(first.file, 'utf8'), bytes);
  assert.equal(fs.statSync(first.file).mode & 0o777, 0o600, 'and it is private again');
});

test('generated secrets: only the names asked for are returned, earlier ones are kept, and a damaged file is replaced', () => {
  const dir = path.join(scratch, 'second');
  const some = generatedSecrets(dir, ['TOKEN_SECRET']);
  assert.deepEqual([Object.keys(some.values), some.created], [['TOKEN_SECRET'], ['TOKEN_SECRET']]);
  const more = generatedSecrets(dir, ['SESSION_SECRET', 'TOKEN_SECRET']);
  assert.equal(more.values.TOKEN_SECRET, some.values.TOKEN_SECRET, 'the earlier one is reused');
  assert.deepEqual(more.created, ['SESSION_SECRET']);
  // the operator sets TOKEN_SECRET themselves for a while: nothing is asked for it, and the saved one is still there after
  const fewer = generatedSecrets(dir, ['SESSION_SECRET']);
  assert.deepEqual([fewer.values, fewer.created], [{ SESSION_SECRET: more.values.SESSION_SECRET }, []]);
  assert.equal(generatedSecrets(dir, ['TOKEN_SECRET']).values.TOKEN_SECRET, some.values.TOKEN_SECRET);
  // nothing asked for: nothing is written, not even the folder
  const untouched = path.join(scratch, 'never');
  assert.deepEqual(generatedSecrets(untouched, []), { values: {}, created: [], file: path.join(untouched, SECRETS_FILE) });
  assert.equal(fs.existsSync(untouched), false);
  // a value that this file did not write (a published one, typed in by hand) is not trusted, and a broken file is replaced
  fs.writeFileSync(more.file, JSON.stringify({ SESSION_SECRET: 'demo-session-secret-not-for-production', TOKEN_SECRET: some.values.TOKEN_SECRET }));
  const repaired = generatedSecrets(dir, ['SESSION_SECRET', 'TOKEN_SECRET']);
  assert.deepEqual(repaired.created, ['SESSION_SECRET']);
  assert.match(repaired.values.SESSION_SECRET!, /^[0-9a-f]{64}$/);
  assert.equal(repaired.values.TOKEN_SECRET, some.values.TOKEN_SECRET);
  fs.writeFileSync(more.file, '{ not json');
  const fresh = generatedSecrets(dir, ['SESSION_SECRET', 'TOKEN_SECRET']);
  assert.deepEqual(fresh.created, ['SESSION_SECRET', 'TOKEN_SECRET']);
  assert.deepEqual(JSON.parse(fs.readFileSync(more.file, 'utf8')).TOKEN_SECRET, fresh.values.TOKEN_SECRET);
});

test('generated secrets: a data folder that cannot be written to stops the start with a line that names it', () => {
  const blocker = path.join(scratch, 'a-file');
  fs.writeFileSync(blocker, 'not a folder');
  const dir = path.join(blocker, 'data');
  assert.throws(() => generatedSecrets(dir, SECRET_NAMES), (e: Error) => e.message.startsWith(`the generated secrets could not be saved in ${path.join(dir, SECRETS_FILE)}`) && /DATA_DIR/.test(e.message));
});

/* ---------- desktop ---------- */

test('desktop: loopback only, the data folder it is given, every workspace open, the demo helpers on and no staff lockdown', () => {
  const p = plan(DESKTOP);
  assert.deepEqual(p.set, DESKTOP_DEFAULTS);
  assert.deepEqual([p.profile, p.demo, p.lockStaff, p.adminPassword, p.dataDir], ['desktop', true, false, null, DESKTOP.DATA_DIR]);
  for (const name of ['OPEN_PREVIEW_WORKSPACES', 'DEMO_STAFF_HELPERS', 'TRUST_PROXY']) assert.ok(!(name in p.set), `${name} is left alone on the desktop`);
  // no other origin is trusted, as on a host: the development origins the server trusts by default would otherwise be
  // let in with credentials, and every workspace opens without a password here
  assert.equal(p.set.CORS_ORIGINS, '');
  // the port and the address the app passes are used as they are, and the allowed hosts follow the port
  const passed = plan({ ...DESKTOP, PORT: '49231', PUBLIC_ORIGIN: 'http://127.0.0.1:49231' });
  assert.deepEqual([passed.set.PORT, passed.set.PUBLIC_ORIGIN, passed.set.ALLOWED_HOSTS], [undefined, undefined, '127.0.0.1:49231,localhost:49231']);
  assert.equal(plan({ ...DESKTOP, PORT: '49231' }).set.PUBLIC_ORIGIN, 'http://127.0.0.1:49231');
  // a platform's variables mean nothing here
  assert.deepEqual(plan({ ...DESKTOP, RENDER_EXTERNAL_URL: 'https://x.onrender.com', FLY_APP_NAME: 'x' }).set, DESKTOP_DEFAULTS);
  // OPEN_PREVIEW=0 keeps sign-in on
  assert.ok(!('OPEN_PREVIEW' in plan({ ...DESKTOP, OPEN_PREVIEW: '0' }).set));
  // the built-in site is used whenever it is there, even beside the real website folder
  assert.equal(plan(DESKTOP, probes([HOME, path.resolve(API, '../../../../drive')])).set.WEBSITE_DIR, HOME);
  // and it is named even when it is missing (no site is served then): the default website folder lies outside the
  // installed program, and a folder of that name on someone's computer must never be served
  const noHome = plan(DESKTOP, probes([path.resolve(API, '../../../../drive')]));
  assert.equal(noHome.set.WEBSITE_DIR, HOME);
  assert.ok(noHome.notes.some((n) => n.includes(HOME) && /is missing/.test(n)));
});

test('desktop: without DATA_DIR the start is refused, because the data must not land in the program folder', () => {
  for (const env of [{ BIOPTIME_PROFILE: 'desktop' }, { BIOPTIME_PROFILE: 'desktop', DATA_DIR: '' }] as Env[]) {
    const p = plan(env, probes([HOME, '/data'], ['/data']));
    assert.match(p.refusal ?? '', /^BIOPTIME_PROFILE=desktop needs DATA_DIR/);
    assert.deepEqual([p.profile, p.set, p.generate], [null, {}, []]);
  }
});

/* ---------- outside demo mode ---------- */

test('with BIOPTIME_MODE other than demo only the address, the data paths and the secrets are prepared', () => {
  for (const mode of ['development', 'production']) {
    const hosted = plan({ BIOPTIME_PROFILE: 'hosted', BIOPTIME_MODE: mode, RENDER_EXTERNAL_URL: 'https://x.onrender.com', DEMO_ADMIN_PASSWORD: 'short', WEBSITE_DIR: '' });
    assert.deepEqual(hosted.set, { HOST: '0.0.0.0', PORT: '3000', PUBLIC_ORIGIN: 'https://x.onrender.com', ...dataPaths(DATA) }, mode);
    assert.deepEqual([hosted.refusal, hosted.demo, hosted.lockStaff, hosted.adminPassword], [null, false, false, null], 'no seeding, no lockdown, and DEMO_ADMIN_PASSWORD is not even read');
    assert.deepEqual(hosted.generate, [...SECRET_NAMES]);
    assert.deepEqual(hosted.unset, ['WEBSITE_DIR']);
    assert.ok(hosted.notes.some((n) => n.startsWith(`BIOPTIME_MODE=${mode}: only the address, the data folder and the secrets are prepared`)));
    const desktop = plan({ ...DESKTOP, BIOPTIME_MODE: mode });
    assert.deepEqual(desktop.set, { HOST: '127.0.0.1', PORT: '3817', PUBLIC_ORIGIN: 'http://127.0.0.1:3817', ...dataPaths(DESKTOP.DATA_DIR) }, mode);
    assert.deepEqual([desktop.demo, desktop.lockStaff], [false, false]);
  }
});

/* ---------- the administrator password ---------- */

test('DEMO_ADMIN_PASSWORD: a usable one is kept for the lockdown, an unusable one refuses the start without being repeated', () => {
  const chosen = 'a passphrase the operator chose';
  const ok = plan({ BIOPTIME_PROFILE: 'hosted', DEMO_ADMIN_PASSWORD: chosen });
  assert.deepEqual([ok.refusal, ok.adminPassword, ok.lockStaff], [null, chosen, true]);
  assert.ok(!JSON.stringify([ok.set, ok.notes, ok.unset]).includes(chosen), 'it is never put in the environment plan or a note');
  for (const bad of ['too-short', 'x'.repeat(201)]) {
    const p = plan({ BIOPTIME_PROFILE: 'hosted', DEMO_ADMIN_PASSWORD: bad });
    assert.match(p.refusal ?? '', /^DEMO_ADMIN_PASSWORD was refused \(.+\): choose another, or leave it empty to keep administrator sign-in closed$/);
    assert.ok(!p.refusal!.includes(bad), 'the refusal does not repeat the password');
    assert.deepEqual([p.profile, p.set, p.adminPassword], [null, {}, null]);
  }
  assert.match(plan({ BIOPTIME_PROFILE: 'hosted', DEMO_ADMIN_PASSWORD: 'too-short' }).refusal!, /Use at least 10 characters/);
  // the desktop keeps the demo passwords: the variable is not read there, only mentioned
  const desktop = plan({ ...DESKTOP, DEMO_ADMIN_PASSWORD: 'short' });
  assert.deepEqual([desktop.refusal, desktop.adminPassword, desktop.lockStaff], [null, null, false]);
  assert.ok(desktop.notes.some((n) => /DEMO_ADMIN_PASSWORD is read by the hosted profile only/.test(n)));
});

test('DEMO_ADMIN_PASSWORD: spaces around it are not part of it, and one the README publishes is refused by the plan itself', () => {
  // a space pasted into a host's box with the password cannot be seen there: the password is the one the operator knows
  const chosen = 'a passphrase the operator chose';
  for (const value of [` ${chosen}`, `${chosen} `, `\t${chosen}  `, ` ${chosen}\n`]) {
    const p = plan({ BIOPTIME_PROFILE: 'hosted', DEMO_ADMIN_PASSWORD: value });
    assert.deepEqual([p.refusal, p.adminPassword], [null, chosen], JSON.stringify(value));
  }
  // its length is counted without them
  assert.match(plan({ BIOPTIME_PROFILE: 'hosted', DEMO_ADMIN_PASSWORD: '    short-1    ' }).refusal ?? '', /^DEMO_ADMIN_PASSWORD was refused \(Use at least 10 characters\)/);
  // a published one is refused before anything is prepared (the plan's refusals come before the port opens), with
  // spaces around it or in another Unicode form of the same characters, and never repeated
  for (const published of [...Object.values(DEMO_PASSWORDS), ` ${DEMO_PASSWORDS.owner} `, 'Demo-Admin-2026\uFF01']) {
    const p = plan({ BIOPTIME_PROFILE: 'hosted', DEMO_ADMIN_PASSWORD: published });
    assert.equal(p.refusal, 'DEMO_ADMIN_PASSWORD was refused (it is one of the demo passwords the README publishes): choose another, or leave it empty to keep administrator sign-in closed', JSON.stringify(published));
    assert.deepEqual([p.profile, p.set, p.generate, p.adminPassword], [null, {}, [], null]);
  }
  // the desktop does not read it at all
  assert.equal(plan({ ...DESKTOP, DEMO_ADMIN_PASSWORD: DEMO_PASSWORDS.admin }).refusal, null);
});

/* ---------- what the plan may name, and what the log may say ---------- */

test('every variable a profile sets is one config.ts reads (or the allowed-hosts list of the preview gate)', () => {
  const example = fs.readFileSync(path.join(PLATFORM_ROOT, '.env.example'), 'utf8');
  const known = new Set([...example.matchAll(/^([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]!));
  assert.ok(known.size >= 40, 'the template lists the configuration');
  const hosted = plan({ BIOPTIME_PROFILE: 'hosted', FLY_APP_NAME: 'bioptime-demo', WEBSITE_DIR: '', DASHBOARD_DIR: '', EXERCISE_MEDIA_DIR: '' }, probes([]));
  const desktop = plan(DESKTOP);
  const named = new Set([...Object.keys(hosted.set), ...hosted.unset, ...hosted.generate, ...Object.keys(desktop.set), ...Object.keys(plan({ BIOPTIME_PROFILE: 'hosted' }).set)]);
  assert.ok(named.size >= 20, 'the plans were read');
  for (const name of named) assert.ok(known.has(name) || name === 'ALLOWED_HOSTS', `${name} is a setting of the server`);
});

test('the start-up block states the facts and never a secret, a password or a path into the secrets', () => {
  const chosen = 'a passphrase the operator chose';
  const facts: StartFacts = { publicOrigin: 'https://x.onrender.com', databasePath: path.join(DATA, 'bioptime.sqlite'), seeded: true, migrated: [], openWorkspaces: ['member', 'coach'], staffHelpers: false, staffAccounts: 4, secretsCreated: [...SECRET_NAMES], secretsFile: path.join(DATA, 'hosted-secrets.json') };
  const closed = startupLines(plan({ BIOPTIME_PROFILE: 'hosted', RENDER_EXTERNAL_URL: 'https://x.onrender.com' }), facts);
  assert.deepEqual(closed.slice(0, 7), [
    'profile hosted (demo mode)', 'public origin https://x.onrender.com', `data folder ${DATA}`, 'data: fresh, the demo data was seeded at this start', 'preview gate: off',
    'open without signing in: member, coach', 'administrator sign-in: closed (the demo passwords in the README do not work here); set DEMO_ADMIN_PASSWORD to open it',
  ]);
  const withPassword = plan({ BIOPTIME_PROFILE: 'hosted', DEMO_ADMIN_PASSWORD: chosen, SESSION_SECRET: 'change-me-session-secret', ...GATE });
  const open = startupLines(withPassword, { ...facts, seeded: false, migrated: ['0045_next.sql'], secretsCreated: [] });
  assert.ok(open.includes('administrator sign-in: enabled, with the password in DEMO_ADMIN_PASSWORD and the authenticator key in the README'));
  assert.ok(open.includes('data: existing, kept as it was') && open.includes('preview gate: on') && open.includes('database updated: 1 migration applied (0045_next.sql)'));
  assert.ok(!open.some((l) => l.startsWith('generated ')), 'nothing was generated at this start');
  for (const lines of [closed, open]) {
    const text = lines.join('\n');
    assert.ok(!text.includes(chosen) && !text.includes(GATE.PREVIEW_GATE_PASSWORD), 'never a password');
    assert.ok(!/[0-9a-f]{64}/.test(text), 'never a generated secret');
    for (const line of lines) assert.ok(!line.includes('\n'));
  }
  // what an operator opened on purpose behind the gate is called out; an empty database is not called "enabled"
  const risky = startupLines(withPassword, { ...facts, openWorkspaces: ['member', 'coach', 'admin'], staffHelpers: true });
  assert.ok(risky.includes('warning: OPEN_PREVIEW_WORKSPACES lists admin, so everyone who passes the preview gate gets the administrator workspace without a password'));
  assert.ok(risky.some((l) => /^warning: DEMO_STAFF_HELPERS is on, so everyone who passes the preview gate can get/.test(l)));
  assert.ok(!closed.some((l) => l.startsWith('warning:')) && !open.some((l) => l.startsWith('warning:')));
  assert.ok(startupLines(withPassword, { ...facts, staffAccounts: 0 }).includes('administrator sign-in: closed (this database holds no seeded administrator account)'));
  // the desktop and a start outside demo mode say what they are
  const desktop = startupLines(plan(DESKTOP), { ...facts, publicOrigin: 'http://127.0.0.1:3817', databasePath: path.join(DESKTOP.DATA_DIR, 'bioptime.sqlite'), openWorkspaces: ['member', 'coach', 'admin'], staffHelpers: true, staffAccounts: null });
  assert.ok(desktop.includes('profile desktop (demo mode)') && desktop.includes('open without signing in: member, coach, admin') && desktop.includes('administrator sign-in: the demo passwords in the README (this computer only)'));
  assert.ok(!desktop.some((l) => l.startsWith('warning:')));
  const development = startupLines(plan({ BIOPTIME_PROFILE: 'hosted', BIOPTIME_MODE: 'development' }), { ...facts, seeded: null, openWorkspaces: [], staffAccounts: null });
  assert.equal(development[0], 'profile hosted (not demo mode)');
  assert.ok(!development.some((l) => /^data:|administrator sign-in|open without signing in/.test(l)), 'nothing about demo data or demo accounts');
  // a database the operator placed elsewhere is named
  const elsewhere = path.resolve('/mnt/db/bioptime.sqlite');
  assert.ok(startupLines(plan({ BIOPTIME_PROFILE: 'hosted', DATABASE_PATH: elsewhere }), { ...facts, databasePath: elsewhere }).includes(`data folder ${DATA} (the database is ${elsewhere}, as DATABASE_PATH says)`));
});
