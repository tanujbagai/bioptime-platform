/* The claim a start lays on its data while it prepares them (api/hosted/claim.ts): a start that holds it, alive on this
   computer, makes every other start refuse in one line, touching nothing; a claim that was abandoned (its process
   gone, written on another computer or in an earlier life of this container, or too old to be a preparation still
   running) is taken over; the claim is removed only by the start that holds it. Processes that are alive are this
   test's own process and a child it starts; a process that is gone is one it started and saw end. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLAIM_STALE_MS, claimData, holderAlive, readHolder } from '../../src/hosted/claim.js';
import { Refusal } from '../../src/hosted/environment.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bioptime-claim-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const database = () => path.join(dir, `case ${++n}`, 'bioptime.sqlite');
const write = (db: string, holder: unknown, ageMs = 0) => {
  fs.mkdirSync(path.dirname(db), { recursive: true });
  const file = `${db}.preparing`;
  fs.writeFileSync(file, typeof holder === 'string' ? holder : JSON.stringify(holder));
  if (ageMs) { const t = new Date(Date.now() - ageMs); fs.utimesSync(file, t, t); }
  return file;
};
/** A process id that was in use a moment ago and is not any more. */
const gone = (() => { const r = spawnSync(process.execPath, ['-e', 'console.log(process.pid)']); return Number(String(r.stdout).trim()); })();
/** Another process that is alive: the parent of this test runner (the test command, or the shell that started it). */
const alive = process.ppid;

test('a claim held by a start that is alive on this computer refuses the start in one line, and nothing is touched', async () => {
  const db = database();
  const file = write(db, { pid: alive, host: os.hostname(), token: 'the other start' });
  const text = fs.readFileSync(file, 'utf8');
  await assert.rejects(claimData(db), (e) => e instanceof Refusal && e.message === `another Bioptime server (process ${alive}) is preparing the data in ${path.dirname(db)}: let it finish, or stop it, then start this one again`);
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'the claim is as it was');
  assert.deepEqual(fs.readdirSync(path.dirname(db)), ['bioptime.sqlite.preparing'], 'nothing was added or moved');
});

test('an abandoned claim is taken over: its process gone, another computer, this very process id, too old, or no name in it', async () => {
  const cases: Array<[string, unknown, number?]> = [
    ['its process is gone', { pid: gone, host: os.hostname(), token: 'a' }],
    ['written on another computer (or by a container of another name)', { pid: alive, host: `${os.hostname()}-elsewhere`, token: 'b' }],
    ['written by the process id this start has (an earlier life of this container)', { pid: process.pid, host: os.hostname(), token: 'c' }],
    ['written longer ago than any preparation takes', { pid: alive, host: os.hostname(), token: 'd' }, CLAIM_STALE_MS + 60_000],
    ['damaged', '{"pid":'],
    ['empty (a start that died before it wrote its name), after a short wait', ''],
  ];
  for (const [why, holder, age] of cases) {
    const db = database();
    const file = write(db, holder, age);
    const claim = await claimData(db);
    assert.equal(claim.file, file, why);
    const mine = readHolder(file);
    assert.deepEqual([mine?.pid, mine?.host, claim.isMine()], [process.pid, os.hostname(), true], why);
    assert.deepEqual(fs.readdirSync(path.dirname(db)), ['bioptime.sqlite.preparing'], `${why}: the old claim was removed, not kept aside`);
    claim.release();
    assert.equal(fs.existsSync(file), false, why);
  }
});

test('a start removes only its own claim; a missing folder is made for it', async () => {
  const db = database();
  const first = await claimData(db);
  assert.equal(holderAlive(readHolder(first.file)!, first.file), false, 'this process\'s own claim counts as abandoned to itself (an earlier life)');
  // someone else's claim replaces it (a start that took it over): this start's release leaves that one alone
  write(db, { pid: alive, host: os.hostname(), token: 'the start that took over' });
  assert.equal(first.isMine(), false);
  first.release();
  assert.equal(readHolder(first.file)?.token, 'the start that took over');
  await assert.rejects(claimData(db), /another Bioptime server/);
  fs.rmSync(first.file);
  // no claim: the next one is laid at once, and the folder is made when it is missing
  const nested = path.join(dir, 'missing', 'folders', 'bioptime.sqlite');
  const claim = await claimData(nested);
  assert.ok(claim.isMine());
  claim.release();
  assert.deepEqual(fs.readdirSync(path.dirname(nested)), []);
});

test('a folder where the claim cannot be written refuses the start in one line', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'permissions are not enforced here (Windows, or running as root)' }, async () => {
  const locked = path.join(dir, 'read-only');
  fs.mkdirSync(locked);
  fs.chmodSync(locked, 0o500);
  try {
    await assert.rejects(claimData(path.join(locked, 'bioptime.sqlite')), (e) => e instanceof Refusal && e.message.startsWith(`the folder of the database, ${locked}, cannot be written to (`) && /DATA_DIR/.test(e.message));
  } finally { fs.chmodSync(locked, 0o700); }
});

test('a file in the way of the folder refuses the start in one line', async () => {
  const file = path.join(dir, 'a file, not a folder');
  fs.writeFileSync(file, 'x');
  await assert.rejects(claimData(path.join(file, 'bioptime.sqlite')), (e) => e instanceof Refusal && e.message.startsWith(`the folder of the database, ${file}, cannot be written to (`));
});
