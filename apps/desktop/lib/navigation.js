/* What a page shown by the app may do: where it may go, which windows it may open, what it may ask for.

   The app shows pages of ONE origin at a time: its own local server (http://127.0.0.1:<port>) or the Bioptime
   server the person connected to. Every decision here takes that origin and answers for one request. main.js asks
   these functions from Electron's events and acts on the answer; nothing here touches Electron, so each rule is
   unit-tested. An origin of null (a start-up page is showing) allows nothing. */
'use strict';

/** The origin of an http(s) address, or null for anything else (about:, data:, file:, javascript:, a broken address). */
function originOf(address) {
  try {
    const url = new URL(String(address));
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch { return null; }
}

const within = (address, allowedOrigin) => typeof allowedOrigin === 'string' && allowedOrigin !== '' && originOf(address) === allowedOrigin;

/** May this address be handed to the system browser? Only a well-formed https address, or a plain http address of
 *  the app's own origin (Open in browser, for the local server). Never another scheme: Electron warns that handing
 *  arbitrary addresses to the operating system can run programs. */
function mayOpenExternally(address, appOrigin) {
  if (typeof address !== 'string' || address.length > 2000) return false;
  let url;
  try { url = new URL(address); } catch { return false; }
  if (url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && typeof appOrigin === 'string' && url.origin === appOrigin;
}

/** A page wants to leave for another address in its own window. 'allow' inside the allowed origin; 'external' for an
 *  https link somewhere else (the main program opens it in the system browser and the window stays where it is);
 *  'deny' for everything else. */
function decideNavigation(address, allowedOrigin) {
  if (typeof allowedOrigin !== 'string' || allowedOrigin === '') return 'deny'; // one of the app's own pages is showing: it leads nowhere
  if (within(address, allowedOrigin)) return 'allow';
  return mayOpenExternally(address, null) ? 'external' : 'deny';
}

/** A frame inside a page wants to go somewhere: an empty frame or an address of the allowed origin, nothing else,
 *  and never the system browser. */
function decideFrameNavigation(address, allowedOrigin) {
  if (address === 'about:blank' || address === 'about:srcdoc') return 'allow';
  return within(address, allowedOrigin) ? 'allow' : 'deny';
}

/** The last check, made after a window has arrived somewhere: may it show this? An empty window, one of the app's
 *  own pages (the data: addresses of lib/pages.js; a page cannot send its own window to a data: address, Chromium
 *  refuses that, so only the main program gets there) and pages of the allowed origin. */
function mayStay(address, allowedOrigin) {
  if (address === '' || address === 'about:blank') return true;
  if (typeof address === 'string' && address.startsWith('data:text/html;charset=utf-8;base64,')) return true;
  return within(address, allowedOrigin);
}

/** The server answered with a redirect. Followed only inside the allowed origin; never handed to the browser,
 *  because nobody clicked on it. */
function decideRedirect(address, allowedOrigin) {
  return within(address, allowedOrigin) ? 'allow' : 'deny';
}

/** A page wants a new window. The portal's file viewer opens an empty window during the click and only then points
 *  it at an address of the same origin, so exactly about:blank is allowed, and so are addresses of the allowed
 *  origin; an https link elsewhere goes to the system browser; everything else is refused. */
function decideWindowOpen(address, allowedOrigin) {
  if (typeof allowedOrigin !== 'string' || allowedOrigin === '') return 'deny';
  if (address === 'about:blank' || address === '') return 'allow';
  if (within(address, allowedOrigin)) return 'allow';
  return mayOpenExternally(address, null) ? 'external' : 'deny';
}

/** A page asks for a permission, or Chromium checks one. Only writing text to the clipboard (the portal's copy
 *  buttons), and only for the allowed origin. Camera, microphone, location, notifications and all the rest: no. */
function decidePermission(permission, requestingAddress, allowedOrigin) {
  return permission === 'clipboard-sanitized-write' && within(requestingAddress, allowedOrigin);
}

/** A network request from one of the app's windows (or from the app's own health check). Pages of the allowed
 *  origin load everything from that origin (the server's content policy says so), so any other host is refused: a
 *  page that was tampered with cannot talk to another server, to a device on the home network or to this computer.
 *  `origins` holds the allowed origin and, while the app is still connecting, the one it is asking. */
function decideRequest(address, origins) {
  let url;
  try { url = new URL(String(address)); } catch { return false; }
  const scheme = url.protocol;
  if (scheme === 'data:' || scheme === 'blob:' || scheme === 'about:' || scheme === 'devtools:') return true; // no network involved
  if (scheme !== 'http:' && scheme !== 'https:' && scheme !== 'ws:' && scheme !== 'wss:') return false; // file:, ftp: and the rest
  const origin = `${scheme === 'ws:' ? 'http:' : scheme === 'wss:' ? 'https:' : scheme}//${url.host}`;
  return (origins || []).some((allowed) => typeof allowed === 'string' && allowed !== '' && allowed === origin);
}

/** A download. Only files of the allowed origin are saved (a blob: address carries the origin of the page that made
 *  it). */
function decideDownload(address, allowedOrigin) {
  if (typeof allowedOrigin !== 'string' || allowedOrigin === '') return false;
  try {
    const url = new URL(String(address));
    if (url.protocol === 'blob:') return new URL(url.pathname).origin === allowedOrigin;
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === allowedOrigin;
  } catch { return false; }
}

/** The response headers that make Chromium save a PDF instead of showing it, or null when the answer is not a PDF.
 *  Chromium shows a PDF with a viewer of its own, an extension page that is not the server's: the app does not let
 *  that page load, so a PDF the portal opens (a message attachment) is offered for saving instead, with its name.
 *  headers: as Electron gives them (any letter case, each value a list). */
function pdfAsDownload(headers) {
  if (!headers || typeof headers !== 'object') return null;
  const keyOf = (name) => Object.keys(headers).find((key) => key.toLowerCase() === name);
  const valueOf = (key) => (key === undefined ? '' : [].concat(headers[key]).join(', '));
  if (!/^\s*application\/(x-)?pdf\s*(;|$)/i.test(valueOf(keyOf('content-type')))) return null;
  const dispositionKey = keyOf('content-disposition');
  const parameters = valueOf(dispositionKey).replace(/^\s*(inline|attachment)\s*(;|$)\s*/i, '').trim();
  const changed = { ...headers };
  if (dispositionKey !== undefined) delete changed[dispositionKey];
  changed['Content-Disposition'] = [parameters ? `attachment; ${parameters}` : 'attachment'];
  return changed;
}

/** At most `limit` hand-overs to the system browser in any `windowMs`: a page that keeps trying to leave must not
 *  fill the person's browser with tabs. Returns a function that says whether one more may go now. */
function externalLimiter(limit = 3, windowMs = 10_000, now = Date.now) {
  let times = [];
  return () => {
    const t = now();
    times = times.filter((earlier) => t - earlier < windowMs);
    if (times.length >= limit) return false;
    times.push(t);
    return true;
  };
}

module.exports = { originOf, mayOpenExternally, decideNavigation, decideFrameNavigation, mayStay, decideRedirect, decideWindowOpen, decidePermission, decideRequest, decideDownload, pdfAsDownload, externalLimiter };
