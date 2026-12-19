/* Tests of lib/settings.js: settings.json is read leniently and written whole or not at all. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DEFAULTS, parseSettings, loadSettings, saveSettings } = require('../lib/settings.js');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bioptime-settings-'));

test('a missing, broken or odd file gives the defaults', () => {
  for (const text of ['', '{', 'null', '[]', '"remote"', '42', 'true']) assert.deepEqual(parseSettings(text), { ...DEFAULTS }, text);
  assert.deepEqual(DEFAULTS, { mode: null, server: null, openWithoutSignIn: true, window: null });
});

test('what the person chose is read back', () => {
  const read = parseSettings(JSON.stringify({ mode: 'remote', server: 'https://demo.example.com/', openWithoutSignIn: false, window: { x: 10, y: -20, width: 800, height: 600, maximised: true } }));
  assert.deepEqual(read, { mode: 'remote', server: 'https://demo.example.com', openWithoutSignIn: false, window: { x: 10, y: -20, width: 800, height: 600, maximised: true } });
});

test('a file saved with a byte-order mark (Notepad, PowerShell) is read all the same', () => {
  assert.deepEqual(parseSettings('\uFEFF{"mode":"local","openWithoutSignIn":false}'), { mode: 'local', server: null, openWithoutSignIn: false, window: null });
  const dir = temp();
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"mode":"remote","server":"https://demo.example.com"}')]));
  assert.deepEqual(loadSettings(file), { mode: 'remote', server: 'https://demo.example.com', openWithoutSignIn: true, window: null });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a field of the wrong kind gets its default, and unknown fields are dropped', () => {
  const read = parseSettings(JSON.stringify({ mode: 'cloud', server: 'http://evil.example', openWithoutSignIn: 'no', window: { width: 100, height: 100 }, password: 'secret', cookie: 'x' }));
  assert.deepEqual(read, { mode: null, server: null, openWithoutSignIn: true, window: null });
  assert.deepEqual(parseSettings(JSON.stringify({ window: { width: 900, height: 700, x: 'left' } })).window, { width: 900, height: 700, maximised: false });
  assert.equal(parseSettings(JSON.stringify({ window: { width: 900.5, height: 700 } })).window, null);
  assert.equal(parseSettings(JSON.stringify({ window: { width: 900, height: 700000 } })).window, null);
});

test('saving writes the cleaned settings, loading reads them back, and no temporary file is left', () => {
  const dir = temp();
  const file = path.join(dir, 'nested', 'settings.json');
  assert.equal(saveSettings(file, { mode: 'local', server: 'demo.example.com', openWithoutSignIn: false, window: { x: 1, y: 2, width: 1000, height: 700, maximised: false }, secret: 'never written' }), true);
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.includes('never written'), false);
  assert.deepEqual(loadSettings(file), { mode: 'local', server: 'https://demo.example.com', openWithoutSignIn: false, window: { x: 1, y: 2, width: 1000, height: 700, maximised: false } });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['settings.json']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a file that cannot be read or written does not stop the app', () => {
  const dir = temp();
  assert.deepEqual(loadSettings(path.join(dir, 'missing.json')), { ...DEFAULTS });
  const blocker = path.join(dir, 'a-file');
  fs.writeFileSync(blocker, 'not a folder');
  assert.equal(saveSettings(path.join(blocker, 'settings.json'), { mode: 'local' }), false);
  assert.deepEqual(fs.readdirSync(dir), ['a-file']);
  fs.rmSync(dir, { recursive: true, force: true });
});
