/* Tests of lib/serviceWorkers.js: removing the service workers an earlier version let in, with a made-up session and
   a clock that moves only when the test says so. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CLEARING_LIMIT_MS, clearOldServiceWorkers } = require('../lib/serviceWorkers.js');

function fakeClock() {
  let t = 0;
  const timers = [];
  return {
    now: () => t,
    setTimeout: (fn, ms) => { const timer = { at: t + ms, fn, live: true }; timers.push(timer); return timer; },
    clearTimeout: (timer) => { if (timer) timer.live = false; },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const next = timers.filter((x) => x.live && x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        t = next.at;
        next.live = false;
        next.fn();
      }
      t = end;
    },
  };
}

/** A made-up session: clearStorageData records what it was asked for and settles when the test says so. */
function fakeSession() {
  const ses = { asked: [], settle: null };
  ses.clearStorageData = (options) => {
    ses.asked.push(options);
    return new Promise((resolve, reject) => { ses.settle = { resolve, reject }; });
  };
  return ses;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const TOO_LATE = 'old service workers were not cleared within 5 seconds: the window opens without waiting any longer';

test('the window waits five seconds at most', () => {
  assert.equal(CLEARING_LIMIT_MS, 5000);
});

test('only the service workers are removed, and the wait ends as soon as they are', async () => {
  const ses = fakeSession();
  const clock = fakeClock();
  const lines = [];
  const clearing = clearOldServiceWorkers(ses, { clock, log: (line) => lines.push(line) });
  assert.deepEqual(ses.asked, [{ storages: ['serviceworkers'] }], 'nothing else the pages stored (a sign-in, saved choices) is touched');
  clock.advance(12);
  ses.settle.resolve();
  assert.deepEqual(await clearing, { cleared: true, inTime: true, ms: 12 });
  assert.deepEqual(lines, ['old service workers cleared (12 ms)']);
  clock.advance(60_000);
  await tick();
  assert.deepEqual(lines, ['old service workers cleared (12 ms)'], 'the five seconds were called off: nothing more is written');
});

test('a clearing that never finishes holds the window up for five seconds and no longer', async () => {
  const ses = fakeSession();
  const clock = fakeClock();
  const lines = [];
  let result = null;
  clearOldServiceWorkers(ses, { clock, log: (line) => lines.push(line) }).then((r) => { result = r; });
  clock.advance(4999);
  await tick();
  assert.equal(result, null, 'still waiting just before the limit');
  assert.deepEqual(lines, []);
  clock.advance(1);
  await tick();
  assert.deepEqual(result, { cleared: false, inTime: false, ms: 5000 });
  assert.deepEqual(lines, [TOO_LATE]);
});

test('a clearing that finishes after the limit is written down when it does', async () => {
  const ses = fakeSession();
  const clock = fakeClock();
  const lines = [];
  const clearing = clearOldServiceWorkers(ses, { clock, log: (line) => lines.push(line) });
  clock.advance(5000);
  assert.deepEqual(await clearing, { cleared: false, inTime: false, ms: 5000 });
  clock.advance(1500);
  ses.settle.resolve();
  await tick();
  assert.deepEqual(lines, [TOO_LATE, 'old service workers cleared (6500 ms)']);
});

test('a clearing that fails is written down and holds nothing up', async () => {
  const ses = fakeSession();
  const clock = fakeClock();
  const lines = [];
  const clearing = clearOldServiceWorkers(ses, { clock, log: (line) => lines.push(line) });
  clock.advance(30);
  ses.settle.reject(new Error('the disk is full'));
  assert.deepEqual(await clearing, { cleared: false, inTime: true, ms: 30 });
  assert.deepEqual(lines, ['old service workers could not be removed (the disk is full)']);
  clock.advance(60_000);
  await tick();
  assert.equal(lines.length, 1, 'and the five seconds were called off');
});

test('a session that throws instead of answering does not stop the start either', async () => {
  const clock = fakeClock();
  const lines = [];
  const ses = { clearStorageData: () => { throw new Error('the session is gone'); } };
  assert.deepEqual(await clearOldServiceWorkers(ses, { clock, log: (line) => lines.push(line) }), { cleared: false, inTime: true, ms: 0 });
  assert.deepEqual(lines, ['old service workers could not be removed (the session is gone)']);
});

test('with the real clock, a clearing that never finishes ends the wait after the limit', async () => {
  const lines = [];
  const at = Date.now();
  const result = await clearOldServiceWorkers({ clearStorageData: () => new Promise(() => {}) }, { limitMs: 40, log: (line) => lines.push(line) });
  assert.equal(result.inTime, false);
  assert.equal(result.cleared, false);
  assert.ok(Date.now() - at >= 35 && Date.now() - at < 5000, `the wait ended after ${Date.now() - at} ms`);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^old service workers were not cleared within 0\.04 seconds/);
});
