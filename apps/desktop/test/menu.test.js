/* Tests of lib/menu.js: the menu's shape for each state of the app. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { menuTemplate, itemsById } = require('../lib/menu.js');

const view = (more) => ({ platform: 'win32', mode: 'local', server: null, servers: [], openWithoutSignIn: true, connected: true, packaged: true, ...more });
const flat = (template, out = []) => { for (const item of template) { out.push(item); if (Array.isArray(item.submenu)) flat(item.submenu, out); } return out; };

test('in local mode the items of this computer are on and "This computer" is ticked', () => {
  const items = itemsById(menuTemplate(view()));
  for (const id of ['show-data-folder', 'open-without-sign-in', 'reset-demo-data']) assert.equal(items[id].enabled, true, id);
  assert.equal(items['open-without-sign-in'].type, 'checkbox');
  assert.equal(items['open-without-sign-in'].checked, true);
  assert.equal(itemsById(menuTemplate(view({ openWithoutSignIn: false })))['open-without-sign-in'].checked, false);
  assert.equal(items['server-local'].checked, true);
  assert.equal(items['reset-demo-data'].label, 'Reset demo data...');
});

test('in remote mode they are off and the server in use is ticked by its host name', () => {
  const template = menuTemplate(view({ mode: 'remote', server: 'https://b.example', servers: ['https://a.example:8443', 'https://b.example'] }));
  const items = itemsById(template);
  for (const id of ['show-data-folder', 'open-without-sign-in', 'reset-demo-data']) assert.equal(items[id].enabled, false, id);
  assert.equal(items['server-local'].checked, false);
  const radios = template.find((m) => m.label === 'Server').submenu.filter((i) => i.type === 'radio');
  assert.deepEqual(radios.map((i) => [i.label, i.checked, i.server || null]), [
    ['This computer (built-in demo)', false, null],
    ['a.example:8443', false, 'https://a.example:8443'],
    ['b.example', true, 'https://b.example'],
  ]);
  assert.equal(items['server-connect'].label, 'Connect to a server...');
});

test('while no server page is shown, the items that act on one are off', () => {
  const items = itemsById(menuTemplate(view({ connected: false })));
  for (const id of ['home', 'open-in-browser', 'print', 'back', 'forward']) assert.equal(items[id].enabled, false, id);
  const on = itemsById(menuTemplate(view({ connected: true })));
  for (const id of ['home', 'open-in-browser', 'print', 'back', 'forward']) assert.equal(on[id].enabled, true, id);
});

test('Windows and Linux: Quit in File, About in Help; macOS: the app menu holds both', () => {
  const win = menuTemplate(view());
  assert.deepEqual(win.map((m) => m.label), ['File', 'Edit', 'View', 'Server', 'Window', 'Help']);
  assert.equal(win[0].submenu[win[0].submenu.length - 1].role, 'quit');
  assert.deepEqual(win.find((m) => m.label === 'Help').submenu.filter((i) => i.id).map((i) => i.id), ['downloads-page', 'about']);
  const mac = menuTemplate(view({ platform: 'darwin' }));
  assert.deepEqual(mac.map((m) => m.label), ['Bioptime', 'File', 'Edit', 'View', 'Server', 'Window', 'Help']);
  assert.deepEqual(mac[0].submenu.filter((i) => i.id).map((i) => i.id), ['about', 'quit']);
  assert.equal(mac[1].submenu[mac[1].submenu.length - 1].role, 'close');
  assert.deepEqual(mac.find((m) => m.label === 'Help').submenu.map((i) => i.id), ['downloads-page']);
});

test('the standard Edit, View and Window items are there; developer tools only in an unpackaged copy', () => {
  const roles = flat(menuTemplate(view())).map((i) => i.role).filter(Boolean);
  for (const role of ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'reload', 'resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen', 'minimize', 'close', 'quit']) assert.ok(roles.includes(role), role);
  assert.equal(roles.includes('toggleDevTools'), false);
  assert.ok(flat(menuTemplate(view({ packaged: false }))).some((i) => i.role === 'toggleDevTools'));
});

test('no shortcut takes one the portal uses, and every id is there once', () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const items = flat(menuTemplate(view({ platform, servers: ['https://a.example'] })));
    const keys = items.map((i) => i.accelerator).filter(Boolean);
    for (const key of keys) assert.ok(!/^(CmdOrCtrl|Ctrl|Cmd|Command|Control)\+(K|Enter|Return)$/i.test(key), key);
    const ids = items.map((i) => i.id).filter(Boolean);
    assert.equal(new Set(ids).size, ids.length, platform);
  }
});
