/* What an answer to GET /api/health says about the server behind an address.

   The app asks this before it shows a server: its own local one (main.js polls it after starting the server process)
   and a Bioptime server somewhere else (Server > Connect to a server). Ready means HTTP 200 with JSON { "ok": true }
   and NOT "starting": true: a hosted server answers {"ok":true,"starting":true} from a small stand-in while it
   prepares its demo data, and the real pages are not there yet. Everything else means "not yet": a free host that is
   waking up answers 502, 503 or 504, or a loading page of its own, for about a minute. The caller keeps asking until
   its time is up, and the last reading says what to tell the person; while the server of this computer gets ready,
   startingLines() says what the window shows. No Electron here. */
'use strict';

/** Reads one answer: { state, detail }.
 *  state 'ready': show the server. 'starting': a Bioptime server that is preparing its data. 'waking': the host
 *  says the service is not up yet. 'other': something answered that is not a Bioptime server's health check. */
function readHealthAnswer(status, body) {
  if (status === 502 || status === 503 || status === 504) return { state: 'waking', detail: `the server's host answered ${status} (it may still be waking up)` };
  if (status >= 300 && status < 400) return { state: 'other', detail: `the address sends visitors somewhere else (answer ${status}); use the address the browser shows once the site has opened` };
  if (status !== 200) return { state: 'other', detail: `the address answered ${status}, which a Bioptime server's health check never does` };
  let json;
  try { json = JSON.parse(typeof body === 'string' ? body : ''); } catch { json = undefined; }
  if (json === null || typeof json !== 'object' || Array.isArray(json)) {
    const page = typeof body === 'string' && /^\s*</.test(body);
    return { state: 'other', detail: page ? 'the address answered with a web page, not with a Bioptime server (its host may still be waking it up)' : 'the address answered, but not as a Bioptime server does' };
  }
  if (json.ok !== true) return { state: 'other', detail: 'the address answered, but not as a Bioptime server does' };
  if (json.starting === true) return { state: 'starting', detail: 'the server is preparing its demonstration data' };
  return { state: 'ready', detail: 'ready' };
}

/** Asks again and again until an answer reads 'ready', the time is up, or `halt()` gives a reason to stop (the app
 *  is quitting, the person chose something else, the server process ended). `ask()` resolves with a reading
 *  ({ state, detail }) or with { state: 'error', error } and never rejects. Resolves with { ready, halted, last }.
 *  The clock is passed in so that the three-minute wait for a sleeping host is tested in no time at all. */
async function waitUntilReady({ ask, everyMs, totalMs, halt = () => null, now = Date.now, sleep }) {
  const deadline = now() + totalMs;
  let last = null;
  for (;;) {
    let reason = halt();
    if (reason) return { ready: false, halted: reason, last };
    last = await ask();
    reason = halt();
    if (reason) return { ready: false, halted: reason, last };
    if (last && last.state === 'ready') return { ready: true, halted: null, last };
    if (now() + everyMs > deadline) return { ready: false, halted: null, last };
    await sleep(everyMs);
  }
}

/** What to tell the person when the time is up: one sentence from the last reading, or from the last error when
 *  nothing answered at all. A certificate that was not accepted gets its own sentence: waiting does not mend it,
 *  and the app never goes on regardless. */
function describeLastReading(last) {
  if (!last) return 'Nothing was tried yet.';
  if (last.error && /CERT_/i.test(last.error) && !/CLIENT/i.test(last.error)) return `The server's certificate was not accepted (${last.error}), so the connection would not be private and the app does not use it.`;
  if (last.error && /SSL/i.test(last.error)) return `No private (https) connection could be made to the address (${last.error}).`;
  if (last.error) return `No answer came from the address (${last.error}).`;
  const text = last.detail.charAt(0).toUpperCase() + last.detail.slice(1);
  return `${text}.`;
}

/** A length of time as a person says it: "45 seconds", "1 minute", "2 minutes 30 seconds". */
function inWords(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  const parts = [];
  if (minutes) parts.push(`${minutes} minute${minutes === 1 ? '' : 's'}`);
  if (seconds || !minutes) parts.push(`${seconds} second${seconds === 1 ? '' : 's'}`);
  return parts.join(' ');
}

/** What the "Starting Bioptime" page says while the server of this computer gets ready. A first start prepares the
 *  demo data; on a slow computer that takes longer, and the Intel version running translated on a Mac with an Apple
 *  chip took about two minutes on GitHub's runner, so after fifteen seconds the page also says how long it has been
 *  and how long the app waits (`limitMs`). The wording changes only every fifteen seconds, so the page is not drawn again
 *  at every question to the server. `translated`: the app runs translated (main.js reads it from Electron). */
function startingLines(elapsedMs, { translated = false, limitMs = 0 } = {}) {
  const lines = ['The demo on this computer is getting ready. The very first start takes a few seconds longer, because it prepares the demo data.'];
  if (translated) lines.push('This is the Intel version of Bioptime on a Mac with an Apple chip, so it runs translated and starts slowly. The Apple-chip version (Bioptime-mac-arm64.dmg, on the downloads page) starts much faster.');
  const shown = Math.floor(Math.max(0, elapsedMs) / 15_000) * 15_000;
  if (shown > 0) lines.push(`Still getting ready after ${inWords(shown)}. On a slow computer the first start takes longer${limitMs > 0 ? `; the app waits up to ${inWords(limitMs)} before it says that something is wrong` : ''}.`);
  return lines;
}

module.exports = { readHealthAnswer, waitUntilReady, describeLastReading, inWords, startingLines };
