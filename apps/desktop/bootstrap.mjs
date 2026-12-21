/* The first file of the local server process.

   main.js starts this file as an Electron utility process (utilityProcess.fork) and passes one argument: the path
   of the server bundle, payload/apps/api/dist/server.mjs, which lies outside the app's archive. This file stays
   inside the archive, so what is started is always the app's own code. It does three things:

   1. It imports the bundle by a file: address. A plain Windows path ("C:\...") is not something import() accepts;
      a file: address works on every system.
   2. It turns the message "shutdown" from the app into the server's own clean stop. The server stops cleanly on
      SIGTERM (it ends its background jobs, closes its connections and its database), but Windows has no SIGTERM
      to send, so the app asks with a message and this file hands the request on. Until the server has started
      listening it has nothing open that needs closing, and the process simply ends.
   3. It sees to it that the clean stop can finish. The stop waits until every connection has ended, and a
      connection that has not yet carried a request is never ended by the server: Chromium opens such
      connections ahead of time, and with two of them open, measured, Quit took 6.6 seconds and ended in the
      process being killed. So this file keeps a list of the server's connections (Node's own "net.server.socket"
      channel reports each one) and closes the ones still open a moment after the stop began. */
import diagnostics from 'node:diagnostics_channel';
import { pathToFileURL } from 'node:url';

/** How long the server's own stop may wait for its connections to end by themselves (a request under way).
 *  It must stay SHORTER than STOP_GRACE_MS of the server (defined once, somewhere in apps/api/src; 1750 ms when
 *  this was written), after which the server closes the leftover connections itself. The server sets its clock
 *  first, as this file hands the stop on; Node then runs the two in the order they fall due, so this one goes first
 *  only while it is shorter. The smoke test (part C) requires this file's own line "closing N connection(s) still
 *  open" in the log, so it would fail if the server went first, although the stop itself would still finish.
 *  test/stopGrace.test.js checks the order, with at least 100 ms between the two. */
const CONNECTIONS_GRACE_MS = 1500;

const bundle = process.argv[2];
if (!bundle) {
  console.error('[bioptime-desktop] the server was not started: no path to the server bundle was given');
  process.exit(1);
}

const connections = new Set();
diagnostics.subscribe('net.server.socket', (message) => {
  const socket = message && message.socket;
  if (!socket) return;
  connections.add(socket);
  socket.once('close', () => connections.delete(socket));
});

let asked = false;
process.parentPort.on('message', (event) => {
  if (event.data !== 'shutdown' || asked) return;
  asked = true;
  if (process.listenerCount('SIGTERM') === 0) { process.exit(0); return; }
  process.emit('SIGTERM', 'SIGTERM');
  setTimeout(() => {
    if (connections.size) console.log(`[bioptime-desktop] closing ${connections.size} connection(s) still open, so that the server can finish its stop`);
    for (const socket of connections) socket.destroy();
  }, CONNECTIONS_GRACE_MS).unref();
});

await import(pathToFileURL(bundle).href);
