/* The claim a start lays on its database while it prepares the demo data (api/hosted/prepare.ts): a file beside the
   database, <database>.preparing, made only if it does not exist yet, that names the process. A second server started
   on the same data while the first is still preparing it finds the claim and refuses to start, in one line, touching
   nothing; without it the second start would delete the database the first one was building and serving.

   A claim whose process is gone was abandoned (the start was killed); so was one written on another computer, or in
   an earlier life of this container (the same process number as ours), or more than ten minutes ago (no preparation
   takes that long, and after a restart the number may belong to some other program). An abandoned claim is moved
   aside and replaced; of two starts that find it at the same moment only one can move it.

   One server per data folder is still the rule: two servers started on one folder after the preparation would both
   serve it. The desktop app holds a lock of its own, and a host runs one instance per disk. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Refusal } from './environment.js';

export type Holder = { pid: number; host: string; token: string };
export type Claim = {
  file: string;
  /** Is the claim still this start's? */
  isMine: () => boolean;
  /** Removes the claim, if it is still this start's. */
  release: () => void;
};

/** No preparation takes this long; an older claim was abandoned whatever its process number says. */
export const CLAIM_STALE_MS = 10 * 60 * 1000;

const errno = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;

/** The holder a claim file names, or null when it names none (empty, damaged, or not written by a start). */
export function readHolder(file: string): Holder | null {
  try {
    const h = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Holder> | null;
    if (h && Number.isSafeInteger(h.pid) && h.pid! > 0 && typeof h.host === 'string' && typeof h.token === 'string') return { pid: h.pid!, host: h.host, token: h.token };
  } catch { /* no such file, or not a claim */ }
  return null;
}

/** Is this claim held by a start that is still running on this computer? */
export function holderAlive(h: Holder, file: string): boolean {
  if (h.host !== os.hostname() || h.pid === process.pid) return false;
  try { if (Math.abs(Date.now() - fs.statSync(file).mtimeMs) > CLAIM_STALE_MS) return false; } catch { return false; }
  try { process.kill(h.pid, 0); return true; } catch (e) { return errno(e) === 'EPERM'; } // EPERM: it exists, under another user
}

/** Lays the claim on this database, or refuses the start in one line when a running start holds it. */
export async function claimData(databasePath: string): Promise<Claim> {
  const file = `${databasePath}.preparing`;
  const mine: Holder = { pid: process.pid, host: os.hostname(), token: randomBytes(8).toString('hex') };
  const text = `${JSON.stringify(mine)}\n`;
  const claim: Claim = {
    file,
    isMine: () => readHolder(file)?.token === mine.token,
    release: () => { if (claim.isMine()) fs.rmSync(file, { force: true }); },
  };
  const cannotWrite = (e: unknown) => new Refusal(`the folder of the database, ${path.dirname(file)}, cannot be written to (${(e as Error).message}): give the server a data folder it can write to (DATA_DIR)`);
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch (e) { throw cannotWrite(e); }
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.writeFileSync(file, text, { flag: 'wx' });
      return claim;
    } catch (e) {
      if (errno(e) !== 'EEXIST') throw cannotWrite(e);
    }
    // a start that has just made its file may not have written its name in it yet (a host that rations the processor
    // can pause a process between the two): give it two seconds before calling the claim abandoned
    let holder = readHolder(file);
    for (let waited = 0; !holder && waited < 2000 && fs.existsSync(file); waited += 100) { await sleep(100); holder = readHolder(file); }
    if (holder && holderAlive(holder, file)) throw new Refusal(`another Bioptime server (process ${holder.pid}) is preparing the data in ${path.dirname(file)}: let it finish, or stop it, then start this one again`);
    // abandoned: move it aside; whoever moves it may replace it
    const aside = `${file}.${mine.token}.abandoned`;
    try { fs.renameSync(file, aside); } catch (e) { if (errno(e) === 'ENOENT') continue; throw e; }
    const moved = readHolder(aside);
    if (moved && moved.token !== holder?.token && holderAlive(moved, aside)) {
      // another start replaced the abandoned claim between the look and the move: give it back, and leave it the data
      try { fs.writeFileSync(file, fs.readFileSync(aside), { flag: 'wx' }); } catch { /* a third start was quicker */ }
      fs.rmSync(aside, { force: true });
      throw new Refusal(`another Bioptime server (process ${moved.pid}) is preparing the data in ${path.dirname(file)}: let it finish, or stop it, then start this one again`);
    }
    fs.rmSync(aside, { force: true });
  }
  throw new Refusal(`the data in ${path.dirname(file)} could not be claimed for this start: another start keeps claiming it; start one server only`);
}
