/* settings.json in the app's own folder (userData): what the person chose, and where the window was.

     mode               "local" (this computer) or "remote" (a Bioptime server); absent until the person chooses
     server             the address last connected to (an origin, checked by lib/address.js)
     openWithoutSignIn  false after "Open without signing in" was switched off; true otherwise
     window             the window's last size and position

   The file is read leniently: a missing file, broken JSON or a field of the wrong kind gives the default for that
   field, never an error, because a person may have edited or damaged it and the app must still start. It holds no
   password, no cookie and no name: sign-in belongs to the pages, not to the app. No Electron here. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { readServerAddress } = require('./address.js');

const DEFAULTS = Object.freeze({ mode: null, server: null, openWithoutSignIn: true, window: null });

const wholeNumber = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

function readWindow(value) {
  if (value === null || typeof value !== 'object') return null;
  const { x, y, width, height } = value;
  if (!wholeNumber(width, 200, 20000) || !wholeNumber(height, 200, 20000)) return null;
  const placed = wholeNumber(x, -100000, 100000) && wholeNumber(y, -100000, 100000);
  return { ...(placed ? { x, y } : {}), width, height, maximised: value.maximised === true };
}

/** The settings a text holds; every field that is missing or wrong gets its default. A byte-order mark at the
 *  start (some Windows editors write one) is not part of the JSON. */
function parseSettings(text) {
  let raw;
  try { raw = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch { raw = null; }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULTS };
  const server = typeof raw.server === 'string' ? readServerAddress(raw.server) : { ok: false };
  return {
    mode: raw.mode === 'local' || raw.mode === 'remote' ? raw.mode : null,
    server: server.ok ? server.origin : null,
    openWithoutSignIn: raw.openWithoutSignIn !== false,
    window: readWindow(raw.window),
  };
}

function loadSettings(file) {
  try { return parseSettings(fs.readFileSync(file, 'utf8')); } catch { return { ...DEFAULTS }; }
}

/** Writes the whole file or nothing (a new file moved over the old one). Returns false when it could not be saved;
 *  the app then simply forgets the choice at the next start. */
function saveSettings(file, settings) {
  const clean = parseSettings(JSON.stringify(settings));
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(clean, null, 1) + '\n');
    fs.renameSync(tmp, file);
    return true;
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing was written */ }
    return false;
  }
}

module.exports = { DEFAULTS, parseSettings, loadSettings, saveSettings };
