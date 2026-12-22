/* What a hosted or desktop start (api/hosted.ts) checks before its port answers anything, once the plan is applied:
   the generated secrets, which need a data folder that can be written to, and the whole configuration as the server
   will read it, with the settings that would open the administrator workspace of a hosted demo to everyone. Each takes
   a moment, and none loads the seed or opens a database, so a start that cannot go on is refused in one line before
   the warm-up listener (api/hosted/warmup.ts) answers a single request: a host that saw a healthy answer could take a
   start that is about to fail for one that works, and retire the instance that was serving. */
import { loadConfig } from '../config.js';
import { Refusal, openAdminDoor, type Plan, type SecretName } from './environment.js';
import { generatedSecrets } from './secrets.js';

/** What the checks leave for the preparation (api/hosted/prepare.ts): the secrets generated at this start, for the
 *  start-up block. Their values are already in the environment. */
export type Checked = { secretsCreated: SecretName[]; secretsFile: string };

export function checkBeforeOpening(plan: Plan): Checked {
  // a secret the operator did not set is generated, and kept in the data folder: one that cannot be written to is
  // refused here (it could not hold the database either)
  const secrets = generatedSecrets(plan.dataDir, plan.generate);
  Object.assign(process.env, secrets.values);
  // the configuration exactly as the server will load it. HOST only quietens the shared-server warning, which the
  // server prints when it loads the configuration itself. A setting the server will not take is the operator's to put
  // right: the configuration's own line says which one
  let config;
  try { config = loadConfig({ HOST: '127.0.0.1' }); } catch (e) { throw new Refusal((e as Error).message); }
  if (plan.demo) {
    if (config.databasePath === ':memory:') throw new Refusal('DATABASE_PATH=:memory: cannot be prepared (the demo data would go into a database the server never sees): leave DATABASE_PATH unset');
    // the plan refuses these from what the operator set; this reads the settings the server will act on (a .env file
    // included)
    const door = plan.lockStaff ? openAdminDoor({ workspaces: config.openPreviewWorkspaces, staffHelpers: config.demoStaffHelpers }, plan.gate) : null;
    if (door) throw new Refusal(door);
  }
  return { secretsCreated: secrets.created, secretsFile: secrets.file };
}
