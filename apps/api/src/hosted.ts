/* Entry point for a server that somebody else starts: a hosting platform (BIOPTIME_PROFILE=hosted) or the desktop app
   (BIOPTIME_PROFILE=desktop). It works out the environment the profile needs (api/hosted/environment.ts), checks what
   can be checked at once (api/hosted/check.ts: the generated secrets and the configuration), prepares the data
   (api/hosted/prepare.ts: the demo data of a first start, the staff lockdown of a hosted demo) and only then starts
   the ordinary server (api/serve.ts), which reads the environment as it always does. A variable the operator set is
   never changed. Without BIOPTIME_PROFILE this prints one line and starts the server exactly as `npm run api:start`
   does. `npm run api:bundle` builds this file into apps/api/dist/server.mjs.

   A hosted demo prepares its data on a worker thread (this same file, started again with the task below), because the
   seed holds its thread for seconds, most of a minute on a free host. Meanwhile the main thread keeps the port
   with the warm-up listener (api/hosted/warmup.ts), so that the host's health check is answered from the start, and
   it stops the process at once when it is asked to: in a container this process is process 1, which the kernel sends
   a stop only when it has a handler for it, and a handler only runs on a thread that is free. The listener keeps the
   port while the server is set up too, and then hands its socket to the server: the port is never closed in between.
   A port that another program holds, and every refusal the checks can make, is reported in one line before the port
   answers anything. */
import fs from 'node:fs';
import { SHARE_ENV, Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { API_ROOT, PLATFORM_ROOT } from './config.js';
import { checkBeforeOpening, type Checked } from './hosted/check.js';
import { Refusal, planEnvironment, type Plan, type Probes } from './hosted/environment.js';
import { addressOf, checkPort, openWarmUp } from './hosted/warmup.js';

const say = (line: string): void => console.log(`[bioptime-start] ${line}`);

const probes: Probes = {
  apiRoot: API_ROOT,
  platformRoot: PLATFORM_ROOT,
  isDir: (folder) => { try { return fs.statSync(folder).isDirectory(); } catch { return false; } },
  isWritableDir: (folder) => { try { fs.accessSync(folder, fs.constants.W_OK); return fs.statSync(folder).isDirectory(); } catch { return false; } },
};

/** The task of the worker thread that prepares a hosted demo's data, and what it sends back: the lines it says along
 *  the way, then the start-up block or the failure. */
const PREPARE = 'bioptime-hosted-prepare';
type Report = { say: string } | { done: string[] } | { failed: { message: string; stack: string; refusal: boolean } };

/** Runs prepare() on a worker thread that shares this process's environment (the generated secrets are in it) and
 *  returns the start-up block. The thread is ended once it has answered. */
function prepareOnWorker(plan: Plan, checked: Checked): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { task: PREPARE, plan, checked }, env: SHARE_ENV });
    let answered = false;
    const end = (settle: () => void) => { answered = true; void worker.terminate().then(settle, settle); };
    worker.on('message', (report: Report) => {
      if ('say' in report) say(report.say);
      else if ('done' in report) end(() => resolve(report.done));
      else end(() => reject(report.failed.refusal ? new Refusal(report.failed.message) : Object.assign(new Error(report.failed.message), { stack: report.failed.stack })));
    });
    worker.on('error', (e) => { if (!answered) { answered = true; reject(e); } });
    worker.on('exit', (code) => { if (!answered) { answered = true; reject(new Error(`the preparation ended without an answer (exit code ${code})`)); } });
  });
}

/** The worker side: prepare, reporting every line, and the outcome, to the main thread. */
async function prepareHere(plan: Plan, checked: Checked): Promise<void> {
  const report = (r: Report) => parentPort!.postMessage(r);
  try {
    const { prepare } = await import('./hosted/prepare.js');
    report({ done: await prepare(plan, checked, (line) => report({ say: line })) });
  } catch (e) {
    report({ failed: { message: e instanceof Error ? e.message : String(e), stack: e instanceof Error ? e.stack ?? '' : '', refusal: e instanceof Refusal } });
  }
}

/** A stop asked for before the server listens ends the process at once: what a first start leaves unfinished is
 *  prepared again at the next start. Once the server has its own handlers (api/serve.ts adds them when it listens),
 *  the stop is theirs to make, and these stay out of the way. Hosted only: the desktop app stops its server in its
 *  own way (apps/desktop). */
function stopWhenAsked(): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      if (process.listenerCount(signal) > 1) return;
      say(`stopped (${signal}) before the server started; the next start prepares again whatever was not finished`);
      process.exit(0);
    });
  }
}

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
  const where = addressOf(process.env);
  if (plan.profile === 'hosted') stopWhenAsked();
  // a port another program holds, then whatever else can be refused at once, before the port answers anything: a
  // host that saw a healthy answer could take a start that is about to fail for one that works
  await checkPort(where);
  const checked = checkBeforeOpening(plan);
  if (plan.profile === 'hosted' && plan.demo) {
    const started = Date.now();
    const warmUp = await openWarmUp(where);
    try {
      for (const line of await prepareOnWorker(plan, checked)) say(line);
      say(`the data was prepared in ${((Date.now() - started) / 1000).toFixed(1)} s; meanwhile the port answered ${warmUp.answered()} request${warmUp.answered() === 1 ? '' : 's'} with "starting"`);
      // the warm-up listener keeps answering while the server is set up (whatever waited, between the steps that hold
      // this thread), and hands its socket over once the server is ready
      const { startServer } = await import('./serve.js');
      await startServer({ takeOver: (server, at) => warmUp.handOver(server, at), between: () => warmUp.drain() });
    } catch (e) {
      await warmUp.close();
      throw e;
    }
    return;
  }
  const { prepare } = await import('./hosted/prepare.js');
  for (const line of await prepare(plan, checked, say)) say(line);
  await checkPort(where); // preparing takes a while: taken meanwhile, the port is reported in one line too
  await import('./server.js');
}

const task = (workerData as { task?: unknown } | null)?.task;
if (!isMainThread && task === PREPARE) {
  const { plan, checked } = workerData as { plan: Plan; checked: Checked };
  void prepareHere(plan, checked);
} else {
  main().catch((e) => {
    console.error(`[bioptime-start] the server was not started: ${e instanceof Error ? e.message : String(e)}`);
    if (!(e instanceof Refusal)) console.error(e); // not a refusal the operator can act on: show where it came from
    process.exit(1);
  });
}
