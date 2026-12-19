/* Running the demo seed (api/seed/run.ts): when the migrations or the seed throw, the database is closed all the same.
   A failed first start then removes it (api/hosted/prepare.ts), which Windows allows only once nothing holds the file
   open (review of 19 December 2026, HC-OPS-08). Seen here through the open files of this process, which Linux lists
   in /proc/self/fd; skipped where there is no such list. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../../src/config.js';
import { Db } from '../../src/db/db.js';
import { SEED_CONFIG, migrateAndSeed } from '../../src/seed/run.js';
import { scratchDirs } from '../helpers.js';

const skip = !fs.existsSync('/proc/self/fd') && 'this system does not list a process\'s open files in /proc';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bioptime-seed-run-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** How many open files of this process are the database or its journal files. */
const openOn = (file: string) => fs.readdirSync('/proc/self/fd').filter((fd) => { try { return fs.readlinkSync(`/proc/self/fd/${fd}`).startsWith(file); } catch { return false; } }).length;
const configFor = (file: string) => loadConfig({ ...SEED_CONFIG, BIOPTIME_MODE: 'demo', DATABASE_PATH: file, HOST: '127.0.0.1', WEBSITE_DIR: '/nonexistent-website', DASHBOARD_DIR: '/nonexistent-dashboard', PUBLIC_ORIGIN: 'http://localhost:3000', OPEN_PREVIEW_WORKSPACES: '', DEMO_STAFF_HELPERS: '', ...scratchDirs() });

test('migrations that cannot be applied: the seed throws and leaves the database closed', { skip }, async () => {
  const file = path.join(dir, 'migrations.sqlite');
  const before = new Db(file);
  before.exec('CREATE TABLE users (x INTEGER)'); // the first migration makes this table, so it cannot be applied
  before.close();
  assert.equal(openOn(file), 0);
  await assert.rejects(migrateAndSeed(configFor(file)), /already exists/);
  assert.equal(openOn(file), 0, 'the database is still open');
});

test('a seed that throws half-way: the database is closed all the same', { skip }, async () => {
  const file = path.join(dir, 'seed.sqlite');
  const before = new Db(file);
  before.migrate();
  before.exec("CREATE TRIGGER test_stops_the_seed BEFORE INSERT ON users BEGIN SELECT RAISE(ABORT, 'the test stops the seed'); END;");
  before.close();
  assert.equal(openOn(file), 0);
  await assert.rejects(migrateAndSeed(configFor(file)), /the test stops the seed/);
  assert.equal(openOn(file), 0, 'the database is still open');
});
