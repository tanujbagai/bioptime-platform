/* Entry point for a server that somebody else starts: a hosting platform (BIOPTIME_PROFILE=hosted) or the desktop app
   (BIOPTIME_PROFILE=desktop). It works out the environment the profile needs (api/hosted/environment.ts), prepares the
   data (api/hosted/prepare.ts: generated secrets, the demo data of a first start, the staff lockdown of a hosted
   demo) and only then loads the ordinary server (api/server.ts), which reads the environment as it always does.
   A variable the operator set is never changed. Without BIOPTIME_PROFILE this prints one line and starts the server
   exactly as `npm run api:start` does. `npm run api:bundle` builds this file into apps/api/dist/server.mjs. */
import fs from 'node:fs';
import { API_ROOT, PLATFORM_ROOT } from './config.js';
import { Refusal, planEnvironment, type Probes } from './hosted/environment.js';

const say = (line: string): void => console.log(`[bioptime-start] ${line}`);

const probes: Probes = {
  apiRoot: API_ROOT,
  platformRoot: PLATFORM_ROOT,
  isDir: (folder) => { try { return fs.statSync(folder).isDirectory(); } catch { return false; } },
  isWritableDir: (folder) => { try { fs.accessSync(folder, fs.constants.W_OK); return fs.statSync(folder).isDirectory(); } catch { return false; } },
};

async function main(): Promise<void> {
  const plan = planEnvironment(process.env, probes);
  if (plan.refusal) throw new Refusal(plan.refusal);
  if (!plan.profile) {
    say('BIOPTIME_PROFILE is not set: starting the server with the environment as it is (hosted or desktop prepares one)');
    await import('./server.js');
    return;
  }
  for (const name of plan.unset) delete process.env[name];
  Object.assign(process.env, plan.set);
  const { prepare } = await import('./hosted/prepare.js');
  for (const line of await prepare(plan, say)) say(line);
  await import('./server.js');
}

main().catch((e) => {
  console.error(`[bioptime-start] the server was not started: ${e instanceof Error ? e.message : String(e)}`);
  if (!(e instanceof Refusal)) console.error(e); // not a refusal the operator can act on: show where it came from
  process.exit(1);
});
