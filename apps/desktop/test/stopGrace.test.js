/* Two clocks close the leftover connections of the local server when it stops: bootstrap.mjs's CONNECTIONS_GRACE_MS
   (the app's side) and STOP_GRACE_MS of the server itself (apps/api/src). The app's must run first: the smoke test
   (part C) requires bootstrap.mjs's own line "closing N connection(s) still open", which it prints only while it
   finds those connections still open. Node runs the two in the order they fall due (the server sets its clock first,
   so with equal times the server would go first), so the app's must be the shorter one. This reads both values from
   the source, so that changing either one alone fails here rather than in the smoke test. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const MARGIN_MS = 100;
const numberIn = (text, name) => {
  const found = new RegExp(`\\bconst ${name}\\s*=\\s*([0-9_]+)\\s*;`).exec(text);
  return found ? Number(found[1].replace(/_/g, '')) : null;
};

test('bootstrap.mjs closes leftover connections before the server itself does', () => {
  const ours = numberIn(fs.readFileSync(path.join(__dirname, '..', 'bootstrap.mjs'), 'utf8'), 'CONNECTIONS_GRACE_MS');
  assert.ok(Number.isInteger(ours) && ours > 0, 'bootstrap.mjs defines CONNECTIONS_GRACE_MS as a number');

  // the server's value, wherever in apps/api/src it is defined
  const source = path.join(__dirname, '..', '..', 'api', 'src');
  const definitions = [];
  for (const name of fs.readdirSync(source, { recursive: true })) {
    if (!/\.ts$/.test(name)) continue;
    const value = numberIn(fs.readFileSync(path.join(source, name), 'utf8'), 'STOP_GRACE_MS');
    if (value !== null) definitions.push({ file: name, value });
  }
  assert.equal(definitions.length, 1, `STOP_GRACE_MS is defined once in apps/api/src (${JSON.stringify(definitions)})`);
  const theirs = definitions[0].value;
  assert.ok(ours + MARGIN_MS <= theirs,
    `bootstrap.mjs (${ours} ms) must close the connections at least ${MARGIN_MS} ms before the server does (${theirs} ms, ${definitions[0].file})`);
});
