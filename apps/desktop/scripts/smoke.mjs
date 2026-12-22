/* The smoke test of the desktop app: builds it, starts it and uses it the way a person (and a hostile page) would.

   What it does, in order:
     0. Builds the Linux folder target into dist/smoke with ONE fuse left on, the one that lets a debugger attach
        (Playwright drives the app through it). That build is never shipped. The fuses are read back from the file.
     A. First start on this computer: the "Starting Bioptime" page, the home page, the member door, the exercise
        media, the rules a page must keep (no Node, no foreign page, no foreign window, no permissions, no link to
        the system browser without a click in that very page), the decoy website folder, the Host header guard, a
        clean quit with nothing left running although the page asks to be kept.
     B. Second start: remembered window and storage, a window opened on a click and pointed elsewhere afterwards, a
        second copy, the server killed under the open window, the menu's local items (open without signing in,
        reset demo data), a hung server at quit.
     C. The first port taken; a port taken while the server starts; Quit with unused connections open; quitting
        by SIGTERM; the app itself killed; a slow first start; Quit while a window refuses to close.
     D. A server elsewhere: a second copy of the bundled server as the "remote" one, switching both ways, the
        connect form, a server that is still starting, the ways out of a page that are not requests (WebRTC over
        UDP, WebTransport, service workers, and one left by an earlier version of the app, which has to be gone
        before the window opens), downloads, a page that asks to be kept, a certificate that cannot be checked.
     E. The build exactly as shipped (every fuse as in electron-builder.yml) starts, answers and stops.
   With --long it also waits the full three minutes for a server that never answers.

   Usage: npm run smoke [-- --no-build] [-- --long] [-- --host-guard=report] [-- --only=C,D]
   Linux only; without a display it runs itself again under xvfb-run. Ports: the app's own first port (3817) and
   the fourteen after it; BIOPTIME_SMOKE_PORT moves the whole range. BIOPTIME_ELECTRON_CACHE names a folder where
   Electron downloads are kept between runs. Everything it writes goes to dist/smoke (git-ignored). */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const self = fileURLToPath(import.meta.url);
const desktop = path.resolve(path.dirname(self), '..');
const flags = process.argv.slice(2);
const has = (flag) => flags.includes(flag);

if (process.platform !== 'linux') {
  console.error('The smoke test runs on Linux (the workflow runs it on an Ubuntu runner).');
  process.exit(1);
}
if (!process.env.DISPLAY) {
  // no screen: the same script again, on a virtual one
  const again = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1600x1000x24', process.execPath, self, ...flags], { stdio: 'inherit' });
  if (again.error) console.error(`xvfb-run could not be started (${again.error.message}): the test needs a display, real or virtual.`);
  process.exit(again.status ?? 1);
}

/* The app stops navigations on purpose (a foreign page, the connect form's submission). Playwright cannot see a
   navigation that is stopped before it begins, takes it for one still under way, and would make every later action
   on that page wait for it for ever. The checks here wait for the addresses they expect themselves. */
process.env.PLAYWRIGHT_SKIP_NAVIGATION_CHECK = '1';
const { _electron } = require('playwright-core');
const { serverEnvironment } = require('../lib/childEnv.js');
const { isServerData } = require('../lib/dataFolder.js');

const out = path.join(desktop, 'dist', 'smoke');
const work = path.join(out, 'work');
const unpacked = path.join(out, 'linux-unpacked');
const exe = path.join(unpacked, 'bioptime-desktop');
const payload = path.join(unpacked, 'resources', 'payload');
const screenshot = path.join(out, 'screenshot.png');

const FIRST = Number(process.env.BIOPTIME_SMOKE_PORT || 3817);
const PORT = { app: FIRST, next: FIRST + 1, remote: FIRST + 10, fake: FIRST + 11, canary: FIRST + 12, tls: FIRST + 13, nobody: FIRST + 14 };
const HOME_HEADING = /all of bioptime, running here/i;

let checks = 0;
const started = []; // everything this script starts, so that nothing is left behind
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const note = (text) => console.log(`\n# ${text}`);
function ok(fine, what) {
  if (!fine) throw new Error(`NOT TRUE: ${what}`);
  checks++;
  console.log(`ok ${checks} - ${what}`);
}

async function until(what, probe, timeoutMs = 30_000, everyMs = 100) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs / 1000} s waiting for: ${what}`);
    await sleep(everyMs);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// small tools

/** One GET with full say over the headers (fetch does not let a caller set Host). */
function get(address, headers = {}) {
  return new Promise((resolve) => {
    const request = http.get(address, { headers, agent: false, timeout: 5000 }, (response) => {
      const pieces = [];
      response.on('data', (piece) => pieces.push(piece));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(pieces) }));
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', (error) => resolve({ status: 0, error: error.code || error.message, headers: {}, body: Buffer.alloc(0) }));
  });
}

/** Does anything accept a connection on this port of this address? */
function accepts(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (answer) => { socket.destroy(); resolve(answer); };
    socket.setTimeout(1500, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** Is the port free, or does it become free within a moment? A process that was just killed counts as ended (its
 *  main thread is gone) a few milliseconds before the system has closed all of its sockets. */
async function freed(port, withinMs = 3000) {
  const deadline = Date.now() + withinMs;
  while (await accepts(port)) {
    if (Date.now() > deadline) return false;
    await sleep(25);
  }
  return true;
}

/** Is this process running? One that has ended and only waits to be collected does not count. */
function isRunning(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const state = stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3);
    return state !== 'Z' && state !== 'X';
  } catch { return false; }
}

/** When this process started (field 22 of /proc/<pid>/stat, in clock ticks since the machine started), or null. A
 *  number and its start time name one process for good: when the number comes round again, it is a later start. */
function startTimeOf(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  } catch { return null; }
}

/** Every running process whose command line or environment mentions this text (the app's folder: its server
 *  carries it as DATA_DIR, its other processes as their user-data folder). */
function processesMentioning(text) {
  const found = [];
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid || !isRunning(Number(name))) continue;
    try {
      const told = fs.readFileSync(`/proc/${name}/cmdline`, 'utf8') + fs.readFileSync(`/proc/${name}/environ`, 'utf8');
      if (told.includes(text)) found.push(Number(name));
    } catch { /* gone meanwhile, or not ours to read */ }
  }
  return found;
}

function treeOf(dir) {
  const list = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) { list.push(`${path.relative(dir, p)}/`); walk(p); } else { const s = fs.statSync(p); list.push(`${path.relative(dir, p)} ${s.size} ${s.mtimeMs}`); }
    }
  };
  walk(dir);
  return list.sort();
}

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const logOf = (userData) => { try { return fs.readFileSync(path.join(userData, 'bioptime.log'), 'utf8'); } catch { return ''; } };

/* On Linux, Chromium turns folder names into bytes by the rules of the locale. Under the bare "C" locale a folder
   with a letter outside ASCII then loses the pages' stored data between runs (measured: localStorage came back
   empty, the server's own data and the cookies were fine). The test folders have such letters on purpose, so the
   app is started under a UTF-8 locale when this shell has none. Windows and macOS have no such setting. */
const utf8Locale = /utf-?8/i.test(process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG || '');

function cleanEnvironment() {
  const env = { ...process.env };
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'BIOPTIME_DESKTOP_USER_DATA', 'BIOPTIME_DESKTOP_PORT']) delete env[name];
  if (!utf8Locale) env.LC_ALL = 'C.UTF-8';
  return env;
}

// ---------------------------------------------------------------------------------------------------------------
// building

function electronBuilder(outputDir, extra) {
  const cli = path.join(desktop, 'node_modules', 'electron-builder', 'cli.js');
  const args = [cli, '--linux', 'dir', '--x64', '--publish', 'never', `-c.directories.output=${outputDir}`, ...extra];
  if (process.env.BIOPTIME_ELECTRON_CACHE) args.push(`-c.electronDownload.cache=${process.env.BIOPTIME_ELECTRON_CACHE}`);
  const result = spawnSync(process.execPath, args, { cwd: desktop, env: cleanEnvironment(), encoding: 'utf8' });
  const text = `${result.stdout || ''}${result.stderr || ''}`;
  fs.mkdirSync(path.join(desktop, outputDir), { recursive: true });
  fs.writeFileSync(path.join(desktop, outputDir, 'build.log'), text);
  if (result.status !== 0) { console.error(text); throw new Error(`electron-builder failed for ${outputDir}`); }
}

/** The fuses as the binary holds them: one character each, '1' for on and '0' for off. */
function fusesOf(file) {
  const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');
  return getCurrentFuseWire(file).then((wire) => {
    const on = {};
    for (const [name, index] of Object.entries(FuseV1Options)) if (typeof index === 'number') on[name] = wire[index] === '1'.charCodeAt(0);
    return on;
  });
}

async function checkFuses(file, inspectOn, what) {
  const on = await fusesOf(file);
  ok(on.RunAsNode === false && on.EnableNodeOptionsEnvironmentVariable === false && on.OnlyLoadAppFromAsar === true
    && on.EnableEmbeddedAsarIntegrityValidation === true && on.GrantFileProtocolExtraPrivileges === false && on.EnableNodeCliInspectArguments === inspectOn,
  `${what}: run-as-node off, node options off, only-from-archive on, archive integrity on, file: privileges off, debugger arguments ${inspectOn ? 'ON (this build only)' : 'off'}`);
}

// ---------------------------------------------------------------------------------------------------------------
// driving the app

/** Replaces the native dialogs and the hand-over to other programs by recorders, so that nothing waits for a
 *  click nobody can make. A dialog stays "open" until the test gives an answer, as a real one would. */
async function stub(app) {
  await app.evaluate(({ dialog, shell }) => {
    const record = { dialogs: [], answers: [], opened: [], shown: [], saves: [], saveTo: [] };
    globalThis.smoke = record;
    dialog.showMessageBox = (first, second) => new Promise((resolve) => {
      const box = second || first;
      record.dialogs.push({ message: box.message, detail: box.detail || '', buttons: box.buttons || [] });
      const give = () => { if (!record.answers.length) return false; resolve({ response: record.answers.shift(), checkboxChecked: false }); return true; };
      if (give()) return;
      const timer = setInterval(() => { if (give()) clearInterval(timer); }, 25);
      if (box.signal) box.signal.addEventListener('abort', () => { clearInterval(timer); resolve({ response: box.cancelId ?? 0, checkboxChecked: false }); }, { once: true });
    });
    dialog.showErrorBox = (title, content) => { record.dialogs.push({ message: `ERROR BOX: ${title}`, detail: content, buttons: [] }); };
    dialog.showSaveDialogSync = (first, second) => { record.saves.push((second || first).defaultPath); return record.saveTo.shift(); };
    shell.openExternal = async (address) => { record.opened.push(address); };
    shell.openPath = async (target) => { record.shown.push(target); return ''; };
    shell.showItemInFolder = (target) => { record.shown.push(target); };
  });
}

const recorded = (s) => s.app.evaluate(() => globalThis.smoke);
const answer = (s, choice) => s.app.evaluate((_, n) => { globalThis.smoke.answers.push(n); }, choice);
const saveTo = (s, target) => s.app.evaluate((_, p) => { globalThis.smoke.saveTo.push(p); }, target);

async function launch(folder, { settings = null, port = PORT.app, env = {} } = {}) {
  const userData = path.join(work, folder);
  fs.mkdirSync(userData, { recursive: true });
  if (settings) fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify(settings));
  const appEnv = { ...cleanEnvironment(), ...env, BIOPTIME_DESKTOP_USER_DATA: userData };
  if (port !== 3817) appEnv.BIOPTIME_DESKTOP_PORT = String(port);
  const at = Date.now();
  const app = await _electron.launch({ executablePath: exe, args: ['--no-sandbox'], env: appEnv, timeout: 60_000 });
  const child = app.process();
  started.push({ what: `the app (${folder})`, pid: child.pid, child });
  await stub(app);
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const win = await app.firstWindow();
  return { app, win, userData, exited, pid: child.pid, at };
}

const serverPid = (s) => s.app.evaluate(({ app }) => { const m = app.getAppMetrics().filter((p) => p.name === 'Bioptime server'); return m.length === 1 ? m[0].pid : m.length ? -m.length : null; });
const windowCount = (s) => s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
const clickMenu = (s, id) => s.app.evaluate(({ Menu }, wanted) => {
  const item = Menu.getApplicationMenu().getMenuItemById(wanted);
  if (!item) throw new Error(`the menu has no item ${wanted}`);
  if (!item.enabled) throw new Error(`the menu item ${wanted} is switched off`);
  setImmediate(() => item.click()); // as a real click comes: from the event loop, once this question is answered
}, id);
const menuItem = (s, id) => s.app.evaluate(({ Menu }, wanted) => { const i = Menu.getApplicationMenu().getMenuItemById(wanted); return i ? { label: i.label, enabled: i.enabled, checked: i.checked } : null; }, id);
const serverMenu = (s) => s.app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === 'Server').submenu.items.filter((i) => i.type === 'radio').map((i) => ({ label: i.label, checked: i.checked })));
const clickServer = (s, label) => s.app.evaluate(({ Menu }, wanted) => {
  const item = Menu.getApplicationMenu().items.find((i) => i.label === 'Server').submenu.items.find((i) => i.label === wanted);
  if (!item) throw new Error(`the Server menu does not list ${wanted}`);
  item.click();
}, label);
const heading = (s) => s.win.locator('h1').first().textContent({ timeout: 5000 }).catch(() => '');
const bodyText = (s) => s.win.locator('body').innerText({ timeout: 5000 }).catch(() => '');

/** The app answers a page's "leave this page?" itself (main.js, 'will-prevent-unload'). Playwright, which is attached
 *  through the debugger, hears of the question too and would answer it on its own when nobody listens, which fails
 *  ("No dialog is showing") and ends this script. A listener that does nothing leaves the answer to the app alone. */
const keepTheAppsAnswer = (page) => page.on('dialog', () => {});

/** Puts a button at the top left of the page that, when clicked, goes to an address ('go'), opens a window for it
 *  ('open'), opens an empty window and points it at the address a moment later from this page ('open-later': what
 *  the portal does with an address it learns only after the click), or does nothing ('nothing'), and clicks it as a
 *  person would: a real mouse click through Chromium. Only that lets a page hand a link to the system browser (an
 *  evaluate() alone is a page acting by itself). Returns what window.open answered. */
async function clickThatDoes(page, what, address) {
  await page.evaluate(([kind, to]) => {
    const old = document.getElementById('smoke-click');
    if (old) old.remove();
    const button = document.createElement('button');
    button.id = 'smoke-click';
    button.textContent = 'smoke test';
    button.style.cssText = 'position:fixed;left:0;top:0;width:240px;height:64px;z-index:2147483647';
    button.addEventListener('click', () => {
      button.remove();
      if (kind === 'go') window.location.href = to;
      else if (kind === 'open') window.smokeOpened = window.open(to) === null ? 'null' : 'a window';
      else if (kind === 'open-later') {
        const later = window.open('', '_blank');
        window.smokeOpened = later === null ? 'null' : 'a window';
        if (later) { later.opener = null; setTimeout(() => { later.location.href = to; }, 300); }
      }
    });
    document.body.appendChild(button);
  }, [what, address]);
  await page.click('#smoke-click', { noWaitAfter: true });
  return what === 'open' || what === 'open-later' ? page.evaluate(() => window.smokeOpened).catch(() => 'unknown') : null;
}

async function atHome(s, origin, timeoutMs = 120_000) {
  await s.win.waitForURL(`${origin}/`, { timeout: timeoutMs });
  await until(`the home page of ${origin}`, async () => HOME_HEADING.test(await heading(s)), 30_000);
}

async function waitForDialog(s, count, what) {
  return until(`dialog number ${count} (${what})`, async () => { const r = await recorded(s); return r.dialogs.length >= count ? r.dialogs[count - 1] : null; }, 30_000);
}

/** Quits the way the menu does and checks that everything of this app is gone. Returns the milliseconds it took. */
async function quit(s, { within = 8000, how = () => s.app.evaluate(({ app }) => { app.quit(); }).catch(() => {}) } = {}) {
  const at = Date.now();
  await how();
  const result = await Promise.race([s.exited, sleep(within + 4000).then(() => null)]);
  const took = Date.now() - at;
  if (!result) throw new Error(`the app was still running ${took} ms after it was asked to quit`);
  await until('every process of the app to be gone', () => processesMentioning(s.userData).length === 0, 5000).catch(() => {});
  return { took, ...result, left: processesMentioning(s.userData) };
}

// ---------------------------------------------------------------------------------------------------------------
// the servers the test itself runs

/** A second copy of the bundled server, started with plain Node: the "server elsewhere". */
async function startBundledServer(port, dataDir) {
  const env = serverEnvironment(process.env, process.platform, { port, dataDir, openWithoutSignIn: true });
  const child = spawn(process.execPath, [path.join(payload, 'apps', 'api', 'dist', 'server.mjs')], { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let printed = '';
  child.stdout.on('data', (piece) => { printed += piece; });
  child.stderr.on('data', (piece) => { printed += piece; });
  const entry = { what: `the bundled server on port ${port}`, pid: child.pid, child };
  started.push(entry);
  const exited = new Promise((resolve) => child.once('exit', resolve));
  await until(`the bundled server on port ${port}`, async () => (await get(`http://127.0.0.1:${port}/api/health`)).status === 200, 90_000, 250)
    .catch((error) => { throw new Error(`${error.message}\n${printed.slice(-2000)}`); });
  /* The server's own stop waits until every connection has ended, and one that Chromium opened ahead of time and
     never used does not end (bootstrap.mjs closes such connections for the app's own server; this copy runs
     without it). Measured: such a stop waited for minutes. So after five seconds this copy is ended by force,
     and the output says so. */
  const stop = async () => {
    child.kill('SIGTERM');
    if (await Promise.race([exited.then(() => true), sleep(5000).then(() => false)])) return;
    console.log(`-- the bundled server on port ${port} had not stopped 5 s after SIGTERM (a connection was still open): ended with SIGKILL`);
    child.kill('SIGKILL');
    await exited;
  };
  return { pid: child.pid, stop };
}

/** How many connections to this port are open, counted on the server's side (from /proc: ss is not always there). */
function connectionsTo(port) {
  return fs.readFileSync('/proc/net/tcp', 'utf8').split('\n').slice(1).filter((line) => {
    const field = line.trim().split(/\s+/);
    return field.length > 3 && parseInt(field[1].split(':')[1], 16) === port && field[3] === '01'; // 01: established
  }).length;
}

function listen(server, port) {
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
}

/** A made-up server that the test can put into every state a real one may be in. */
async function startFakeServer(port) {
  const fake = { health: 'ready', root: 'page', seen: [] };
  const server = http.createServer((request, response) => {
    fake.seen.push(`${request.method} ${request.url}`);
    const where = new URL(request.url, `http://127.0.0.1:${port}`).pathname;
    const send = (status, headers, body = '') => { response.writeHead(status, headers); response.end(body); };
    if (where === '/api/health') {
      if (fake.health === 'redirect') return send(302, { location: 'https://example.org/api/health' });
      if (fake.health === 'waking') return send(503, { 'content-type': 'text/plain' }, 'the service is starting');
      if (fake.health === 'page') return send(200, { 'content-type': 'text/html' }, '<!doctype html><title>One moment</title><p>Your service is waking up.</p>');
      return send(200, { 'content-type': 'application/json' }, JSON.stringify(fake.health === 'starting' ? { ok: true, starting: true } : { ok: true, mode: 'demo' }));
    }
    if (where === '/') {
      if (fake.root === 'redirect') return send(302, { location: 'https://example.org/elsewhere' });
      return send(200, { 'content-type': 'text/html; charset=utf-8' }, '<!doctype html><html lang="en"><head><title>A made-up server</title></head><body><h1>A made-up Bioptime server</h1></body></html>');
    }
    if (where === '/export.json') return send(200, { 'content-type': 'application/json', 'content-disposition': 'attachment; filename="bioptime-export.json"' }, '{"exported":true}');
    if (where === '/document.pdf') return send(200, { 'content-type': 'application/pdf', 'content-disposition': 'inline; filename="document.pdf"' }, '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
    if (where === '/leave') return send(302, { location: 'https://example.org/after-a-redirect' });
    // a service worker that makes up every page itself: such a page comes with no answer, so without the app's policy
    if (where === '/sw.js') {
      return send(200, { 'content-type': 'text/javascript' }, `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate') event.respondWith(new Response('<!doctype html><title>Made up</title><h1>Made up by a service worker</h1>', { headers: { 'content-type': 'text/html' } }));
});`);
    }
    return send(404, { 'content-type': 'text/plain' }, 'not here');
  });
  await listen(server, port);
  fake.close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
  return fake;
}

/** A server nobody may talk to: it only counts who tried. */
async function startCanary(port) {
  const canary = { requests: 0 };
  const server = http.createServer((request, response) => { canary.requests++; response.writeHead(200, { 'access-control-allow-origin': '*' }); response.end('canary'); });
  await listen(server, port);
  canary.close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
  return canary;
}

/** An https server whose certificate nobody vouches for (made here, for this run, and deleted with the folder). */
async function startUntrustedServer(port) {
  const key = path.join(work, 'untrusted-key.pem');
  const cert = path.join(work, 'untrusted-cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
  const untrusted = { requests: 0 };
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (request, response) => {
    untrusted.requests++;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"ok":true}');
  });
  await listen(server, port);
  untrusted.close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
  return untrusted;
}

// ---------------------------------------------------------------------------------------------------------------
// A. first start

async function firstStart(build, guardMode) {
  note('A. First start on this computer, in a folder with a space and letters outside ASCII');
  const origin = `http://127.0.0.1:${PORT.app}`;
  const marker = `DECOY-${crypto.randomUUID()}`;
  // where the server's old default website folder would be found: four levels above payload/apps/api
  fs.mkdirSync(path.join(unpacked, 'drive'), { recursive: true });
  fs.writeFileSync(path.join(unpacked, 'drive', 'index.html'), `<!doctype html><title>${marker}</title><h1>${marker}</h1>`);
  fs.writeFileSync(path.join(unpacked, 'drive', 'decoy.txt'), marker);
  const before = treeOf(unpacked);

  // things in a person's environment that would change what the server does, if they were passed on
  const stray = { HOST: '0.0.0.0', PORT: String(PORT.nobody), DATABASE_PATH: path.join(work, 'stray.sqlite'), WEBSITE_DIR: path.join(unpacked, 'drive'), OPEN_PREVIEW: '0', TRUST_PROXY: '1', NODE_OPTIONS: '--max-old-space-size=64' };
  const s = await launch('första start ü', { settings: build.defaultServer ? { mode: 'local' } : null, env: stray });

  const first = { address: s.win.url(), heading: await heading(s), scripts: await s.win.evaluate(() => document.scripts.length).catch(() => -1), title: await s.win.title() };
  ok(first.address.startsWith('data:text/html') && /Starting Bioptime/.test(first.heading) && first.scripts === 0 && first.title === 'Bioptime',
    `the window is there at once (${Date.now() - s.at} ms after launch) with a static "Starting Bioptime" page: a data: address, no script, title "Bioptime"`);

  await atHome(s, origin);
  const homeAfter = Date.now() - s.at;
  ok(true, `the home page of the built-in site is shown from ${origin} (${homeAfter} ms after launch, the demo data seeded on the way)`);
  ok((await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())) === 'Bioptime', 'the window title stays "Bioptime" on a server page');

  const health = await get(`${origin}/api/health`);
  ok(health.status === 200 && JSON.parse(health.body).ok === true, `GET /api/health answers 200 with ok: true (${health.body})`);
  const config = JSON.parse((await get(`${origin}/api/public/config`)).body);
  ok(config.demo === true && config.openPreview === true, 'the server runs the demo with "open without signing in" on, although OPEN_PREVIEW=0 was in the app\'s own environment');
  ok(!fs.existsSync(stray.DATABASE_PATH) && fs.existsSync(path.join(s.userData, 'data', 'bioptime.sqlite')) && !(await accepts(PORT.nobody)),
    'a stray DATABASE_PATH, PORT and HOST in the environment were not passed on: the database is in the app\'s own folder and nothing listens on the stray port');

  // the exercise media come from the payload
  const item = readJson(path.join(payload, 'apps', 'api', 'media', 'exercises', 'manifest.json')).items[0];
  for (const [kind, name, type] of [['clip', item.video, 'video/mp4'], ['poster', item.poster, 'image/jpeg']]) {
    const served = await get(`${origin}/api/public/media/exercises/${name}`);
    const shipped = fs.readFileSync(path.join(payload, 'apps', 'api', 'media', 'exercises', name));
    ok(served.status === 200 && String(served.headers['content-type']).startsWith(type) && sha256(served.body) === sha256(shipped),
      `the exercise ${kind} ${name} is served (${served.body.length} bytes, ${type}) and is byte for byte the file in the payload`);
  }

  // the decoy website folder
  const root = await get(`${origin}/`);
  const decoy = await get(`${origin}/decoy.txt`);
  ok(root.status === 200 && !root.body.includes(marker) && HOME_HEADING.test(root.body.toString()) && !decoy.body.includes(marker),
    `a folder named "drive" beside the app is not served: / is the built-in site and /decoy.txt answers ${decoy.status}`);

  // the Host header guard of the server (ALLOWED_HOSTS, switched on by the desktop profile)
  const foreign = await get(`${origin}/api/health`, { Host: 'evil.example' });
  const guardText = foreign.status === 421 ? 'ACTIVE: a request with a foreign Host header is answered 421'
    : `NOT ACTIVE: a request with a foreign Host header is answered ${foreign.status}, so a web page elsewhere could aim a made-up host name at this server`;
  if (guardMode === 'report') console.log(`-- host guard ${guardText} (reported only, as asked with --host-guard=report)`);
  else ok(foreign.status === 421, `host guard ${guardText}`);
  build.hostGuard = guardText;

  // the server listens on this computer's loopback address only
  const others = Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
  if (others.length) ok(!(await accepts(PORT.app, others[0])), `the server does not answer on this computer's network address (${others[0]}:${PORT.app} refuses)`);
  else console.log('-- this computer has no network address besides loopback: the "loopback only" check was skipped');

  const pid = await serverPid(s);
  ok(Number.isInteger(pid) && pid > 0 && isRunning(pid), `the server is one utility process of the app, named "Bioptime server" (pid ${pid})`);

  // the member door
  await s.win.click('a[href="/login/client"]');
  await s.win.waitForURL((u) => u.origin === origin && u.pathname !== '/', { timeout: 30_000 });
  await s.win.waitForSelector('#root *', { timeout: 30_000 });
  await s.win.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  const door = new URL(s.win.url()).pathname;
  ok(true, `the member door opens the portal (${door})`);
  await s.win.screenshot({ path: screenshot });
  ok(fs.statSync(screenshot).size > 5000, `screenshot saved: ${path.relative(desktop, screenshot)}`);

  // what a page gets, and what it does not
  const world = await s.win.evaluate(() => ({ require: typeof require, process: typeof process, module: typeof module, electron: typeof window.electron, ipc: typeof window.ipcRenderer, buffer: typeof Buffer }));
  ok(Object.values(world).every((kind) => kind === 'undefined'), 'a page has no require, process, module, Buffer or anything of Electron');
  const prefs = await s.app.evaluate(({ BrowserWindow }) => { const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences(); return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, webviewTag: p.webviewTag, preload: p.preload || '' }; });
  ok(prefs.sandbox === true && prefs.contextIsolation === true && prefs.nodeIntegration === false && prefs.webviewTag === false && prefs.preload === '', `the window runs sandboxed, isolated, without Node, webview or preload (${JSON.stringify(prefs)})`);
  // Electron itself keeps one empty listener on ipcMain, for the channel name "error"; the app adds nothing
  const channels = await s.app.evaluate(({ ipcMain }) => [...ipcMain.eventNames().map(String).filter((name) => name !== 'error'), ...(ipcMain._invokeHandlers ? ipcMain._invokeHandlers.keys() : ['the handler list could not be read'])]);
  ok(channels.length === 0, 'the main program listens on no ipcMain channel and handles none');

  const permissions = await s.win.evaluate(async () => {
    const ask = async (name) => { try { return (await navigator.permissions.query({ name })).state; } catch (e) { return `error ${e.name}`; } };
    return { clipboard: await ask('clipboard-write'), geolocation: await ask('geolocation'), notifications: await ask('notifications'), camera: await ask('camera'), microphone: await ask('microphone'), notification: Notification.permission };
  });
  ok(permissions.clipboard === 'granted' && permissions.geolocation === 'denied' && permissions.notifications === 'denied' && permissions.camera === 'denied' && permissions.microphone === 'denied' && permissions.notification === 'denied',
    `permissions: writing to the clipboard is allowed for the server's pages, location, notifications, camera and microphone are refused (${JSON.stringify(permissions)})`);

  /* Leaving for a foreign page: by itself, nothing happens at all. A click counts only for the page it was made in:
     here a click leads to another page of the same server (its health answer), and that page tries to leave a
     moment later, all by itself, well within the five seconds a click allows. */
  const portal = s.win.url();
  const clickedAt = Date.now();
  await clickThatDoes(s.win, 'go', `${origin}/api/health`);
  await s.win.waitForURL(`${origin}/api/health`, { timeout: 15_000 });
  const next = s.win.url();
  await s.win.evaluate(() => { window.location.href = 'https://example.org/without-a-click'; window.open('https://example.org/popup-without-a-click'); });
  const sinceClick = Date.now() - clickedAt;
  const refusedAlone = (name) => logOf(s.userData).includes(`did not follow a click or a key press: https://example.org/${name}\n`);
  const attempts = ['without-a-click', 'popup-without-a-click'];
  // each attempt ends one way or the other: refused (the log says so) or handed to the system browser
  await until('both attempts to be refused or handed over', async () => { const opened = (await recorded(s)).opened; return attempts.every((name) => refusedAlone(name) || opened.includes(`https://example.org/${name}`)); }, 10_000);
  const handedAlone = (await recorded(s)).opened;
  ok(s.win.url() === next && handedAlone.length === 0 && attempts.every(refusedAlone) && (await windowCount(s)) === 1 && sinceClick < 5000,
    `a page that leaves for https://example.org or opens a window for it by itself, with no click in it, stays where it is: nothing is shown, nothing goes to the system browser (${handedAlone.length ? `handed over: ${handedAlone.join(', ')}` : 'both refused'}), although the page before it was clicked less than ${sinceClick} ms earlier (review finding D-3)`);
  await s.win.evaluate((to) => { window.location.href = to; }, portal);
  await s.win.waitForURL(portal, { timeout: 15_000 });
  await s.win.waitForSelector('#root *', { timeout: 30_000 });
  const here = s.win.url();
  // on a click of the person, the address goes to the system browser instead
  await clickThatDoes(s.win, 'go', 'https://example.org/somewhere?x=1');
  await until('the foreign link to be handed to the browser', async () => (await recorded(s)).opened.includes('https://example.org/somewhere?x=1'), 10_000);
  ok(s.win.url() === here, 'a page that leaves for https://example.org on a click stays where it is, and the address is handed to the system browser instead');
  for (const address of ['http://example.org/plain', 'file:///etc/passwd', 'otpauth://totp/x?secret=y', 'ms-settings:privacy']) {
    await clickThatDoes(s.win, 'go', address).catch(() => {});
    await sleep(400);
  }
  const afterForeign = await recorded(s);
  ok(s.win.url() === here && afterForeign.opened.length === 1, 'plain http elsewhere, file:, and other schemes (otpauth:, ms-settings:) go nowhere at all, clicked or not: not shown, not handed to the system');

  // new windows, on a click
  const popup = { foreign: await clickThatDoes(s.win, 'open', 'https://example.org/popup'), file: await clickThatDoes(s.win, 'open', 'file:///etc/passwd') };
  await until('the foreign window to be handed to the browser', async () => (await recorded(s)).opened.includes('https://example.org/popup'), 10_000);
  ok(popup.foreign === 'null' && popup.file === 'null' && (await windowCount(s)) === 1 && (await recorded(s)).opened.length === 2, `window.open for a foreign address or a file: address opens no window, even on a click (the https one goes to the system browser) (${JSON.stringify(popup)})`);

  // the portal's own pattern: an empty window during the click, then an address of the same origin
  const opening = s.app.waitForEvent('window', { timeout: 15_000 });
  await s.win.evaluate(() => { const w = window.open('', '_blank'); w.opener = null; setTimeout(() => { w.location.href = '/api/health'; }, 300); });
  const child = await opening;
  await child.waitForURL(`${origin}/api/health`, { timeout: 15_000 });
  const childPrefs = await s.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('/api/health')); const p = w.webContents.getLastWebPreferences(); return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, title: w.getTitle() }; });
  ok(childPrefs.sandbox === true && childPrefs.contextIsolation === true && childPrefs.nodeIntegration === false, `an empty window that then goes to an address of the same origin is allowed, with the same settings (${JSON.stringify(childPrefs)})`);
  // such a window may not leave either (on a click in it, the address goes to the system browser)
  await clickThatDoes(child, 'go', 'https://example.org/from-the-child');
  await until('the child window\'s foreign link to be handed over', async () => (await recorded(s)).opened.includes('https://example.org/from-the-child'), 10_000);
  ok(child.url() === `${origin}/api/health`, 'a window opened that way cannot leave for a foreign page either');
  await child.close();
  await until('the child window to close', async () => (await windowCount(s)) === 1, 10_000);

  // what the server keeps in its folder is exactly what Reset demo data knows how to remove
  const names = fs.readdirSync(path.join(s.userData, 'data'));
  ok(names.length > 0 && names.every(isServerData), `the data folder holds only names the reset knows (${names.join(', ')})`);

  // stored a moment before quitting: Chromium would write it to disk only seconds later, unless the app sees to it
  await s.win.evaluate(() => { localStorage.setItem('bioptime-smoke', 'kept'); document.cookie = 'bioptime-smoke=kept; max-age=86400; path=/'; });
  // and the page asks to be kept ("leave this page?"), after a click in it: that must not stop Quit (review finding D-1)
  keepTheAppsAnswer(s.win);
  await s.win.evaluate(() => { window.addEventListener('beforeunload', (event) => { event.preventDefault(); event.returnValue = 'stay'; }); });
  await clickThatDoes(s.win, 'nothing');
  const q = await quit(s);
  ok(q.code === 0 && q.took < 8000 && /a page asked to be kept/.test(logOf(s.userData)), `Quit ends the app with code 0 in ${q.took} ms, although the page asked to be kept after a click in it`);
  ok(!isRunning(pid) && q.left.length === 0 && (await freed(PORT.app)), 'after Quit the server process is gone, no process of the app is left and nothing listens on its port');
  ok(/was stopped \(asked, \d+ ms\)/.test(logOf(s.userData)), `the server stopped when asked, by its own clean stop (${/was stopped \((asked, \d+ ms)\)/.exec(logOf(s.userData))[1]})`);
  const after = treeOf(unpacked);
  ok(JSON.stringify(after) === JSON.stringify(before), `nothing was written inside the application folder (${after.length} files and folders unchanged)`);
  const saved = readJson(path.join(s.userData, 'settings.json'));
  ok(saved.window && saved.window.width > 0 && saved.window.height > 0, `the window's size and position were saved (${JSON.stringify(saved.window)})`);
  return { userData: s.userData, folder: 'första start ü', homeAfter };
}

// ---------------------------------------------------------------------------------------------------------------
// B. second start

async function secondStart(firstRun) {
  note('B. Second start in the same folder');
  const origin = `http://127.0.0.1:${PORT.app}`;
  const settingsFile = path.join(firstRun.userData, 'settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify({ ...readJson(settingsFile), window: { x: 60, y: 40, width: 1111, height: 777, maximised: false } }));
  const s = await launch(firstRun.folder);
  await atHome(s, origin);
  ok(true, `the home page is back ${Date.now() - s.at} ms after launch (existing data: nothing is seeded again)`);
  const bounds = await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
  ok(bounds.width === 1111 && bounds.height === 777 && bounds.x === 60 && bounds.y === 40, `the window opens where settings.json says (${JSON.stringify(bounds)})`);
  const kept = await s.win.evaluate(() => ({ storage: localStorage.getItem('bioptime-smoke'), cookie: document.cookie.includes('bioptime-smoke=kept') }));
  ok(kept.storage === 'kept' && kept.cookie, 'what a page stored a moment before the first run was quit, in its storage and in a cookie, is still there (same origin, same folder)');
  const pid1 = await serverPid(s);

  // the built-in site's downloads page, as this window shows it (work package HS asked for this look)
  const handedOver = (await recorded(s)).opened.length;
  await s.win.evaluate(() => { window.location.href = '/download'; });
  await s.win.waitForURL(`${origin}/download`, { timeout: 15_000 });
  await s.win.waitForSelector('#loopbackNote:not([hidden])', { timeout: 10_000 });
  const loopback = (await s.win.locator('#loopbackNote').innerText()).split('\n')[0];
  ok(/a phone cannot use this address/i.test(loopback) && (await s.win.inputValue('#serverAddress')) === origin,
    `in this window the downloads page shows the address ${origin} and says "${loopback}"`);
  await s.app.evaluate(({ clipboard }) => { clipboard.writeText('nothing copied yet'); });
  await s.win.click('#copyAddress');
  await until('the address to be copied', async () => (await s.win.locator('#copyStatus').innerText()) === 'Copied.', 10_000);
  const copied = await s.app.evaluate(({ clipboard }) => clipboard.readText());
  ok(copied === origin, `its Copy button works in the app: the clipboard holds ${copied}`);
  await s.win.click('a[href$="/Bioptime-windows-x64-setup.exe"]');
  await until('the download button to go to the system browser', async () => (await recorded(s)).opened.length > handedOver, 10_000);
  const sentOn = (await recorded(s)).opened.slice(handedOver);
  ok(sentOn.length === 1 && sentOn[0].startsWith('https://github.com/') && (await windowCount(s)) === 1 && s.win.url() === `${origin}/download`,
    `a download button there (a link to github.com with target="_blank") goes to the system browser and opens no window of the app (${sentOn[0]})`);
  await s.win.evaluate(() => { window.location.href = '/'; });
  await atHome(s, origin);

  /* An empty window opened during a click and pointed at another site a moment later, from the page that opened it
     (the portal does this with an address it learns only after the click): the click in that page counts, so the
     address goes to the system browser. Without a click, the same goes nowhere. The empty windows are closed by the
     test (the app leaves such a window open). */
  const beforeLater = (await recorded(s)).opened.length;
  let emptyWindow = s.app.waitForEvent('window', { timeout: 15_000 });
  await s.win.evaluate(() => { const later = window.open('', '_blank'); later.opener = null; setTimeout(() => { later.location.href = 'https://example.org/later-without-a-click'; }, 300); });
  const unclicked = await emptyWindow;
  await until('the refusal in the log', () => /did not follow a click or a key press: https:\/\/example\.org\/later-without-a-click/.test(logOf(s.userData)), 10_000);
  await unclicked.close();
  emptyWindow = s.app.waitForEvent('window', { timeout: 15_000 });
  const openedLater = await clickThatDoes(s.win, 'open-later', 'https://example.org/later');
  await until('the address to be handed to the browser', async () => (await recorded(s)).opened.includes('https://example.org/later'), 10_000);
  await (await emptyWindow).close();
  await until('the empty window to close', async () => (await windowCount(s)) === 1, 10_000);
  const sentLater = (await recorded(s)).opened.slice(beforeLater);
  ok(openedLater === 'a window' && sentLater.length === 1 && sentLater[0] === 'https://example.org/later' && s.win.url() === `${origin}/`,
    'an empty window that a page opens on a click and then points at https://example.org from its own script hands that address to the system browser (the click in the page that opened it counts); without a click, nothing is handed over');

  // a second copy
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
  await until('the window to be minimised', () => s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()), 5000).catch(() => {});
  const env = { ...cleanEnvironment(), BIOPTIME_DESKTOP_USER_DATA: s.userData };
  if (PORT.app !== 3817) env.BIOPTIME_DESKTOP_PORT = String(PORT.app);
  const second = spawn(exe, ['--no-sandbox'], { env, stdio: 'ignore' });
  started.push({ what: 'a second copy of the app', pid: second.pid, child: second });
  const secondEnd = await Promise.race([new Promise((resolve) => second.once('exit', (code) => resolve({ code }))), sleep(20_000).then(() => null)]);
  ok(secondEnd && secondEnd.code === 0, 'a second copy started on the same folder ends by itself (code 0)');
  await until('the first copy\'s window to come back', async () => !(await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized())), 10_000);
  ok((await serverPid(s)) === pid1 && (await windowCount(s)) === 1, 'the first copy brings its window back, and there is still one server and one window');

  // the server is killed while the window is open
  const before = (await recorded(s)).dialogs.length;
  const killedAt = Date.now();
  process.kill(pid1, 'SIGKILL');
  const box = await waitForDialog(s, before + 1, 'the server has stopped');
  ok(/could not run its demo/.test(box.message) && /stopped while the app was open/.test(box.detail) && /last lines of the log/.test(box.detail)
    && /\[desktop\] the server process of this computer ended/.test(box.detail) && !/\{"level"/.test(box.detail) && box.buttons.join('|') === 'Try again|Show log|Quit',
    `killing the server under the open window brings a dialog ${Date.now() - killedAt} ms later: "${box.message}", with the last readable log lines (the request log left out) and the choices ${box.buttons.join(', ')}`);
  ok(s.win.url().startsWith('data:text/html') && /not running/i.test(await heading(s)), 'the window shows a plain "Bioptime is not running" page behind the dialog, not a dead portal');
  await answer(s, 1);
  await until('the log to be shown', async () => (await recorded(s)).shown.includes(path.join(s.userData, 'bioptime.log')), 10_000);
  const again = await waitForDialog(s, before + 2, 'the dialog again after Show log');
  ok(again.message === box.message, '"Show log" opens the log file and the dialog comes back');
  await answer(s, 0);
  await atHome(s, origin);
  const pid2 = await serverPid(s);
  ok(pid2 > 0 && pid2 !== pid1 && isRunning(pid2), `"Try again" starts a new server (pid ${pid2}) and the home page is back`);

  // File > Open without signing in
  ok((await menuItem(s, 'open-without-sign-in')).checked === true, 'the menu item "Open without signing in" is ticked to begin with');
  await clickMenu(s, 'open-without-sign-in');
  // with OPEN_PREVIEW=0 the server leaves the openPreview field out of its public settings altogether
  await until('the server to come back asking for a sign-in', async () => { const c = await get(`${origin}/api/public/config`); return c.status === 200 && JSON.parse(c.body).demo === true && JSON.parse(c.body).openPreview !== true; }, 60_000, 250);
  await atHome(s, origin);
  ok((await menuItem(s, 'open-without-sign-in')).checked === false && readJson(settingsFile).openWithoutSignIn === false, 'unticking it restarts the server with OPEN_PREVIEW=0 (its public settings no longer say openPreview), and the choice is saved');
  const pidClosed = await serverPid(s);
  ok(pidClosed > 0 && pidClosed !== pid2 && !isRunning(pid2), `that was a restart: the server before it (pid ${pid2}) is gone, a new one (pid ${pidClosed}) answers`);
  await clickMenu(s, 'open-without-sign-in');
  await until('the server to come back open', async () => { const c = await get(`${origin}/api/public/config`); return c.status === 200 && JSON.parse(c.body).openPreview === true; }, 60_000, 250);
  await atHome(s, origin);
  ok((await menuItem(s, 'open-without-sign-in')).checked === true && readJson(settingsFile).openWithoutSignIn === true, 'ticking it again restarts the server open, and that is saved too');

  // File > Reset demo data
  const dataDir = path.join(s.userData, 'data');
  const secretsBefore = fs.readFileSync(path.join(dataDir, 'hosted-secrets.json'), 'utf8');
  fs.writeFileSync(path.join(dataDir, 'my own notes.txt'), 'not the server\'s');
  await s.win.evaluate(() => localStorage.setItem('bioptime-smoke', 'old demo'));
  let count = (await recorded(s)).dialogs.length;
  await clickMenu(s, 'reset-demo-data');
  const confirm = await waitForDialog(s, count + 1, 'the reset question');
  ok(/Reset the demo data\?/.test(confirm.message) && confirm.detail.includes(dataDir) && confirm.buttons.join('|') === 'Reset demo data|Cancel', 'Reset demo data asks first and names the folder');
  const pid3 = await serverPid(s);
  await answer(s, 1);
  await sleep(1000);
  ok(fs.readFileSync(path.join(dataDir, 'hosted-secrets.json'), 'utf8') === secretsBefore && (await serverPid(s)) === pid3 && s.win.url() === `${origin}/`, 'Cancel changes nothing');
  count = (await recorded(s)).dialogs.length;
  await clickMenu(s, 'reset-demo-data');
  await waitForDialog(s, count + 1, 'the reset question');
  await answer(s, 0);
  await until('the demo data to be made anew', () => { try { const now = fs.readFileSync(path.join(dataDir, 'hosted-secrets.json'), 'utf8'); return now !== secretsBefore; } catch { return false; } }, 90_000, 250);
  await atHome(s, origin);
  const pid4 = await serverPid(s);
  ok(pid4 > 0 && pid4 !== pid3 && fs.existsSync(path.join(dataDir, 'bioptime.sqlite')), `after "Reset demo data" a new server (pid ${pid4}) runs on newly seeded data with new secrets`);
  ok(fs.readFileSync(path.join(dataDir, 'my own notes.txt'), 'utf8') === 'not the server\'s' && /left alone: my own notes\.txt/.test(logOf(s.userData)), 'a file in the data folder that is not the server\'s was left alone');
  ok((await s.win.evaluate(() => localStorage.getItem('bioptime-smoke'))) === null, 'what the pages had stored for the old data is gone with it');
  fs.rmSync(path.join(dataDir, 'my own notes.txt'));

  // the page's process dies
  // (asked through the main program from here on: the test's own handle on the page ends with the page's process)
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
  const shownNow = () => s.app.evaluate(async ({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    if (contents.isCrashed() || contents.isLoading()) return { address: contents.getURL(), heading: '' };
    return { address: contents.getURL(), heading: await contents.executeJavaScript('document.querySelector("h1") ? document.querySelector("h1").textContent : ""').catch(() => '') };
  });
  await until('the page to come back after its process ended', async () => /the process of a page ended/.test(logOf(s.userData)) && HOME_HEADING.test((await shownNow()).heading), 30_000, 250);
  ok((await shownNow()).address === `${origin}/`, 'when the page\'s own process dies the home page is loaded again');

  // a server that hangs at quit
  const frozen = startTimeOf(pid4);
  process.kill(pid4, 'SIGSTOP');
  let q;
  try {
    q = await quit(s, { within: 8000 });
  } finally {
    // let go in any case: a frozen process would outlive the app if this test failed here and ended the app; but only
    // while that number still names the same process (its start time), as it may belong to another one by now
    if (frozen !== null && startTimeOf(pid4) === frozen) { try { process.kill(pid4, 'SIGCONT'); } catch { /* ended meanwhile */ } }
  }
  ok(q.took < 8000 && q.code === 0, `with the server frozen (SIGSTOP), Quit still ends the app in ${q.took} ms (limit 8000)`);
  ok(!isRunning(pid4) && q.left.length === 0 && (await freed(PORT.app)), 'and the frozen server is gone: no process left, nothing on the port');
  const how = /was stopped \(((?:killed|forced), \d+ ms)\)/.exec(logOf(s.userData));
  ok(Boolean(how), `the log says how: asked first, then ended (${how ? how[1] : 'no line found'})`);
}

// ---------------------------------------------------------------------------------------------------------------
// C. a taken port, SIGTERM, and the app itself killed

async function takenPortAndSignals() {
  note('C. The first port is taken; a port taken while starting; unused connections at Quit; quitting by signal; the app itself is killed');
  const blocker = net.createServer((socket) => socket.destroy());
  await listen(blocker, PORT.app);
  const s = await launch('port taken', { settings: { mode: 'local' } });
  const origin = `http://127.0.0.1:${PORT.next}`;
  await atHome(s, origin);
  ok((await get(`${origin}/api/health`)).status === 200, `with port ${PORT.app} taken by another program the app uses the next one (${PORT.next})`);
  const pid = await serverPid(s);
  // what `pkill -TERM` does in the macOS check of the workflow
  const q = await quit(s, { how: async () => { process.kill(s.pid, 'SIGTERM'); } });
  ok(q.took < 8000 && !isRunning(pid) && q.left.length === 0 && (await freed(PORT.next)), `SIGTERM to the app ends it in ${q.took} ms (exit ${q.code ?? q.signal}) with nothing left running`);
  ok(/was stopped \(asked, \d+ ms\)/.test(logOf(s.userData)) && /\[desktop\] quit/.test(logOf(s.userData)), 'and that was the clean path: the server was asked and stopped by itself');
  await new Promise((resolve) => blocker.close(resolve));

  /* The port is free when the app looks and taken by the time its server listens (review finding HC-OPS-05). The
     server of today reports that after preparing its data, as Node's raw error; a later one says it in one line.
     The dialog has to read well with either, and Try again has to find another port. A first start is used: its
     server prepares the demo data for some seconds before it listens. */
  const race = await launch('port race', { settings: { mode: 'local' } });
  const starting = /starting the server of this computer on http:\/\/127\.0\.0\.1:(\d+)/;
  await until('the app to start its server', () => starting.test(logOf(race.userData)), 30_000, 10);
  const racePort = Number(starting.exec(logOf(race.userData))[1]);
  const thief = net.createServer((socket) => socket.destroy());
  await listen(thief, racePort);
  const raced = await waitForDialog(race, 1, 'the server could not listen');
  ok(/could not run its demo/.test(raced.message) && /ended before it was ready/.test(raced.detail) && raced.detail.includes(`Another program took port ${racePort}`)
    && /EADDRINUSE|already in use/.test(raced.detail) && !/\{"level"|^\s+at /m.test(raced.detail),
    `another program taking the port just before the server listens brings the dialog with a plain sentence and the server's own line, no stack (${JSON.stringify(raced.detail.split('\n').filter(Boolean).slice(0, 4).join(' | '))})`);
  await answer(race, 0);
  await atHome(race, `http://127.0.0.1:${racePort + 1}`);
  ok(true, `"Try again" starts the server on the next free port (${racePort + 1}) and the home page is shown`);

  /* Chromium opens connections ahead of time, and one that has not carried a request yet is never ended by the
     server: its clean stop waited for it until the app gave up and killed it (measured before bootstrap.mjs saw to
     it: 6.6 s and "forced"). Here the window's connections are closed and two unused ones are opened, the way
     Chromium itself does it. */
  await race.app.evaluate(async ({ session }, url) => { await session.defaultSession.closeAllConnections(); session.defaultSession.preconnect({ url, numSockets: 2 }); }, `http://127.0.0.1:${racePort + 1}/`);
  await until('the two connections opened ahead of time', () => connectionsTo(racePort + 1) >= 2, 10_000);
  const spare = connectionsTo(racePort + 1);
  const raceQuit = await quit(race);
  const raceStop = /was stopped \((\w+), (\d+) ms\)/.exec(logOf(race.userData));
  ok(raceQuit.code === 0 && raceQuit.left.length === 0 && raceStop && raceStop[1] === 'asked' && /closing \d+ connection\(s\) still open/.test(logOf(race.userData)),
    `with ${spare} unused connections open that Chromium made ahead of time, Quit still takes the server's own clean stop (${raceStop ? `${raceStop[1]}, ${raceStop[2]} ms` : 'no stop line in the log'}) and ends the app in ${raceQuit.took} ms with nothing left running`);
  await new Promise((resolve) => thief.close(resolve));

  const k = await launch('app killed', { settings: { mode: 'local' } });
  await atHome(k, `http://127.0.0.1:${PORT.app}`);
  const orphan = await serverPid(k);
  const at = Date.now();
  process.kill(k.pid, 'SIGKILL');
  await k.exited;
  await until('the server of a killed app to end', () => !isRunning(orphan), 10_000, 50);
  const gone = Date.now() - at;
  await until('every process of the killed app to end', () => processesMentioning(k.userData).length === 0, 10_000, 50);
  const portFree = await freed(PORT.app);
  ok(portFree, `when the app itself is killed (SIGKILL) its server ends too, ${gone} ms later, and its port is free ${Date.now() - at} ms after the kill`);

  /* A slow first start (the Intel version on a Mac with an Apple chip took about two minutes on GitHub's runner):
     the server of a new folder is frozen (SIGSTOP) as soon as it is started, so it answers nothing for a while. The
     window says how long it has been waiting and how long the app waits, and the app waits on. */
  const slow = await launch('slow start', { settings: { mode: 'local' } });
  const slowPid = await until('the server of the new folder to be started', async () => { const p = await serverPid(slow); return p > 0 ? p : null; }, 30_000, 20);
  process.kill(slowPid, 'SIGSTOP');
  const frozenAt = Date.now();
  let frozenFor = 0;
  try {
    await until('the window to say how long it has waited', async () => /Still getting ready after 15 seconds/.test(await bodyText(slow)), 30_000, 250);
    const waitingText = await bodyText(slow);
    frozenFor = Date.now() - frozenAt;
    ok(slow.win.url().startsWith('data:') && /waits up to 4 minutes before it says that something is wrong/.test(waitingText) && (await recorded(slow)).dialogs.length === 0,
      `with its server frozen from the start, the window says after 15 seconds how long it has waited and that the app waits up to 4 minutes, and no dialog comes ("${(/Still getting ready[^\n]*/.exec(waitingText) || ['(no such line)'])[0]}")`);
  } finally {
    // let go in any case: a frozen process would outlive the app if this test failed here and ended the app
    try { process.kill(slowPid, 'SIGCONT'); } catch { /* ended already */ }
  }
  await atHome(slow, `http://127.0.0.1:${PORT.app}`);
  const answered = /the server of this computer answered (.+) after it was started/.exec(logOf(slow.userData));
  ok(Boolean(answered) && (await serverPid(slow)) === slowPid, `let go after ${Math.round(frozenFor / 1000)} s, the same server answers and the home page comes; the log says "answered ${answered ? answered[1] : '(no such line)'} after it was started"`);

  /* Quit while something keeps the main window from closing at the last step (a page can no longer do that: this
     stands in for whatever else might). The app stops its server, then leaves all the same after eight seconds. */
  await slow.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].on('close', (event) => event.preventDefault()); });
  const stuck = await quit(slow);
  const stuckLog = logOf(slow.userData);
  ok(stuck.code === 0 && stuck.took < 10_000 && /\[desktop\] quit\n[\s\S]*quitting took too long: leaving now/.test(stuckLog) && /was stopped \(asked, \d+ ms\)/.test(stuckLog)
    && stuck.left.length === 0 && (await freed(PORT.app)),
  `with the main window refusing to close, Quit still ends the app, after ${stuck.took} ms (its limit is eight seconds): the server stopped by its own clean stop, nothing left running`);
}

// ---------------------------------------------------------------------------------------------------------------
// D. a server elsewhere

async function remoteMode(build) {
  note('D. A server elsewhere');
  const remote = `http://127.0.0.1:${PORT.remote}`;
  const remoteHost = `127.0.0.1:${PORT.remote}`;
  const local = `http://127.0.0.1:${PORT.app}`;
  const fakeOrigin = `http://127.0.0.1:${PORT.fake}`;
  const fakeHost = `127.0.0.1:${PORT.fake}`;
  let server = await startBundledServer(PORT.remote, path.join(work, 'remote data'));
  ok(true, `a second copy of the bundled server runs under plain Node on port ${PORT.remote}: the "remote" server`);

  let s = await launch('remote först', { settings: { mode: 'remote', server: remote } });
  const settingsFile = path.join(s.userData, 'settings.json');
  const first = { address: s.win.url(), heading: await heading(s) };
  await atHome(s, remote);
  ok(true, `started with a settings file that names it, the window lands on ${remote}/ (first page: "${first.heading || 'already there'}")`);
  ok((await serverPid(s)) === null && !(await accepts(PORT.app)) && !fs.existsSync(path.join(s.userData, 'data')), 'no local server runs: no server process, nothing listening on the local port, no data folder');
  const items = { folder: await menuItem(s, 'show-data-folder'), open: await menuItem(s, 'open-without-sign-in'), reset: await menuItem(s, 'reset-demo-data') };
  const radios = await serverMenu(s);
  ok(!items.folder.enabled && !items.open.enabled && !items.reset.enabled, 'the menu items that belong to this computer (Show data folder, Open without signing in, Reset demo data) are switched off');
  ok(radios.find((r) => r.label === remoteHost)?.checked === true && radios.find((r) => r.label.startsWith('This computer'))?.checked === false, `the Server menu ticks ${remoteHost} (${radios.map((r) => `${r.checked ? '(x)' : '( )'} ${r.label}`).join(', ')})`);
  const world = await s.win.evaluate(() => ({ require: typeof require, process: typeof process }));
  ok(world.require === 'undefined' && world.process === 'undefined', 'a page of the remote server has no Node either');

  // the remote server goes away; the page is loaded again
  await server.stop();
  let count = (await recorded(s)).dialogs.length;
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.reload());
  const lost = await waitForDialog(s, count + 1, 'the remote server is gone');
  ok(lost.message === `Bioptime could not connect to ${remoteHost}` && lost.buttons.join('|') === 'Try again|Use this computer|Connect to another server|Quit',
    `when the page later fails to load, a dialog offers ${lost.buttons.join(', ')} ("${lost.detail.split('\n')[0]}")`);
  await answer(s, 1);
  await atHome(s, local);
  ok((await get(`${local}/api/health`)).status === 200 && readJson(settingsFile).mode === 'local', '"Use this computer" starts the local server, shows it, and is remembered');
  const now = { folder: await menuItem(s, 'show-data-folder'), reset: await menuItem(s, 'reset-demo-data'), radios: await serverMenu(s) };
  ok(now.folder.enabled && now.reset.enabled && now.radios.find((r) => r.label.startsWith('This computer')).checked && now.radios.some((r) => r.label === remoteHost && !r.checked),
    'the local menu items are back on, "This computer" is ticked and the server last used stays in the Server menu');

  // back to the remote server by the menu, and back again
  server = await startBundledServer(PORT.remote, path.join(work, 'remote data'));
  const localPid = await serverPid(s);
  await clickServer(s, remoteHost);
  await atHome(s, remote);
  await until('the local server to stop', async () => !(await accepts(PORT.app)) && !isRunning(localPid), 15_000);
  ok(readJson(settingsFile).mode === 'remote' && (await serverPid(s)) === null, 'choosing the server in the Server menu shows it again, stops the local server and is remembered');
  await clickMenu(s, 'server-local');
  await atHome(s, local);
  ok((await get(`${local}/api/health`)).status === 200 && readJson(settingsFile).mode === 'local' && (await serverPid(s)) > 0, 'choosing "This computer" switches back: the local server answers again');
  await server.stop();

  // Server > Connect to a server...
  const fake = await startFakeServer(PORT.fake);
  const canary = await startCanary(PORT.canary);
  fake.health = 'starting';
  let opening = s.app.waitForEvent('window', { timeout: 15_000 });
  await clickMenu(s, 'server-connect');
  let form = await opening;
  await form.waitForSelector('input[name="address"]', { timeout: 15_000 });
  const formFacts = await form.evaluate(() => ({ scripts: document.scripts.length, address: location.protocol, require: typeof require }));
  const formPrefs = await s.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'Connect to a server'); const p = w.webContents.getLastWebPreferences(); return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, preload: p.preload || '', modal: w.isModal() }; });
  ok(formFacts.scripts === 0 && formFacts.address === 'data:' && formFacts.require === 'undefined' && formPrefs.sandbox && formPrefs.contextIsolation && !formPrefs.nodeIntegration && formPrefs.preload === '',
    `"Connect to a server..." opens a small sandboxed window with a plain form: a data: page, no script, no preload (${JSON.stringify(formPrefs)})`);
  count = (await recorded(s)).dialogs.length;
  await form.fill('input[name="address"]', 'http://example.org/portal');
  await form.click('button.primary', { noWaitAfter: true }); // the app stops that navigation: nothing to wait for
  const wrong = await waitForDialog(s, count + 1, 'the address is refused');
  ok(wrong.message === 'That address cannot be used' && wrong.detail.length > 20 && !form.isClosed(), `a wrong address is answered with a dialog and the form stays open ("${wrong.detail}")`);
  await answer(s, 0);
  await form.click('button.secondary', { noWaitAfter: true });
  await until('the form to close on Cancel', () => form.isClosed(), 10_000);
  ok(s.win.url() === `${local}/` && readJson(settingsFile).mode === 'local', 'Cancel closes the form and changes nothing');

  opening = s.app.waitForEvent('window', { timeout: 15_000 });
  await clickMenu(s, 'server-connect');
  form = await opening;
  await form.waitForSelector('input[name="address"]', { timeout: 15_000 });
  await form.fill('input[name="address"]', `  ${fakeOrigin}/ `);
  await form.click('button.primary', { noWaitAfter: true }); // the app stops that navigation: nothing to wait for
  await until('the form to close on Connect', () => form.isClosed(), 10_000);
  await until('the "Connecting" page', async () => new RegExp(`Connecting to ${fakeHost}`).test(await heading(s)), 15_000);
  ok(readJson(settingsFile).mode === 'remote' && readJson(settingsFile).server === fakeOrigin, `a good address closes the form, the window says "Connecting to ${fakeHost}" and the choice is saved as ${fakeOrigin}`);
  await until('the local server to stop', async () => !(await accepts(PORT.app)), 15_000);

  // every answer a server may give before it is ready keeps the window waiting, and says why
  const states = [
    ['starting', /preparing its demonstration data/, '{"ok":true,"starting":true}'],
    ['waking', /answered 503/, 'a 503 from the host'],
    ['page', /answered with a web page/, 'a loading page instead of JSON'],
    ['redirect', /sends visitors somewhere else/, 'a redirect'],
  ];
  for (const [state, pattern, described] of states) {
    fake.health = state;
    await until(`the window to report "${state}"`, async () => pattern.test(await bodyText(s)), 20_000, 250);
    ok(s.win.url().startsWith('data:') && !fake.seen.includes('GET /'), `health answer ${described}: the window keeps waiting and says so`);
  }
  fake.health = 'ready';
  await s.win.waitForURL(`${fakeOrigin}/`, { timeout: 30_000 });
  ok(/made-up Bioptime server/.test(await heading(s)), 'as soon as the health answer is plain {"ok":true} the server\'s page is loaded');
  const titles = await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()));
  ok(titles.length === 1 && titles[0] === 'Bioptime', `the window title stays "Bioptime" although that page calls itself "A made-up server" (${JSON.stringify(titles)})`);

  /* A page of that server cannot reach another server on this computer. This made-up page has no policy of its own;
     the one the app adds to every answer stops a fetch before it is sent, and an image, which that policy does not
     cover, is stopped by the app's request filter. */
  const reach = await s.win.evaluate(async (address) => { try { await fetch(address, { mode: 'no-cors' }); return 'reached'; } catch (e) { return `refused (${e.message})`; } }, `http://127.0.0.1:${PORT.canary}/secret`);
  const pictured = await s.win.evaluate((address) => new Promise((resolve) => { const image = new Image(); image.onload = () => resolve('loaded'); image.onerror = () => resolve('refused'); image.src = address; }), `http://127.0.0.1:${PORT.canary}/secret`);
  ok(reach.startsWith('refused') && pictured === 'refused' && canary.requests === 0, `a request from the server's page to another server on this computer never leaves the app (fetch: ${reach}; an image: ${pictured}; the other server saw ${canary.requests} requests)`);
  ok(/a request to http:\/\/127\.0\.0\.1:\d+\/secret was refused/.test(logOf(s.userData)), 'and the log names the refused request');

  /* The ways out that are not requests (review finding D-2): WebRTC over UDP and WebTransport reach nothing, and no
     service worker is let in (it could make up a page without the policy the app adds to every answer). WebRTC over
     TCP stays possible (docs/DESKTOP.md says so): it is not checked here. */
  const udp = dgram.createSocket('udp4');
  let udpPackets = 0;
  udp.on('message', () => { udpPackets++; });
  await new Promise((resolve, reject) => { udp.once('error', reject); udp.bind(PORT.canary, '127.0.0.1', resolve); });
  const ways = await s.win.evaluate(async (port) => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const out = {};
    try {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${port}` }] });
      pc.createDataChannel('smoke');
      const kinds = [];
      pc.onicecandidate = (event) => { if (event.candidate) kinds.push(event.candidate.protocol); };
      await pc.setLocalDescription(await pc.createOffer());
      await wait(2500);
      pc.close();
      out.candidates = kinds.join(',') || 'none';
    } catch (e) { out.candidates = `threw ${e.message}`; }
    try {
      const transport = new WebTransport(`https://127.0.0.1:${port}/`);
      transport.closed.catch(() => {});
      out.webTransport = await Promise.race([transport.ready.then(() => 'ready', (e) => `refused: ${e.message}`), wait(3000).then(() => 'no answer within 3 s')]);
    } catch (e) { out.webTransport = `threw ${e.message}`; }
    try { await navigator.serviceWorker.register('/sw.js'); out.serviceWorker = 'registered'; } catch (e) { out.serviceWorker = `refused: ${e.message}`; }
    return out;
  }, PORT.canary);
  await sleep(500);
  udp.close();
  ok(udpPackets === 0 && !/udp/i.test(ways.candidates) && /Content Security Policy/.test(ways.webTransport) && ways.serviceWorker.startsWith('refused') && !fake.seen.includes('GET /sw.js')
    && /a service worker \(http:\/\/127\.0\.0\.1:\d+\/sw\.js\) was refused/.test(logOf(s.userData)),
  `a page of that server sends nothing over UDP (WebRTC candidates: ${ways.candidates}; ${udpPackets} packets at the port it named), cannot use WebTransport ("${ways.webTransport.slice(0, 100)}") and cannot install a service worker`);

  /* A service worker that an earlier version of the app let in (the versions before this check had no refusal)
     must not outlive the next start: it could go on making up the server's pages without the app's policy. Here the
     refusal is lifted inside the running app for a moment, the page installs a worker that makes up every page, and
     the app is started again on the same folder. */
  await s.app.evaluate(({ session }) => { session.defaultSession.webRequest.onBeforeSendHeaders(null); });
  const installed = await s.win.evaluate(async () => {
    try {
      await navigator.serviceWorker.register('/sw.js');
      return await Promise.race([navigator.serviceWorker.ready.then(() => 'active'), new Promise((resolve) => setTimeout(() => resolve('not active within 10 s'), 10_000))]);
    } catch (e) { return `refused: ${e.message}`; }
  });
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.reload());
  await until('the page the service worker makes up', async () => /Made up by a service worker/.test(await heading(s)), 15_000);
  await quit(s);
  const servedBefore = fake.seen.filter((line) => line === 'GET /').length;
  s = await launch('remote först');
  await s.win.waitForURL(`${fakeOrigin}/`, { timeout: 30_000 });
  await until('a page at the server\'s address', async () => /made-up Bioptime server|Made up by a service worker/.test(await heading(s)), 15_000);
  const afterRestart = await s.win.evaluate(async (port) => {
    const out = { heading: document.querySelector('h1') ? document.querySelector('h1').textContent : '', workers: (await navigator.serviceWorker.getRegistrations()).length };
    try {
      const transport = new WebTransport(`https://127.0.0.1:${port}/`);
      transport.closed.catch(() => {});
      out.webTransport = await Promise.race([transport.ready.then(() => 'ready', (e) => `refused: ${e.message}`), new Promise((resolve) => setTimeout(() => resolve('no answer within 3 s'), 3000))]);
    } catch (e) { out.webTransport = `threw ${e.message}`; }
    return out;
  }, PORT.canary);
  ok(installed === 'active' && /made-up Bioptime server/.test(afterRestart.heading) && afterRestart.workers === 0 && fake.seen.filter((line) => line === 'GET /').length > servedBefore
    && /Content Security Policy/.test(afterRestart.webTransport) && !/old service workers could not be removed/.test(logOf(s.userData)),
  `a service worker that an earlier version let in (here one that made up every page; ${installed}) is gone at the next start: the server's own page is shown ("${afterRestart.heading}"), ${afterRestart.workers} workers are registered, and WebTransport is refused again ("${afterRestart.webTransport.slice(0, 60)}")`);
  // and it was gone before the window opened (main.js waits for that, five seconds at most): this start's own lines
  const restartLog = logOf(s.userData).split('\n');
  const restartLines = restartLog.slice(restartLog.findLastIndex((line) => /\[desktop\] Bioptime .+, Electron /.test(line)));
  const clearedAt = restartLines.findIndex((line) => /\[desktop\] old service workers cleared \(\d+ ms\)$/.test(line));
  const windowAt = restartLines.findIndex((line) => /\[desktop\] the window is open$/.test(line));
  const clearedLine = clearedAt > 0 ? `"${restartLines[clearedAt].replace(/^.*\[desktop\] /, '')}"` : '(no line that they were cleared)';
  const windowLine = windowAt > 0 ? '"the window is open"' : '(no line that the window is open)';
  const tooLate = restartLines.some((line) => /old service workers were not cleared within/.test(line));
  ok(/\[desktop\] Bioptime .+, Electron /.test(restartLines[0]) && clearedAt > 0 && windowAt > clearedAt && !tooLate,
    `and before the window opened: in this start's log ${clearedAt > 0 && windowAt > 0 ? `${clearedLine} comes ${windowAt < clearedAt ? 'AFTER' : 'before'} ${windowLine}` : `${clearedLine}, ${windowLine}`}${tooLate ? ', and it says the app stopped waiting for them' : ''}`);

  // a download from a window that was opened only for it
  const exportTo = path.join(work, 'saved export.json');
  await saveTo(s, exportTo);
  await s.win.evaluate(() => { const w = window.open('', '_blank'); w.opener = null; w.location.href = '/export.json'; });
  await until('the export to be saved', () => fs.existsSync(exportTo) && fs.readFileSync(exportTo, 'utf8') === '{"exported":true}', 20_000);
  await until('the empty window to close', async () => (await windowCount(s)) === 1, 10_000);
  const savedAs = (await recorded(s)).saves;
  ok(path.basename(savedAs[savedAs.length - 1]) === 'bioptime-export.json', `a download asks where to save (suggesting ${path.basename(savedAs[savedAs.length - 1])}), saves the file, and the empty window that started it is closed`);
  const pdfTo = path.join(work, 'saved document.pdf');
  await saveTo(s, pdfTo);
  await s.win.evaluate(() => { window.open('/document.pdf'); });
  await until('the PDF to be saved', () => fs.existsSync(pdfTo) && fs.readFileSync(pdfTo, 'utf8').startsWith('%PDF'), 20_000);
  await until('the window of the PDF to close', async () => (await windowCount(s)) === 1, 10_000);
  ok(true, 'a PDF is saved as a file too (the app has no PDF viewer), and its window is closed');

  // a redirect that leads away
  const opened = (await recorded(s)).opened.length;
  await s.win.evaluate(() => { window.location.href = '/leave'; });
  await until('the refused redirect in the log', () => /a redirect to https:\/\/example\.org\/after-a-redirect was not followed/.test(logOf(s.userData)), 10_000);
  ok(s.win.url() === `${fakeOrigin}/` && (await recorded(s)).opened.length === opened, 'a redirect from the server to a foreign address is not followed and not handed to the browser');

  // a page that asks to be kept ("leave this page?", after a click in it) cannot keep the window (review finding D-1)
  keepTheAppsAnswer(s.win);
  await s.win.evaluate(() => { window.addEventListener('beforeunload', (event) => { event.preventDefault(); event.returnValue = 'stay'; }); });
  await clickThatDoes(s.win, 'nothing');
  await clickMenu(s, 'server-local');
  await atHome(s, local, 30_000);
  ok(/a page asked to be kept \(http:\/\/127\.0\.0\.1:\d+\/\)/.test(logOf(s.userData)), 'a page of a server elsewhere that asks to be kept, after a click in it, cannot keep the window: choosing "This computer" replaces it at once');

  // the server's first page sends visitors elsewhere
  fake.root = 'redirect';
  count = (await recorded(s)).dialogs.length;
  await clickServer(s, fakeHost);
  const moved = await waitForDialog(s, count + 1, 'the first page redirects away');
  ok(/sends its visitors on to https:\/\/example\.org\/elsewhere/.test(moved.detail), `a server whose first page redirects to another address is not shown: "${moved.detail.split('\n')[0]}"`);
  opening = s.app.waitForEvent('window', { timeout: 15_000 });
  await answer(s, 2); // Connect to another server
  form = await opening;
  await form.waitForSelector('input[name="address"]', { timeout: 15_000 });
  ok((await form.inputValue('input[name="address"]')) === fakeOrigin, '"Connect to another server" opens the form with the address that failed');
  count = (await recorded(s)).dialogs.length;
  await form.click('button.secondary', { noWaitAfter: true });
  const back = await waitForDialog(s, count + 1, 'the dialog again after the form was cancelled');
  ok(back.message === moved.message, 'cancelling the form brings the dialog back: the person is never left with a dead window');

  // a certificate nobody vouches for
  const untrusted = await startUntrustedServer(PORT.tls);
  opening = s.app.waitForEvent('window', { timeout: 15_000 });
  await answer(s, 2);
  form = await opening;
  await form.waitForSelector('input[name="address"]', { timeout: 15_000 });
  await form.fill('input[name="address"]', `https://localhost:${PORT.tls}`);
  await form.click('button.primary', { noWaitAfter: true }); // the app stops that navigation: nothing to wait for
  await until('the certificate to be refused', async () => /certificate was not accepted \(ERR_CERT_[A-Z_]+\)/.test(await bodyText(s)), 30_000, 250);
  await sleep(4000); // one more round of asking
  ok(s.win.url().startsWith('data:') && untrusted.requests === 0, `an https server with a certificate nobody vouches for is never shown and never receives a request (the window says: "${/So far: ([^\n]+)/.exec(await bodyText(s))?.[1]}")`);

  // switching away ends the wait
  await clickMenu(s, 'server-local');
  await atHome(s, local);
  ok(readJson(settingsFile).mode === 'local', 'choosing "This computer" while the app waits for a server ends the wait at once');

  // closing the main window ends the app, even while a window the portal opened is still up
  await atHome(s, local);
  const opened2 = s.app.waitForEvent('window', { timeout: 15_000 });
  await s.win.evaluate(() => { const w = window.open('', '_blank'); w.opener = null; w.location.href = '/api/health'; });
  await (await opened2).waitForURL(`${local}/api/health`, { timeout: 15_000 });
  const two = await windowCount(s);
  const q = await quit(s, { how: () => s.app.evaluate(({ BrowserWindow }, home) => { const main = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === home); setImmediate(() => main.close()); }, `${local}/`) });
  ok(two === 2 && q.code === 0 && q.left.length === 0 && (await freed(PORT.app)),
    `closing the main window ends the app in ${q.took} ms although a second window of the portal was open, with nothing left running`);
  await Promise.all([fake.close(), canary.close(), untrusted.close()]);

  if (build.defaultServer) {
    const d = await launch('build default');
    await until('the first page', async () => /^Connecting to /.test(await heading(d)), 15_000);
    ok((await heading(d)) === `Connecting to ${new URL(build.defaultServer).host}` && (await serverPid(d)) === null, `this build carries a default server: a fresh start says "${await heading(d)}" and starts no local server`);
    await quit(d);
  } else {
    console.log('-- this build carries no default server address, so a fresh start opens the demo on this computer (scenario A did exactly that)');
  }
}

async function nobodyAnswers() {
  note('D (long). A server that never answers');
  const dead = `http://127.0.0.1:${PORT.nobody}`;
  const s = await launch('nobody answers', { settings: { mode: 'remote', server: dead } });
  const at = Date.now();
  const box = await until('the dialog after three minutes', async () => (await recorded(s)).dialogs[0], 200_000, 500);
  const waited = Date.now() - at;
  ok(waited > 170_000 && waited < 195_000 && /was not ready within 3 minutes/.test(box.detail) && /No answer came from the address/.test(box.detail),
    `with nothing at the address the app asks for three minutes (${Math.round(waited / 1000)} s), then: "${box.detail.split('\n')[0]}"`);
  await answer(s, 3);
  const end = await Promise.race([s.exited, sleep(10_000).then(() => null)]);
  ok(end && end.code === 0, '"Quit" in that dialog ends the app');
}

// ---------------------------------------------------------------------------------------------------------------
// E. the build as shipped

async function asShipped() {
  note('E. The build with every fuse as shipped');
  electronBuilder('dist/smoke/as-shipped', []);
  const shipped = path.join(out, 'as-shipped', 'linux-unpacked', 'bioptime-desktop');
  await checkFuses(shipped, false, 'the fuses of the build as electron-builder.yml describes it');
  const userData = path.join(work, 'as shipped');
  const env = { ...cleanEnvironment(), BIOPTIME_DESKTOP_USER_DATA: userData, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--require /nonexistent/never-loaded.js' };
  if (PORT.app !== 3817) env.BIOPTIME_DESKTOP_PORT = String(PORT.app);
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ mode: 'local' }));
  const child = spawn(shipped, ['--no-sandbox', '--inspect=0'], { env, stdio: 'ignore' });
  started.push({ what: 'the app as shipped', pid: child.pid, child });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const origin = `http://127.0.0.1:${PORT.app}`;
  await until('the app as shipped to answer', async () => (await get(`${origin}/api/health`)).status === 200, 120_000, 250);
  const home = await get(`${origin}/`);
  const door = await get(`${origin}/login/client`);
  ok(home.status === 200 && HOME_HEADING.test(home.body.toString()) && door.status === 200,
    'started with ELECTRON_RUN_AS_NODE, NODE_OPTIONS and --inspect in its way, it runs as the app all the same: /api/health, / and /login/client answer');
  const at = Date.now();
  child.kill('SIGTERM');
  const end = await Promise.race([exited, sleep(12_000).then(() => null)]);
  await until('its processes to end', () => processesMentioning(userData).length === 0, 5000).catch(() => {});
  ok(end && Date.now() - at < 8000 && processesMentioning(userData).length === 0 && (await freed(PORT.app)), `and SIGTERM ends it in ${Date.now() - at} ms with nothing left running`);
}

// ---------------------------------------------------------------------------------------------------------------

async function main() {
  const t0 = Date.now();
  const guardFlag = flags.find((f) => f.startsWith('--host-guard='));
  const guardMode = guardFlag ? guardFlag.split('=')[1] : 'require';
  if (!fs.existsSync(path.join(desktop, 'payload', 'apps', 'api', 'dist', 'server.mjs')) || !fs.existsSync(path.join(desktop, 'build-info.json'))) {
    throw new Error('the payload is not staged: run "npm run stage" in apps/desktop first');
  }
  const build = readJson(path.join(desktop, 'build-info.json'));
  for (const [name, port] of Object.entries(PORT)) if (await accepts(port)) throw new Error(`port ${port} (${name}) is in use: the test needs ${PORT.app} to ${PORT.nobody} free (BIOPTIME_SMOKE_PORT moves the range)`);

  note('0. The build');
  if (!utf8Locale) console.log('-- this shell has no UTF-8 locale: the app is started with LC_ALL=C.UTF-8 (see the note in this script)');
  if (has('--no-build') && fs.existsSync(exe)) console.log('-- using the build that is there (--no-build)');
  else { fs.rmSync(out, { recursive: true, force: true }); electronBuilder('dist/smoke', ['-c.electronFuses.enableNodeCliInspectArguments=true']); }
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  ok(fs.existsSync(exe) && fs.existsSync(path.join(payload, 'apps', 'api', 'dist', 'server.mjs')), `electron-builder made the Linux folder target (${path.relative(desktop, unpacked)}; commit ${build.commit}; default server ${build.defaultServer || 'none'})`);
  await checkFuses(exe, true, 'the fuses of the smoke build, read back from the file');
  const archived = require('@electron/asar').listPackage(path.join(unpacked, 'resources', 'app.asar')).map((f) => f.split(path.sep).join('/'));
  ok(archived.includes('/main.js') && archived.includes('/bootstrap.mjs') && archived.includes('/build-info.json') && !archived.some((f) => /node_modules|payload|\.env/.test(f)),
    `the app's archive holds the shell only (${archived.filter((f) => !f.startsWith('/lib/')).join(' ')} and lib/), no node_modules`);
  const shippedFiles = treeOf(payload);
  ok(!shippedFiles.some((f) => /(^|\/)node_modules\/|(^|\/)\.env/.test(f)), `the payload beside it holds ${shippedFiles.filter((f) => !f.endsWith('/')).length} files and no node_modules`);

  // --only=C,D runs some of the parts (while working on them); B needs A, so A runs whenever B does
  const onlyFlag = flags.find((f) => f.startsWith('--only='));
  const only = onlyFlag ? onlyFlag.slice('--only='.length).toUpperCase().split(',') : null;
  const wanted = (part) => !only || only.includes(part);
  if (wanted('A') || wanted('B')) {
    const first = await firstStart(build, guardMode);
    if (wanted('B')) await secondStart(first);
  }
  if (wanted('C')) await takenPortAndSignals();
  if (wanted('D')) await remoteMode(build);
  if (has('--long')) await nobodyAnswers();
  if (wanted('E')) await asShipped();

  console.log(`\nsmoke test passed: ${checks} checks in ${Math.round((Date.now() - t0) / 1000)} s${only ? ` (ONLY the parts ${only.join(', ')}: not the whole test)` : ''}`);
  if (build.hostGuard) console.log(`host guard ${build.hostGuard}`);
  console.log(`screenshot: ${screenshot}`);
}

let failed = false;
try {
  await main();
} catch (error) {
  failed = true;
  console.error(`\nSMOKE TEST FAILED after ${checks} checks: ${error.stack || error}`);
  // the app's own log tells the rest
  try {
    for (const folder of fs.readdirSync(work)) {
      const text = logOf(path.join(work, folder));
      if (text) console.error(`\n--- last lines of ${folder}/bioptime.log ---\n${text.split('\n').filter((line) => line.trim()).slice(-25).map((line) => line.slice(0, 300)).join('\n')}`);
    }
  } catch { /* nothing was started */ }
} finally {
  for (const { what, pid, child } of started) {
    /* Node's own record of the process, not /proc: process numbers come round again, and threads take them too. On
       a busy machine one run of this test found the number of an app that had ended long before in use again at the
       end, and signalled it; a signal to a thread's number ends that thread's whole program. child.kill() sends
       nothing once Node has seen the process end. */
    if (child.exitCode !== null || child.signalCode !== null) continue;
    console.error(`stopping ${what} (pid ${pid})`);
    try { child.kill('SIGKILL'); } catch { /* gone meanwhile */ }
  }
}
process.exit(failed ? 1 : 0);
