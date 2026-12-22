/* Running the demo seed: what `seed` and `reset-demo` on the command line do (api/cli.ts), kept in one place so the
   hosted and desktop entry point (api/hosted.ts) seeds a first start in exactly the same way. Printing the summary is
   the caller's business: the command line prints it, the entry point does not (it names the published passwords). */
import fs from 'node:fs';
import type { Config } from '../config.js';
import { Db } from '../db/db.js';
import { systemCtx } from '../context.js';
import { createServices } from '../services.js';
import { seedDemo } from './seed.js';

/** The configuration the seed runs with, whatever the environment says: the stand-in laboratory moves only when the
 *  seed steps it, and no background job starts. Pass it to loadConfig. */
export const SEED_CONFIG = { LABSTACK_STANDIN_SPEED: 'manual', JOBS_ENABLED: 'false' } as const;

/** Applies the migrations, then seeds the demo data (a database that already holds it is left as it is). Returns the
 *  seed's summary. The database is closed whatever happens: a failed first start removes it, which Windows allows
 *  only once nothing holds it open. */
export async function migrateAndSeed(config: Config): Promise<Record<string, unknown>> {
  const db = new Db(config.databasePath);
  try {
    db.migrate();
    const services = createServices(config, db);
    return await seedDemo(systemCtx(db, config), services);
  } finally { db.close(); }
}

/** Deletes the database file (with its -wal and -shm files), then migrates and seeds from nothing. Demo mode only, and
 *  never while a server has the database open. */
export async function resetDemo(config: Config): Promise<Record<string, unknown>> {
  if (!config.isDemo) throw new Error('reset-demo refuses to run outside demo mode');
  for (const suffix of ['', '-wal', '-shm']) { const p = config.databasePath + suffix; if (fs.existsSync(p)) fs.unlinkSync(p); }
  return migrateAndSeed(config);
}
