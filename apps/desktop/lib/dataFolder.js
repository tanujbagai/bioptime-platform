/* Reset demo data: what is deleted from the data folder, and what is left alone.

   The local server keeps everything under one folder (<the app's own folder>/data): the database, the generated
   secrets and three folders of files. A reset removes exactly those names and then the folder itself when nothing
   else is in it. In the app's own folder that is the same as deleting the folder. The difference shows only when
   the app was pointed somewhere else (BIOPTIME_DESKTOP_USER_DATA) and a folder called "data" was already there
   with a person's own files in it: those are never touched. The smoke test fails when the server writes a name
   this list does not know, so the list cannot fall behind the server unnoticed. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

/** The names the server writes directly inside its data folder (apps/api/src/hosted/environment.ts and
 *  secrets.ts): the database with the files SQLite keeps beside it, the secrets, and the folders for reports,
 *  pictures and private files. */
function isServerData(name) {
  return name === 'hosted-secrets.json' || name === 'reports' || name === 'assets' || name === 'private' || /^bioptime\.sqlite([.-][a-z]+)?$/.test(name);
}

/** Sorts the names found in the folder into the ones a reset removes and the ones it keeps. */
function resetPlan(names) {
  const remove = [];
  const keep = [];
  for (const name of names) (isServerData(name) ? remove : keep).push(name);
  return { remove, keep };
}

/** Removes the server's data from `dir`. Returns { removed, kept, error }: `error` is null or one sentence, and the
 *  caller starts the server again either way (it prepares whatever is missing). A file that Windows still holds
 *  open for a moment after the server stopped is tried again for about two seconds. */
function resetDataFolder(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (e) {
    return { removed: [], kept: [], error: e && e.code === 'ENOENT' ? null : `the data folder could not be read (${e && e.message})` };
  }
  const { remove, keep } = resetPlan(names);
  const removed = [];
  for (const name of remove) {
    try {
      fs.rmSync(path.join(dir, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      removed.push(name);
    } catch (e) {
      return { removed, kept: keep, error: `"${name}" could not be deleted (${e && e.message})` };
    }
  }
  if (keep.length === 0) { try { fs.rmdirSync(dir); } catch { /* an empty folder left behind does no harm */ } }
  return { removed, kept: keep, error: null };
}

module.exports = { isServerData, resetPlan, resetDataFolder };
