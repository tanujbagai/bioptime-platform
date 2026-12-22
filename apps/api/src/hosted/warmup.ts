/* The port of a hosted start (api/hosted.ts), before the server itself is there. A first start on a free host spends
   most of a minute preparing the demo data (about 40 seconds at a tenth of a processor, measured with the image), and
   the host restarts an instance whose health check gets no answer for a minute, which wipes the data and starts the
   preparation again. So a hosted demo opens its port at once with
   this small listener, while the preparation runs on another thread:

   - GET or HEAD of exactly /api/health: 200 {"ok":true,"starting":true}. Whoever waits for the real server reads
     "starting" (the desktop app's remote mode does);
   - anything else under /api/: 503 in the API's error shape, with Retry-After: 5. The phone app reads a 503 as
     "Service not reached" and looks again by itself;
   - any other address: a small page saying that the server is starting. Its one script (allowed by the page's own
     content policy, by its hash) asks this server's /api/health every two seconds and loads the page again only once
     the server itself answers; without scripts the page goes to its own address again every five seconds (without
     a #part, see againAt below). Nothing else is fetched, and nothing is cached.

   It serves nothing else and reads no request body: every answer is final and ends its connection. When the data is
   ready, the listener keeps answering while the server is set up on this thread: between the steps that hold the
   thread, it answers everything that waited meanwhile (drain below). Once the server is set up, the listener hands
   its socket to the server (handOver below): the port is never closed in between, so no visitor and no health check
   is refused or cut off while one gives way to the other. A start that fails closes the listener instead.

   The same module checks that the port can be had at all, so that a port another program holds is reported in one
   line before anything is prepared. */
import { createHash } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { Refusal } from './environment.js';

/** Where the server will listen, read as api/config.ts reads HOST and PORT; null when PORT is not a port (the
 *  configuration then says what is wrong with it). */
export type Address = { host: string; port: number } | null;

export function addressOf(env: Readonly<Record<string, string | undefined>>): Address {
  const port = Number(env.PORT ?? 3000); // config.ts: z.coerce.number().int().min(1).max(65535).default(3000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host: env.HOST ?? '127.0.0.1', port };
}

/** One line for a port that cannot be had. */
function portRefusal(where: { host: string; port: number }, e: unknown): Refusal {
  const code = (e as NodeJS.ErrnoException).code;
  if (code === 'EADDRINUSE') return new Refusal(`port ${where.port} on ${where.host} is already in use by another program: stop that program, or choose another PORT`);
  if (code === 'EACCES') return new Refusal(`port ${where.port} on ${where.host} may not be opened by this user (ports below 1024 need special rights): choose another PORT`);
  if (code === 'EADDRNOTAVAIL' || code === 'ENOTFOUND') return new Refusal(`HOST=${where.host} is not an address of this computer: set HOST to one of its addresses, or to 0.0.0.0 for all of them`);
  return new Refusal(`port ${where.port} on ${where.host} cannot be opened (${code ?? 'error'}: ${(e as Error).message})`);
}

/** Opens the port for this server, or (`on` given) makes it listen on the socket another server holds open. */
function listen(server: net.Server, where: { host: string; port: number }, on?: net.Server): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    const listening = () => { server.off('error', reject); resolve(); };
    if (on) server.listen(on, listening);
    else server.listen({ host: where.host, port: where.port }, listening);
  }).catch((e: unknown) => { throw portRefusal(where, e); });
}

/** Refuses the start, in one line, when the port cannot be opened right now. */
export async function checkPort(where: Address): Promise<void> {
  if (!where) return;
  const probe = net.createServer();
  await listen(probe, where);
  await new Promise<void>((resolve) => probe.close(() => resolve()));
}

const HEALTH = JSON.stringify({ ok: true, starting: true });
const BUSY = JSON.stringify({ error: { code: 'STARTING', message: 'The server is starting. Try again in a few seconds.' } });
/* The page's one script: every two seconds it asks this server's health check, and only once the server itself
   answers (an answer without "starting") does it load the page again. A page loaded again earlier could meet a
   gateway's error page, which never loads itself again. A page that answered a form is loaded again with GET, so the
   browser never offers to send the form a second time; a page with a #part is loaded again as it is. */
export const PAGE_SCRIPT = `(function () {
  function later() { setTimeout(ask, 2000); }
  function ask() {
    var r = new XMLHttpRequest();
    r.open('GET', '/api/health');
    r.timeout = 10000;
    r.onload = function () {
      var health = null;
      try { health = JSON.parse(r.responseText); } catch (e) { health = null; }
      if (r.status === 200 && health && health.ok === true && health.starting !== true) {
        if (location.hash) location.reload(); else location.replace(location.href);
      } else later();
    };
    r.onerror = later;
    r.ontimeout = later;
    r.send();
  }
  later();
})();`;
/** Where the page goes again in a browser that runs no scripts: the address it was asked for, without a #part. (A
 *  browser never sends that part, but it keeps it for a refresh to the page's own address, and going to the same
 *  address with a #part only scrolls, so the page would never load again.) Every character that could end the
 *  attribute or change the address is percent-encoded. Only an address on this server: anything else, such as
 *  //other.example (another host, to a browser) or the whole address of another host, goes to the start page. */
export function againAt(url: string | undefined): string {
  const target = (url ?? '').split('#')[0]!;
  if (!/^\/(?![/\\])/.test(target)) return '/';
  const encode = (c: string) => {
    const code = c.codePointAt(0)!;
    if (code < 0x80) return `%${code.toString(16).toUpperCase().padStart(2, '0')}`;
    try { return encodeURIComponent(c); } catch { return ''; }
  };
  return target.replace(/[^A-Za-z0-9\-._~!$&()*+,;=:@/?%]/gu, encode).replace(/&/g, '&amp;');
}

// the built-in site's colours (black, white, white at 64 % for the second line) and the system's own sans-serif: the
// page fetches nothing but the health check, not even a font
const page = (again: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<noscript><meta http-equiv="refresh" content="5; url=${again}"></noscript>
<meta name="robots" content="noindex">
<title>Bioptime is starting</title>
<style>
html { background: #000; color: #fff; font-family: system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; box-sizing: border-box; text-align: center; }
h1 { margin: 0 0 12px; font-size: 32px; line-height: 1.1; letter-spacing: 0.02em; text-transform: uppercase; }
p { margin: 0; max-width: 32em; font-size: 16px; line-height: 24px; color: rgba(255, 255, 255, 0.64); }
</style>
</head>
<body>
<main>
<h1>Starting, about a minute</h1>
<p>Bioptime is preparing its demonstration data. This page loads again by itself.</p>
</main>
<script>${PAGE_SCRIPT}</script>
</body>
</html>
`;
const PAGE_POLICY = `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(PAGE_SCRIPT).digest('base64')}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

function answer(req: http.IncomingMessage, res: http.ServerResponse): void {
  const path = (req.url ?? '').split('?')[0];
  const head = req.method === 'HEAD';
  const send = (status: number, type: string, body: string, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', connection: 'close', ...headers });
    res.end(head ? undefined : body);
  };
  if ((req.method === 'GET' || head) && path === '/api/health') return send(200, 'application/json; charset=utf-8', HEALTH);
  if (path === '/api' || path.startsWith('/api/')) return send(503, 'application/json; charset=utf-8', BUSY, { 'retry-after': '5' });
  send(503, 'text/html; charset=utf-8', page(againAt(req.url)), { 'retry-after': '5', 'content-security-policy': PAGE_POLICY, 'referrer-policy': 'no-referrer' });
}

/** How long one drain (below) may last at most while connections keep coming: the server's set-up waits for it. */
const DRAIN_LIMIT_MS = 1_000;

export type WarmUp = {
  /** Requests answered so far. */
  answered: () => number;
  /** Gives this listener the turns of the event loop it needs to answer every connection that waited while the thread
   *  was held. Each turn it takes one waiting connection, and reads a request in the turn after the one that took its
   *  connection, so a fixed few turns would leave most of a queue waiting through the next step of the set-up as well.
   *  It ends after a turn in which it took nothing and answered nothing, or after DRAIN_LIMIT_MS while connections
   *  keep coming. Nothing once the socket has been handed over. */
  drain: () => Promise<void>;
  /** Stops accepting, ends every connection, idle or not, and resolves once the port is free. Nothing once the socket
   *  has been handed over. */
  close: () => Promise<void>;
  /** Hands the port to the server, which from now on listens on this listener's own socket (Node's
   *  server.listen(handle)): the port stays open throughout, so a connection that arrives meanwhile, or waits to be
   *  taken, is the server's and is answered by it. A connection this listener took before gets its answer, which ends
   *  it. When the server is to listen at another address, this listener closes and the server opens its own port. */
  handOver: (server: net.Server, at: { host: string; port: number }) => Promise<void>;
};

/** Opens the port with the listener above. Refuses the start, in one line, when the port cannot be had. */
export async function openWarmUp(where: Address): Promise<WarmUp> {
  if (!where) return { answered: () => 0, drain: async () => {}, close: async () => {}, handOver: (server, at) => listen(server, at) };
  let answered = 0;
  let taken = 0;
  let handedOver = false;
  // a connection that never finishes its request is not kept long: the answers take no time
  const server = http.createServer({ headersTimeout: 10_000, requestTimeout: 10_000, connectionsCheckingInterval: 2_000 }, (req, res) => { answered++; answer(req, res); });
  server.on('connection', () => { taken++; });
  await listen(server, where);
  // the socket is shared once handed over, so this listener must never close it then
  const close = () => (handedOver ? Promise.resolve() : new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    answered: () => answered,
    drain: async () => {
      if (handedOver) return;
      const until = Date.now() + DRAIN_LIMIT_MS;
      // the first turn can end before the event loop has looked at the port; each one after it has looked once
      await turn();
      while (Date.now() < until) {
        const seen = taken + answered;
        await turn();
        if (taken + answered === seen) return;
      }
    },
    close,
    handOver: async (target, at) => {
      if (at.host !== where.host || at.port !== where.port) { await close(); await listen(target, at); return; }
      await listen(target, where, server);
      handedOver = true;
    },
  };
}
