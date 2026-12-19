/* Stopping the local server process, in steps that never depend on one another.

   1. Ask: the 'shutdown' message, which the server process turns into its own clean stop (bootstrap.mjs). Windows
      has no SIGTERM, so a message is the only polite way that works everywhere.
   2. After five seconds without an exit: kill(), Electron's own way to end a utility process.
   3. After one and a half seconds more: end the process by its number, which no process can ignore. Electron 46
      stops following kill() with a hard kill of its own, so this step must not be left to Electron.
   4. After one second more: give up waiting. The caller quits anyway, and a utility process does not outlive the
      app.
   The longest wait is 7.5 seconds, inside the eight seconds a quit may take. The child and the clock are passed in,
   so the steps are unit-tested without Electron. */
'use strict';

const LIMITS = Object.freeze({ askMs: 5000, killMs: 1500, hardMs: 1000 });

/** Stops `child` (an Electron utility process, or anything with pid, postMessage, kill and once('exit')).
 *  Resolves with { exited, how, ms }: how is 'asked', 'killed' or 'forced' for the step after which it exited,
 *  'abandoned' when it never did. Never rejects. */
function stopChild(child, { limits = LIMITS, log = () => {}, killPid = (pid) => process.kill(pid, 'SIGKILL'), clock = { setTimeout, clearTimeout, now: Date.now } } = {}) {
  return new Promise((resolve) => {
    const started = clock.now();
    let step = 'asked';
    let timer = null;
    let settled = false;
    const finish = (exited) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clock.clearTimeout(timer);
      resolve({ exited, how: exited ? step : 'abandoned', ms: clock.now() - started });
    };
    child.once('exit', () => finish(true));
    try { child.postMessage('shutdown'); } catch (e) { log(`the stop message could not be sent (${e && e.message})`); }
    timer = clock.setTimeout(() => {
      step = 'killed';
      log(`the server did not stop within ${limits.askMs} ms of being asked: ending it`);
      try { child.kill(); } catch (e) { log(`kill failed (${e && e.message})`); }
      timer = clock.setTimeout(() => {
        step = 'forced';
        const pid = child.pid; // read now: it is unknown until the process has started
        log('the server is still running: ending it by its process number');
        try { if (Number.isInteger(pid)) killPid(pid); } catch (e) { log(`the process could not be ended (${e && e.message})`); }
        timer = clock.setTimeout(() => { timer = null; log('the server process did not report its end'); finish(false); }, limits.hardMs);
      }, limits.killMs);
    }, limits.askMs);
  });
}

module.exports = { LIMITS, stopChild };
