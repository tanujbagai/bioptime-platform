/* Tests of lib/cappedLog.js: the log file stays small, the last lines are kept for the error dialog, and writing
   never throws. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CappedLog } = require('../lib/cappedLog.js');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bioptime-log-'));

test('lines come back in order, pieces of a line are joined, empty lines are skipped', () => {
  const dir = temp();
  const log = new CappedLog(path.join(dir, 'bioptime.log'), { tailLines: 3 });
  log.write('one\n\ntw');
  log.write(Buffer.from('o\nthree\nfour\nfi'));
  assert.deepEqual(log.tail(), ['three', 'four', 'fi']);
  assert.deepEqual(log.tail(2), ['four', 'fi']);
  log.close();
  assert.equal(fs.readFileSync(path.join(dir, 'bioptime.log'), 'utf8'), 'one\n\ntwo\nthree\nfour\nfi');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the app\'s own lines carry the time and a mark, on one line', () => {
  const dir = temp();
  const log = new CappedLog(path.join(dir, 'bioptime.log'));
  log.line('first\n  second');
  assert.match(log.tail(1)[0], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \[desktop\] first second$/);
  log.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a full file is put aside as .1, so at most twice the limit is on disk', () => {
  const dir = temp();
  const file = path.join(dir, 'bioptime.log');
  const log = new CappedLog(file, { maxBytes: 200 });
  for (let i = 0; i < 50; i++) log.write(`line number ${i} of the server's output\n`);
  log.close();
  const now = fs.statSync(file).size;
  const before = fs.statSync(`${file}.1`).size;
  assert.ok(now <= 200 && before <= 200, `${now} and ${before} bytes`);
  assert.match(fs.readFileSync(file, 'utf8'), /line number 49/);
  // one piece larger than the whole limit: its end is kept
  const big = new CappedLog(path.join(dir, 'big.log'), { maxBytes: 100 });
  big.write(`${'x'.repeat(500)}END\n`);
  big.close();
  const kept = fs.readFileSync(path.join(dir, 'big.log'), 'utf8');
  assert.equal(kept.length, 100);
  assert.ok(kept.endsWith('END\n'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('since(mark) gives the lines written after the mark, as far as they are remembered', () => {
  const dir = temp();
  const log = new CappedLog(path.join(dir, 'bioptime.log'), { tailLines: 5 });
  log.write('before 1\nbefore 2\n');
  const mark = log.mark();
  assert.deepEqual(log.since(mark), []);
  log.write('after 1\nafter 2\npart');
  assert.deepEqual(log.since(mark), ['after 1', 'after 2', 'part']);
  for (let i = 0; i < 10; i++) log.write(`more ${i}\n`);
  assert.deepEqual(log.since(mark), ['more 5', 'more 6', 'more 7', 'more 8', 'more 9']);
  log.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a log that cannot be written keeps its lines in memory and never throws', () => {
  const dir = temp();
  const blocker = path.join(dir, 'a-file');
  fs.writeFileSync(blocker, 'not a folder');
  const log = new CappedLog(path.join(blocker, 'bioptime.log'));
  assert.doesNotThrow(() => { log.write('one\n'); log.line('two'); log.close(); log.write('three\n'); });
  assert.equal(log.tail().length, 3);
  fs.rmSync(dir, { recursive: true, force: true });
});
