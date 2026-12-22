/* Bioptime for Windows and macOS: the main program of the desktop app.

   The app is one window that shows a Bioptime server. It has two modes:

     local   "This computer": the app starts the server that ships inside it (the payload folder) as a separate
             process bound to 127.0.0.1, with its demo data in the app's own folder, and shows that.
     remote  "A Bioptime server": the app shows a server at an address (the build's default, or one the person
             typed). No local server runs. The people and data are the same as in the phone app that uses it.

   What this file owns: the window, the menu, starting and stopping the server process, waiting for a server to
   answer before showing it, and the rules a page must keep. Every rule that can be written as a plain function
   lives in lib/ and is unit-tested there; this file connects those functions to Electron's events.

   The rules, in short. A page gets no Node, no preload script and no channel to this program (there are no
   ipcMain handlers at all). The window shows pages of ONE origin, the server in use; requests, navigations,
   redirects, new windows, downloads and permission requests are each checked against it. Other https links go to
   the system browser, and only when the person has just clicked or pressed a key in the page. WebRTC may not use
   UDP, every answer carries a policy that WebTransport obeys, and service workers are refused; what remains open
   is WebRTC over TCP, and the name lookups (DNS) a page asks for (lib/navigation.js, decideRequest, says what both
   mean). No page can keep the window: a "leave this page?" handler stops neither a change of page nor Quit. A
   certificate that fails is never accepted: this file has no certificate handler, so Electron's refusal stands. The
   app keeps no password and fills in none: signing in is the page's business. */
'use strict';
const { app, BrowserWindow, Menu, dialog, shell, session, net, screen, utilityProcess, webContents } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { readServerAddress, hostOf, decideMode, serverChoices } = require('./lib/address.js');
const { CappedLog } = require('./lib/cappedLog.js');
const { serverEnvironment } = require('./lib/childEnv.js');
const { resetDataFolder } = require('./lib/dataFolder.js');
const { readHealthAnswer, waitUntilReady, describeLastReading, inWords, startingLines } = require('./lib/health.js');
const { menuTemplate } = require('./lib/menu.js');
const rules = require('./lib/navigation.js');
const { messagePage, connectFormPage, readConnectSubmission } = require('./lib/pages.js');
const { PORTS_TRIED, portCandidates, choosePort, firstPortFrom, isPortFree } = require('./lib/ports.js');
const { readableLines, explainEnd } = require('./lib/serverOutput.js');
const { clearOldServiceWorkers } = require('./lib/serviceWorkers.js');
const { loadSettings, saveSettings } = require('./lib/settings.js');
const { stopChild } = require('./lib/shutdown.js');
const { initialBounds, MINIMUM_SIZE } = require('./lib/windowBounds.js');

const TITLE = 'Bioptime';
const RELEASES_PAGE = 'https://github.com/tanujbagai/bioptime-platform/releases/latest';
/* How long the app waits for the server of this computer, counted from the moment it starts that server. A first
   start prepares the demo data: a few seconds here, but the Intel version on a Mac with an Apple chip runs
   translated (on GitHub's Apple-chip runner its start took 102 to 122 seconds before the server answered, with
   the data already there), and a slow computer can be slower still. Waiting four minutes costs nothing while the
   window says how long it has been (lib/health.js, startingLines); giving up too early would stop a server that was
   nearly ready, and Try again would start the preparation anew. */
const LOCAL_WAIT = { everyMs: 250, askMs: 2000, totalMs: 240_000 };
const REMOTE_WAIT = { everyMs: 3000, askMs: 6000, totalMs: 180_000 };
const QUIT_CEILING_MS = 8000;
const MAX_CHILD_WINDOWS = 8;

/* The same for every window the app ever opens. sandbox + contextIsolation without a preload script: the page is
   an ordinary web page with nothing of Electron in it. spellcheck off: Chromium would fetch its dictionaries from
   a Google server, and the app talks to its Bioptime server only. plugins off: a PDF is saved as a file instead
   of opening in Chromium's viewer. */
const PAGE_PREFERENCES = Object.freeze({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webviewTag: false,
  spellcheck: false,
  plugins: false,
  navigateOnDragDrop: false,
});

/* Testers may give the app another folder of its own (docs/DESKTOP.md). This has to happen before the lock below
   is taken: the lock lives in that folder, so two copies with two folders may run side by side, and two copies
   with the same folder (two servers on one database) never do. */
const otherFolder = process.env.BIOPTIME_DESKTOP_USER_DATA;
if (typeof otherFolder === 'string' && path.isAbsolute(otherFolder)) app.setPath('userData', otherFolder);

const userData = app.getPath('userData');
const dataDir = path.join(userData, 'data');
const settingsFile = path.join(userData, 'settings.json');
const logFile = path.join(userData, 'bioptime.log');
const payloadRoot = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'payload');
const serverBundle = path.join(payloadRoot, 'apps', 'api', 'dist', 'server.mjs');
const bootstrap = path.join(__dirname, 'bootstrap.mjs');
const build = readBuildInfo();

let log = null;
let settings = null;
let mainWindow = null;
let connectWindow = null;
let quitting = false;
let readyToQuit = false;
let saveTimer = null;
let refusedRequests = 0;
let lastLaunch = null; // { mark, port } of the latest server start: the error dialog shows what it printed
let pageCrashes = [];
const mayHandOver = rules.externalLimiter();
const gestures = rules.gestureTracker(); // when the person last clicked or pressed a key in each page
// the Intel version on a Mac with an Apple chip: it starts slowly, and the starting page says why
const translated = process.platform === 'darwin' && app.runningUnderARM64Translation === true;

/* Where the app stands.
   allowedOrigin  the origin whose pages the windows may show; null while one of the app's own pages is up
   pendingOrigin  the server being asked whether it is ready (only the health question may go there)
   local          the running server process of this computer, or null
   failure        set while a "could not start / could not connect" dialog is up: how to show it again */
const state = { mode: 'local', server: null, allowedOrigin: null, pendingOrigin: null, connected: false, local: null, failure: null, refusedRedirect: null };

/* Everything that takes time (starting the server, waiting for an answer, a dialog waiting for a choice) belongs
   to a run. Starting a new run ends the one before: its waits stop and its dialogs close. So the newest thing the
   person asked for always wins, and nothing older can come back later and change the window. */
let run = { controller: new AbortController() };
function newRun() {
  run.controller.abort();
  run = { controller: new AbortController() };
  return run;
}
const ended = (r) => r.controller.signal.aborted || quitting;

function sleep(ms, r) {
  return new Promise((resolve) => {
    const signal = r.controller.signal;
    if (signal.aborted) { resolve(); return; }
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/** build-info.json is written by scripts/stage.mjs: the default server address of this build and the commit it
 *  was built from. A copy run straight from the source folder may not have it. */
function readBuildInfo() {
  let info = null;
  try { info = require('./build-info.json'); } catch { /* not staged: no default server */ }
  return {
    defaultServer: info && typeof info.defaultServer === 'string' ? info.defaultServer : null,
    commit: info && typeof info.commit === 'string' ? info.commit : 'unknown',
  };
}

/** An address as the log may hold it: no query and no fragment (the portal's file links carry a short-lived
 *  token there). */
function brief(address) {
  try {
    const url = new URL(String(address));
    if (url.protocol === 'data:') return 'data: (a page of the app)';
    return `${url.origin === 'null' ? url.protocol : url.origin}${url.pathname}`.slice(0, 200);
  } catch { return 'an unreadable address'; }
}

const windowAlive = (w) => Boolean(w) && !w.isDestroyed();
const mainContents = () => (windowAlive(mainWindow) ? mainWindow.webContents : null);
const isConnectForm = (contents) => windowAlive(connectWindow) && connectWindow.webContents === contents;
const isBlank = (contents) => { const at = contents.getURL(); return at === '' || at === 'about:blank'; };
const childWindows = () => BrowserWindow.getAllWindows().filter((w) => w !== mainWindow && w !== connectWindow);

// ---------------------------------------------------------------------------------------------------------------
// settings

function saveNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (!saveSettings(settingsFile, settings)) log.line('settings.json could not be saved');
}
function saveSoon() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
}

// ---------------------------------------------------------------------------------------------------------------
// dialogs and the app's own pages

/** A dialog with choices. It belongs to a run and closes by itself when that run ends; the answer is then null.
 *  It hangs on the main window when there is one (on macOS only such a dialog can be closed from here). */
async function ask(r, options) {
  if (ended(r)) return null;
  const box = { title: TITLE, noLink: true, ...options, signal: r.controller.signal };
  const result = windowAlive(mainWindow) ? await dialog.showMessageBox(mainWindow, box) : await dialog.showMessageBox(box);
  return ended(r) ? null : result.response;
}

/** Shows one of the app's own pages in the main window (lib/pages.js) and takes the server's pages away: from
 *  here until showServer() no origin is allowed, and windows opened by the old pages are closed. */
function showMessage(heading, lines) {
  state.connected = false;
  state.allowedOrigin = null;
  for (const w of childWindows()) w.destroy();
  refreshMenu();
  if (!windowAlive(mainWindow)) return Promise.resolve();
  return mainWindow.loadURL(messagePage(heading, lines)).catch(() => { /* a newer page took its place */ });
}

/** Shows the server's home page. Returns { ok: true } or { ok: false, reason }. */
async function showServer(r, origin) {
  if (ended(r) || !windowAlive(mainWindow)) return { ok: true };
  state.allowedOrigin = origin;
  state.pendingOrigin = null;
  state.refusedRedirect = null;
  let problem = null;
  try { await mainWindow.loadURL(`${origin}/`); } catch (e) { problem = e; }
  if (ended(r) || !windowAlive(mainWindow)) return { ok: true };
  // a load that was stopped half-way still counts when the window did arrive at a page of the server
  if (problem && rules.decideRedirect(mainWindow.webContents.getURL(), origin) !== 'allow') {
    if (state.refusedRedirect) return { ok: false, reason: `The server sends its visitors on to ${brief(state.refusedRedirect)}, and this window only shows the address it was given. If that is the right server, connect to that address instead.` };
    return { ok: false, reason: `The server's first page could not be loaded (${problem.code || problem.message}).` };
  }
  mainWindow.webContents.navigationHistory.clear(); // Back must never lead to an earlier server or to a start-up page
  state.connected = true;
  state.failure = null;
  refreshMenu();
  log.line(`showing ${origin}`);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------------------------
// the local server

/** One question to the local server: is it ready? Plain Node, straight to 127.0.0.1: no proxy can be in between. */
function askLocal(port) {
  return () => new Promise((resolve) => {
    let body = '';
    const request = http.get({ host: '127.0.0.1', port, path: '/api/health', agent: false, timeout: LOCAL_WAIT.askMs, headers: { accept: 'application/json' } }, (response) => {
      response.setEncoding('utf8');
      response.on('data', (piece) => { if (body.length < 65536) body += piece; else request.destroy(); });
      response.on('end', () => resolve(readHealthAnswer(response.statusCode, body)));
      response.on('error', (e) => resolve({ state: 'error', error: e.code || e.message }));
    });
    request.on('timeout', () => request.destroy(new Error('no answer within two seconds')));
    request.on('error', (e) => resolve({ state: 'error', error: e.code || e.message }));
  });
}

/** Starts the server process. Its environment comes from an allow list (lib/childEnv.js); its working folder is
 *  the app's own data folder, never the application folder; what it prints goes to the log file. */
function launchServer(port) {
  const origin = `http://127.0.0.1:${port}`;
  const env = serverEnvironment(process.env, process.platform, { port, dataDir, openWithoutSignIn: settings.openWithoutSignIn });
  lastLaunch = { mark: log.mark(), port };
  log.line(`starting the server of this computer on ${origin} (open without signing in: ${settings.openWithoutSignIn ? 'yes' : 'no'})`);
  const child = utilityProcess.fork(bootstrap, [serverBundle], { env, cwd: userData, stdio: 'pipe', serviceName: 'Bioptime server' });
  const local = { child, port, origin, exited: false, ready: false, expected: false, stopping: null };
  state.local = local;
  if (child.stdout) child.stdout.on('data', (piece) => log.write(piece));
  if (child.stderr) child.stderr.on('data', (piece) => log.write(piece));
  child.once('exit', (code) => {
    local.exited = true;
    if (state.local === local) state.local = null;
    log.line(`the server process of this computer ended (code ${code})`);
    // before it was ready, startLocal() notices by itself; after a stop the app asked for, there is nothing to say
    if (local.ready && !local.expected && !quitting) failLocal(run, 'The server on this computer stopped while the app was open.');
  });
  return local;
}

/** True when a stop gave up waiting (lib/shutdown.js, 'abandoned') and the old server process has still not
 *  reported its end. A second server must never run on the same data folder, so nothing is started or deleted
 *  until it has. */
function earlierServerAlive() {
  return Boolean(state.local && !state.local.exited && state.local.stopping);
}
const EARLIER_SERVER_ALIVE = 'The earlier server on this computer has not ended yet, and a second one must not use the same data. Try again in a moment; if this stays, quit Bioptime and start it again.';

/** Stops the local server and waits until it is gone (lib/shutdown.js: ask, then end it). Safe to call at any
 *  time and from several places at once. */
async function stopLocal() {
  const local = state.local;
  if (!local || local.exited) return;
  local.expected = true;
  if (!local.stopping) {
    local.stopping = stopChild(local.child, { log: (text) => log.line(text) })
      .then((result) => log.line(`the server of this computer was stopped (${result.how}, ${result.ms} ms)`));
  }
  await local.stopping;
}

async function startLocal() {
  const r = newRun();
  state.mode = 'local';
  state.server = null;
  state.pendingOrigin = null;
  state.failure = null;
  lastLaunch = null;
  const waiting = { translated, limitMs: LOCAL_WAIT.totalMs };
  let told = startingLines(0, waiting);
  await showMessage('Starting Bioptime', told);
  await stopLocal();
  if (ended(r)) return;
  if (earlierServerAlive()) { failLocal(r, EARLIER_SERVER_ALIVE); return; }
  if (!fs.existsSync(serverBundle)) { failLocal(r, `A part of the app is missing (${serverBundle}). Installing the app again puts it back.`); return; }
  const first = firstPortFrom(process.env.BIOPTIME_DESKTOP_PORT);
  const port = await choosePort(portCandidates(first), isPortFree);
  if (ended(r)) return;
  if (port === null) { failLocal(r, `None of the ports ${first} to ${first + PORTS_TRIED - 1} is free on this computer.`); return; }
  const local = launchServer(port);
  const launched = Date.now();
  const askOnce = askLocal(port);
  const result = await waitUntilReady({
    ask: async () => {
      const reading = await askOnce();
      // a start that takes longer than usual: the page says for how long, now and then (lib/health.js)
      const lines = startingLines(Date.now() - launched, waiting);
      if (!ended(r) && reading.state !== 'ready' && lines.join('\n') !== told.join('\n')) {
        told = lines;
        showMessage('Starting Bioptime', lines);
      }
      return reading;
    },
    everyMs: LOCAL_WAIT.everyMs,
    totalMs: LOCAL_WAIT.totalMs,
    halt: () => (ended(r) ? 'superseded' : local.exited ? 'exited' : null),
    sleep: (ms) => sleep(ms, r),
  });
  if (ended(r)) return; // whatever started the newer run stops this server itself
  if (!result.ready) {
    failLocal(r, result.halted === 'exited'
      ? 'The server on this computer ended before it was ready.'
      : `The server on this computer did not answer within ${inWords(LOCAL_WAIT.totalMs)}. ${describeLastReading(result.last)}`);
    return;
  }
  log.line(`the server of this computer answered ${inWords(Date.now() - launched)} after it was started`);
  local.ready = true;
  const shown = await showServer(r, local.origin);
  if (!shown.ok) failLocal(r, shown.reason);
}

/** The local server could not start, or it stopped: say so, with the last lines of the log, and offer
 *  Try again, Show log, Quit. */
async function failLocal(r, why) {
  if (ended(r)) return;
  const mine = newRun();
  log.line(`this computer's server is not running: ${why}`);
  state.failure = { again: () => failLocal(run, why) };
  await showMessage('Bioptime is not running', ['The demo on this computer could not be started, or it has stopped.']);
  await stopLocal();
  for (;;) {
    // what this server printed (lib/serverOutput.js leaves out the request log and stack frames)
    const printed = lastLaunch ? log.since(lastLaunch.mark) : [];
    const hint = lastLaunch ? explainEnd(printed, { port: lastLaunch.port, dataDir }) : null;
    const lastLines = readableLines(printed, 10);
    const choice = await ask(mine, {
      type: 'error',
      message: 'Bioptime could not run its demo on this computer',
      detail: `${why}${hint ? `\n\n${hint}` : ''}${lastLines.length ? `\n\nThe last lines of the log:\n${lastLines.join('\n')}` : ''}\n\nThe whole log: ${logFile}`,
      buttons: ['Try again', 'Show log', 'Quit'],
      defaultId: 0,
      cancelId: 2,
    });
    if (choice === null) return;
    if (choice === 0) { startLocal(); return; }
    if (choice === 2) { app.quit(); return; }
    const problem = await shell.openPath(logFile); // the system's own program for text files
    if (problem) shell.showItemInFolder(logFile);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// a server elsewhere

/** One question to a server elsewhere: GET <address>/api/health through Chromium's network code, so the system's
 *  proxy settings and its certificate checks apply exactly as they will for the pages. A redirect is not followed
 *  and no cookie is sent. */
function askRemote(origin, r) {
  return async () => {
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), REMOTE_WAIT.askMs);
    const superseded = () => limit.abort();
    r.controller.signal.addEventListener('abort', superseded, { once: true });
    try {
      const response = await net.fetch(`${origin}/api/health`, { redirect: 'manual', cache: 'no-store', credentials: 'omit', headers: { accept: 'application/json' }, signal: limit.signal });
      return readHealthAnswer(response.status, await firstPart(response));
    } catch (e) {
      const text = String((e && e.message) || e);
      if (/redirect/i.test(text)) return readHealthAnswer(302, '');
      return { state: 'error', error: limit.signal.aborted ? `no answer within ${REMOTE_WAIT.askMs / 1000} seconds` : text.replace(/^net::/, '') };
    } finally {
      clearTimeout(timer);
      r.controller.signal.removeEventListener('abort', superseded);
    }
  };
}

/** The first 64 KB of an answer as text: a health answer is a few dozen bytes, and nothing longer is wanted. */
async function firstPart(response) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const pieces = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 65536) { reader.cancel().catch(() => {}); break; }
    pieces.push(Buffer.from(value));
  }
  return Buffer.concat(pieces).toString('utf8');
}

async function startRemote(origin) {
  const r = newRun();
  const host = hostOf(origin);
  const patience = 'A server that has been asleep needs a minute or two to wake up. To use another address, or this computer instead, open the Server menu.';
  state.mode = 'remote';
  state.server = origin;
  state.failure = null;
  state.pendingOrigin = origin;
  await showMessage(`Connecting to ${host}`, [patience]);
  await stopLocal(); // in this mode nothing listens on this computer
  if (ended(r)) return;
  log.line(`connecting to ${origin}`);
  const askOnce = askRemote(origin, r);
  let told = '';
  const result = await waitUntilReady({
    ask: async () => {
      const reading = await askOnce();
      const text = describeLastReading(reading);
      if (!ended(r) && reading.state !== 'ready' && text !== told) {
        told = text;
        log.line(`${host}: ${text}`);
        showMessage(`Connecting to ${host}`, [patience, `So far: ${text}`]);
      }
      return reading;
    },
    everyMs: REMOTE_WAIT.everyMs,
    totalMs: REMOTE_WAIT.totalMs,
    halt: () => (ended(r) ? 'superseded' : null),
    sleep: (ms) => sleep(ms, r),
  });
  if (ended(r)) return;
  if (!result.ready) { failRemote(r, origin, `${host} was not ready within ${REMOTE_WAIT.totalMs / 60_000} minutes. ${describeLastReading(result.last)}`); return; }
  const shown = await showServer(r, origin);
  if (!shown.ok) failRemote(r, origin, shown.reason);
}

/** The server elsewhere did not become ready, or its page failed to load later: offer Try again, Use this
 *  computer, Connect to another server, Quit. */
async function failRemote(r, origin, why) {
  if (ended(r)) return;
  const mine = newRun();
  const host = hostOf(origin);
  log.line(`${origin} is not shown: ${why}`);
  state.pendingOrigin = null;
  state.failure = { again: () => failRemote(run, origin, why) };
  await showMessage(`${host} could not be reached`, [why]);
  const choice = await ask(mine, {
    type: 'warning',
    message: `Bioptime could not connect to ${host}`,
    detail: `${why}\n\nA server on a free host sleeps when nobody uses it and needs a minute or two to wake up, so trying again often helps.`,
    buttons: ['Try again', 'Use this computer', 'Connect to another server', 'Quit'],
    defaultId: 0,
    cancelId: 3,
  });
  if (choice === null) return;
  if (choice === 0) startRemote(origin);
  else if (choice === 1) chooseLocal();
  else if (choice === 2) openConnectWindow();
  else app.quit();
}

/** Whatever is shown now has failed: the dialog of the mode in use. */
function failCurrent(why) {
  if (state.mode === 'remote' && state.server) failRemote(run, state.server, why);
  else failLocal(run, why);
}

// ---------------------------------------------------------------------------------------------------------------
// what the person chooses

function chooseLocal() {
  settings.mode = 'local';
  saveNow();
  startLocal();
}

function chooseServer(origin) {
  settings.mode = 'remote';
  settings.server = origin;
  saveNow();
  startRemote(origin);
}

/** Server > Connect to a server: a small window with a plain form (lib/pages.js). The form has no script and the
 *  window no preload; pressing Connect makes the window try to go to an address that does not exist, and
 *  onNavigate() below reads what was typed from that attempt. */
function openConnectWindow() {
  if (windowAlive(connectWindow)) { connectWindow.focus(); return; }
  if (!windowAlive(mainWindow)) return;
  const back = state.failure; // a failure dialog is up: close it now, and show it again when the form is closed without a choice
  const r = back ? newRun() : run;
  const form = new BrowserWindow({
    parent: mainWindow, modal: true, show: false, width: 620, height: 470, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    title: 'Connect to a server', backgroundColor: '#000000', webPreferences: { ...PAGE_PREFERENCES },
  });
  connectWindow = form;
  form.removeMenu();
  form.chose = false;
  form.once('ready-to-show', () => form.show());
  form.on('closed', () => {
    if (connectWindow === form) connectWindow = null;
    if (back && !form.chose && r === run && !ended(r)) back.again();
  });
  form.loadURL(connectFormPage(state.server || settings.server || build.defaultServer || '')).catch(() => {});
}

function onConnectFormSent(address) {
  const form = connectWindow;
  const sent = readConnectSubmission(address);
  if (!sent || !windowAlive(form)) return; // the form's window goes nowhere else
  if (sent.cancel) { form.close(); return; }
  const read = readServerAddress(sent.address, 'typed');
  if (!read.ok) {
    dialog.showMessageBox(form, { type: 'warning', title: TITLE, noLink: true, message: 'That address cannot be used', detail: read.reason, buttons: ['OK'] });
    return;
  }
  form.chose = true;
  form.close();
  chooseServer(read.origin);
}

function toggleOpenWithoutSignIn() {
  if (state.mode !== 'local') { refreshMenu(); return; }
  settings.openWithoutSignIn = !settings.openWithoutSignIn;
  saveNow();
  startLocal();
}

async function resetDemoData() {
  if (state.mode !== 'local') return;
  const choice = await ask(run, {
    type: 'warning',
    message: 'Reset the demo data?',
    detail: `Everything this demo holds on this computer is deleted and made anew: the accounts, and every change made since the app was first started. Nothing outside the data folder is touched.\n\nData folder: ${dataDir}`,
    buttons: ['Reset demo data', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  });
  if (choice !== 0) return;
  const r = newRun();
  const origin = state.local ? state.local.origin : null;
  await showMessage('Resetting the demo data', ['The demo on this computer is being made anew.']);
  await stopLocal();
  if (ended(r)) return;
  if (earlierServerAlive()) { failLocal(r, `${EARLIER_SERVER_ALIVE} Nothing was deleted.`); return; }
  const result = resetDataFolder(dataDir);
  log.line(`demo data reset: removed ${result.removed.join(', ') || 'nothing'}${result.kept.length ? `; left alone: ${result.kept.join(', ')}` : ''}${result.error ? `; ${result.error}` : ''}`);
  // what the pages kept in this window for the old data (a sign-in, saved choices) goes with it
  if (origin) await session.defaultSession.clearStorageData({ origin }).catch(() => {});
  if (ended(r)) return;
  if (result.error) await ask(r, { type: 'error', message: 'The demo data could not be reset completely', detail: `${result.error}.\n\nThe demo starts again with what is there.`, buttons: ['OK'] });
  if (ended(r)) return;
  startLocal();
}

function showDataFolder() {
  try { fs.mkdirSync(dataDir, { recursive: true }); } catch { /* the file manager says what is wrong */ }
  shell.openPath(dataDir).then((problem) => { if (problem) log.line(`the data folder could not be shown (${problem})`); });
}

function showAbout() {
  const showing = state.mode === 'remote' ? `the server ${state.server}` : `this computer${state.local ? ` (${state.local.origin})` : ''}`;
  ask(run, {
    type: 'info',
    title: `About ${TITLE}`,
    message: `${TITLE} ${app.getVersion()}`,
    detail: [`Built from commit ${build.commit}`, `Electron ${process.versions.electron}`, '', `Showing: ${showing}`, `Data folder: ${dataDir}`, `Log file: ${logFile}`].join('\n'),
    buttons: ['OK'],
  });
}

/** Hands an address to the system browser: only after lib/navigation.js has read it (https, or plain http to the
 *  app's own server). `page` is the page that asked for it, or null for the app's own menu items. A page's link
 *  goes only as the answer to a click or a key press of the person in that page, one address for each, and only a
 *  few in any ten seconds: a page cannot send the person's browser anywhere by itself. */
function openExternally(address, page = null) {
  if (!rules.mayOpenExternally(address, state.allowedOrigin)) { log.line(`not handed to the browser: ${brief(address)}`); return; }
  if (page) {
    if (!gestures.take(page)) { log.line(`not handed to the browser, as it did not follow a click or a key press: ${brief(address)}`); return; }
    if (!mayHandOver()) { log.line(`too many links in a row, not handed to the browser: ${brief(address)}`); return; }
  }
  shell.openExternal(address).catch((e) => log.line(`the browser could not be opened (${e && e.message})`));
}

/** The page whose click a navigation answers: the frame that started it when there is one (the portal opens an
 *  empty window during a click and then points it somewhere from its own page), else the page itself. */
function pageThatStarted(contents, details) {
  const frame = details && details.initiator;
  if (frame) {
    try { const from = webContents.fromFrame(frame); if (from && !from.isDestroyed()) return from; } catch { /* gone meanwhile */ }
  }
  return contents;
}

function openInBrowser() {
  const contents = mainContents();
  if (!state.connected || !contents) return;
  let address = `${state.allowedOrigin}/`;
  try {
    const at = new URL(contents.getURL());
    if (at.origin === state.allowedOrigin) address = `${at.origin}${at.pathname}`; // without the query: it may hold a token
  } catch { /* the home page will do */ }
  openExternally(address);
}

function goHome() {
  const contents = mainContents();
  if (state.connected && contents) contents.loadURL(`${state.allowedOrigin}/`).catch(() => {});
}

const contentsOf = (window) => (window && window.webContents && !window.webContents.isDestroyed() ? window.webContents : null);

function refreshMenu() {
  const template = menuTemplate({
    platform: process.platform,
    mode: state.mode,
    server: state.server,
    servers: serverChoices(settings, build.defaultServer),
    openWithoutSignIn: settings.openWithoutSignIn,
    connected: state.connected,
    packaged: app.isPackaged,
  });
  const actions = {
    home: goHome,
    'open-in-browser': openInBrowser,
    print: (item, window) => { const c = contentsOf(window); if (c) c.print({}, (done, reason) => { if (!done && reason) log.line(`not printed: ${reason}`); }); },
    back: (item, window) => { const c = contentsOf(window); if (c && c.navigationHistory.canGoBack()) c.navigationHistory.goBack(); },
    forward: (item, window) => { const c = contentsOf(window); if (c && c.navigationHistory.canGoForward()) c.navigationHistory.goForward(); },
    'show-data-folder': showDataFolder,
    'open-without-sign-in': toggleOpenWithoutSignIn,
    'reset-demo-data': resetDemoData,
    'server-local': () => { if (state.mode === 'local' && !state.failure) refreshMenu(); else chooseLocal(); },
    'server-connect': openConnectWindow,
    'downloads-page': () => openExternally(RELEASES_PAGE),
    about: showAbout,
  };
  const attach = (items) => {
    for (const item of items) {
      if (Array.isArray(item.submenu)) attach(item.submenu);
      if (item.id && actions[item.id]) item.click = actions[item.id];
      if (item.server) {
        const origin = item.server;
        delete item.server;
        // choosing the server already in use changes nothing, but the menu must show the truth again
        item.click = () => { if (state.mode === 'remote' && state.server === origin && !state.failure) refreshMenu(); else chooseServer(origin); };
      }
    }
  };
  attach(template);
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  if (windowAlive(connectWindow)) connectWindow.removeMenu(); // on Windows and Linux a new menu lands on every window
}

// ---------------------------------------------------------------------------------------------------------------
// what a page may do (the decisions are in lib/navigation.js)

function onNavigate(contents, details) {
  if (isConnectForm(contents)) { details.preventDefault(); onConnectFormSent(details.url); return; }
  if (!details.isMainFrame) {
    if (rules.decideFrameNavigation(details.url, state.allowedOrigin) !== 'allow') details.preventDefault();
    return;
  }
  const verdict = rules.decideNavigation(details.url, state.allowedOrigin);
  if (verdict === 'allow') return;
  details.preventDefault();
  if (verdict === 'external') openExternally(details.url, pageThatStarted(contents, details));
  else log.line(`a page tried to leave for ${brief(details.url)}: refused`);
}

function onRedirect(contents, details) {
  if (rules.decideRedirect(details.url, state.allowedOrigin) === 'allow') return;
  details.preventDefault();
  log.line(`a redirect to ${brief(details.url)} was not followed`);
  if (contents === mainContents()) { if (details.isMainFrame) state.refusedRedirect = details.url; return; }
  const window = BrowserWindow.fromWebContents(contents);
  if (window && details.isMainFrame && isBlank(contents)) setImmediate(() => { if (!window.isDestroyed()) window.destroy(); });
}

/** The last check, after a window has arrived somewhere. With the checks above this never fires; if it ever does,
 *  the page is taken away. */
function onArrived(contents, address) {
  if (isConnectForm(contents) || rules.mayStay(address, state.allowedOrigin)) return;
  log.line(`a window arrived at ${brief(address)}, which it may not show`);
  if (contents === mainContents()) {
    // while one of the app's own pages is on its way in, that page replaces whatever arrived
    if (state.connected) failCurrent('A page from somewhere else tried to open in this window and was stopped.');
    return;
  }
  const window = BrowserWindow.fromWebContents(contents);
  if (window) window.destroy();
}

function onWindowOpen(contents, details) {
  if (isConnectForm(contents)) return { action: 'deny' };
  const verdict = rules.decideWindowOpen(details.url, state.allowedOrigin);
  if (verdict === 'allow' && childWindows().length < MAX_CHILD_WINDOWS) {
    return { action: 'allow', overrideBrowserWindowOptions: { width: 980, height: 760, minWidth: MINIMUM_SIZE.width, minHeight: MINIMUM_SIZE.height, title: TITLE, backgroundColor: '#FFFFFF', autoHideMenuBar: true, webPreferences: { ...PAGE_PREFERENCES } } };
  }
  if (verdict === 'external') openExternally(details.url, contents);
  else log.line(`a new window for ${brief(details.url)} was refused`);
  return { action: 'deny' };
}

function onLoadFailed(contents, code, description, address, isMainFrame) {
  if (!isMainFrame || code === -3) return; // -3: stopped on purpose (a refused redirect, a download, a newer page)
  log.line(`${brief(address)} could not be loaded: ${description} (${code})`);
  if (contents !== mainContents() || !state.connected) return; // start-up reports its own failures
  failCurrent(`The page could not be loaded (${description}).`);
}

function onPageProcessGone(contents, details) {
  if (details.reason === 'clean-exit' || quitting) return;
  log.line(`the process of a page ended (${details.reason})`);
  if (contents !== mainContents() || !state.connected) return;
  const now = Date.now();
  pageCrashes = pageCrashes.filter((earlier) => now - earlier < 60_000);
  pageCrashes.push(now);
  if (pageCrashes.length <= 2) goHome();
  else failCurrent('The page stopped working three times within a minute.');
}

function showContextMenu(contents, params) {
  const items = [];
  if (params.isEditable) items.push({ role: 'cut', enabled: params.editFlags.canCut }, { role: 'copy', enabled: params.editFlags.canCopy }, { role: 'paste', enabled: params.editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll' });
  else if (typeof params.selectionText === 'string' && params.selectionText.trim()) items.push({ role: 'copy' });
  if (!items.length) return;
  Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(contents) || undefined });
}

/** Every page of every window gets the same rules, whoever opened it. */
function guard(contents) {
  if (!app.isPackaged && contents.getType() === 'remote') return; // the developer tools, which only an unpackaged copy can open
  // No page can keep the window. A "leave this page?" handler (beforeunload) would otherwise make Electron cancel,
  // without a word, every change of page and every close: the app could neither show another page nor quit.
  contents.on('will-prevent-unload', (event) => {
    event.preventDefault();
    log.line(`a page asked to be kept (${brief(contents.getURL())}); it was left all the same`);
  });
  // WebRTC never sends UDP (its connections bypass the request rules below; lib/navigation.js, decideRequest)
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  // the clicks and key presses of the person: only they let a page hand a link to the system browser, and a click
  // counts for the page it was made in, not for the next one
  contents.on('input-event', (event, input) => gestures.saw(contents, input));
  contents.on('did-navigate', () => gestures.forget(contents));
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.on('will-frame-navigate', (details) => onNavigate(contents, details));
  contents.on('will-redirect', (details) => onRedirect(contents, details));
  contents.on('did-navigate', (event, address) => onArrived(contents, address));
  contents.on('did-fail-load', (event, code, description, address, isMainFrame) => onLoadFailed(contents, code, description, address, isMainFrame));
  contents.on('render-process-gone', (event, details) => onPageProcessGone(contents, details));
  contents.on('context-menu', (event, params) => showContextMenu(contents, params));
  contents.setWindowOpenHandler((details) => onWindowOpen(contents, details));
}

/** The rules that belong to the browser session rather than to one page. Resolves once the session holds no
 *  service worker of an earlier run, or after five seconds at most (lib/serviceWorkers.js). */
function setUpSession() {
  const ses = session.defaultSession;
  // No spelling help. On Windows and Linux Chromium fetches a dictionary from a Google server as soon as a
  // session exists, wanted or not; the app is to talk to its Bioptime server and to nothing else. So the checker
  // is off, and the place it is told to fetch dictionaries from is one Chromium refuses to connect to at all
  // (port 9 is on its list of ports never to be used). This has to be the first thing done with the session.
  ses.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/');
  ses.setSpellCheckerEnabled(false);

  // every request of every window, and the app's own health question: the server in use and nothing else
  ses.webRequest.onBeforeRequest((details, callback) => {
    const allowed = rules.decideRequest(details.url, [state.allowedOrigin, state.pendingOrigin]);
    if (!allowed && ++refusedRequests <= 20) log.line(`a request to ${brief(details.url)} was refused${refusedRequests === 20 ? ' (further ones are not listed)' : ''}`);
    callback({ cancel: !allowed });
  });

  // permissions: the portal's copy buttons, for the server in use; everything else is refused
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    const from = (details && details.requestingUrl) || (contents && !contents.isDestroyed() ? contents.getURL() : '');
    callback(rules.decidePermission(permission, from, state.allowedOrigin));
  });
  ses.setPermissionCheckHandler((contents, permission, requestingOrigin) => rules.decidePermission(permission, requestingOrigin, state.allowedOrigin));
  ses.setDevicePermissionHandler(() => false);

  // every answer carries the policy "connect to your own origin only", which WebTransport obeys; and a PDF is saved
  // rather than shown (lib/navigation.js, PAGE_POLICY and pdfAsDownload, say why)
  ses.webRequest.onHeadersReceived((details, callback) => {
    const asDownload = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame' ? rules.pdfAsDownload(details.responseHeaders) : null;
    callback({ responseHeaders: rules.withPagePolicy(asDownload || details.responseHeaders) });
  });

  // no service workers: one could make up a page without any answer, so without that policy (lib/navigation.js)
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    if (!rules.isServiceWorkerScript(details.requestHeaders)) { callback({}); return; }
    log.line(`a service worker (${brief(details.url)}) was refused`);
    callback({ cancel: true });
  });

  // downloads: only files of the server in use, saved where the person says
  ses.on('will-download', (event, item, contents) => {
    const address = item.getURL();
    const opener = contents && !contents.isDestroyed() ? BrowserWindow.fromWebContents(contents) : null;
    // a window that was opened only to start this download has nothing to show
    if (opener && opener !== mainWindow && opener !== connectWindow && isBlank(contents)) setImmediate(() => { if (!opener.isDestroyed()) opener.destroy(); });
    if (!rules.decideDownload(address, state.allowedOrigin)) {
      log.line(`a download from ${brief(address)} was refused`);
      event.preventDefault();
      return;
    }
    let folder;
    try { folder = app.getPath('downloads'); } catch { folder = app.getPath('home'); }
    const options = { title: 'Save file', defaultPath: path.join(folder, item.getFilename()) };
    const target = windowAlive(mainWindow) ? dialog.showSaveDialogSync(mainWindow, options) : dialog.showSaveDialogSync(options);
    if (!target) { event.preventDefault(); return; }
    item.setSavePath(target);
    item.once('done', (done, how) => log.line(`download ${how}: ${path.basename(target)}`));
  });

  // a service worker that an earlier version of the app let in would still be there: it goes before any page loads,
  // and the window waits for that five seconds at most (lib/serviceWorkers.js says why)
  return clearOldServiceWorkers(ses, { log: (text) => log.line(text) });
}

// ---------------------------------------------------------------------------------------------------------------
// the window

function createMainWindow() {
  const primary = screen.getPrimaryDisplay();
  const areas = [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)].map((d) => d.workArea);
  const { maximised, ...place } = initialBounds(settings.window, areas);
  mainWindow = new BrowserWindow({
    ...place, minWidth: MINIMUM_SIZE.width, minHeight: MINIMUM_SIZE.height, title: TITLE, backgroundColor: '#000000', show: true,
    webPreferences: { ...PAGE_PREFERENCES },
  });
  if (maximised) mainWindow.maximize();
  // the log tells a start that never got this far (nothing on the screen) from one that did
  log.line('the window is open');
  const window = mainWindow;
  const remember = () => {
    if (window.isDestroyed() || window.isMinimized() || window.isFullScreen()) return;
    const b = window.getNormalBounds();
    settings.window = { x: b.x, y: b.y, width: b.width, height: b.height, maximised: window.isMaximized() };
    saveSoon();
  };
  for (const change of ['resize', 'move', 'maximize', 'unmaximize']) window.on(change, remember);
  window.on('close', () => { remember(); saveNow(); });
  // the main window is the app: closing it ends the app, even while a window the portal opened is still up
  window.on('closed', () => { if (mainWindow === window) mainWindow = null; app.quit(); });
}

// ---------------------------------------------------------------------------------------------------------------
// start and quit

function start() {
  log = new CappedLog(logFile, { tailLines: 300 });
  log.line(`Bioptime ${app.getVersion()} (commit ${build.commit}) on ${process.platform} ${process.arch}${translated ? ' (translated: the Intel version on an Apple chip)' : ''}, Electron ${process.versions.electron}`);
  settings = loadSettings(settingsFile);

  process.on('uncaughtException', (error) => {
    log.line(`an error nobody expected: ${(error && error.stack) || error}`);
    if (quitting) return;
    dialog.showErrorBox(TITLE, `Bioptime met a problem it did not expect and has to close.\n\n${(error && error.message) || error}\n\nThe log file: ${logFile}`);
    app.quit();
  });
  process.on('unhandledRejection', (reason) => log.line(`a failure nobody handled: ${(reason && reason.stack) || reason}`));

  if (process.platform === 'win32') app.setAppUserModelId('com.bioptime.desktop');
  app.on('second-instance', () => {
    if (!windowAlive(mainWindow)) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  app.on('web-contents-created', (event, contents) => guard(contents));
  // every window keeps the title it was made with ("Bioptime", or "Connect to a server"), whatever a page calls itself
  app.on('browser-window-created', (event, window) => window.on('page-title-updated', (e) => e.preventDefault()));
  // a server that asks for a certificate of the person gets none (Electron would otherwise send the first it finds)
  app.on('select-client-certificate', (event, contents, address, list, callback) => { event.preventDefault(); callback(); });
  // one window, one purpose: when it is closed the app ends, on every system, and takes its server with it
  app.on('window-all-closed', () => app.quit());

  /* Quitting: hide the windows, ask the local server to stop and wait for it (lib/shutdown.js needs at most 7.5
     seconds), then go. Whatever happens, the app is gone after eight seconds, and a utility process does not
     outlive it. A page cannot stop it (see guard(): 'will-prevent-unload'). */
  app.on('before-quit', (event) => {
    if (readyToQuit) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    run.controller.abort();
    for (const w of BrowserWindow.getAllWindows()) w.hide();
    // The ceiling stays set until the app is really on its way out ('will-quit'), not only until the server has
    // stopped: if anything still kept a window from closing at the last step, the app would otherwise go on running
    // with no window, and every later start would only bring that hidden window back.
    const ceiling = setTimeout(() => { log.line('quitting took too long: leaving now'); log.close(); app.exit(0); }, QUIT_CEILING_MS);
    app.once('will-quit', () => { clearTimeout(ceiling); log.close(); });
    // Chromium writes what pages stored (a sign-in cookie, their saved choices) to disk some seconds late:
    // have it written now, so that quitting right after signing in does not lose the sign-in
    let written = Promise.resolve();
    if (app.isReady()) {
      session.defaultSession.flushStorageData();
      written = session.defaultSession.cookies.flushStore().catch(() => {});
    }
    Promise.all([stopLocal().catch(() => {}), written]).then(() => {
      saveNow();
      log.line('quit');
      readyToQuit = true;
      app.quit();
    });
  });

  app.whenReady().then(async () => {
    await setUpSession();
    refreshMenu();
    createMainWindow();
    const first = decideMode(settings, build.defaultServer);
    if (first.mode === 'remote') startRemote(first.server);
    else startLocal();
  });
}

// One copy at a time: a second one hands over to the first and ends.
if (app.requestSingleInstanceLock()) start();
else app.quit();
