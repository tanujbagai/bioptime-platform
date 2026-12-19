/* Tests of lib/childEnv.js: the local server's environment comes from an allow list, never from a copy of the
   person's environment. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PASSED_THROUGH, serverEnvironment } = require('../lib/childEnv.js');

const PERSON = {
  PATH: '/usr/bin:/bin', HOME: '/home/someone', LANG: 'en_GB.UTF-8', TZ: 'Europe/London', TMPDIR: '/tmp/x',
  // what would change the server if it were passed on
  HOST: '0.0.0.0', PORT: '1', DATABASE_PATH: '/tmp/other.sqlite', DATA_DIR: '/elsewhere', OPEN_PREVIEW: '0',
  OPEN_PREVIEW_WORKSPACES: 'admin', TRUST_PROXY: '1', NODE_OPTIONS: '--inspect=0', ELECTRON_RUN_AS_NODE: '1',
  BIOPTIME_PROFILE: 'hosted', WEBSITE_DIR: '/tmp/site', ALLOWED_HOSTS: 'evil.example', PUBLIC_ORIGIN: 'https://evil.example',
  SESSION_SECRET: 'not for the server', GH_TOKEN: 'not for the server', path: 'lower case is another name here',
};

test('only the names the system needs are passed on, plus what the desktop profile needs', () => {
  const env = serverEnvironment(PERSON, 'linux', { port: 3817, dataDir: '/home/someone/.config/Bioptime/data', openWithoutSignIn: true });
  assert.deepEqual(env, {
    PATH: '/usr/bin:/bin', HOME: '/home/someone', LANG: 'en_GB.UTF-8', TZ: 'Europe/London', TMPDIR: '/tmp/x',
    BIOPTIME_PROFILE: 'desktop', PORT: '3817', PUBLIC_ORIGIN: 'http://127.0.0.1:3817', DATA_DIR: '/home/someone/.config/Bioptime/data',
  });
});

test('"Open without signing in" switched off passes OPEN_PREVIEW=0, and only then', () => {
  assert.equal(serverEnvironment(PERSON, 'linux', { port: 3818, dataDir: '/d', openWithoutSignIn: false }).OPEN_PREVIEW, '0');
  assert.equal('OPEN_PREVIEW' in serverEnvironment(PERSON, 'linux', { port: 3818, dataDir: '/d', openWithoutSignIn: true }), false);
  assert.equal('OPEN_PREVIEW' in serverEnvironment(PERSON, 'linux', { port: 3818, dataDir: '/d' }), false);
  assert.equal(serverEnvironment({}, 'linux', { port: 3818, dataDir: '/d' }).PUBLIC_ORIGIN, 'http://127.0.0.1:3818');
});

test('on Windows the names are matched without regard to case', () => {
  const windows = { Path: 'C:\\Windows', SystemRoot: 'C:\\Windows', TEMP: 'C:\\T', tmp: 'C:\\T2', USERPROFILE: 'C:\\Users\\x', windir: 'C:\\Windows', ComSpec: 'cmd.exe', Port: '1', Host: '0.0.0.0' };
  const env = serverEnvironment(windows, 'win32', { port: 3817, dataDir: 'C:\\Users\\x\\AppData\\Roaming\\Bioptime\\data' });
  assert.deepEqual(Object.keys(env).sort(), ['BIOPTIME_PROFILE', 'DATA_DIR', 'PORT', 'PUBLIC_ORIGIN', 'Path', 'SystemRoot', 'TEMP', 'USERPROFILE', 'tmp'].sort());
  assert.equal(env.PORT, '3817');
});

test('empty and non-text values are left out', () => {
  const env = serverEnvironment({ PATH: '', HOME: undefined, LANG: 42, TZ: 'UTC' }, 'darwin', { port: 3817, dataDir: '/d' });
  assert.deepEqual(Object.keys(env).sort(), ['BIOPTIME_PROFILE', 'DATA_DIR', 'PORT', 'PUBLIC_ORIGIN', 'TZ']);
  assert.deepEqual(serverEnvironment(null, 'linux', { port: 3817, dataDir: '/d' }).BIOPTIME_PROFILE, 'desktop');
});

test('the allow list is the one of the specification', () => {
  assert.deepEqual([...PASSED_THROUGH].sort(), ['HOME', 'LANG', 'PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'TZ', 'USERPROFILE'].sort());
});
