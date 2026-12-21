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
 *  origin load everything from that origin (the server's content policy says so), so any other host is refused:
 *  fetch, forms, images, frames, WebSocket, EventSource and the requests of workers. `origins` holds the allowed
 *  origin and, while the app is still connecting, the one it is asking.
 *  Requests are not the only way out of a page, and the others never come here. WebTransport obeys the policy
 *  every answer gets (PAGE_POLICY below); WebRTC is kept off UDP altogether (main.js). Two things stay open, and
 *  no rule here can close them. WebRTC over TCP: a page can still make the app open a TCP connection to a relay
 *  (TURN) server, or to an address it names as the other end of a call, on any host and port, on the home network
 *  and on this computer too. Such a connection speaks WebRTC's own protocols, not requests, but through a relay a
 *  page can still exchange data with another machine. And name lookups (DNS): a page can make the computer look up
 *  host names of its choosing, through a dns-prefetch hint, the name of a relay server, or a link the pointer
 *  passes over (the Bioptime server's own answers say "X-DNS-Prefetch-Control: off", which stops that last one;
 *  another server's need not). Whoever runs the name server for those names sees the lookups, and the names can
 *  carry a little data; a lookup alone opens no connection. Both were measured with Electron 45.8.2 on Linux
 *  (docs/DESKTOP.md, "How it is kept safe"). */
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

/** The content policy the app adds to every answer a window gets: a page may connect to its own origin only.
 *  WebTransport opens connections of its own that never pass decideRequest, but it obeys this policy. The server's
 *  pages already carry the same rule; the app adds it to every answer of every server, because a server elsewhere
 *  may not. Several policies all apply, so whatever policy the server sent stays in force beside this one. */
const PAGE_POLICY = "connect-src 'self'";

/** The response headers with PAGE_POLICY added (headers as Electron gives them: any letter case, each value a
 *  list). An existing Content-Security-Policy header keeps its values and gets this one as one more. */
function withPagePolicy(headers) {
  const changed = { ...(headers && typeof headers === 'object' ? headers : {}) };
  const key = Object.keys(changed).find((name) => name.toLowerCase() === 'content-security-policy');
  if (key === undefined) changed['Content-Security-Policy'] = [PAGE_POLICY];
  else changed[key] = [...[].concat(changed[key]), PAGE_POLICY];
  return changed;
}

/** Is this the request for a service worker's script? Chromium marks it "Service-Worker: script". The app refuses
 *  those: a service worker can make up a whole page without any answer of the server, and such a page would not
 *  carry PAGE_POLICY. Neither the portal nor the built-in site has one. */
function isServiceWorkerScript(requestHeaders) {
  if (!requestHeaders || typeof requestHeaders !== 'object') return false;
  return Object.entries(requestHeaders).some(([name, value]) => name.toLowerCase() === 'service-worker' && /\bscript\b/i.test([].concat(value).join(',')));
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

/** The input events that count as the person doing something in a page, as a browser counts them before it lets a
 *  page open a window: a mouse button or a key going down (not Escape), a tap, a finger or pen lifted. Moving the
 *  pointer, scrolling and letting go of a key do not count. `input` is an input event as Electron reports it. */
const GESTURE_EVENTS = new Set(['mouseDown', 'rawKeyDown', 'keyDown', 'gestureTap', 'touchEnd', 'pointerUp']);
function countsAsGesture(input) {
  if (!input || !GESTURE_EVENTS.has(input.type)) return false;
  return input.keyCode !== 'Escape' && input.key !== 'Escape';
}

/** Remembers, page by page, when the person last did something in it (countsAsGesture), so that a page hands an
 *  address to the system browser only as the answer to a click or a key press, never by itself. One click or key
 *  press lets one address go, within `withinMs` of it (a browser allows a page five seconds after a click to open
 *  a window), and a click is forgotten when the window moves on to another page (forget), as a browser forgets it
 *  too. A page is any object (main.js uses its webContents); nothing is kept once a page is gone. */
function gestureTracker(withinMs = 5000, now = Date.now) {
  const last = new WeakMap();
  const isPage = (page) => Boolean(page) && typeof page === 'object';
  return {
    saw(page, input) { if (isPage(page) && countsAsGesture(input)) last.set(page, now()); },
    take(page) {
      if (!isPage(page) || !last.has(page)) return false;
      const at = last.get(page);
      last.delete(page);
      return now() - at <= withinMs;
    },
    forget(page) { if (isPage(page)) last.delete(page); },
  };
}

module.exports = { originOf, mayOpenExternally, decideNavigation, decideFrameNavigation, mayStay, decideRedirect, decideWindowOpen, decidePermission, decideRequest, decideDownload, pdfAsDownload, PAGE_POLICY, withPagePolicy, isServiceWorkerScript, externalLimiter, countsAsGesture, gestureTracker };
