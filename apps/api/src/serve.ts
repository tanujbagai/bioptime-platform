/* The server: configuration, database and migrations, adapters, the app, the background jobs, then listen; and its
   stop. api/server.ts starts it as it is (`npm run api:start`, and a start without BIOPTIME_PROFILE). A hosted demo
   (api/hosted.ts) starts it once the data is prepared, while its warm-up listener (api/hosted/warmup.ts) still holds
   the port: the server then takes that listener's socket over instead of opening the port itself, so that the port is
   never closed between the two and no visitor or health check is refused or cut off on the way. */
import os from 'node:os';
import type { AddressInfo, Server } from 'node:net';
import { loadConfig } from './config.js';
import { Db } from './db/db.js';
import { adoptStandinOrders, createServices } from './services.js';
import { buildApp } from './http/app.js';
import { JobRunner, jobDefinitions } from './jobs.js';
import { systemCtx } from './context.js';
import { syncCatalogue } from './domain/bloodwork.js';

/** How long a stop lets the requests under way finish before it closes every connection (see stop() below). A
 *  little longer than the 1.5 s of apps/desktop/bootstrap.mjs, which in the desktop app closes them first and says so
 *  in the app's log. */
const STOP_GRACE_MS = 1_750;

export type StartOptions = {
  /** The port is already open: a hosted demo's warm-up listener holds it. Called once the server is ready to answer,
   *  with the server and the address its configuration names, in place of opening the port; it hands the listener's
   *  socket to the server (api/hosted/warmup.ts handOver). */
  takeOver?: (server: Server, at: { host: string; port: number }) => Promise<void>;
  /** Called between the steps of the set-up that hold this thread for a while: there a hosted demo's warm-up listener
   *  answers everything that waited meanwhile (api/hosted/warmup.ts drain). */
  between?: () => Promise<void>;
};

/** Where a server that listens on this socket answers, as Fastify names it when it opens a port itself: every IPv4
 *  address of this computer for 0.0.0.0 (its own first), an IPv6 address in brackets. */
function listeningAt(server: Server): string[] {
  const a = server.address() as AddressInfo | null;
  if (!a || typeof a === 'string') return [];
  if (a.address.includes(':')) return [`http://[${a.address}]:${a.port}`];
  const hosts = a.address !== '0.0.0.0' ? [a.address] : Object.values(os.networkInterfaces()).flatMap((list) => (list ?? []).filter((i) => i.family === 'IPv4')).sort((x, y) => Number(y.internal) - Number(x.internal)).map((i) => i.address);
  return hosts.map((host) => `http://${host}:${a.port}`);
}

export async function startServer(opts: StartOptions = {}): Promise<void> {
  // A hosted demo's warm-up listener answers while the server is set up, but only when this thread lets it, and the
  // set-up holds the thread for seconds on a small host (measured with the image at a tenth of a processor: about 1.6 s
  // loading this module, before this function runs, 0.2 s opening the database and the services, 3.7 s building the
  // app, 0.2 s getting it ready). Render counts a health check that waits longer than 5 s as failed, so between those
  // steps the listener answers everything that waited meanwhile, and no request waits through two of them.
  const between = opts.between ?? (async () => {});
  await between();
  const config = loadConfig();
  const db = new Db(config.databasePath);
  const applied = db.migrate();
  const log = (line: string) => console.log(`[bioptime-api] ${line}`);
  const services = createServices(config, db, log);
  // the stand-in laboratory runs in this process: hand it the orders it did not place (the seed's, or before a restart)
  const adopted = adoptStandinOrders(db, services.standin);
  await between();
  const app = await buildApp({ config, db, services, logger: true });
  await between();
  const ctx = systemCtx(db, config);
  if (!db.get('SELECT 1 FROM bloodwork_tests LIMIT 1')) { try { await syncCatalogue(ctx, services.vendor); } catch (e) { log(`catalogue sync skipped: ${(e as Error).message}`); } }
  const jobs = new JobRunner(ctx, jobDefinitions(services.vendor, { safetyNetMinutes: config.LABSTACK_SAFETY_NET_MINUTES, catalogueHours: config.LABSTACK_CATALOGUE_SYNC_HOURS }), log);
  if (config.jobsEnabled) jobs.start();
  // the providers' signing keys for Sign in with Google / Apple, fetched in the background so the first
  // GET /public/config already knows whether Apple sign-in can be offered (api/auth/social.ts)
  services.identity.warm([...(Object.keys(config.googleClientIds).length ? ['google' as const] : []), ...(config.appleAudiences.length ? ['apple' as const] : [])]);
  if (opts.takeOver) {
    // every route and hook in place first: from the moment the socket is the server's, it answers as the server
    await app.ready();
    await between();
    await opts.takeOver(app.server, { host: config.HOST, port: config.PORT });
    for (const address of listeningAt(app.server)) app.log.info(`Server listening at ${address}`);
  } else {
    await app.listen({ port: config.PORT, host: config.HOST });
  }
  log(`mode=${config.BIOPTIME_MODE} labstack=${config.LABSTACK_MODE} payments=${config.PAYMENT_PROVIDER} db=${config.databasePath}${applied.length ? ` migrated=${applied.join(',')}` : ''}`);
  log(`website ${config.PUBLIC_ORIGIN}/  dashboard ${config.PUBLIC_ORIGIN}/dashboard  api ${config.PUBLIC_ORIGIN}/api/health  openapi ${config.PUBLIC_ORIGIN}/api/openapi.json`);
  if (adopted) log(`stand-in laboratory: ${adopted} existing orders taken over`);
  if (config.isDemo) log('DEMO MODE: synthetic data, simulated payments, stand-in laboratory, notification outbox. Nothing here is real.');
  // A stop (SIGTERM or SIGINT from a host or a person; the desktop app asks through apps/desktop/bootstrap.mjs) ends
  // the process within about two seconds. A request under way gets STOP_GRACE_MS to finish; then every connection
  // still open is closed, including the ones a browser or a host's proxy opened ahead of time and never used: Node
  // counts those as active, so app.close() would wait for them for ever, and the host would kill the process before
  // the database is closed. (Fastify's forceCloseConnections would close them at once, requests under way included.)
  // A second signal during the stop changes nothing. Before this point a hosted start stops in its own way
  // (api/hosted.ts).
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    jobs.stop();
    setTimeout(() => app.server.closeAllConnections(), STOP_GRACE_MS).unref();
    await app.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => { void stop(); });
  process.on('SIGTERM', () => { void stop(); });
}
