/* The port of the local server: 3817 on 127.0.0.1, or the next free one.

   A fixed first choice matters: the page's address (http://127.0.0.1:3817) stays the same between launches, and with
   it everything the portal keeps in the browser's storage for that address. A port counts as free only when this
   process can bind it AND nothing answers on it, so the app never shows a page of some other program that happens
   to listen there. No Electron here. */
'use strict';
const net = require('node:net');

const FIRST_PORT = 3817;
const PORTS_TRIED = 20;

/** The ports to try, in order: `first` and the ones after it. A first choice that is not a usable port number gives
 *  the default. */
function portCandidates(first = FIRST_PORT, count = PORTS_TRIED) {
  const start = Number.isInteger(first) && first >= 1024 && first <= 65535 ? first : FIRST_PORT;
  const out = [];
  for (let port = start; port <= 65535 && out.length < count; port++) out.push(port);
  return out;
}

/** The first candidate the probe calls free, or null when none is. */
async function choosePort(candidates, isFree) {
  for (const port of candidates) if (await isFree(port)) return port;
  return null;
}

/** The first choice a tester asked for (BIOPTIME_DESKTOP_PORT), or the default. */
function firstPortFrom(text) {
  const n = typeof text === 'string' && /^\d{4,5}$/.test(text.trim()) ? Number(text.trim()) : NaN;
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : FIRST_PORT;
}

function canBind(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

function somethingAnswers(port, host, waitMs) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (answer) => { socket.destroy(); resolve(answer); };
    socket.setTimeout(waitMs, () => done(true)); // silence is not a refusal: leave such a port alone
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** Is this port free on this computer's loopback address? */
async function isPortFree(port, host = '127.0.0.1') {
  if (await somethingAnswers(port, host, 400)) return false;
  return canBind(port, host);
}

module.exports = { FIRST_PORT, PORTS_TRIED, portCandidates, choosePort, firstPortFrom, isPortFree };
