/* The environment of the local server process, built from an ALLOW LIST.

   The server merges its environment over its own defaults (apps/api/src/config.ts), so a stray HOST, TRUST_PROXY,
   OPEN_PREVIEW_WORKSPACES or DATABASE_PATH in a person's environment would change what the app runs. Nothing of the
   person's environment is therefore copied except the few names the operating system needs. Everything else the
   server needs comes from its desktop profile (apps/api/src/hosted/environment.ts): loopback only, the data paths
   under DATA_DIR, generated secrets, the built-in site, and the list of host names it answers to. No Electron here. */
'use strict';

/** What the system needs, and nothing else: where programs and temporary files live, the home folder, language and
 *  time zone. */
const PASSED_THROUGH = ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LANG', 'TZ'];

/** The server's environment. `parent` is the app's own environment; names are matched without regard to case on
 *  Windows (where PATH is usually spelled Path). `openWithoutSignIn: false` passes OPEN_PREVIEW=0, which makes every
 *  workspace ask for a sign-in; otherwise the profile opens them. */
function serverEnvironment(parent, platform, { port, dataDir, openWithoutSignIn }) {
  const env = {};
  const wanted = platform === 'win32' ? PASSED_THROUGH.map((n) => n.toUpperCase()) : PASSED_THROUGH;
  for (const [name, value] of Object.entries(parent || {})) {
    if (typeof value !== 'string' || value === '') continue;
    if (wanted.includes(platform === 'win32' ? name.toUpperCase() : name)) env[name] = value;
  }
  env.BIOPTIME_PROFILE = 'desktop';
  env.PORT = String(port);
  env.PUBLIC_ORIGIN = `http://127.0.0.1:${port}`;
  env.DATA_DIR = dataDir;
  if (openWithoutSignIn === false) env.OPEN_PREVIEW = '0';
  return env;
}

module.exports = { PASSED_THROUGH, serverEnvironment };
