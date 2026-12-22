/* Tests of lib/shutdown.js: the steps that stop the local server, with a made-up child process and a clock that
   moves only when the test says so. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { LIMITS, stopChild } = require('../lib/shutdown.js');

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

/** How the made-up server behaves: 'polite' ends when asked, 'killable' when kill() is called, 'stubborn' only when
 *  ended by its process number, 'stuck' never. */
class FakeChild extends EventEmitter {
  constructor(behaviour, { refusesMessages = false } = {}) {
    super();
    this.pid = 4242;
    this.behaviour = behaviour;
    this.refusesMessages = refusesMessages;
    this.messages = [];
    this.kills = 0;
  }
  postMessage(message) {
    if (this.refusesMessages) throw new Error('the process is not running');
    this.messages.push(message);
    if (this.behaviour === 'polite') setImmediate(() => this.emit('exit', 0));
  }
  kill() {
    this.kills++;
    if (this.behaviour === 'killable') setImmediate(() => this.emit('exit', null));
    return true;
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('a server that stops when asked is asked and nothing more', async () => {
  const child = new FakeChild('polite');
  const clock = fakeClock();
  const result = await stopChild(child, { clock, killPid: () => assert.fail('no hard kill') });
  assert.deepEqual(result, { exited: true, how: 'asked', ms: 0 });
  assert.deepEqual(child.messages, ['shutdown']);
  assert.equal(child.kills, 0);
});

test('a server that does not answer is ended after five seconds', async () => {
  const child = new FakeChild('killable');
  const clock = fakeClock();
  const lines = [];
  const stopping = stopChild(child, { clock, log: (line) => lines.push(line), killPid: () => assert.fail('no hard kill') });
  clock.advance(4999);
  await tick();
  assert.equal(child.kills, 0);
  clock.advance(1);
  const result = await stopping;
  assert.deepEqual(result, { exited: true, how: 'killed', ms: 5000 });
  assert.match(lines.join('\n'), /did not stop within 5000 ms/);
});

test('when kill() is not enough, the process is ended by its number', async () => {
  const child = new FakeChild('stubborn');
  const clock = fakeClock();
  const ended = [];
  const stopping = stopChild(child, { clock, killPid: (pid) => { ended.push(pid); setImmediate(() => child.emit('exit', null)); } });
  clock.advance(LIMITS.askMs);
  await tick();
  clock.advance(LIMITS.killMs);
  const result = await stopping;
  assert.deepEqual(ended, [4242]);
  assert.deepEqual(result, { exited: true, how: 'forced', ms: LIMITS.askMs + LIMITS.killMs });
});

test('a process that never ends is given up after 7.5 seconds, inside the eight a quit may take', async () => {
  const child = new FakeChild('stuck', { refusesMessages: true });
  const clock = fakeClock();
  const lines = [];
  const stopping = stopChild(child, { clock, log: (line) => lines.push(line), killPid: () => { throw new Error('no such process'); } });
  clock.advance(LIMITS.askMs);
  clock.advance(LIMITS.killMs);
  clock.advance(LIMITS.hardMs);
  const result = await stopping;
  assert.deepEqual(result, { exited: false, how: 'abandoned', ms: 7500 });
  assert.ok(LIMITS.askMs + LIMITS.killMs + LIMITS.hardMs < 8000);
  assert.match(lines.join('\n'), /stop message could not be sent/);
  assert.match(lines.join('\n'), /could not be ended/);
  assert.match(lines.join('\n'), /did not report its end/);
});
