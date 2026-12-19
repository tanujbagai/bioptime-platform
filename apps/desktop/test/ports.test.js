/* Tests of lib/ports.js: the ports tried for the local server, a tester's first choice, and the probe that calls a
   port free only when nothing answers there and it can be bound. The probe test uses ports the system hands out. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { FIRST_PORT, PORTS_TRIED, portCandidates, choosePort, firstPortFrom, isPortFree } = require('../lib/ports.js');

test('3817 first, then the ports after it', () => {
  assert.equal(FIRST_PORT, 3817);
  const all = portCandidates();
  assert.equal(all.length, PORTS_TRIED);
  assert.equal(all[0], 3817);
  assert.equal(all[all.length - 1], 3817 + PORTS_TRIED - 1);
  assert.deepEqual(portCandidates(3950, 3), [3950, 3951, 3952]);
  assert.deepEqual(portCandidates(65534, 5), [65534, 65535]);
});

test('a first choice that is not a usable port gives the default', () => {
  for (const wrong of [80, 1023, 65536, -1, 3817.5, NaN, '3950', null]) assert.equal(portCandidates(wrong, 1)[0], 3817, String(wrong));
});

test('the first port the probe calls free is taken, in order', async () => {
  const asked = [];
  const free = new Set([3819, 3821]);
  const port = await choosePort([3817, 3818, 3819, 3820, 3821], async (p) => { asked.push(p); return free.has(p); });
  assert.equal(port, 3819);
  assert.deepEqual(asked, [3817, 3818, 3819]);
  assert.equal(await choosePort([3817, 3818], async () => false), null);
});

test('a tester\'s first choice (BIOPTIME_DESKTOP_PORT)', () => {
  assert.equal(firstPortFrom(undefined), 3817);
  assert.equal(firstPortFrom(''), 3817);
  assert.equal(firstPortFrom('3950'), 3950);
  assert.equal(firstPortFrom(' 3950 '), 3950);
  for (const wrong of ['80', '1023', '70000', '39a0', '3950; rm', '-3950', '3950.5', '0x1000']) assert.equal(firstPortFrom(wrong), 3817, wrong);
});

function listenOn(server, port = 0) {
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve(server.address().port)); });
}
const close = (server) => new Promise((resolve) => server.close(resolve));

test('a port where a program listens is not free; once it has gone, it is', async () => {
  const server = net.createServer((socket) => socket.destroy());
  const port = await listenOn(server);
  assert.equal(await isPortFree(port), false);
  await close(server);
  assert.equal(await isPortFree(port), true);
});

test('a port where a program listens but never says anything is not free either', async () => {
  const sockets = [];
  const server = net.createServer((socket) => sockets.push(socket)); // accepts and stays silent
  const port = await listenOn(server);
  assert.equal(await isPortFree(port), false);
  for (const socket of sockets) socket.destroy();
  await close(server);
});
