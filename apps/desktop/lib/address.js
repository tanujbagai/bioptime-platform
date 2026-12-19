/* The address of a Bioptime server, and which of the app's two modes a start uses.

   One rule, used in three places: the build's default address (scripts/stage.mjs), the address a person types under
   Server > Connect to a server, and the one remembered in settings.json. An address is https:// plus a host name and
   an optional port: no path, no query, no fragment, no user name. Plain http:// is accepted only for localhost and
   127.0.0.1, and never as a build's default: it exists for testing against a server on the same computer.

   What the rule returns is an origin ("https://demo.example"). The window may only ever show pages of that origin
   (lib/navigation.js), so nothing looser than an origin is ever kept. No Electron here: plain functions, unit-tested. */
'use strict';

const HOST_NAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const THIS_COMPUTER = ['localhost', '127.0.0.1'];
const EXAMPLE = 'https://demo.example.com';

const refused = (reason) => ({ ok: false, reason });

/** Reads an address. Returns { ok: true, origin } or { ok: false, reason } with a sentence a person can act on.
 *  kind 'build': exactly as written, https only (the stage script fails the build on anything else).
 *  kind 'typed': what a person typed or what settings.json holds. Spaces around it, a missing "https://" and one
 *  closing slash are forgiven; http:// passes for this computer only (and is what "localhost:3900" is read as). */
function readServerAddress(text, kind = 'typed') {
  if (typeof text !== 'string') return refused('No address was given.');
  let s = text.trim();
  if (!s) return refused('No address was given.');
  if (s.length > 300) return refused('The address is too long.');
  // the URL reader drops tabs and line breaks silently and reads a backslash as a slash: refuse them before it sees them
  if (/[\s\\\x00-\x1f\x7f]/.test(s)) return refused('The address must not contain spaces, line breaks or backslashes.');
  if (kind === 'typed') {
    // no "https://" in front ("demo.example.com", "demo.example.com:8443"): it is put there; for this computer
    // itself ("localhost:3900") it is "http://", which is what a server on the same computer speaks
    const bare = !/^[a-z][a-z0-9+.-]*:/i.test(s) || (/^[^/]*:\d*\/?$/.test(s) && !/^https?:/i.test(s));
    if (bare) s = `${/^(localhost|127\.0\.0\.1)(:\d*)?\/?$/i.test(s) ? 'http' : 'https'}://${s}`;
    if (s.endsWith('/') && !s.endsWith('//')) s = s.slice(0, -1);
  }
  const shape = /^(https?):\/\/([^/?#@]+)$/i.exec(s);
  if (!shape) {
    if (!/^https?:\/\//i.test(s)) return refused(`The address must start with https:// (for example ${EXAMPLE}).`);
    if (s.includes('@')) return refused('The address must not contain a user name or password.');
    return refused(`Only the server's own address is needed, without anything after the host name (for example ${EXAMPLE}).`);
  }
  let url;
  try { url = new URL(s); } catch { return refused(`That is not an address this app can read (an example is ${EXAMPLE}).`); }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return refused(`Only the server's own address is needed, without anything after the host name (for example ${EXAMPLE}).`);
  if (!HOST_NAME.test(url.hostname)) return refused(`"${shape[2]}" is not a host name this app accepts (an example is ${EXAMPLE}).`);
  if (url.port === '0') return refused('Port 0 is not a port a server can use.');
  if (url.protocol === 'http:') {
    if (kind === 'build') return refused('The default server address of a build must start with https://.');
    if (!THIS_COMPUTER.includes(url.hostname)) return refused('The address must start with https://. Plain http:// is accepted only for a server on this computer (localhost or 127.0.0.1).');
  }
  return { ok: true, origin: url.origin };
}

/** The host a person recognises an address by ("demo.example.com", with the port when it has one). */
function hostOf(origin) {
  try { return new URL(origin).host; } catch { return String(origin); }
}

/** The build's default address: BIOPTIME_API_BASE when it is not empty, else the single line of release-server.txt
 *  (its text, or null when the file is absent) when that is not empty, else none. Returns { origin, source } with
 *  origin null when there is none; throws with one clear line when a value is there and breaks the rule, so a build
 *  never ships an address it would refuse. The Android workflow reads the same two places. */
function buildDefaultServer(variable, fileText) {
  const fromVariable = typeof variable === 'string' ? variable.trim() : '';
  const lines = typeof fileText === 'string' ? fileText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  const source = fromVariable ? 'the variable BIOPTIME_API_BASE' : lines.length ? 'release-server.txt' : null;
  if (!source) return { origin: null, source: null };
  if (!fromVariable && lines.length > 1) throw new Error(`release-server.txt must hold one line, the server's address, and it holds ${lines.length}`);
  const value = fromVariable || lines[0];
  const read = readServerAddress(value, 'build');
  if (!read.ok) throw new Error(`the default server address in ${source} ("${value}") was refused: ${read.reason} Write it as https:// plus the host name, nothing after it.`);
  return { origin: read.origin, source };
}

/** Which mode a start uses: the person's saved choice; else the build's default server when the build carries one;
 *  else this computer. A saved "remote" without a usable address counts as no choice. */
function decideMode(settings, buildDefault) {
  const saved = settings && typeof settings.server === 'string' ? readServerAddress(settings.server) : { ok: false };
  if (settings && settings.mode === 'local') return { mode: 'local', server: null };
  if (settings && settings.mode === 'remote' && saved.ok) return { mode: 'remote', server: saved.origin };
  const built = typeof buildDefault === 'string' ? readServerAddress(buildDefault, 'build') : { ok: false };
  if (built.ok) return { mode: 'remote', server: built.origin };
  return { mode: 'local', server: null };
}

/** The servers the Server menu offers: the build's default and the one last connected to, each once. */
function serverChoices(settings, buildDefault) {
  const out = [];
  for (const [value, kind] of [[buildDefault, 'build'], [settings && settings.server, 'typed']]) {
    const read = typeof value === 'string' ? readServerAddress(value, kind) : { ok: false };
    if (read.ok && !out.includes(read.origin)) out.push(read.origin);
  }
  return out;
}

module.exports = { readServerAddress, hostOf, buildDefaultServer, decideMode, serverChoices };
