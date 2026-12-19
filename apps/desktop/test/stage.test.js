/* Tests of scripts/stage.mjs on a made-up repository in a temporary folder: what goes into the payload, what never
   does, the default server address of the build, and the ways the script stops. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STAGE = path.join(__dirname, '..', 'scripts', 'stage.mjs');

function write(root, file, content) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

/** A tree laid out like the repository after its builds. */
function madeUpRepository() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bioptime-stage-'));
  write(root, 'apps/api/src/server.ts', 'source');
  write(root, 'apps/api/dist/server.mjs', `// the bundle\n${'x'.repeat(150_000)}`);
  write(root, 'apps/api/dist/migrations/0001_first.sql', 'create table t (a);');
  write(root, 'apps/api/dist/leftover.txt', 'not part of the bundle');
  write(root, 'apps/api/data/bioptime.sqlite', 'a database that must never ship');
  write(root, 'apps/dashboard/dist/index.html', '<!doctype html>');
  write(root, 'apps/dashboard/dist/assets/app.js', 'console.log(1)');
  write(root, 'apps/api/media/exercises/manifest.json', '{"items":[]}');
  write(root, 'apps/api/media/exercises/squat.mp4', 'video');
  write(root, 'apps/api/media/exercises/squat.jpg', 'poster');
  write(root, 'apps/home/index.html', '<!doctype html>');
  write(root, 'apps/home/_headers', '/*\n  X-Frame-Options: DENY');
  write(root, 'apps/home/.assetsignore', '_headers');
  write(root, 'apps/home/.env', 'SECRET=1');
  write(root, 'apps/home/.env.local', 'SECRET=2');
  write(root, 'apps/home/node_modules/x/index.js', 'x');
  write(root, 'apps/home/debug.log', 'log');
  write(root, 'apps/home/old.sqlite-wal', 'wal');
  // the sources are older than the builds, as after a fresh build
  const old = new Date(Date.now() - 3600_000);
  fs.utimesSync(path.join(root, 'apps/api/src/server.ts'), old, old);
  return root;
}

function stage(root, env = {}, extra = []) {
  const out = path.join(root, 'out', 'payload');
  const info = path.join(root, 'out', 'build-info.json');
  const clean = { ...process.env };
  delete clean.BIOPTIME_API_BASE;
  delete clean.GITHUB_SHA;
  const run = spawnSync(process.execPath, [STAGE, '--no-build', '--root', root, '--out', out, '--info', info, ...extra], { env: { ...clean, ...env }, encoding: 'utf8' });
  return { code: run.status, output: `${run.stdout}${run.stderr}`, out, info };
}

function filesUnder(dir) {
  const found = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else found.push(path.relative(dir, p).split(path.sep).join('/')); } };
  walk(dir);
  return found.sort();
}

test('the payload is the runtime tree and nothing else', () => {
  const root = madeUpRepository();
  const result = stage(root, { GITHUB_SHA: '0123456789abcdef0123456789abcdef01234567' });
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(filesUnder(result.out), [
    'apps/api/dist/migrations/0001_first.sql',
    'apps/api/dist/server.mjs',
    'apps/api/media/exercises/manifest.json',
    'apps/api/media/exercises/squat.jpg',
    'apps/api/media/exercises/squat.mp4',
    'apps/dashboard/dist/assets/app.js',
    'apps/dashboard/dist/index.html',
    'apps/home/.assetsignore',
    'apps/home/_headers',
    'apps/home/index.html',
  ]);
  assert.deepEqual(JSON.parse(fs.readFileSync(result.info, 'utf8')), { defaultServer: null, commit: '0123456789ab' });
  assert.match(result.output, /default server: none/);
  assert.doesNotMatch(result.output, /NOTE/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('the default server comes from BIOPTIME_API_BASE, else from release-server.txt', () => {
  const root = madeUpRepository();
  let result = stage(root, { BIOPTIME_API_BASE: 'https://demo.example.com' });
  assert.equal(result.code, 0, result.output);
  assert.equal(JSON.parse(fs.readFileSync(result.info, 'utf8')).defaultServer, 'https://demo.example.com');
  write(root, 'release-server.txt', 'https://file.example\n');
  result = stage(root, { BIOPTIME_API_BASE: '' });
  assert.equal(result.code, 0, result.output);
  assert.equal(JSON.parse(fs.readFileSync(result.info, 'utf8')).defaultServer, 'https://file.example');
  assert.match(result.output, /default server: https:\/\/file\.example \(from release-server\.txt\)/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('an address that breaks the rule stops the build before anything is copied', () => {
  for (const [env, file, said] of [
    [{ BIOPTIME_API_BASE: 'http://demo.example.com' }, null, /BIOPTIME_API_BASE/],
    [{ BIOPTIME_API_BASE: 'https://demo.example.com/portal' }, null, /was refused/],
    [{}, 'https://a.example\nhttps://b.example\n', /must hold one line/],
  ]) {
    const root = madeUpRepository();
    if (file) write(root, 'release-server.txt', file);
    const result = stage(root, env);
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /\[stage\] STOPPED: /);
    assert.match(result.output, said);
    assert.equal(fs.existsSync(result.out), false);
    assert.equal(fs.existsSync(result.info), false);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a missing piece stops the build and says what to run', () => {
  let root = madeUpRepository();
  fs.rmSync(path.join(root, 'apps/api/dist/server.mjs'));
  let result = stage(root);
  assert.equal(result.code, 1);
  assert.match(result.output, /apps\/api\/dist\/server\.mjs is missing: run "npm run api:bundle"/);
  fs.rmSync(root, { recursive: true, force: true });

  root = madeUpRepository();
  fs.rmSync(path.join(root, 'apps/home/index.html'));
  result = stage(root);
  assert.equal(result.code, 1);
  assert.match(result.output, /apps\/home\/index\.html is missing: this checkout is incomplete/);
  fs.rmSync(root, { recursive: true, force: true });

  root = madeUpRepository();
  fs.rmSync(path.join(root, 'apps/api/media/exercises/squat.mp4'));
  result = stage(root);
  assert.equal(result.code, 1);
  assert.match(result.output, /holds no clip/);
  fs.rmSync(root, { recursive: true, force: true });

  root = madeUpRepository();
  write(root, 'apps/api/dist/server.mjs', 'too small');
  result = stage(root);
  assert.equal(result.code, 1);
  assert.match(result.output, /too small to be the server bundle/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a link inside a piece stops the build', { skip: process.platform === 'win32' ? 'making links needs extra rights on Windows' : false }, () => {
  const root = madeUpRepository();
  fs.symlinkSync('/etc/hostname', path.join(root, 'apps/home/linked.txt'));
  const result = stage(root);
  assert.equal(result.code, 1);
  assert.match(result.output, /is a link, which is not copied into the app/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a build output older than its sources is used, with a note that says so', () => {
  const root = madeUpRepository();
  const old = new Date(Date.now() - 7200_000);
  fs.utimesSync(path.join(root, 'apps/api/dist/server.mjs'), old, old);
  const result = stage(root);
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /NOTE: apps\/api\/dist\/server\.mjs is older than apps\/api\/src/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('an unknown option or a folder that is not the repository stops the script', () => {
  const root = madeUpRepository();
  assert.match(stage(root, {}, ['--sideways']).output, /unknown option --sideways/);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'bioptime-stage-empty-'));
  const result = stage(empty);
  assert.equal(result.code, 1);
  assert.match(result.output, /is not the Bioptime repository/);
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(empty, { recursive: true, force: true });
});
