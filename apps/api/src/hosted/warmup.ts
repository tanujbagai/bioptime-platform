/* The port of a hosted start (api/hosted.ts), before the server itself is there. A first start on a free host spends
   most of a minute preparing the demo data (about 40 seconds at a tenth of a processor, measured with the image), and
   the host restarts an instance whose health check gets no answer for a minute, which wipes the data and starts the
   preparation again. So a hosted demo opens its port at once with
   this small listener, while the preparation runs on another thread:

   - GET or HEAD of exactly /api/health: 200 {"ok":true,"starting":true}. Whoever waits for the real server reads
     "starting" (the desktop app's remote mode does);
   - anything else under /api/: 503 in the API's error shape, with Retry-After: 5. The phone app reads a 503 as
     "Service not reached" and looks again by itself;
   - any other address: a small page saying that the server is starting, which reloads itself (no script, nothing
     fetched from anywhere, never cached).

   It serves nothing else and reads no request body: every answer is final and ends its connection. When the data is
   ready the listener is closed completely, and only then is the server started on the same port.

   The same module checks that the port can be had at all, so that a port another program holds is reported in one
   line before anything is prepared, and again just before the server listens. */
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

function listen(server: net.Server, where: { host: string; port: number }): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: where.host, port: where.port }, () => { server.off('error', reject); resolve(); });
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
// the built-in site's colours (black, white, white at 64 % for the second line) and the system's own sans-serif: the
// page may fetch nothing, not even a font
const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="5">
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
</body>
</html>
`;
const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function answer(req: http.IncomingMessage, res: http.ServerResponse): void {
  const path = (req.url ?? '').split('?')[0];
  const head = req.method === 'HEAD';
  const send = (status: number, type: string, body: string, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', connection: 'close', ...headers });
    res.end(head ? undefined : body);
  };
  if ((req.method === 'GET' || head) && path === '/api/health') return send(200, 'application/json; charset=utf-8', HEALTH);
  if (path === '/api' || path.startsWith('/api/')) return send(503, 'application/json; charset=utf-8', BUSY, { 'retry-after': '5' });
  send(503, 'text/html; charset=utf-8', PAGE, { 'retry-after': '5', 'content-security-policy': PAGE_POLICY, 'referrer-policy': 'no-referrer' });
}

export type WarmUp = {
  /** Requests answered so far. */
  answered: () => number;
  /** Stops accepting, ends every connection, idle or not, and resolves once the port is free. */
  close: () => Promise<void>;
};

/** Opens the port with the listener above. Refuses the start, in one line, when the port cannot be had. */
export async function openWarmUp(where: Address): Promise<WarmUp> {
  if (!where) return { answered: () => 0, close: async () => {} };
  let answered = 0;
  // a connection that never finishes its request is not kept long: the answers take no time
  const server = http.createServer({ headersTimeout: 10_000, requestTimeout: 10_000, connectionsCheckingInterval: 2_000 }, (req, res) => { answered++; answer(req, res); });
  await listen(server, where);
  return {
    answered: () => answered,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
