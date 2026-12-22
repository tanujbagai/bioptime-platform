/* Tests of lib/address.js: the address rule (typed, saved and built-in addresses), the build's default address and
   the choice of mode at start. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readServerAddress, hostOf, buildDefaultServer, decideMode, serverChoices } = require('../lib/address.js');

const originOf = (text, kind) => {
  const read = readServerAddress(text, kind);
  return read.ok ? read.origin : null;
};

test('a typed address is read as the origin of a server', () => {
  const cases = [
    ['https://demo.example.com', 'https://demo.example.com'],
    ['  https://demo.example.com/  ', 'https://demo.example.com'],
    ['demo.example.com', 'https://demo.example.com'],
    ['demo.example.com:8443', 'https://demo.example.com:8443'],
    ['HTTPS://Demo.Example.COM', 'https://demo.example.com'],
    ['https://demo.example.com:443', 'https://demo.example.com'],
    ['localhost:3900', 'http://localhost:3900'],
    ['127.0.0.1:3900', 'http://127.0.0.1:3900'],
    ['http://localhost:3900/', 'http://localhost:3900'],
    ['http://127.0.0.1:3817', 'http://127.0.0.1:3817'],
    ['https://bücher.example', 'https://xn--bcher-kva.example'],
    ['https://192.168.1.20:8443', 'https://192.168.1.20:8443'],
  ];
  for (const [typed, expected] of cases) assert.equal(originOf(typed), expected, typed);
});

test('a typed address that breaks the rule is refused with a sentence', () => {
  const cases = [
    '', '   ', 'http://demo.example.com', 'http://127.0.0.2:3000', 'http://[::1]:3000', 'https://a.example:0',
    '//evil.example', 'https://demo.example.com/portal', 'https://demo.example.com/?x=1', 'https://demo.example.com#top',
    'https://user:secret@demo.example.com', 'https://demo .example.com', 'https://demo.example.com\\evil',
    'https://demo.\nexample.com', 'ftp://demo.example.com', 'javascript:alert(1)', 'file:///etc/passwd',
    'https://-bad-.example', 'https://exa_mple.com', `https://${'a'.repeat(300)}.example`, 'localhost.evil.example:80/x',
  ];
  for (const typed of cases) {
    const read = readServerAddress(typed);
    assert.equal(read.ok, false, typed);
    assert.ok(typeof read.reason === 'string' && read.reason.length > 10, typed);
  }
  assert.equal(readServerAddress(undefined).ok, false);
  assert.equal(readServerAddress(42).ok, false);
});

test('a name that only starts like this computer is not this computer', () => {
  assert.equal(originOf('localhost.evil.example:80'), 'https://localhost.evil.example:80');
  assert.equal(readServerAddress('http://localhost.evil.example').ok, false);
});

test('a build\'s address is taken exactly as written, and https only', () => {
  assert.equal(originOf('https://demo.example.com', 'build'), 'https://demo.example.com');
  assert.equal(originOf('https://demo.example.com:8443', 'build'), 'https://demo.example.com:8443');
  for (const written of ['demo.example.com', 'https://demo.example.com/', 'http://localhost:3900', 'http://127.0.0.1:3817', 'https://demo.example.com/api']) {
    assert.equal(readServerAddress(written, 'build').ok, false, written);
  }
});

test('hostOf names a server the way a person recognises it', () => {
  assert.equal(hostOf('https://demo.example.com'), 'demo.example.com');
  assert.equal(hostOf('https://demo.example.com:8443'), 'demo.example.com:8443');
  assert.equal(hostOf('http://127.0.0.1:3817'), '127.0.0.1:3817');
  assert.equal(hostOf('not an address'), 'not an address');
});

test('the build\'s default address: the variable, else release-server.txt, else none', () => {
  assert.deepEqual(buildDefaultServer(undefined, null), { origin: null, source: null });
  assert.deepEqual(buildDefaultServer('', ''), { origin: null, source: null });
  assert.deepEqual(buildDefaultServer('   ', '\n\n'), { origin: null, source: null });
  assert.deepEqual(buildDefaultServer('https://demo.example.com', null), { origin: 'https://demo.example.com', source: 'the variable BIOPTIME_API_BASE' });
  assert.deepEqual(buildDefaultServer(' https://demo.example.com ', 'https://other.example'), { origin: 'https://demo.example.com', source: 'the variable BIOPTIME_API_BASE' });
  assert.deepEqual(buildDefaultServer(undefined, 'https://file.example\n'), { origin: 'https://file.example', source: 'release-server.txt' });
  assert.deepEqual(buildDefaultServer('', '\r\n  https://file.example  \r\n\r\n'), { origin: 'https://file.example', source: 'release-server.txt' });
});

test('a default address that breaks the rule stops the build with one line', () => {
  assert.throws(() => buildDefaultServer('http://demo.example.com', null), (e) => /BIOPTIME_API_BASE/.test(e.message) && /https:\/\//.test(e.message) && !e.message.includes('\n'));
  assert.throws(() => buildDefaultServer(undefined, 'https://demo.example.com/portal'), /release-server\.txt/);
  assert.throws(() => buildDefaultServer(undefined, 'https://a.example\nhttps://b.example\n'), /must hold one line.*holds 2/);
  assert.throws(() => buildDefaultServer('demo.example.com', null), /was refused/);
});

test('the mode at start: the saved choice, else the build\'s server, else this computer', () => {
  assert.deepEqual(decideMode(null, null), { mode: 'local', server: null });
  assert.deepEqual(decideMode({ mode: null, server: null }, null), { mode: 'local', server: null });
  assert.deepEqual(decideMode({ mode: 'local', server: 'https://a.example' }, 'https://b.example'), { mode: 'local', server: null });
  assert.deepEqual(decideMode({ mode: 'remote', server: 'https://a.example' }, null), { mode: 'remote', server: 'https://a.example' });
  assert.deepEqual(decideMode({ mode: 'remote', server: 'https://a.example' }, 'https://b.example'), { mode: 'remote', server: 'https://a.example' });
  assert.deepEqual(decideMode({ mode: 'remote', server: 'http://localhost:3900' }, null), { mode: 'remote', server: 'http://localhost:3900' });
  assert.deepEqual(decideMode({ mode: null, server: null }, 'https://b.example'), { mode: 'remote', server: 'https://b.example' });
  // a saved "remote" without a usable address counts as no choice
  assert.deepEqual(decideMode({ mode: 'remote', server: 'http://evil.example' }, null), { mode: 'local', server: null });
  assert.deepEqual(decideMode({ mode: 'remote', server: null }, 'https://b.example'), { mode: 'remote', server: 'https://b.example' });
  // a build default that breaks the rule is never used
  assert.deepEqual(decideMode(null, 'http://b.example'), { mode: 'local', server: null });
});

test('the Server menu offers the build\'s server and the last one used, each once', () => {
  assert.deepEqual(serverChoices(null, null), []);
  assert.deepEqual(serverChoices({ server: 'https://a.example' }, 'https://b.example'), ['https://b.example', 'https://a.example']);
  assert.deepEqual(serverChoices({ server: 'https://b.example/' }, 'https://b.example'), ['https://b.example']);
  assert.deepEqual(serverChoices({ server: 'garbage here' }, null), []);
  assert.deepEqual(serverChoices({ server: 'http://127.0.0.1:3900' }, null), ['http://127.0.0.1:3900']);
});
