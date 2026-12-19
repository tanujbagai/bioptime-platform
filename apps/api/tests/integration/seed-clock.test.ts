/* The demo seeds at any moment of the day, whatever the server's time zone (review of 19 December 2026, HC-OPS-02).
   A first start, a hosted wake-up or a reset in the first minute after midnight India time used to stop with "A meal
   cannot be logged for a future date": the showcase moved today's breakfast to one minute before the clock, which in
   that minute is yesterday. Each test seeds a fresh in-memory database with the seed's own clock (the context's, never
   the machine's) set to the next moment just after midnight in a zone: India, and Los Angeles, west of UTC, with this
   process's time zone set to Los Angeles for that seed. From there the clock runs at a tenth of real speed, so a slow
   or busy machine cannot carry the seed out of the first minute of the day. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../../src/config.js';
import { Db } from '../../src/db/db.js';
import { systemCtx } from '../../src/context.js';
import { createServices } from '../../src/services.js';
import { seedDemo } from '../../src/seed/seed.js';
import { SHOWCASE_MEMBER } from '../../src/seed/showcase.js';
import { dateInZone, zonedToIso } from '../../src/lib/time.js';
import { scratchDirs } from '../helpers.js';

/** The wall clock in a zone at a moment, as milliseconds of a UTC date with the same fields (seconds, no fraction). */
function wall(ms: number, timeZone: string): number {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
}

/** The next moment after now at which the wall clock in timeZone reads 00:00:ss (at most a day ahead of the machine's
 *  clock, so nothing the seed books with the vendor's own clock is in its past). */
function nextMidnight(timeZone: string, ss: number): number {
  const offset = (ms: number) => { const s = Math.floor(ms / 1000) * 1000; return wall(s, timeZone) - s; };
  const now = Date.now();
  const target = Math.floor(wall(now, timeZone) / 86_400_000) * 86_400_000 + 86_400_000 + ss * 1000;
  let at = target - offset(now);
  at = target - offset(at);
  assert.equal(wall(at, timeZone), target, `00:00:${ss} in ${timeZone}`);
  return at;
}

async function seedAt(start: number) {
  const config = loadConfig({ BIOPTIME_MODE: 'demo', DATABASE_PATH: ':memory:', LABSTACK_STANDIN_SPEED: 'manual', JOBS_ENABLED: 'false', RATE_LIMITS: 'off', WEBSITE_DIR: '/nonexistent-website', DASHBOARD_DIR: '/nonexistent-dashboard', PUBLIC_ORIGIN: 'http://localhost:3000', OPEN_PREVIEW_WORKSPACES: '', DEMO_STAFF_HELPERS: '', ...scratchDirs() });
  const db = new Db(':memory:');
  db.migrate();
  const services = createServices(config, db);
  const t0 = Date.now();
  const now = () => new Date(start + Math.floor((Date.now() - t0) / 10)).toISOString();
  try {
    await seedDemo({ ...systemCtx(db, config), now }, services);
  } catch (e) { db.close(); throw e; }
  return { db, now };
}

/** Today's breakfast in the showcase is logged on India's date of the clock, at a time on that date and not after the clock. */
function breakfastToday(db: Db, now: string) {
  const today = dateInZone(now);
  const priya = db.get<{ id: string }>('SELECT id FROM users WHERE email = ?', [SHOWCASE_MEMBER])!.id;
  const row = db.get<{ created_at: string }>("SELECT created_at FROM meal_logs WHERE member_id = ? AND date = ? AND slot = 'breakfast' AND deleted_at IS NULL", [priya, today]);
  assert.ok(row, `today's breakfast (${today}) is logged`);
  assert.equal(dateInZone(row.created_at), today, `logged at ${row.created_at}, on ${today} in India`);
  assert.ok(row.created_at >= zonedToIso(today, 0) && row.created_at <= now, `logged at ${row.created_at}: not before the day began, not after the clock (${now})`);
}

test('the demo seeds in the first minute after midnight India time', async () => {
  const start = nextMidnight('Asia/Kolkata', 10);
  const { db, now } = await seedAt(start);
  try {
    const end = now();
    assert.ok(end < new Date(start + 50_000).toISOString(), `the seed ran inside the first minute of the day (clock ${end})`);
    breakfastToday(db, end);
  } finally { db.close(); }
});

test('the demo seeds just after midnight in Los Angeles, with the server in that time zone', async () => {
  const start = nextMidnight('America/Los_Angeles', 10);
  const zone = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  try {
    assert.equal(new Date(Date.UTC(2026, 0, 1)).getTimezoneOffset(), 480, 'this process now keeps Los Angeles time');
    const { db, now } = await seedAt(start);
    try {
      assert.equal(wall(Date.parse(now()), 'America/Los_Angeles') % 86_400_000 < 60_000, true, 'the seed ran in the first minute of the day in Los Angeles');
      breakfastToday(db, now());
    } finally { db.close(); }
  } finally {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
});
