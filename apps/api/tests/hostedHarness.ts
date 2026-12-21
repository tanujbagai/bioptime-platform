/* Test harness for the hosted and desktop entry point (api/hosted.ts): starts it as a real process with an environment
   of the test's own, waits until it answers, talks to it over HTTP and stops it. Data goes to temporary folders that
   are removed afterwards, never into apps/api/data. Only processes started here are ever signalled. */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { API_ROOT, PLATFORM_ROOT } from '../src/config.js';
import { DEMO_PASSWORDS, DEMO_MFA_SECRET } from '../src/seed/seed.js';

const running = new Set<ChildProcess>();
const folders: string[] = [];

/** A fresh temporary folder, removed by cleanup(). */
export function tempFolder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bioptime-hosted-'));
  folders.push(dir);
  return dir;
}

/** A port nothing listens on right now. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)); });
  });
}

/** The environment of a started process: what a process needs to run at all, then the test's own variables. Nothing
 *  else of this machine's environment reaches it (a PORT, a platform's address, a developer's BIOPTIME settings). */
export function cleanEnv(vars: Record<string, string>): Record<string, string> {
  const base: Record<string, string> = {};
  for (const name of ['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'TZ']) if (process.env[name] !== undefined) base[name] = process.env[name]!;
  return { ...base, ...vars };
}

export type Started = {
  /** The process id. */
  pid: number;
  /** Everything the process printed so far (stdout and stderr). */
  output: () => string;
  /** The exit code, once it has ended (null when a signal ended it). */
  exit: Promise<number | null>;
  /** Sends a signal to this process (a stop, a pause, a hard kill), as a host or a person would. */
  signal: (name: NodeJS.Signals) => void;
  /** Asks the process to stop (SIGTERM) and returns its exit code; it is killed if it has not stopped after ten seconds. */
  stop: () => Promise<number | null>;
};

/** Starts `node <args>` with exactly this environment. */
export function launch(args: string[], opts: { cwd: string; env: Record<string, string> }): Started {
  return launchCommand(process.execPath, args, opts);
}

/** Starts a command with exactly this environment (launch() starts node). */
export function launchCommand(command: string, args: string[], opts: { cwd: string; env: Record<string, string> }): Started {
  const child = spawn(command, args, { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'] });
  running.add(child);
  let out = '';
  child.stdout.on('data', (d) => { out += String(d); });
  child.stderr.on('data', (d) => { out += String(d); });
  const exit = new Promise<number | null>((resolve) => child.on('exit', (code) => { running.delete(child); resolve(code); }));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    const code = await exit;
    clearTimeout(timer);
    return code;
  };
  const signal = (name: NodeJS.Signals) => { if (child.exitCode === null && child.signalCode === null) child.kill(name); };
  return { pid: child.pid!, output: () => out, exit, signal, stop };
}

/** The exit code of a process that must end by itself within the limit. When it does not, it is killed and this
 *  fails with its output. */
export async function exitWithin(proc: Started, limitMs: number): Promise<number | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), limitMs); });
  const result = await Promise.race([proc.exit, late]);
  clearTimeout(timer);
  if (result === 'late') { proc.signal('SIGKILL'); throw new Error(`the process did not end within ${limitMs} ms:\n${proc.output()}`); }
  return result;
}

/** Waits until the process has printed something that matches. Fails with its output when it ends first or takes
 *  longer than the limit. */
export async function untilOutput(proc: Started, pattern: RegExp, limitMs = 90_000): Promise<void> {
  let ended = false;
  void proc.exit.then(() => { ended = true; });
  const deadline = Date.now() + limitMs;
  while (!pattern.test(proc.output())) {
    if (ended) throw new Error(`the process ended before it printed ${pattern}:\n${proc.output()}`);
    if (Date.now() > deadline) throw new Error(`nothing printed matched ${pattern} within ${limitMs} ms:\n${proc.output()}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Is this the answer of the server itself? While a hosted demo prepares its data, the warm-up listener
 *  (api/hosted/warmup.ts) answers GET /api/health with 200 too, saying "starting". */
export async function isServerHealth(res: Response): Promise<boolean> {
  if (res.status !== 200) return false;
  try { return (await res.json() as { starting?: unknown }).starting !== true; } catch { return false; }
}

/** Waits until the server itself answers GET /api/health with 200 (not the warm-up listener). Fails with the process's
 *  output when it ends first or takes longer than the limit (a seed on a busy machine is slow, so the limit is
 *  generous). */
export async function untilListening(proc: Started, base: string, limitMs = 90_000): Promise<void> {
  let ended = false;
  void proc.exit.then(() => { ended = true; });
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    if (ended) throw new Error(`the process ended before it listened:\n${proc.output()}`);
    try { if (await isServerHealth(await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2_000) }))) return; } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no answer from ${base} within ${limitMs} ms:\n${proc.output()}`);
}

export type Answer = { status: number; text: string; json: Record<string, unknown> & { error?: { code: string; message: string } }; cookie: string };

/** A small HTTP client for a started server: JSON in and out, the portal's client header, redirects not followed. */
export function http(base: string) {
  const call = async (method: 'GET' | 'POST', url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> => {
    const res = await fetch(base + url, { method, redirect: 'manual', headers: { 'x-bioptime-client': 'web', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    let json: Answer['json'] = {};
    try { json = JSON.parse(text) as Answer['json']; } catch { /* not JSON: the text is the answer */ }
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]!).filter((c) => c.startsWith('bp_session=')).join('');
    return { status: res.status, text, json, cookie };
  };
  return {
    get: (url: string, headers?: Record<string, string>) => call('GET', url, undefined, headers),
    post: (url: string, body: unknown, headers?: Record<string, string>) => call('POST', url, body, headers),
  };
}

/** A private-file link for a file that does not exist, signed with this secret as api/domain/files.ts signs them. A
 *  server answers 404 NOT_FOUND when the secret is its TOKEN_SECRET and 403 LINK_EXPIRED when it is not, so the link
 *  shows which secret a running server uses without changing anything on it. */
export function fileLink(secret: string): string {
  const body = Buffer.from(JSON.stringify({ k: 'file', f: 'fil_00000000000000', u: 'usr_00000000000000', exp: Math.floor(Date.now() / 1000) + 300 })).toString('base64url');
  return `/api/files/download?token=${body}.${createHmac('sha256', secret).update(`file:${body}`).digest('base64url')}`;
}

/** Rows from a database file, read-only (for a server that has stopped). */
export function rows<T = Record<string, unknown>>(databasePath: string, sql: string, ...params: Array<string | number>): T[] {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try { return db.prepare(sql).all(...params) as T[]; } finally { db.close(); }
}

/** Every credential the repository publishes for the demo: the seed's constants, anything of their shape in README.md,
 *  seed.ts or passwords.ts (where the seed's passwords are written), and whatever the README prints in code type on a
 *  line that names a demo account. */
export function publishedCredentials(): string[] {
  const readme = fs.readFileSync(path.join(PLATFORM_ROOT, 'README.md'), 'utf8');
  const seed = ['seed.ts', 'passwords.ts'].map((file) => fs.readFileSync(path.join(API_ROOT, 'src', 'seed', file), 'utf8')).join('\n');
  const shaped = [...(readme + seed).matchAll(/Demo-[A-Za-z]+-\d{4}!/g)].map((m) => m[0]);
  const onAccountLines = readme.split('\n').filter((l) => l.includes('demo.bioptime.test')).flatMap((l) => [...l.matchAll(/`([^`\s]{10,200})`/g)].map((m) => m[1]!));
  return [...new Set([...Object.values(DEMO_PASSWORDS), DEMO_MFA_SECRET, ...shaped, ...onAccountLines])];
}

/** Stops every process this harness still has running and removes its temporary folders. Call it from after(). */
export async function cleanup(): Promise<void> {
  await Promise.all([...running].map((child) => new Promise<void>((resolve) => { child.once('exit', () => resolve()); child.kill('SIGKILL'); })));
  for (const dir of folders.splice(0)) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* already gone */ } }
}
