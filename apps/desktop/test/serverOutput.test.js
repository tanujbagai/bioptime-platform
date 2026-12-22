/* Tests of lib/serverOutput.js: the error dialog shows what a person can read, and says plainly what went wrong when
   the cause is one they can do something about. The first sample is the server's real output when its port was
   taken (captured from the server bundle of 19 December 2026); the second is the one-line form a later server uses. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readableLine, readableLines, explainEnd } = require('../lib/serverOutput.js');

const PORT_TAKEN_TODAY = `2026-12-19T15:56:01.120Z [desktop] starting the server of this computer on http://127.0.0.1:3817 (open without signing in: yes)
[bioptime-start] first start: seeding the demo data (a few seconds; up to a minute on a small host)
[bioptime-start] profile desktop (demo mode)
[bioptime-start] public origin http://127.0.0.1:3817
[bioptime-start] data: fresh, the demo data was seeded at this start
Error: listen EADDRINUSE: address already in use 127.0.0.1:3817
    at Server.setupListenHandle [as _listen2] (node:net:2390:16)
    at listenInCluster (node:net:2504:12)
    at node:net:2733:7
    at process.processTicksAndRejections (node:internal/process/task_queues:90:21) {
  code: 'EADDRINUSE',
  errno: -98,
  syscall: 'listen',
  address: '127.0.0.1',
  port: 3817
}
2026-12-19T15:56:05.410Z [desktop] the server process of this computer ended (code 1)`.split('\n');

const PORT_TAKEN_LATER = [
  '2026-12-19T15:56:01.120Z [desktop] starting the server of this computer on http://127.0.0.1:3817 (open without signing in: yes)',
  '[bioptime-start] the server was not started: port 3817 on 127.0.0.1 is already in use',
  '2026-12-19T15:56:01.410Z [desktop] the server process of this computer ended (code 1)',
];

const REQUEST_LOG = [
  '{"level":30,"time":1797694964053,"pid":1,"hostname":"vm","reqId":"req-1","req":{"method":"GET","url":"/api/health"},"msg":"incoming request"}',
  '{"level":30,"time":1797694964058,"pid":1,"hostname":"vm","reqId":"req-1","res":{"statusCode":200},"responseTime":4.4,"msg":"request completed"}',
];

test('the request log, stack frames and the properties under an error are left out', () => {
  for (const line of [...REQUEST_LOG, '    at listenInCluster (node:net:2504:12)', "  code: 'EADDRINUSE',", '{', '}', '', '   ']) assert.equal(readableLine(line), null, line);
});

test('warnings and errors of the request log are kept, in words', () => {
  assert.equal(readableLine('{"level":40,"msg":"slow answer"}'), 'server warning: slow answer');
  assert.equal(readableLine('{"level":50,"msg":"request failed","err":{"message":"database is locked"}}'), 'server error: request failed: database is locked');
  assert.equal(readableLine('{"level":60,"msg":"fatal"}'), 'server error: fatal');
  assert.equal(readableLine('{"level":"broken'), '{"level":"broken');
});

test('the app\'s own lines lose their time stamp, long lines are cut', () => {
  assert.equal(readableLine('2026-12-19T15:56:05.410Z [desktop] the server process of this computer ended (code 1)'), '[desktop] the server process of this computer ended (code 1)');
  const long = readableLine(`[bioptime-start] ${'x'.repeat(400)}`);
  assert.equal(long.length, 304);
  assert.ok(long.endsWith(' ...'));
});

test('today\'s port error reads as its first line, with the start-up lines before it', () => {
  const shown = readableLines([...REQUEST_LOG, ...PORT_TAKEN_TODAY], 10);
  assert.deepEqual(shown, [
    '[desktop] starting the server of this computer on http://127.0.0.1:3817 (open without signing in: yes)',
    '[bioptime-start] first start: seeding the demo data (a few seconds; up to a minute on a small host)',
    '[bioptime-start] profile desktop (demo mode)',
    '[bioptime-start] public origin http://127.0.0.1:3817',
    '[bioptime-start] data: fresh, the demo data was seeded at this start',
    'Error: listen EADDRINUSE: address already in use 127.0.0.1:3817',
    '[desktop] the server process of this computer ended (code 1)',
  ]);
  assert.equal(readableLines(PORT_TAKEN_TODAY, 2).length, 2);
});

test('a port taken by another program is said in plain words, in both forms', () => {
  for (const lines of [PORT_TAKEN_TODAY, PORT_TAKEN_LATER]) {
    assert.equal(explainEnd(lines, { port: 3817, dataDir: '/d' }), 'Another program took port 3817 on this computer just as the demo was starting. Try again picks a free port.');
  }
});

test('a full disk and a folder that cannot be written are said too; anything else is left to the log', () => {
  assert.match(explainEnd(['Error: ENOSPC: no space left on device, write'], { port: 3817, dataDir: '/d' }), /disk is full/);
  assert.match(explainEnd(["Error: EACCES: permission denied, open '/d/bioptime.sqlite'"], { port: 3817, dataDir: '/d' }), /may not write to its data folder \(\/d\)/);
  assert.match(explainEnd(['SqliteError: attempt to write a readonly database', 'EROFS'], { port: 3817, dataDir: '/d' }), /data folder/);
  assert.equal(explainEnd(['[bioptime-start] profile desktop (demo mode)', ...REQUEST_LOG], { port: 3817, dataDir: '/d' }), null);
  assert.equal(explainEnd([], { port: 3817, dataDir: '/d' }), null);
});
