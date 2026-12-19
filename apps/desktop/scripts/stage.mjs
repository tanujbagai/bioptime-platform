/* Assembles what the desktop app ships beside its own code, and writes down what this build knows about itself.

   1. apps/desktop/payload/ (git-ignored) becomes a copy of the runtime tree, laid out as in the repository:

        apps/api/dist/server.mjs + migrations/   the server bundle (npm run api:bundle)
        apps/api/media/                          the exercise clips and posters
        apps/dashboard/dist/                     the portal (npm run dashboard:build)
        apps/home/                               the built-in site

      A build output that is missing is built with the repository's own script. A piece that is still missing
      afterwards stops the script with a message: an installer without its server must never be built. A build
      output older than its sources is used as it is, with a note saying so (the workflow always builds afresh).
      No node_modules, no .env file, no database and no log is ever copied.

   2. apps/desktop/build-info.json (git-ignored, packed into the app): the default server address of this build
      and the commit it was built from. The address comes from the environment variable BIOPTIME_API_BASE when it
      is not empty, else from the single line of release-server.txt at the repository root when that file exists
      and is not empty, else there is none and the app starts with the demo on the computer itself. An address
      that breaks the rule of lib/address.js stops the build.

   Usage: node scripts/stage.mjs [--no-build] [--root <repository>] [--out <payload folder>] [--info <json file>]
   The options exist for the tests (a made-up tree in a temporary folder); a normal build gives none. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { buildDefaultServer } = require('../lib/address.js');

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

class Stop extends Error {}

function options(argv) {
  const out = { build: true, root: path.resolve(desktop, '..', '..'), payload: path.join(desktop, 'payload'), info: path.join(desktop, 'build-info.json') };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i];
    const value = () => { if (i + 1 >= argv.length) throw new Stop(`${name} needs a value`); return path.resolve(argv[++i]); };
    if (name === '--no-build') out.build = false;
    else if (name === '--root') out.root = value();
    else if (name === '--out') out.payload = value();
    else if (name === '--info') out.info = value();
    else throw new Stop(`unknown option ${name}`);
  }
  return out;
}

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/** Names that never belong in an installer, wherever they turn up. */
const leftOut = (name) => name === 'node_modules' || name === '.git' || name === '.DS_Store' || name === 'Thumbs.db' || name.startsWith('.env') || /\.(sqlite|sqlite-wal|sqlite-shm|log)$/.test(name);

/** Copies a folder; returns { files, bytes }. Links are not followed: a tree with one in it is not what was built. */
function copyTree(from, to, count = { files: 0, bytes: 0 }) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (leftOut(entry.name)) continue;
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isSymbolicLink()) throw new Stop(`${source} is a link, which is not copied into the app`);
    if (entry.isDirectory()) copyTree(source, target, count);
    else if (entry.isFile()) { fs.copyFileSync(source, target); count.files++; count.bytes += fs.statSync(target).size; }
  }
  return count;
}

function listFiles(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(p, found); else found.push(p);
  }
  return found;
}

/** The time of the newest file under these paths (files or folders), 0 when there is none. */
function newestOf(paths) {
  let newest = 0;
  for (const p of paths) {
    if (isFile(p)) newest = Math.max(newest, fs.statSync(p).mtimeMs);
    else if (isDir(p)) for (const f of listFiles(p)) newest = Math.max(newest, fs.statSync(f).mtimeMs);
  }
  return newest;
}

/** Runs one of the repository's own build scripts, with its output shown. */
function build(root, script) {
  console.log(`[stage] ${script} has not been built: running "npm run ${script}" in ${root}`);
  try {
    execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', script], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  } catch (e) {
    throw new Stop(`"npm run ${script}" failed (${e.message.split('\n')[0]})`);
  }
}

function commitOf(root) {
  const given = (process.env.GITHUB_SHA || '').trim();
  if (/^[0-9a-f]{7,40}$/.test(given)) return given.slice(0, 12);
  try { return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || 'unknown'; } catch { return 'unknown'; }
}

function stage(opts) {
  const { root, payload } = opts;
  if (!isDir(path.join(root, 'apps'))) throw new Stop(`${root} is not the Bioptime repository (no apps folder)`);

  // the pieces: where each lies in the repository, the file that proves it is there, and the script that builds it
  const pieces = [
    { dir: 'apps/api/dist', proof: 'apps/api/dist/server.mjs', script: 'api:bundle', only: ['server.mjs', 'migrations'], sources: ['apps/api/src'] },
    { dir: 'apps/dashboard/dist', proof: 'apps/dashboard/dist/index.html', script: 'dashboard:build', sources: ['apps/dashboard/src', 'apps/dashboard/index.html', 'apps/dashboard/public'] },
    { dir: 'apps/api/media', proof: 'apps/api/media/exercises/manifest.json', script: null },
    { dir: 'apps/home', proof: 'apps/home/index.html', script: null },
  ];
  for (const piece of pieces) {
    if (isFile(path.join(root, piece.proof))) {
      const sources = (piece.sources || []).map((p) => path.join(root, p));
      if (newestOf(sources) > fs.statSync(path.join(root, piece.proof)).mtimeMs) {
        console.log(`[stage] NOTE: ${piece.proof} is older than ${piece.sources.join(', ')}: the app gets that older build unless "npm run ${piece.script}" runs first`);
      }
      continue;
    }
    if (piece.script && opts.build) build(root, piece.script);
    if (!isFile(path.join(root, piece.proof))) {
      throw new Stop(piece.script
        ? `${piece.proof} is missing${opts.build ? ` even after "npm run ${piece.script}"` : `: run "npm run ${piece.script}" in the repository first`}`
        : `${piece.proof} is missing: this checkout is incomplete`);
    }
  }

  // the default server address is checked before anything is copied: a wrong one must not leave a usable payload
  const releaseFile = path.join(root, 'release-server.txt');
  let server;
  try { server = buildDefaultServer(process.env.BIOPTIME_API_BASE, isFile(releaseFile) ? fs.readFileSync(releaseFile, 'utf8') : null); } catch (e) { throw new Stop(e.message); }

  fs.rmSync(payload, { recursive: true, force: true });
  let total = { files: 0, bytes: 0 };
  for (const piece of pieces) {
    const from = path.join(root, piece.dir);
    const to = path.join(payload, piece.dir);
    const before = total.files;
    if (piece.only) {
      // from the server's build folder only the bundle and its migrations: nothing else that may lie there
      for (const name of piece.only) {
        const source = path.join(from, name);
        if (isDir(source)) copyTree(source, path.join(to, name), total);
        else if (isFile(source)) { fs.mkdirSync(to, { recursive: true }); fs.copyFileSync(source, path.join(to, name)); total.files++; total.bytes += fs.statSync(source).size; }
        else throw new Stop(`${piece.dir}/${name} is missing: run "npm run ${piece.script}" in the repository again`);
      }
    } else {
      copyTree(from, to, total);
    }
    console.log(`[stage] ${piece.dir}: ${total.files - before} files`);
  }

  // what must be true of a payload the app can start from
  const all = listFiles(payload);
  const rel = (p) => path.relative(payload, p).split(path.sep).join('/');
  const has = (test) => all.some((p) => test(rel(p)));
  const must = [
    [fs.statSync(path.join(payload, 'apps/api/dist/server.mjs')).size > 100_000, 'apps/api/dist/server.mjs is too small to be the server bundle'],
    [has((p) => /^apps\/api\/dist\/migrations\/[^/]+\.sql$/.test(p)), 'apps/api/dist/migrations holds no .sql file'],
    [has((p) => /^apps\/dashboard\/dist\/assets\/[^/]+\.js$/.test(p)), 'apps/dashboard/dist/assets holds no script: the portal was not built'],
    [has((p) => /^apps\/api\/media\/exercises\/[^/]+\.mp4$/.test(p)), 'apps/api/media/exercises holds no clip'],
    [has((p) => /^apps\/api\/media\/exercises\/[^/]+\.jpg$/.test(p)), 'apps/api/media/exercises holds no poster'],
    [!all.some((p) => rel(p).split('/').some(leftOut)), 'a file that must never ship (node_modules, .env, a database or a log) is in the payload'],
  ];
  for (const [fine, message] of must) if (!fine) throw new Stop(message);

  const info = { defaultServer: server.origin, commit: commitOf(root) };
  fs.mkdirSync(path.dirname(opts.info), { recursive: true });
  fs.writeFileSync(opts.info, JSON.stringify(info, null, 1) + '\n');

  console.log(`[stage] payload: ${total.files} files, ${(total.bytes / 1e6).toFixed(1)} MB in ${payload}`);
  console.log(`[stage] built from commit ${info.commit}`);
  console.log(server.origin
    ? `[stage] default server: ${server.origin} (from ${server.source}); the app opens that server until its user chooses otherwise`
    : '[stage] default server: none; the app starts with the demo on the computer itself');
  return info;
}

try {
  stage(options(process.argv.slice(2)));
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  console.error(`[stage] STOPPED: ${e.message}`);
  process.exit(1);
}
