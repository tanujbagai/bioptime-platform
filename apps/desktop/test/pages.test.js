/* Tests of lib/pages.js: the app's own pages are static data: addresses without script, and what comes from outside
   is escaped. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FORM_ACTION, escapeHtml, messagePage, connectFormPage, readConnectSubmission } = require('../lib/pages.js');

const PREFIX = 'data:text/html;charset=utf-8;base64,';
const decode = (address) => {
  assert.ok(address.startsWith(PREFIX));
  return Buffer.from(address.slice(PREFIX.length), 'base64').toString('utf8');
};

test('escapeHtml turns every character that means something in HTML into text', () => {
  assert.equal(escapeHtml(`<script>alert("x") & 'y'</script>`), '&lt;script&gt;alert(&quot;x&quot;) &amp; &#39;y&#39;&lt;/script&gt;');
  assert.equal(escapeHtml(42), '42');
});

test('a message page: heading and lines as text, no script, a policy that allows its style only', () => {
  const html = decode(messagePage('Connecting to <img src=x onerror=alert(1)>', ['one & two', '<b>three</b>']));
  assert.ok(html.includes('<h1>Connecting to &lt;img src=x onerror=alert(1)&gt;</h1>'));
  assert.ok(html.includes('<p>one &amp; two</p><p>&lt;b&gt;three&lt;/b&gt;</p>'));
  assert.ok(!/<script|<img|<b>|onerror=alert\(1\)>/i.test(html.replace(/&lt;.*?&gt;/g, '')));
  assert.ok(html.includes(`content="default-src 'none'; style-src 'unsafe-inline'"`));
  assert.ok(html.includes('<title>Bioptime</title>'));
});

test('the connect form: a plain GET form to an address that cannot exist, the field filled in safely', () => {
  const html = decode(connectFormPage('https://a.example"><script>alert(1)</script>'));
  assert.ok(html.includes(`<form method="get" action="${FORM_ACTION}">`));
  assert.ok(html.includes('value="https://a.example&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"'));
  assert.equal(/<script/i.test(html), false);
  assert.ok(html.includes(`form-action ${FORM_ACTION}`));
  assert.ok(html.includes('name="address"') && html.includes('class="primary"') && html.includes('name="cancel" value="1" formnovalidate'));
  assert.ok(new URL(FORM_ACTION).hostname.endsWith('.invalid'));
  assert.ok(decode(connectFormPage()).includes('value=""'));
});

test('reading what the form sent', () => {
  assert.deepEqual(readConnectSubmission(`${FORM_ACTION}?address=https%3A%2F%2Fdemo.example.com`), { address: 'https://demo.example.com' });
  assert.deepEqual(readConnectSubmission(`${FORM_ACTION}?address=%20demo.example.com%20`), { address: ' demo.example.com ' });
  assert.deepEqual(readConnectSubmission(`${FORM_ACTION}?address=x&cancel=1`), { cancel: true });
  assert.deepEqual(readConnectSubmission(`${FORM_ACTION}?`), { address: '' });
  assert.equal(readConnectSubmission('https://bioptime.invalid/other?address=x'), null);
  assert.equal(readConnectSubmission('https://evil.example/connect?address=x'), null);
  assert.equal(readConnectSubmission('http://bioptime.invalid/connect?address=x'), null);
  assert.equal(readConnectSubmission('not an address'), null);
});
