/* The folder settings of api/config.ts that the server serves from: WEBSITE_DIR (the website at /), DASHBOARD_DIR (the
   portal) and EXERCISE_MEDIA_DIR (the exercise clips). Relative paths resolve from apps/api, so an empty value used to
   resolve to apps/api itself, and the server then served its own source files as the website. An empty value, or one
   of spaces only (what a host's dashboard saves for a blank field), now counts as not set, from the environment and
   from an override alike, as it does under a profile (api/hosted/environment.ts). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { API_ROOT, loadConfig } from '../../src/config.js';

const FOLDERS = ['WEBSITE_DIR', 'DASHBOARD_DIR', 'EXERCISE_MEDIA_DIR'] as const;
const resolved = (c: ReturnType<typeof loadConfig>) => ({ WEBSITE_DIR: c.websiteDir, DASHBOARD_DIR: c.dashboardDir, EXERCISE_MEDIA_DIR: c.exerciseMediaDir });

/** Runs fn with these folder variables in the environment (undefined: not set), then puts the environment back. */
function withEnvironment<T>(values: Partial<Record<(typeof FOLDERS)[number], string>>, fn: () => T): T {
  const saved = FOLDERS.map((name) => [name, process.env[name]] as const);
  try {
    for (const name of FOLDERS) { if (values[name] === undefined) delete process.env[name]; else process.env[name] = values[name]; }
    return fn();
  } finally {
    for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
}

test('an empty or blank folder setting counts as not set, in the environment and in an override, and never names apps/api', () => {
  const unset = withEnvironment({}, () => resolved(loadConfig()));
  for (const value of Object.values(unset)) assert.notEqual(value, API_ROOT);
  for (const blank of ['', ' ', '  \t ']) {
    const fromEnvironment = withEnvironment({ WEBSITE_DIR: blank, DASHBOARD_DIR: blank, EXERCISE_MEDIA_DIR: blank }, () => resolved(loadConfig()));
    assert.deepEqual(fromEnvironment, unset, `the environment holds ${JSON.stringify(blank)}`);
    const fromOverride = withEnvironment({}, () => resolved(loadConfig({ WEBSITE_DIR: blank, DASHBOARD_DIR: blank, EXERCISE_MEDIA_DIR: blank })));
    assert.deepEqual(fromOverride, unset, `an override of ${JSON.stringify(blank)}`);
  }
});

test('a blank value does not hide a folder set elsewhere, and a folder that is set is used as before', () => {
  const site = path.resolve('/srv/site');
  // a blank override leaves the environment's folder in place
  assert.equal(withEnvironment({ WEBSITE_DIR: site }, () => loadConfig({ WEBSITE_DIR: '' }).websiteDir), site);
  // a blank environment value leaves an override's folder in place, and a relative folder resolves from apps/api
  assert.equal(withEnvironment({ DASHBOARD_DIR: ' ' }, () => loadConfig({ DASHBOARD_DIR: 'portal-build' }).dashboardDir), path.join(API_ROOT, 'portal-build'));
  assert.equal(withEnvironment({ EXERCISE_MEDIA_DIR: './clips' }, () => loadConfig().exerciseMediaDir), path.join(API_ROOT, 'clips'));
});
