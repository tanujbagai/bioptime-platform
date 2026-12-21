/* The service workers that an earlier version of the app let in.

   The app refuses service workers (main.js; lib/navigation.js, isServiceWorkerScript): one can make up a whole page
   without any answer of the server, and such a page would not carry the app's content policy. The versions before
   that refusal let them in, and a worker that is already there goes on making up pages. So at every start, before
   the window opens, the app has the session remove every service worker it holds.

   On Linux that took under a tenth of a second (Windows and macOS were not measured). But the window waits for it,
   and if it never finished the window would never open: the app would run with nothing on the screen, and it would
   still hold the lock that makes a second start hand over to the first and end. So the window waits five seconds at
   most; after that it opens all the same, and the clearing goes on by itself. The session and the clock are passed
   in, so this is unit-tested without Electron. */
'use strict';

const CLEARING_LIMIT_MS = 5000;

/** Asks `ses` (an Electron session, or anything with clearStorageData) to remove its service workers, and nothing
 *  else of what pages stored. Resolves with { cleared, inTime, ms } when that is done or has failed, or after
 *  limitMs (inTime false), whichever comes first; never rejects. Every outcome is logged, a late one too. */
function clearOldServiceWorkers(ses, { limitMs = CLEARING_LIMIT_MS, log = () => {}, clock = { setTimeout, clearTimeout, now: Date.now } } = {}) {
  return new Promise((resolve) => {
    const started = clock.now();
    let waiting = true;
    const timer = clock.setTimeout(() => {
      if (!waiting) return;
      waiting = false;
      log(`old service workers were not cleared within ${limitMs / 1000} seconds: the window opens without waiting any longer`);
      resolve({ cleared: false, inTime: false, ms: clock.now() - started });
    }, limitMs);
    const settled = (cleared, line) => {
      log(line);
      if (!waiting) return;
      waiting = false;
      clock.clearTimeout(timer);
      resolve({ cleared, inTime: true, ms: clock.now() - started });
    };
    let clearing;
    try { clearing = Promise.resolve(ses.clearStorageData({ storages: ['serviceworkers'] })); } catch (e) { clearing = Promise.reject(e); }
    clearing.then(
      () => settled(true, `old service workers cleared (${clock.now() - started} ms)`),
      (e) => settled(false, `old service workers could not be removed (${(e && e.message) || e})`),
    );
  });
}

module.exports = { CLEARING_LIMIT_MS, clearOldServiceWorkers };
