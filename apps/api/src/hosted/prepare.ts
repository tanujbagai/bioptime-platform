/* Data preparation of a hosted or desktop start (api/hosted.ts), run once the profile's environment is in place and
   before the server is loaded: the generated secrets, the demo data of a first start, and on a hosted demo the staff
   lockdown. Returns the start-up block. A first start that cannot finish keeps nothing of its database and throws, so
   the process ends with a failure instead of serving an empty demo. One start at a time prepares the same data: a
   second one refuses to start while the first is at it (api/hosted/claim.ts). Loaded only under a profile, because it
   brings the seed with it. */
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, type Config } from '../config.js';
import { Db } from '../db/db.js';
import { systemCtx } from '../context.js';
import { SEED_CONFIG, resetDemo } from '../seed/run.js';
import { DEMO_PASSWORDS } from '../seed/seed.js';
import { claimData } from './claim.js';
import { Refusal, openAdminDoor, startupLines, type Plan } from './environment.js';
import { generatedSecrets } from './secrets.js';
import { lockStaffAccounts } from './staff.js';

/* The names this product gives the files it stores (api/domain/assets.ts, api/domain/files.ts). */
const ASSET_FILE = /^ast_[0-9a-z]{14}\.[0-9a-z]{1,8}$/;
const PRIVATE_FILE = /^fil_[0-9a-z]{14}\.[0-9a-z]{1,8}$/;
const PRIVATE_KIND = /^[a-z][a-z0-9_]{1,40}$/;

function removeFiles(dir: string, name: RegExp): number {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; } // no such folder: nothing was uploaded
  let removed = 0;
  for (const e of entries) if (e.isFile() && name.test(e.name)) { fs.unlinkSync(path.join(dir, e.name)); removed++; }
  return removed;
}

/** Removes the uploads that belonged to earlier data (the seed stores no file, so every one is an orphan once the
 *  database is new). Only files named as this product names them are removed, and no link is followed: the two
 *  folders come from the environment, and a wrong value must not cost the operator anything else. */
export function removeUploads(config: Pick<Config, 'assetsDir' | 'privateFilesDir'>): number {
  let removed = removeFiles(config.assetsDir, ASSET_FILE);
  let kinds: fs.Dirent[] = [];
  try { kinds = fs.readdirSync(config.privateFilesDir, { withFileTypes: true }); } catch { /* no such folder */ }
  for (const kind of kinds) {
    if (!kind.isDirectory() || !PRIVATE_KIND.test(kind.name)) continue;
    const dir = path.join(config.privateFilesDir, kind.name);
    removed += removeFiles(dir, PRIVATE_FILE);
    try { fs.rmdirSync(dir); } catch { /* something else is in it: it stays */ }
  }
  return removed;
}

/** Is this one of the demo passwords the README publishes? The lockdown exists so that none of them opens an
 *  administrator account, so none can be the operator's choice either. Compared as sign-in compares (NFKC). */
export function isPublishedPassword(password: string): boolean {
  return Object.values(DEMO_PASSWORDS).some((published) => published.normalize('NFKC') === password.normalize('NFKC'));
}

/** Removes the database a first start was building, with its journal files, and then the marker. What a failed first
 *  start leaves would answer the health check with half the demo in it, or none, and look healthy for ever. False when
 *  a file could not be removed: the marker goes last, so it is then still there and the next start seeds again. */
function discardUnfinished(databasePath: string, marker: string): boolean {
  try {
    for (const file of [databasePath, `${databasePath}-wal`, `${databasePath}-shm`, marker]) fs.rmSync(file, { force: true });
    return true;
  } catch { return false; }
}

export async function prepare(plan: Plan, say: (line: string) => void): Promise<string[]> {
  if (plan.adminPassword !== null && isPublishedPassword(plan.adminPassword)) throw new Refusal('DEMO_ADMIN_PASSWORD was refused (it is one of the demo passwords the README publishes): choose another, or leave it empty to keep administrator sign-in closed');
  const secrets = generatedSecrets(plan.dataDir, plan.generate);
  Object.assign(process.env, secrets.values);
  // the seed's configuration, as `reset-demo` loads it; HOST only quietens the shared-server warning, which the
  // server prints when it loads the configuration itself. A setting the server will not take is the operator's to
  // put right: the configuration's own line says which one
  let config: Config;
  try { config = loadConfig({ ...SEED_CONFIG, HOST: '127.0.0.1' }); } catch (e) { throw new Refusal((e as Error).message); }
  let seeded: boolean | null = null;
  let migrated: string[] = [];
  let staffAccounts: number | null = null;
  if (plan.demo) {
    if (config.databasePath === ':memory:') throw new Refusal('DATABASE_PATH=:memory: cannot be prepared (the demo data would go into a database the server never sees): leave DATABASE_PATH unset');
    // the plan refuses these from what the operator set; this reads the settings the server will act on
    const door = plan.lockStaff ? openAdminDoor({ workspaces: config.openPreviewWorkspaces, staffHelpers: config.demoStaffHelpers }, plan.gate) : null;
    if (door) throw new Refusal(door);
    // No other start may prepare these data at the same time (api/hosted/claim.ts): it would delete the database this
    // one is building, and serving.
    const claim = await claimData(config.databasePath);
    try {
      // A first start finds no database, or the marker of a first start that never finished (the seed is not one
      // transaction). The marker stays until the staff accounts are locked too: only then is the data ready to serve.
      const marker = `${config.databasePath}.seeding`;
      seeded = !fs.existsSync(config.databasePath) || fs.existsSync(marker);
      try {
        if (seeded) {
          say('first start: seeding the demo data (a few seconds; up to a minute on a small host)');
          fs.writeFileSync(marker, 'The demo data is being prepared. If this file is still here at the next start, the data is seeded again from nothing.\n');
          const uploads = removeUploads(config);
          if (uploads) say(`removed ${uploads} uploaded file${uploads === 1 ? '' : 's'} that belonged to earlier data`);
          await resetDemo(config); // exactly as `reset-demo`; its summary names the published demo passwords and is never printed here
        }
        if (plan.lockStaff) {
          const db = new Db(config.databasePath);
          try {
            const applied = db.migrate(); // existing data may be older than this build: the lockdown needs today's tables
            if (!seeded) migrated = applied;
            staffAccounts = lockStaffAccounts(systemCtx(db, config), plan.adminPassword).accounts;
          } finally { db.close(); }
        }
        if (seeded) fs.rmSync(marker, { force: true });
      } catch (e) {
        // only what this start was building, and only while the data are still its own: data that was there before
        // is never removed
        if (seeded && claim.isMine()) say(discardUnfinished(config.databasePath, marker)
          ? 'the first start did not finish: nothing of its database is kept, and the next start seeds again'
          : 'the first start did not finish and its database could not be removed: the next start seeds again from nothing');
        throw e;
      }
    } finally { claim.release(); }
  }
  return startupLines(plan, {
    publicOrigin: config.PUBLIC_ORIGIN, databasePath: config.databasePath, seeded, migrated,
    openWorkspaces: config.openPreviewWorkspaces, staffHelpers: config.demoStaffHelpers, staffAccounts,
    secretsCreated: secrets.created, secretsFile: secrets.file,
  });
}
