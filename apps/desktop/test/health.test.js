/* Tests of lib/health.js: reading an answer to GET /api/health, waiting for a server with a clock that is not real,
   and the sentence a person is shown when the time is up. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readHealthAnswer, waitUntilReady, describeLastReading } = require('../lib/health.js');

test('ready means 200 with ok: true and not starting', () => {
  assert.equal(readHealthAnswer(200, '{"ok":true}').state, 'ready');
  assert.equal(readHealthAnswer(200, '{"ok":true,"mode":"demo","version":"0.1.0","demo":true}').state, 'ready');
  assert.equal(readHealthAnswer(200, '{"ok":true,"starting":false}').state, 'ready');
});

test('a hosted server that is still preparing its data is "starting"', () => {
  const read = readHealthAnswer(200, '{"ok":true,"starting":true}');
  assert.equal(read.state, 'starting');
  assert.match(read.detail, /preparing its demonstration data/);
});

test('a host that is waking up is "waking"', () => {
  for (const status of [502, 503, 504]) {
    const read = readHealthAnswer(status, '<html>Service unavailable</html>');
    assert.equal(read.state, 'waking', String(status));
    assert.match(read.detail, new RegExp(`answered ${status}`));
  }
});

test('anything that is not a Bioptime server\'s health answer is "other", with what it was', () => {
  assert.match(readHealthAnswer(200, '<!doctype html><title>One moment</title>').detail, /web page/);
  assert.match(readHealthAnswer(200, '   <html><body>Loading</body></html>').detail, /web page/);
  for (const body of ['{"ok":false}', '{"status":"up"}', '[]', 'null', '"ok"', 'plain text', '', '{"ok":"true"}']) {
    const read = readHealthAnswer(200, body);
    assert.equal(read.state, 'other', body);
    assert.match(read.detail, /not as a Bioptime server does/, body);
  }
  for (const status of [301, 302, 307, 308]) assert.match(readHealthAnswer(status, '').detail, /sends visitors somewhere else/);
  for (const status of [400, 401, 403, 404, 500]) {
    const read = readHealthAnswer(status, '{"ok":true}');
    assert.equal(read.state, 'other');
    assert.match(read.detail, new RegExp(`answered ${status}`));
  }
  assert.equal(readHealthAnswer(200, undefined).state, 'other');
});

/** A clock that moves only when the code under test sleeps. */
function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}

test('waiting ends as soon as an answer reads ready', async () => {
  const clock = fakeClock();
  const answers = [{ state: 'starting', detail: 'x' }, { state: 'waking', detail: 'y' }, { state: 'ready', detail: 'ready' }];
  let asked = 0;
  const result = await waitUntilReady({ ask: async () => answers[asked++], everyMs: 3000, totalMs: 180_000, now: clock.now, sleep: clock.sleep });
  assert.deepEqual(result, { ready: true, halted: null, last: { state: 'ready', detail: 'ready' } });
  assert.equal(asked, 3);
  assert.equal(clock.now(), 6000);
});

test('three minutes of a server that never answers pass in no time, every three seconds', async () => {
  const clock = fakeClock();
  let asked = 0;
  const result = await waitUntilReady({ ask: async () => { asked++; return { state: 'error', error: 'ERR_CONNECTION_REFUSED' }; }, everyMs: 3000, totalMs: 180_000, now: clock.now, sleep: clock.sleep });
  assert.equal(result.ready, false);
  assert.equal(result.halted, null);
  assert.equal(result.last.error, 'ERR_CONNECTION_REFUSED');
  assert.equal(asked, 61); // at 0, 3, 6 ... 180 seconds
  assert.equal(clock.now(), 180_000);
});

test('a reason to stop ends the wait, before or after a question', async () => {
  const clock = fakeClock();
  let asked = 0;
  const before = await waitUntilReady({ ask: async () => { asked++; return { state: 'starting' }; }, everyMs: 250, totalMs: 90_000, halt: () => 'superseded', now: clock.now, sleep: clock.sleep });
  assert.deepEqual(before, { ready: false, halted: 'superseded', last: null });
  assert.equal(asked, 0);

  let exited = false;
  const after = await waitUntilReady({
    ask: async () => { asked++; if (asked === 2) exited = true; return { state: 'error', error: 'ECONNREFUSED' }; },
    everyMs: 250, totalMs: 90_000, halt: () => (exited ? 'exited' : null), now: clock.now, sleep: clock.sleep,
  });
  assert.equal(after.halted, 'exited');
  assert.equal(after.ready, false);
  assert.equal(after.last.error, 'ECONNREFUSED');
  assert.equal(asked, 2);
});

test('the sentence for the person names what was seen last', () => {
  assert.equal(describeLastReading(null), 'Nothing was tried yet.');
  assert.match(describeLastReading({ state: 'error', error: 'ERR_CERT_AUTHORITY_INVALID' }), /^The server's certificate was not accepted \(ERR_CERT_AUTHORITY_INVALID\), so the connection would not be private/);
  assert.match(describeLastReading({ state: 'error', error: 'ERR_CERT_DATE_INVALID' }), /certificate was not accepted/);
  assert.match(describeLastReading({ state: 'error', error: 'ERR_SSL_PROTOCOL_ERROR' }), /^No private \(https\) connection could be made/);
  assert.match(describeLastReading({ state: 'error', error: 'ERR_BAD_SSL_CLIENT_AUTH_CERT' }), /^No private \(https\) connection/);
  assert.equal(describeLastReading({ state: 'error', error: 'ERR_CONNECTION_REFUSED' }), 'No answer came from the address (ERR_CONNECTION_REFUSED).');
  assert.equal(describeLastReading(readHealthAnswer(503, '')), "The server's host answered 503 (it may still be waking up).");
  assert.equal(describeLastReading(readHealthAnswer(200, '{"ok":true,"starting":true}')), 'The server is preparing its demonstration data.');
});
