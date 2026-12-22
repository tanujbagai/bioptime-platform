/* Builds the server into one file: apps/api/dist/server.mjs, from src/hosted.ts (the entry point for hosts and for the
   desktop app), with the SQL migrations copied beside it as dist/migrations, because the database code looks for them
   next to its own file. The result runs on Node 22.16 or later with nothing else: no node_modules, no TypeScript.

   The bundle finds the rest of the product from its own place, as the sources do (api/config.ts): keep it at
   <root>/apps/api/dist/server.mjs with apps/dashboard/dist, apps/home and apps/api/media where the repository has them.

   Usage, from the repository root:   npm run api:bundle
   Into another tree laid out the same way:   npm run api:bundle -- --outdir <root>/apps/api/dist
   The same without npm:   node apps/api/scripts/bundle.mjs --outdir <root>/apps/api/dist
   A relative folder is taken from where the command was typed. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function outdirFrom(args) {
  if (!args.length) return path.join(apiRoot, 'dist');
  const folder = args[0] === '--outdir' && args.length === 2 ? args[1] : args.length === 1 && args[0].startsWith('--outdir=') ? args[0].slice('--outdir='.length) : '';
  if (!folder) { console.error('usage: node scripts/bundle.mjs [--outdir <folder>]'); process.exit(2); }
  // npm run changes into apps/api before it starts this: a relative folder means where the command was typed
  return path.resolve(process.env.INIT_CWD || process.cwd(), folder);
}

/** Makes the target hold exactly the source's migrations: a migration left behind by an older build would be applied. */
function copyMigrations(from, to) {
  fs.mkdirSync(to, { recursive: true });
  if (fs.realpathSync(from) === fs.realpathSync(to)) return fs.readdirSync(from).filter((f) => f.endsWith('.sql')).length;
  const files = fs.readdirSync(from).filter((f) => f.endsWith('.sql')).sort();
  for (const old of fs.readdirSync(to)) if (old.endsWith('.sql') && !files.includes(old)) fs.unlinkSync(path.join(to, old));
  for (const f of files) fs.copyFileSync(path.join(from, f), path.join(to, f));
  return files.length;
}

const outdir = outdirFrom(process.argv.slice(2));
const outfile = path.join(outdir, 'server.mjs');
await build({
  absWorkingDir: apiRoot,
  entryPoints: ['src/hosted.ts'],
  outfile,
  bundle: true, // every dependency goes into the file; only Node's own modules stay outside
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: false, // a stack trace in a host's log should be readable
  // the CommonJS dependencies (fastify's) call require() for Node's modules, which an ES module does not have
  banner: { js: "import { createRequire as __bpCreateRequire } from 'node:module'; const require = __bpCreateRequire(import.meta.url);" },
  logLevel: 'warning',
});
const migrations = copyMigrations(path.join(apiRoot, 'src', 'db', 'migrations'), path.join(outdir, 'migrations'));
console.log(`${outfile}: ${fs.statSync(outfile).size} bytes, with ${migrations} migrations in ${path.join(outdir, 'migrations')}`);
