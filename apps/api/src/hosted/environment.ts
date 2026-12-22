/* The environment of a hosted or desktop start (api/hosted.ts), worked out from what the operator set. Pure: it reads
   the environment it is given and a few probes, and returns the variables to set, the secrets to generate and notes
   for the log. It never proposes a value for a variable the operator set; an EMPTY value (or one of spaces only)
   counts as not set, because host dashboards save a blank field as an empty string. Only the real environment counts
   as "set": a .env file sits below the profile's own values, as it sits below the environment everywhere else
   (api/config.ts).

   Profile hosted: a public address on a free host. The published demo secrets and the README's administrator passwords
   must not work there, so secrets are generated, the staff demo helpers are off and the staff accounts are locked
   (api/hosted/prepare.ts). Profile desktop: one person's own computer, loopback only, everything open as on a laptop.
   Outside demo mode only the address, the data paths and the secrets are filled in. */
import path from 'node:path';
import { passwordSchema } from '@bioptime/domain';
import { DEMO_PASSWORDS } from '../seed/passwords.js';

export const PROFILES = ['hosted', 'desktop'] as const;
export type Profile = (typeof PROFILES)[number];

export const SECRET_NAMES = ['SESSION_SECRET', 'TOKEN_SECRET', 'PAYMENT_WEBHOOK_SECRET', 'LABSTACK_WEBHOOK_VALUE'] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

/** Secret values anyone can read in this public repository: the defaults of api/config.ts and the placeholders of
 *  .env.example. With one of them a forged report link opens a report without a session, so none stays in use. */
export const PUBLISHED_SECRETS: readonly string[] = [
  'demo-session-secret-not-for-production', 'demo-token-secret-not-for-production', 'demo-payment-webhook-secret', 'demo-webhook-value',
  'change-me-session-secret', 'change-me-token-secret', 'change-me-payment-webhook-secret', 'change-me-webhook-value',
];

/** The variable in which each hosting platform names the public address of a service, and how to read it: Render gives
 *  the whole address, Railway and Koyeb the host name, Fly the name of the app. */
const withScheme = (v: string): string => (/^https?:\/\//i.test(v) ? v : `https://${v}`);
const PLATFORM_ADDRESSES: ReadonlyArray<{ variable: string; address: (value: string) => string }> = [
  { variable: 'RENDER_EXTERNAL_URL', address: withScheme },
  { variable: 'RAILWAY_PUBLIC_DOMAIN', address: withScheme },
  { variable: 'FLY_APP_NAME', address: (v) => `https://${v}.fly.dev` },
  { variable: 'KOYEB_PUBLIC_DOMAIN', address: withScheme },
];

/** Folder settings whose empty value would resolve to apps/api itself (api/config.ts) and serve it: removed when empty. */
const FOLDERS_NEVER_EMPTY = ['WEBSITE_DIR', 'DASHBOARD_DIR', 'EXERCISE_MEDIA_DIR'];

export const HOSTED_PORT = '3000';
export const DESKTOP_PORT = '3817';
/** Private proxy hops only, never "true": with "true" a visitor chooses their own address through X-Forwarded-For. */
export const HOSTED_TRUST_PROXY = 'loopback,linklocal,uniquelocal';

export type Probes = {
  /** apps/api and the repository root, as api/config.ts derives them from its own file. */
  apiRoot: string;
  platformRoot: string;
  /** Does this folder exist? */
  isDir(folder: string): boolean;
  /** Does it exist, and can this process write to it? */
  isWritableDir(folder: string): boolean;
};

export type Plan = {
  /** null: BIOPTIME_PROFILE is not set, and nothing below applies. */
  profile: Profile | null;
  /** One clear line saying why the server must not start, or null. */
  refusal: string | null;
  /** BIOPTIME_MODE is demo once `set` is applied. */
  demo: boolean;
  /** Variables to set: none of them was set by the operator. */
  set: Record<string, string>;
  /** Variables to remove: set to an empty value, with no value of the profile's to put there. */
  unset: string[];
  /** Secrets to generate (api/hosted/secrets.ts): unset, empty, or still a published value. */
  generate: SecretName[];
  /** Where the data lives (absolute). */
  dataDir: string;
  /** Lock the seeded administrator and owner accounts: the hosted profile in demo mode. */
  lockStaff: boolean;
  /** DEMO_ADMIN_PASSWORD when the staff accounts are locked and it is set, else null. Never logged. */
  adminPassword: string | null;
  /** PREVIEW_GATE_PASSWORD is set: the preview gate asks every visitor for it before anything else is served. */
  gate: boolean;
  /** Human-readable notes for the log. No secret is ever named by value. */
  notes: string[];
};

const nothing = (refusal: string | null = null): Plan => ({ profile: null, refusal, demo: false, set: {}, unset: [], generate: [], dataDir: '', lockStaff: false, adminPassword: null, gate: false, notes: [] });

/** The origin an address names (scheme, host and port, no trailing slash), or null when it is not a plain http(s)
 *  address: a path, a query or a user name in a platform's variable means the value is not what it is taken for. */
function originOf(address: string): string | null {
  try {
    const url = new URL(address.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) return null;
    return url.origin;
  } catch { return null; }
}

/** Is this one of the demo passwords the README publishes? The lockdown exists so that none of them opens an
 *  administrator account, so none can be the operator's choice either. Compared as sign-in compares (NFKC). */
export function isPublishedPassword(password: string): boolean {
  return Object.values(DEMO_PASSWORDS).some((published) => published.normalize('NFKC') === password.normalize('NFKC'));
}

/** Why a hosted demo must not start as it is set up, or null. The staff lockdown keeps the README's passwords out of
 *  the administrator workspace; either of these settings lets a visitor in all the same, with no password at all.
 *  Behind the preview gate that is the operator's choice. Without the gate it lets the whole internet in, which is
 *  never an accident worth allowing. */
export function openAdminDoor(open: { workspaces: readonly string[]; staffHelpers: boolean }, gate: boolean): string | null {
  if (gate) return null;
  const remedy = 'or set PREVIEW_GATE_PASSWORD so that only people who know it reach the site';
  if (open.workspaces.includes('admin')) return `OPEN_PREVIEW_WORKSPACES lists admin, which opens the administrator workspace to anyone who has the address, with no password: take admin out of the list, ${remedy}`;
  if (open.staffHelpers) return `DEMO_STAFF_HELPERS=1 hands an administrator's reset link and authenticator code to anyone who has the address: set it to 0 or leave it unset, ${remedy}`;
  return null;
}

export function planEnvironment(env: Readonly<Record<string, string | undefined>>, probes: Probes): Plan {
  // a value that is empty, or holds only spaces, counts as not set
  const given = (name: string): string | undefined => (env[name]?.trim() ? env[name] : undefined);
  const profile = given('BIOPTIME_PROFILE')?.trim();
  if (profile === undefined) return nothing();
  if (profile !== 'hosted' && profile !== 'desktop') return nothing(`BIOPTIME_PROFILE=${profile} is not understood: set it to hosted or desktop, or leave it unset to start the server as it is`);
  const hosted = profile === 'hosted';
  const set: Record<string, string> = {};
  const notes: string[] = [];
  const fill = (name: string, value: string): void => { if (given(name) === undefined) set[name] = value; };

  // mode and address
  fill('BIOPTIME_MODE', 'demo');
  const mode = given('BIOPTIME_MODE') ?? 'demo';
  const demo = mode === 'demo';
  fill('HOST', hosted ? '0.0.0.0' : '127.0.0.1');
  const port = (given('PORT') ?? (hosted ? HOSTED_PORT : DESKTOP_PORT)).trim();
  fill('PORT', port);
  const platforms = hosted ? PLATFORM_ADDRESSES.filter((p) => given(p.variable) !== undefined) : [];
  if (given('PUBLIC_ORIGIN') === undefined) {
    let origin: string | null = null;
    for (const p of platforms) {
      origin = originOf(p.address(given(p.variable)!.trim()));
      if (origin) { notes.push(`PUBLIC_ORIGIN comes from ${p.variable}`); break; }
      notes.push(`${p.variable} does not hold a usable address and was ignored`);
    }
    if (!origin && hosted) notes.push(`no hosting platform named a public address: PUBLIC_ORIGIN is http://localhost:${port}; set PUBLIC_ORIGIN to the real address, or the links this server hands out point at localhost`);
    set.PUBLIC_ORIGIN = origin ?? (hosted ? `http://localhost:${port}` : `http://127.0.0.1:${port}`);
  }

  // data: one folder for the database, the uploads and the generated secrets. Trimmed like PORT: a space pasted
  // before or after the folder would otherwise send the data to another folder, unseen
  const dataDirGiven = given('DATA_DIR')?.trim();
  if (!hosted && dataDirGiven === undefined) return nothing('BIOPTIME_PROFILE=desktop needs DATA_DIR: the folder on this computer that keeps the demo data (the desktop app passes it)');
  const dataDir = dataDirGiven !== undefined ? path.resolve(probes.apiRoot, dataDirGiven) : probes.isWritableDir('/data') ? '/data' : path.join(probes.apiRoot, 'data');
  fill('DATABASE_PATH', path.join(dataDir, 'bioptime.sqlite'));
  fill('REPORTS_DIR', path.join(dataDir, 'reports'));
  fill('ASSETS_DIR', path.join(dataDir, 'assets'));
  fill('PRIVATE_FILES_DIR', path.join(dataDir, 'private'));

  // secrets: never a published value
  const generate = SECRET_NAMES.filter((name) => { const v = given(name); return v === undefined || PUBLISHED_SECRETS.includes(v.trim()); });
  const published = generate.filter((name) => given(name) !== undefined);
  if (published.length) notes.push(`${published.join(', ')}: the value set is published in the repository and is replaced by a generated one`);

  // a /data this server's user cannot write to (a host's disk or volume that belongs to the system's main user) is
  // passed over for the folder beside the program. Whenever that folder is used, the log says so, and when it cannot be
  // written either, the start is refused naming /data, the folder the operator gave the server
  const usesDataDir = generate.length > 0 || ['DATABASE_PATH', 'REPORTS_DIR', 'ASSETS_DIR', 'PRIVATE_FILES_DIR'].some((name) => name in set);
  if (dataDirGiven === undefined && dataDir !== '/data' && probes.isDir('/data') && usesDataDir) {
    const writable = probes.isWritableDir(dataDir) || (!probes.isDir(dataDir) && probes.isWritableDir(path.dirname(dataDir)));
    if (!writable) return nothing(`/data cannot be written to by this server's user, and neither can ${dataDir}, the folder used in its place: give that user write access to /data, or set DATA_DIR to a folder it can write to`);
    notes.push(`/data cannot be written to by this server's user, so the data is kept in ${dataDir} instead: give that user write access to /data to keep the data there`);
  }

  const gate = given('PREVIEW_GATE_PASSWORD') !== undefined;
  let adminPassword: string | null = null;
  if (!demo) {
    notes.push(`BIOPTIME_MODE=${mode}: only the address, the data folder and the secrets are prepared; nothing is seeded and no account is touched`);
  } else if (hosted) {
    // behind the platform's proxy, which connects from a private address; the portal is same-origin and the phone app
    // is native, so no other origin is trusted
    if (platforms.length) fill('TRUST_PROXY', HOSTED_TRUST_PROXY);
    else if (given('TRUST_PROXY') === undefined) notes.push('no hosting platform was recognised, so TRUST_PROXY stays unset: behind a proxy, set it to the proxy\'s address ranges, or all visitors share one rate limit');
    if (given('TRUST_PROXY')?.trim() === 'true') notes.push('TRUST_PROXY=true lets every visitor choose their own address (X-Forwarded-For) and escape the rate limits: name the proxy\'s address ranges instead');
    fill('CORS_ORIGINS', '');
    // the owner's decision for anything shared (15 November 2026): member and coach open without signing in, the
    // administrator workspace signs in, and no helper hands out a staff code or reset link
    fill('OPEN_PREVIEW', '1');
    fill('OPEN_PREVIEW_WORKSPACES', 'member,coach');
    fill('DEMO_STAFF_HELPERS', '0');
    // what the operator set of these three, read as api/config.ts reads it (it trims them): nothing may open the
    // administrator workspace to the whole internet
    const previewOn = (given('OPEN_PREVIEW') ?? '1').trim() === '1';
    const workspaces = previewOn ? (given('OPEN_PREVIEW_WORKSPACES') ?? 'member,coach').split(',').map((w) => w.trim()) : [];
    const door = openAdminDoor({ workspaces, staffHelpers: given('DEMO_STAFF_HELPERS')?.trim() === '1' }, gate);
    if (door) return nothing(door);
    // without spaces around it, as the preview password: a space pasted into a host's box with the password would
    // otherwise become part of it, unseen, and the password as the operator knows it would not sign in
    adminPassword = given('DEMO_ADMIN_PASSWORD')?.trim() ?? null;
    if (adminPassword !== null) {
      const checked = passwordSchema.safeParse(adminPassword);
      if (!checked.success) return nothing(`DEMO_ADMIN_PASSWORD was refused (${checked.error.issues[0]?.message ?? 'not a usable password'}): choose another, or leave it empty to keep administrator sign-in closed`);
      if (isPublishedPassword(adminPassword)) return nothing('DEMO_ADMIN_PASSWORD was refused (it is one of the demo passwords the README publishes): choose another, or leave it empty to keep administrator sign-in closed');
    }
  } else {
    // one person's own computer (owner decision, 30 October 2026: "remove the login for now from the app and the
    // website"); a web page in their browser must not reach the local server under another host name (DNS rebinding),
    // nor from another origin: the development origins the server trusts by default (localhost:5173 and :8081, with
    // credentials) would let any page served there open the administrator workspace and read what it answers. The
    // app's windows and the portal are same-origin and need none
    fill('ALLOWED_HOSTS', `127.0.0.1:${port},localhost:${port}`);
    fill('CORS_ORIGINS', '');
    fill('OPEN_PREVIEW', '1');
    if (given('DEMO_ADMIN_PASSWORD') !== undefined) notes.push('DEMO_ADMIN_PASSWORD is read by the hosted profile only: the administrator accounts keep the demo passwords here');
  }

  // the built-in site (apps/home): on a host when the real website folder is not beside the platform; on the desktop
  // always, and named there even when it is missing (the server then serves no site), because the default website
  // folder lies outside the installed program and must never be picked up from someone's computer
  if (demo && given('WEBSITE_DIR') === undefined) {
    const home = path.join(probes.platformRoot, 'apps', 'home');
    const realSite = path.resolve(probes.apiRoot, '../../../../drive'); // the default of WEBSITE_DIR in api/config.ts
    if (hosted && probes.isDir(realSite)) notes.push(`the website folder ${realSite} is served, not the built-in site`);
    else {
      if (probes.isDir(home) || !hosted) set.WEBSITE_DIR = home;
      if (!probes.isDir(home)) notes.push(`the built-in site folder ${home} is missing: the address / answers "Not found" (the workspaces still open at /login/client, /login/coach and /login/admin)`);
    }
  }
  const unset = FOLDERS_NEVER_EMPTY.filter((name) => env[name] !== undefined && given(name) === undefined && !(name in set));

  return { profile, refusal: null, demo, set, unset, generate, dataDir, lockStaff: hosted && demo, adminPassword, gate, notes };
}

/** A reason not to start that the operator can act on: printed as one line, without a stack trace. */
export class Refusal extends Error {}

/** What a start found and did, for the start-up block. */
export type StartFacts = {
  publicOrigin: string;
  databasePath: string;
  /** Demo mode: was the demo data seeded at this start (a first start), or was existing data kept? null outside demo mode. */
  seeded: boolean | null;
  /** Migrations applied to existing data at this start. */
  migrated: readonly string[];
  /** The workspaces that open without signing in (api/config.ts openPreviewWorkspaces). */
  openWorkspaces: readonly string[];
  /** The demo helpers hand out staff codes and reset links (api/config.ts demoStaffHelpers). */
  staffHelpers: boolean;
  /** How many administrator and owner accounts the lockdown found; null when it did not run. */
  staffAccounts: number | null;
  /** Secrets generated at this start, and where the generated ones are kept. */
  secretsCreated: readonly string[];
  secretsFile: string;
};

/** The start-up block: one line per fact, then the notes. No secret and no password is ever in it. */
export function startupLines(plan: Plan, facts: StartFacts): string[] {
  const inDataDir = path.dirname(facts.databasePath) === plan.dataDir;
  const lines = [
    `profile ${plan.profile} (${plan.demo ? 'demo mode' : 'not demo mode'})`,
    `public origin ${facts.publicOrigin}`,
    `data folder ${plan.dataDir}${inDataDir ? '' : ` (the database is ${facts.databasePath}, as DATABASE_PATH says)`}`,
  ];
  if (facts.seeded !== null) lines.push(facts.seeded ? 'data: fresh, the demo data was seeded at this start' : 'data: existing, kept as it was');
  if (facts.migrated.length) lines.push(`database updated: ${facts.migrated.length} migration${facts.migrated.length === 1 ? '' : 's'} applied (${facts.migrated.join(', ')})`);
  lines.push(`preview gate: ${plan.gate ? 'on' : 'off'}`);
  if (plan.demo) {
    lines.push(`open without signing in: ${facts.openWorkspaces.length ? facts.openWorkspaces.join(', ') : 'nothing'}`);
    if (!plan.lockStaff) lines.push('administrator sign-in: the demo passwords in the README (this computer only)');
    else if (facts.staffAccounts === 0) lines.push('administrator sign-in: closed (this database holds no seeded administrator account)');
    else if (plan.adminPassword !== null) lines.push('administrator sign-in: enabled, with the password in DEMO_ADMIN_PASSWORD and the authenticator key in the README');
    else lines.push('administrator sign-in: closed (the demo passwords in the README do not work here); set DEMO_ADMIN_PASSWORD to open it');
    if (plan.lockStaff && facts.openWorkspaces.includes('admin')) lines.push('warning: OPEN_PREVIEW_WORKSPACES lists admin, so everyone who passes the preview gate gets the administrator workspace without a password');
    if (plan.lockStaff && facts.staffHelpers) lines.push('warning: DEMO_STAFF_HELPERS is on, so everyone who passes the preview gate can get an administrator\'s reset link and authenticator code');
  }
  if (facts.secretsCreated.length) lines.push(`generated ${facts.secretsCreated.join(', ')} (kept in ${facts.secretsFile})`);
  return [...lines, ...plan.notes.map((n) => `note: ${n}`)];
}
