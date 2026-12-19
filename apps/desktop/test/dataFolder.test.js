/* Tests of lib/dataFolder.js: Reset demo data removes the server's names from the data folder and nothing else. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isServerData, resetPlan, resetDataFolder } = require('../lib/dataFolder.js');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bioptime-data-'));

test('the names the server writes', () => {
  for (const name of ['bioptime.sqlite', 'bioptime.sqlite-wal', 'bioptime.sqlite-shm', 'bioptime.sqlite.seeding', 'hosted-secrets.json', 'reports', 'assets', 'private']) assert.equal(isServerData(name), true, name);
  for (const name of ['notes.txt', 'Reports', 'my-bioptime.sqlite', 'bioptime.sqlite.bak.old', 'bioptime.sqlite-WAL', 'settings.json', 'bioptime.log']) assert.equal(isServerData(name), false, name);
  assert.deepEqual(resetPlan(['bioptime.sqlite', 'notes.txt', 'reports']), { remove: ['bioptime.sqlite', 'reports'], keep: ['notes.txt'] });
});

test('a reset removes the server\'s data and the folder with it', () => {
  const dir = path.join(temp(), 'data');
  fs.mkdirSync(path.join(dir, 'reports', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'reports', 'deep', 'r.html'), 'x');
  for (const name of ['bioptime.sqlite', 'bioptime.sqlite-wal', 'hosted-secrets.json']) fs.writeFileSync(path.join(dir, name), 'x');
  const result = resetDataFolder(dir);
  assert.equal(result.error, null);
  assert.deepEqual(result.removed.sort(), ['bioptime.sqlite', 'bioptime.sqlite-wal', 'hosted-secrets.json', 'reports']);
  assert.equal(fs.existsSync(dir), false);
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
});

test('a file of the person\'s own in that folder is left alone, and so is the folder', () => {
  const dir = path.join(temp(), 'data');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'bioptime.sqlite'), 'x');
  fs.writeFileSync(path.join(dir, 'my notes.txt'), 'mine');
  const result = resetDataFolder(dir);
  assert.deepEqual(result, { removed: ['bioptime.sqlite'], kept: ['my notes.txt'], error: null });
  assert.deepEqual(fs.readdirSync(dir), ['my notes.txt']);
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
});

test('a folder that is not there is no error; one that cannot be read is said in one sentence', () => {
  const base = temp();
  assert.deepEqual(resetDataFolder(path.join(base, 'missing')), { removed: [], kept: [], error: null });
  const file = path.join(base, 'a-file');
  fs.writeFileSync(file, 'x');
  const result = resetDataFolder(file);
  assert.match(result.error, /^the data folder could not be read/);
  fs.rmSync(base, { recursive: true, force: true });
});
