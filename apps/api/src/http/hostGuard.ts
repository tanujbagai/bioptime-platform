/* The host-name guard: with ALLOWED_HOSTS set (api/config.ts), this server answers only requests whose Host header is
   one of the listed host:port values; any other request gets 421 and reaches nothing else. The desktop app's start
   turns it on with 127.0.0.1:<port> and localhost:<port> (api/hosted/environment.ts): a web page open in the same
   person's browser can point a host name of its own at 127.0.0.1 and call the local server under that name (DNS
   rebinding), and the Host header is the one thing such a page cannot choose. The header is read as it arrived, never
   through a proxy's forwarded host. Off, with no hook registered, when the list is empty. */
import type { FastifyInstance } from 'fastify';

/** Is this Host header one of the allowed host:port values? Compared whole and in lower case; a request without the
 *  header is never allowed. */
export function hostAllowed(header: string | undefined, allowed: readonly string[]): boolean {
  return typeof header === 'string' && allowed.includes(header.trim().toLowerCase());
}

/** Registers the guard and returns true; registers nothing for an empty list. It must be the first onRequest hook of
 *  the app, so call it before anything else adds one (api/http/app.ts). */
export function registerHostGuard(app: FastifyInstance, allowed: readonly string[]): boolean {
  if (!allowed.length) return false;
  const list = allowed.map((h) => h.toLowerCase());
  app.addHook('onRequest', async (req, reply) => {
    if (hostAllowed(req.headers.host, list)) return;
    return reply.code(421).header('cache-control', 'no-store').send({ error: { code: 'HOST_NOT_ALLOWED', message: 'This server does not answer to that host name.' } });
  });
  return true;
}
