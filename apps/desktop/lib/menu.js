/* The application menu, as plain data.

   main.js gives the app's present state and gets back the menu's shape: labels, which items are ticked, which are
   switched off. It then hands the result to Electron and attaches what each item does, by the item's id. Kept apart
   so that the rules can be unit-tested: the items that only make sense for the built-in server (Show data folder,
   Open without signing in, Reset demo data) are switched off while a server elsewhere is shown, and the Server
   menu always ticks the one in use.

   Shortcuts: only standard ones. Ctrl/Cmd+K and Ctrl/Cmd+Enter belong to the portal's own pages and are not taken. */
'use strict';
const { hostOf } = require('./address.js');

/** view: { platform, mode: 'local' | 'remote', server: the origin shown in remote mode (or null), servers: the
 *  origins the Server menu offers, openWithoutSignIn, connected: a server's page is showing, packaged } */
function menuTemplate(view) {
  const mac = view.platform === 'darwin';
  const local = view.mode === 'local';
  const servers = Array.isArray(view.servers) ? view.servers : [];

  const fileItems = [
    { id: 'home', label: 'Home', accelerator: 'CmdOrCtrl+Shift+H', enabled: Boolean(view.connected) },
    { id: 'open-in-browser', label: 'Open in browser', enabled: Boolean(view.connected) },
    { id: 'print', label: 'Print...', accelerator: 'CmdOrCtrl+P', enabled: Boolean(view.connected) },
    { type: 'separator' },
    { id: 'show-data-folder', label: 'Show data folder', enabled: local },
    { id: 'open-without-sign-in', label: 'Open without signing in', type: 'checkbox', checked: view.openWithoutSignIn !== false, enabled: local },
    { id: 'reset-demo-data', label: 'Reset demo data...', enabled: local },
    { type: 'separator' },
    mac ? { role: 'close' } : { id: 'quit', label: 'Quit', role: 'quit' },
  ];

  const serverItems = [
    { id: 'server-local', label: 'This computer (built-in demo)', type: 'radio', checked: local },
    ...servers.map((origin, index) => ({ id: `server-remote-${index}`, label: hostOf(origin), type: 'radio', checked: !local && view.server === origin, server: origin })),
    { type: 'separator' },
    { id: 'server-connect', label: 'Connect to a server...' },
  ];

  // Back and Forward: some pages of the built-in site and the documents the portal opens carry no link of their own
  const viewItems = [
    { id: 'back', label: 'Back', accelerator: mac ? 'Cmd+[' : 'Alt+Left', enabled: Boolean(view.connected) },
    { id: 'forward', label: 'Forward', accelerator: mac ? 'Cmd+]' : 'Alt+Right', enabled: Boolean(view.connected) },
    { role: 'reload' },
    { type: 'separator' },
    { role: 'resetZoom' },
    { role: 'zoomIn' },
    { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' },
    ...(view.packaged ? [] : [{ type: 'separator' }, { role: 'toggleDevTools' }]),
  ];

  const about = { id: 'about', label: 'About Bioptime' };
  const downloads = { id: 'downloads-page', label: 'Downloads page' };

  return [
    ...(mac ? [{ label: 'Bioptime', submenu: [about, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { id: 'quit', label: 'Quit Bioptime', role: 'quit' }] }] : []),
    { label: 'File', submenu: fileItems },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: viewItems },
    { label: 'Server', submenu: serverItems },
    { label: 'Window', role: 'window', submenu: [{ role: 'minimize' }, ...(mac ? [{ role: 'zoom' }, { type: 'separator' }, { role: 'front' }] : [{ role: 'close' }])] },
    { label: 'Help', role: 'help', submenu: mac ? [downloads] : [downloads, { type: 'separator' }, about] },
  ];
}

/** Every item of a template that carries an id, by id (submenus included). */
function itemsById(template, found = {}) {
  for (const item of template) {
    if (item.id) found[item.id] = item;
    if (Array.isArray(item.submenu)) itemsById(item.submenu, found);
  }
  return found;
}

module.exports = { menuTemplate, itemsById };
