/* The phone app and the start pages, last round before the hosted demo (December 2026). Each rule runs as it is where it
   can run without a phone or a browser (the app's plain rule files, the server's real answers); the rest is read as the
   app's own lines, in the style of appFitterify.test.ts (the app has no test runner of its own).
   - A preview door (a staff build on a server whose open preview opens that door's workspace) went to the home of
     whatever role was signed in: on the shared link, a member answer that arrived while the person was on the chooser,
     then the coach door, opened the member workspace with the coach door remembered (review APP-VF-02). Each door now
     leads to its own workspace (lib/openPreview previewDoorGoesHome).
   - The session such a door replaces stayed open on the server, held by nobody (an administrator's password session
     included): it is now ended with its own token, and a late 401 to a request that still carried it no longer ends the
     new session on the device (review X-C2). A sign-out whose fresh session a door chosen meanwhile overtook sent the
     person back to the chooser after that door had opened its workspace, or dropped the door's request: the sign-out now
     leaves the person where the newer choice led (review X-C3).
   - A hosted demo that is starting answers every API address with 503 STARTING; the Server screen took that for a
     working server ("Now using … Sign in again to continue.") while the first screen said "Service not reached"
     (HOST-R6, EXTRA-HOST-1). It now says that the server is starting. In builds where testers may change the server,
     "Service not reached" also says that a free server that was asleep takes a minute or two to wake up, and that the
     screen keeps trying meanwhile (it does: lib/auth looks again by itself).
   - A preview password typed without a user name saved no preview login at all, so the app met the gate with nothing
     and said it needed a password (HOST-R7): the gate's own page asks for the password alone. It now goes with the
     gate's default user name, bioptime; both fields empty still mean no preview login. The download page says so.
   - The workout player waited a fixed minute after any 429, while the log route counts per ten minutes: it now waits
     as long as the server's Retry-After says (lib/retryAfter, run here as it is against the server's real 429).
   And what the check of those found:
   - A sign-in form used over another session (the administrator form over a member session on the shared link) left
     that session open on the server, held by nobody; at the code step the app had already dropped it from the phone,
     because it read the server's 401 asking for the code as the end of the phone's session. A staff build now ends
     the session any new session replaces (lib/auth start), and a sign-in attempt's 401 leaves the phone's session as
     it is (review X-V2-2).
   - The cold start's check of the stored session acted on an answer that came after the session had changed: "Not
     available for your account … You are signed in as member" over an administrator's session, or another session
     opened in the place of the one a door had just opened. It now changes nothing then (review X-V2-1).
   - The book-a-test address step took an address, city or state of any length, which the server then refused at the
     last step: each field now stops where the server's booking does (review X-V2-4). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeApp, client, DEMO, DEMO_PASSWORDS, DEMO_MFA_SECRET } from '../helpers.js';
import { OPEN_PREVIEW_ACCOUNTS } from '../../src/auth/openPreview.js';
import { totpCode } from '../../src/lib/crypto.js';
import { openWarmUp } from '../../src/hosted/warmup.js';
import { freePort } from '../hostedHarness.js';

const PLATFORM = fileURLToPath(new URL('../../../../', import.meta.url));
const SRC = path.join(PLATFORM, 'apps/mobile/src');
const HOME = path.join(PLATFORM, 'apps/home');
const source = (rel: string): string => fs.readFileSync(path.join(SRC, rel), 'utf8');
/** Code without its comments (a comment may describe what is not done). */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
/** Every part is there, each after the one before. */
const inOrder = (s: string, parts: string[], what: string) => { let at = -1; for (const p of parts) { const next = s.indexOf(p, at + 1); assert.ok(next > at, `${what}: ${p}`); at = next; } };
/** One of the app's plain files (no imports), loaded as it is: a computed specifier keeps it out of the API's typecheck. */
const appModule = async (rel: string): Promise<any> => await import(pathToFileURL(path.join(SRC, rel)).href);
/** What the phone app sends with every request (lib/api.ts). */
const PHONE_APP = { accept: 'application/json', 'x-bioptime-client': 'mobile' };
/** The shared link's open preview: member and coach open without signing in, the administrator signs in. */
const HOSTED = { OPEN_PREVIEW: '1', OPEN_PREVIEW_WORKSPACES: 'member,coach', DEMO_STAFF_HELPERS: '0' };

let site: Awaited<ReturnType<typeof makeApp>>;
before(async () => { site = await makeApp({ env: { WEBSITE_DIR: HOME } }); });
after(async () => { await site.app.close(); site.db.close(); });

/* ---------- a preview door leads to its own workspace (APP-VF-02) ---------- */

type Door = 'member' | 'coach' | 'admin';
type DoorRules = { previewDoorGoesHome: (workspace: Door, role: string | null | undefined) => boolean; previewOpens: (config: unknown, workspace: Door) => boolean };

test('a staff build\'s preview door goes home only with a session of its own workspace; with another workspace\'s session it opens its own', async () => {
  const rules = await appModule('lib/openPreview.ts') as DoorRules;
  // the roles as lib/auth sorts them into workspaces, read from its own line
  const line = /export const WORKSPACE_OF_ROLE: Record<Role, Workspace> = (\{[^}]*\});/.exec(source('lib/auth.tsx'));
  assert.ok(line, 'lib/auth names the workspace of each role');
  const workspaceOf = new Function(`return ${line[1]};`)() as Record<string, Door>;
  assert.deepEqual(workspaceOf, { member: 'member', coach: 'coach', admin: 'admin', owner: 'admin' });
  const doors: Door[] = ['member', 'coach', 'admin'];
  for (const door of doors) {
    for (const role of Object.keys(workspaceOf)) assert.equal(rules.previewDoorGoesHome(door, role), workspaceOf[role] === door, `${door} door, a ${role} signed in`);
    for (const role of [null, undefined, '', 'client', 'Member', 'toString', '__proto__', 'constructor']) assert.equal(rules.previewDoorGoesHome(door, role), false, `${door} door, role ${String(role)}`);
  }
  // the case of the review, on the shared link: a member session on the device, then the coach door. The coach door
  // does not go home (it would be the member's); it asks for the coach workspace's session, which the server opens
  const config = { openPreview: true, openPreviewWorkspaces: ['member', 'coach'] };
  assert.equal(rules.previewOpens(config, 'coach'), true);
  assert.equal(rules.previewDoorGoesHome('coach', 'member'), false);
  assert.equal(rules.previewDoorGoesHome('member', 'member'), true);
  const hosted = await makeApp({ env: HOSTED });
  try {
    const phone = client(hosted.app);
    const member = await phone.post('/api/auth/open-preview', { workspace: 'member' }, PHONE_APP);
    assert.equal(member.status, 200);
    assert.equal((member.json.user as { email: string }).email, OPEN_PREVIEW_ACCOUNTS.member);
    phone.useBearer((member.json.session as { token: string }).token);
    // the coach door's request, sent as the app sends it: with the device's member session
    const coach = await phone.post('/api/auth/open-preview', { workspace: 'coach' }, PHONE_APP);
    assert.equal(coach.status, 200, 'the server opens the coach workspace over a member session');
    assert.deepEqual([(coach.json.user as { email: string; role: string }).email, (coach.json.user as { role: string }).role], [OPEN_PREVIEW_ACCOUNTS.coach, 'coach']);
    assert.equal(rules.previewDoorGoesHome('coach', (coach.json.user as { role: string }).role), true, 'then the coach door goes on to the coach home');
  } finally { await hosted.app.close(); hosted.db.close(); }

  // the door goes by that rule alone: every output that used to go by "someone is signed in" goes by "the session is
  // this door's own", and only the chooser (a server that opens some workspaces, nothing chosen yet) still asks whether
  // anyone is signed in at all
  const door = source('components/openPreview.tsx');
  const hook = code(door.slice(door.indexOf('export function usePreviewDoor('), door.indexOf('export type PreviewOffer')));
  inOrder(hook, ['const choose = opens && !user && previewWaitsForChoice(config, lastWorkspace);', 'const own = !!user && previewDoorGoesHome(workspace, user.role);',
    'if (!ready || !opens || choose || own || tried.current) return;', '}, [ready, opens, choose, own, previewError, open]);',
    'const waiting = opens && !choose && !own && (busy || (!tried.current && !previewError));', 'const failed = ready && opens && !choose && !own && !waiting;',
    'home: opens && own && user ? homeFor(user.role) : ready && choose ? CHOOSER : null,'], 'usePreviewDoor');
  assert.deepEqual(hook.split('\n').filter((l) => /\buser\b/.test(l)).map((l) => l.trim()), [
    'const { ready, config, user, openPreview, previewError, lastWorkspace } = useAuth();',
    'const choose = opens && !user && previewWaitsForChoice(config, lastWorkspace);',
    'const own = !!user && previewDoorGoesHome(workspace, user.role);',
    'home: opens && own && user ? homeFor(user.role) : ready && choose ? CHOOSER : null,',
  ], 'no other output goes by the session alone');
  // the rule file stays plain, and only the door asks this question
  assert.doesNotMatch(code(source('lib/openPreview.ts')), /\bimport\b|\brequire\b|process\.env/);
  const askers = ['components/openPreview.tsx', 'lib/auth.tsx', 'app/(auth)/choose.tsx', 'app/(auth)/sign-in.tsx', 'components/workspaceSignIn.tsx'].filter((f) => /\bpreviewDoorGoesHome\(/.test(code(source(f))));
  assert.deepEqual(askers, ['components/openPreview.tsx']);
});

/* ---------- the session a door replaces is ended (X-C2); a sign-out a door overtook leaves the person there (X-C3) ---------- */

test('a staff build\'s door that replaces another workspace\'s session ends that session on the server, and a late 401 to it does not end the new one', async () => {
  const hosted = await makeApp({ env: HOSTED });
  try {
    const ask = (method: 'GET' | 'POST', url: string, token?: string, body?: unknown) => hosted.app.inject({ method, url, payload: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...PHONE_APP, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) } });
    const tokenOf = (r: { statusCode: number; body: string; json: () => unknown }) => { assert.equal(r.statusCode, 200, r.body); return (r.json() as { session: { token: string } }).session.token; };
    const live = async (token: string) => (await ask('GET', '/api/auth/me', token)).statusCode;
    // what lib/api endSessionAt sends: POST /auth/logout to the server the request went to, with that session's own token
    const end = async (token: string) => { const r = await ask('POST', '/api/auth/logout', token, {}); assert.equal(r.statusCode, 200, r.body); };

    // a member session on the device, then the coach door: its request goes out with the member's token (lib/api sends
    // the device's token with every request), and the server opens the coach workspace without ending the member's
    const member = tokenOf(await ask('POST', '/api/auth/open-preview', undefined, { workspace: 'member' }));
    const coach = tokenOf(await ask('POST', '/api/auth/open-preview', member, { workspace: 'coach' }));
    assert.equal(await live(member), 200, 'the session the door replaced stays open on the server: only the app can end it');
    await end(member);
    assert.deepEqual([await live(member), await live(coach)], [401, 200], 'ended with its own token; the session kept on the device is not touched');
    // a request that still carried the replaced token and is answered after that: a 401 that lib/api would read as the
    // end of the device's session (anything but INVALID_CREDENTIALS), hence its check of the token each request carried
    const late = await ask('GET', '/api/me', member);
    assert.equal(late.statusCode, 401);
    assert.notEqual((late.json() as { error: { code: string } }).error.code, 'INVALID_CREDENTIALS');

    // the administrator signs in with a password and an authenticator code (the shared link opens no administrator
    // session by itself), then the member door replaces that session: it stays open too until the app ends it
    const admin = tokenOf(await ask('POST', '/api/auth/login', undefined, { email: DEMO.admin, password: DEMO_PASSWORDS.admin, workspace: 'admin', mfaCode: totpCode(DEMO_MFA_SECRET) }));
    const priya = tokenOf(await ask('POST', '/api/auth/open-preview', admin, { workspace: 'member' }));
    assert.equal(await live(admin), 200, 'the administrator session the member door replaced stays open on the server');
    await end(admin);
    assert.deepEqual([await live(admin), await live(priya)], [401, 200]);
  } finally { await hosted.app.close(); hosted.db.close(); }

  // lib/auth: a kept answer's session goes through start(), which reads the token on the device before its last checks
  // and, once the answer's own is stored, ends a different one at the server the request went to (a staff build only:
  // the client app reads none; X-V2-2 moved this from openPreview into start(), for every new session)
  const auth = source('lib/auth.tsx');
  const open = code(auth.slice(auth.indexOf('const openPreview = useCallback(('), auth.indexOf('}, [start, rememberWorkspace, readConfig]);')));
  inOrder(open, ['r = await post<Session>(OPEN_PREVIEW_PATH, { workspace });', 'keepPreviewAnswer(wanted);', 'const u = await start(r, from, wanted);', 'void rememberWorkspace(workspace);', '} catch (e) {'], 'openPreview');
  assert.doesNotMatch(open, /\bloadToken\(/, 'start() reads the token it replaces');
  const start = code(auth.slice(auth.indexOf('const start = useCallback('), auth.indexOf('}, [setSession]);')));
  inOrder(start, ['await clearCache();', 'const replaced = STAFF_APP ? await loadToken() : null;', 'keepSessionFrom(from);', 'keepPreviewAnswer(wanted);', 'if (r.session?.token) await setToken(r.session.token);',
    'if (replaced && r.session?.token && replaced !== r.session.token) void endSessionAt(from, replaced);', 'setSession(r.user, r.permissions ?? []);', 'return r.user;'], 'start');
  assert.deepEqual(code(auth).split('\n').filter((l) => /\bendSessionAt\(/.test(l)).map((l) => l.trim()), [
    'if (replaced && r.session?.token && replaced !== r.session.token) void endSessionAt(from, replaced);',
    'if (STAFF_APP && previewOvertaken(e) && r?.session?.token) void endSessionAt(from, r.session.token);',
  ], 'the session a kept answer replaced, and a dropped answer\'s own: nothing else is ended this way');
  // lib/api: each answer keeps the token its request carried, and in a staff build a 401 ends the device's session only
  // when it answered that session's own token; the client app reads every such 401 as before
  const api = source('lib/api.ts');
  inOrder(api, ['const sentWith = new WeakMap<Response, string | null>();', 'async function send(', 'const sent = token ?? null;', 'if (sent) headers.Authorization = `Bearer ${sent}`;',
    'const res = await fetch(url, {', 'sentWith.set(res, sent);', 'return res;', 'async function refused(', 'const deadSession = res.status === 401 &&',
    'const forHeldSession = !STAFF_APP || (sentWith.get(res) === token && !signInAnswers.has(res));', 'if (deadSession && token && forHeldSession) { await setToken(null); await clearCache(); onUnauthorised?.(); }'], 'lib/api');
  assert.equal((code(api).match(/\bsentWith\b/g) ?? []).length, 3, 'made, set once, read once');
  assert.doesNotMatch(code(api), /if \(deadSession && token\) \{/);
});

type Requests<T> = { ask: (workspace: Door, send: (wanted: () => boolean) => Promise<T>) => Promise<T>; drop: (keep?: Door) => void };

test('a sign-out whose fresh session a door overtook ends the session left, keeps the door\'s request and leaves the person where the door led', async () => {
  // the requests as lib/auth makes them, run as they are (lib/openPreview previewRequests). On a server that opens all
  // three workspaces the coach signs out (its fresh coach session is asked for), goes back to the chooser and picks the
  // administrator door before that answer comes: rememberWorkspace drops the sign-out's request, the door sends its own
  const { previewRequests } = await appModule('lib/openPreview.ts') as { previewRequests: <T>() => Requests<T> };
  const walk = async (doorFirst: boolean, plainDrop: boolean) => {
    const requests = previewRequests<string>();
    const answer: Partial<Record<Door, (v: string) => void>> = {};
    const send = (w: Door) => (wanted: () => boolean) => new Promise<string>((resolve, reject) => { answer[w] = (v) => (wanted() ? resolve(v) : reject(new Error('dropped'))); });
    const outcome = (p: Promise<string>) => p.then((v) => v, (e: Error) => e.message);
    requests.drop('coach'); const signOut = outcome(requests.ask('coach', send('coach')));
    requests.drop('admin'); const door = outcome(requests.ask('admin', send('admin')));
    if (doorFirst) { answer.admin!('owner session'); answer.coach!('coach session'); }
    else { answer.coach!('coach session'); if (plainDrop) requests.drop(); answer.admin!('owner session'); }
    return [await signOut, await door];
  };
  // the sign-out's answer is dropped either way; the door's is kept in both orders, unless the sign-out then drops
  // everything as a plain sign-out does (what it did before, when its own answer came first)
  assert.deepEqual(await walk(false, false), ['dropped', 'owner session']);
  assert.deepEqual(await walk(true, false), ['dropped', 'owner session']);
  assert.deepEqual(await walk(false, true), ['dropped', 'dropped']);

  // lib/auth signOut: overtaken, it ends the session left (no token: the person is signed out of it) and returns
  // PREVIEW_OVERTAKEN before the plain sign-out's drop, so the door's request goes on; nothing else is asked or shown
  const auth = source('lib/auth.tsx');
  const out = code(auth.slice(auth.indexOf('const signOut = useCallback('), auth.indexOf('}, [setUser, openPreview]);')));
  inOrder(out, ['const signOut = useCallback(async (): Promise<User | null | typeof PREVIEW_OVERTAKEN> => {', "try { await api('POST', '/auth/logout', {}); }", 'await setToken(null);', 'try { return await openPreview(again); }', 'catch (e) {',
    'if (previewOvertaken(e)) { if (!hasToken()) setUser(null); return PREVIEW_OVERTAKEN; }', 'else if (!previewWithdrawn(e)) {', 'if (STAFF_APP) requests.current?.drop();', 'setChosenSignOut(true);', 'setUser(null);', 'return null;'], 'signOut');
  assert.equal((out.match(/\bPREVIEW_OVERTAKEN\b/g) ?? []).length, 2, 'the type and that one return');
  assert.ok(auth.includes("export const PREVIEW_OVERTAKEN = 'PREVIEW_OVERTAKEN';"));
  assert.ok(auth.includes('signOut: () => Promise<User | null | typeof PREVIEW_OVERTAKEN>;'));
  // the callers do not move the person then; otherwise they go where they went before (a fresh session's home, or the
  // chooser and the member sign-in). They are the only ones
  const files = (fs.readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
  assert.deepEqual(files.filter((f) => /\bsignOut\(\)\.then\(/.test(code(source(f)))).sort(), ['components/workspaceMore.tsx', 'screens/profile/Settings.tsx']);
  assert.ok(source('components/workspaceMore.tsx').includes('void signOut().then((next) => { if (next !== PREVIEW_OVERTAKEN) router.replace(next ? homeFor(next.role) : CHOOSER); });'));
  assert.ok(source('screens/profile/Settings.tsx').includes("void signOut().then((next) => { if (next !== PREVIEW_OVERTAKEN) router.replace(next ? homeFor(next.role) : '/(auth)/sign-in'); });"));
  // the person's door: it waits for its own request (no session of its workspace yet) and goes home once it is in
  const door = code(source('components/openPreview.tsx'));
  inOrder(door, ['const own = !!user && previewDoorGoesHome(workspace, user.role);', 'const waiting = opens && !choose && !own && (busy || (!tried.current && !previewError));', 'home: opens && own && user ? homeFor(user.role) : ready && choose ? CHOOSER : null,'], 'usePreviewDoor');
});

/* ---------- a sign-in form used over a session ends it (X-V2-2); a late cold-start check changes nothing (X-V2-1) ---------- */

test('a staff build ends the session any new session replaces on the device, a sign-in form\'s included, and a sign-in attempt\'s 401 keeps the device\'s session until then', async () => {
  const ask = (app: Awaited<ReturnType<typeof makeApp>>['app'], method: 'GET' | 'POST', url: string, token?: string, body?: unknown) => app.inject({ method, url, payload: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...PHONE_APP, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  const tokenOf = (r: { statusCode: number; body: string; json: () => unknown }) => { assert.equal(r.statusCode, 200, r.body); return (r.json() as { session: { token: string } }).session.token; };
  const codeOf = (r: { json: () => unknown }) => (r.json() as { error?: { code?: string } }).error?.code;
  // the shared link: a member session on the device, then the administrator form over it. Every request carries the
  // device's token (lib/api), the sign-in's too. The server asks for the code with a 401 that is not
  // INVALID_CREDENTIALS (which lib/api read as the end of the device's session), refuses a wrong code the same way, and
  // signs the administrator in, all without ending the member session: only the app can end it
  const hosted = await makeApp({ env: HOSTED });
  try {
    const live = async (token: string) => (await ask(hosted.app, 'GET', '/api/auth/me', token)).statusCode;
    const member = tokenOf(await ask(hosted.app, 'POST', '/api/auth/open-preview', undefined, { workspace: 'member' }));
    const login = { email: DEMO.admin, password: DEMO_PASSWORDS.admin, workspace: 'admin' };
    const needCode = await ask(hosted.app, 'POST', '/api/auth/login', member, login);
    assert.deepEqual([needCode.statusCode, codeOf(needCode)], [401, 'MFA_REQUIRED']);
    const wrongCode = await ask(hosted.app, 'POST', '/api/auth/login', member, { ...login, mfaCode: totpCode(DEMO_MFA_SECRET) === '000000' ? '111111' : '000000' });
    assert.deepEqual([wrongCode.statusCode, codeOf(wrongCode)], [401, 'MFA_INVALID']);
    assert.equal(await live(member), 200, 'a sign-in attempt\'s 401 says nothing of the session the device holds');
    const admin = tokenOf(await ask(hosted.app, 'POST', '/api/auth/login', member, { ...login, mfaCode: totpCode(DEMO_MFA_SECRET) }));
    assert.equal(await live(member), 200, 'the session the sign-in replaced stays open on the server');
    assert.equal((await ask(hosted.app, 'POST', '/api/auth/logout', member, {})).statusCode, 200);
    assert.deepEqual([await live(member), await live(admin)], [401, 200], 'ended with its own token; the new one is not touched');
  } finally { await hosted.app.close(); hosted.db.close(); }
  // a server whose preview opens the member workspace only: the coach form (no code) over a member session, the same
  const memberOnly = await makeApp({ env: { OPEN_PREVIEW: '1', OPEN_PREVIEW_WORKSPACES: 'member' } });
  try {
    const member = tokenOf(await ask(memberOnly.app, 'POST', '/api/auth/open-preview', undefined, { workspace: 'member' }));
    const coach = tokenOf(await ask(memberOnly.app, 'POST', '/api/auth/login', member, { email: DEMO.coach, password: DEMO_PASSWORDS.coach, workspace: 'coach' }));
    assert.equal((await ask(memberOnly.app, 'GET', '/api/auth/me', member)).statusCode, 200);
    assert.equal((await ask(memberOnly.app, 'POST', '/api/auth/logout', member, {})).statusCode, 200);
    assert.deepEqual([(await ask(memberOnly.app, 'GET', '/api/auth/me', member)).statusCode, (await ask(memberOnly.app, 'GET', '/api/auth/me', coach)).statusCode], [401, 200]);
  } finally { await memberOnly.app.close(); memberOnly.db.close(); }

  // lib/auth: every new session goes through start() (the open preview, the sign-in forms with or without the code,
  // registration, Google or Apple and its finish step), and start() alone stores a new session's token. In a staff
  // build it ends the one that token replaces (the order is pinned in the X-C2 test above)
  const auth = code(source('lib/auth.tsx'));
  assert.deepEqual(auth.match(/await start\(r, from(?:, wanted)?\);/g), ['await start(r, from, wanted);', 'await start(r, from);', 'await start(r, from);', 'await start(r, from);', 'await start(r, from);']);
  for (const [from, to] of [['const signIn = useCallback(', '}, [start, rememberWorkspace]);'], ['const register = useCallback(', '}, [start, rememberWorkspace]);'], ['const socialSignIn = useCallback(', '}, [start, rememberWorkspace]);'], ['const finishSocialSignUp = useCallback(', '}, [start, rememberWorkspace]);']]) {
    const body = auth.slice(auth.indexOf(from), auth.indexOf(to, auth.indexOf(from)));
    inOrder(body, ['const from = signInServer();', 'await post<', 'await start(r, from);'], from);
  }
  assert.equal((auth.match(/\bsetToken\(r\.session\.token\)/g) ?? []).length, 1, 'start() alone stores a new session\'s token');
  assert.equal((auth.match(/\bloadToken\(\)/g) ?? []).length, 4, 'start()\'s read of the token it replaces, and the cold-start check\'s three (the test below)');
  // lib/api: a sign-in attempt's answer is marked when it comes (POST /auth/login, the forms' one route), and in a staff
  // build its 401 never ends the session the device holds; the client app reads it as before
  const api = code(source('lib/api.ts'));
  inOrder(api, ['const signInAnswers = new WeakSet<Response>();', 'async function send(', 'sentWith.set(res, sent);', "if (method === 'POST' && path === '/auth/login') signInAnswers.add(res);", 'return res;',
    'async function refused(', 'const forHeldSession = !STAFF_APP || (sentWith.get(res) === token && !signInAnswers.has(res));'], 'lib/api');
  assert.equal((api.match(/\bsignInAnswers\b/g) ?? []).length, 3, 'made, added to once, read once');
  const all = (fs.readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
  assert.deepEqual(all.filter((f) => /['"`]\/auth\/login['"`]/.test(code(source(f)))).sort(), ['lib/api.ts', 'lib/auth.tsx'], 'the sign-in forms send their attempts through lib/auth signIn alone');
});

test('a staff build\'s cold-start check changes nothing when its answer comes after the device\'s session changed (a sign-in, a door, a sign-out)', async () => {
  // the server: a late GET /auth/me for the session a newer one replaced answers for that older session: 200 naming its
  // own account while it is still open, a 401 (not INVALID_CREDENTIALS) once the app has ended it
  const hosted = await makeApp({ env: HOSTED });
  try {
    const ask = (method: 'GET' | 'POST', url: string, token?: string, body?: unknown) => hosted.app.inject({ method, url, payload: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...PHONE_APP, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) } });
    const opened = await ask('POST', '/api/auth/open-preview', undefined, { workspace: 'member' });
    const member = (opened.json() as { session: { token: string } }).session.token;
    const admin = await ask('POST', '/api/auth/login', member, { email: DEMO.admin, password: DEMO_PASSWORDS.admin, workspace: 'admin', mfaCode: totpCode(DEMO_MFA_SECRET) });
    assert.equal(admin.statusCode, 200);
    const late = await ask('GET', '/api/auth/me', member);
    assert.deepEqual([late.statusCode, (late.json() as { user: { role: string } }).user.role], [200, 'member'], 'a late answer names the account the device no longer holds');
    await ask('POST', '/api/auth/logout', member, {});
    const ended = await ask('GET', '/api/auth/me', member);
    assert.equal(ended.statusCode, 401);
    assert.notEqual((ended.json() as { error: { code: string } }).error.code, 'INVALID_CREDENTIALS');
  } finally { await hosted.app.close(); hosted.db.close(); }

  // lib/auth checkSession: the token the check reads is `t`; its answer is looked at only while the device still holds
  // `t`. The two checks are read from their own lines and run here as they are: an answer is set aside once the device
  // holds another session (or, for a 200, none); a refusal with no token left goes on as before (its own 401 ended the
  // session: nobody is signed in), and so does everything in the client app
  const auth = code(source('lib/auth.tsx'));
  const check = auth.slice(auth.indexOf('const checkSession = useCallback('), auth.indexOf('}, [setSession, readConfig, leaveOldServer, nobodySignedIn]);'));
  inOrder(check, ['const t = await loadToken();', 'if (!t) { await nobodySignedIn(c); return; }', "const r = await get<{ user: User; permissions?: string[] }>('/auth/me');", 'if (STAFF_APP && await loadToken() !== t) return;',
    "if (!STAFF_APP && r.user.role !== 'member') {", 'if (readyRef.current && !userRef.current) setResumed(true);', 'setSession(r.user, r.permissions ?? []); setOffline(false);',
    'catch (e) {', 'if (STAFF_APP && ((await loadToken()) ?? t) !== t) return;', 'if (e instanceof ApiError && e.status === 401) await nobodySignedIn(c); else if (e instanceof ApiError && e.offline) setOffline(true);'], 'checkSession');
  // nothing acts on the answer before its check: the check is the first line after the request
  assert.match(check, /const r = await get<\{ user: User; permissions\?: string\[\] \}>\('\/auth\/me'\);\n\s*if \(STAFF_APP && await loadToken\(\) !== t\) return;\n/);
  assert.match(check, /catch \(e\) \{\n\s*if \(STAFF_APP && \(\(await loadToken\(\)\) \?\? t\) !== t\) return;\n/);
  const answered = /if \((STAFF_APP && await loadToken\(\) !== t)\) return;/.exec(check)![1];
  const refusedCheck = /if \((STAFF_APP && \(\(await loadToken\(\)\) \?\? t\) !== t)\) return;/.exec(check)![1];
  const setAside = (expr: string) => new Function('STAFF_APP', 'loadToken', 't', `return (async () => (${expr}))();`) as (staff: boolean, load: () => Promise<string | null>, t: string) => Promise<boolean>;
  const run = async (expr: string, staff: boolean, now: string | null) => setAside(expr)(staff, async () => now, 'held');
  for (const staff of [true, false]) {
    assert.deepEqual([await run(answered, staff, 'held'), await run(answered, staff, 'newer'), await run(answered, staff, null)], staff ? [false, true, true] : [false, false, false], `a 200, staff ${staff}`);
    assert.deepEqual([await run(refusedCheck, staff, 'held'), await run(refusedCheck, staff, 'newer'), await run(refusedCheck, staff, null)], staff ? [false, true, false] : [false, false, false], `a refusal, staff ${staff}`);
  }
});

/* ---------- a hosted demo that is starting or asleep (HOST-R6, EXTRA-HOST-1) ---------- */

test('the Server screen says a hosted demo is starting when its warm-up answers, and "Service not reached" tells testers that a free server wakes up while the app keeps trying', async () => {
  // the warm-up's real answer to the app's first question, as the app sends it
  const port = await freePort();
  const warm = await openWarmUp({ host: '127.0.0.1', port });
  let status = 0;
  let body: unknown = null;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/public/config`, { headers: PHONE_APP });
    status = r.status;
    body = await r.json();
  } finally { await warm.close(); }
  assert.equal(status, 503);
  const answered = (body as { error?: { code?: unknown } }).error?.code;
  assert.equal(typeof answered, 'string', 'the API\'s own error shape: the app reads it as the server\'s answer, not as "not reached"');

  // lib/api.ts reads it as before (not changed here): the server's own error body is never "not reached", and a 503 with
  // a code of its own is not a server that is missing, so the Server screen's catch gets ApiError(503, STARTING)
  const api = source('lib/api.ts');
  inOrder(api, ['function notFromServer(res: Response, json: unknown, text: string): boolean {', 'if (isApiErrorBody(json)) return false;'], 'notFromServer');
  assert.ok(api.includes('return e instanceof ApiError && e.code !== PREVIEW_GATE && (e.offline || (e.status >= 500 && e.code === `HTTP_${e.status}`));'));
  // the Server screen: the gate's refusal and no answer first, as before; then the warm-up, by the code it answers with
  const server = source('app/settings/server.tsx');
  assert.ok(server.includes(`const SERVER_STARTING = '${String(answered)}';`), 'the screen names the code the warm-up answers with');
  inOrder(server, [
    "let check: { kind: 'info' | 'error'; text: string } = { kind: 'info', text: `Now using ${asked}. Sign in again to continue.` };",
    "if (e instanceof ApiError && (e.code === PREVIEW_GATE || e.offline)) check = { kind: 'error', text: e.code === PREVIEW_GATE ? e.message : `${asked} could not be reached. Check the address and the connection.` };",
    "else if (e instanceof ApiError && e.code === SERVER_STARTING) check = { kind: 'info', text: `Now using ${asked}. The server is starting, which takes about a minute. The first screen keeps trying until the server is ready.` };",
    'if (serverUnreachable(e)) await findServer(true);', 'await refresh();', 'setMsg(check);',
  ], 'apply');
  assert.equal((code(server).match(/\bSERVER_STARTING\b/g) ?? []).length, 2, 'named once, read once');

  // "the first screen keeps trying" holds: the settings read counts any answer but the gate's as "not reached", and
  // while nothing answers and nobody is signed in, lib/auth looks again after 3, 5 and 8 s and then every 15 s
  const auth = source('lib/auth.tsx');
  inOrder(auth, ["if (e instanceof ApiError && e.code === PREVIEW_GATE) { setOffline(false); setPreviewLocked(e.message); lastRead.current = 'gate'; }", "else { setOffline(true); setPreviewLocked(null); lastRead.current = 'unreached'; onUnreached.current?.(); }"], 'readConfig');
  assert.ok(auth.includes('const RETRY_MS = [3000, 5000, 8000, 15000];'));
  inOrder(auth, ['if (!ready || user || !offline) return;', 'if (!refreshing.current) { try { await refreshRef.current(PROBE_MS); } catch { /* the next look */ } }', 'if (live) look();'], 'the quiet looks');

  // both "Service not reached" notices (the chooser and the coach and administrator sign-ins; the member sign-in, in
  // both builds) say it, in builds where testers may change the server only, and in the same words
  const WAKING = ' A free server that was asleep takes a minute or two to wake up; this screen keeps trying meanwhile. On a phone, enter the shared link and its preview login on the Server screen.';
  for (const file of ['components/serverNotice.tsx', 'flow/auth/ServerNoticeFx.tsx']) {
    const notice = source(file);
    assert.ok(notice.includes(`Nothing answered at the configured server. Sign-in will not work until it does.{SERVER_OVERRIDE_ALLOWED ? '${WAKING}' : ''}`), file);
    assert.equal(notice.split('takes a minute or two to wake up').length - 1, 1, `${file}: said once, in the notice`);
  }
});

/* ---------- a preview password typed alone goes with the gate's user name (HOST-R7) ---------- */

type LoginRule = { PREVIEW_GATE_DEFAULT_USER: string; previewLoginUser: (user: string, password: string) => string };

test('a preview password typed without a user name goes with the gate\'s default user name, bioptime; both empty still mean no preview login', async () => {
  const rule = await appModule('lib/previewLogin.ts') as LoginRule;
  assert.doesNotMatch(code(source('lib/previewLogin.ts')), /\bimport\b|\brequire\b|process\.env/, 'plain: it runs here as it is');
  assert.equal(rule.PREVIEW_GATE_DEFAULT_USER, 'bioptime');
  const cases: Array<[string, string, string]> = [
    ['', 'made-up-gate-word', 'bioptime'], ['   ', 'made-up-gate-word', 'bioptime'], ['', ' ', 'bioptime'],
    ['bioptime', 'made-up-gate-word', 'bioptime'], [' tester ', 'made-up-gate-word', 'tester'], ['tester', '', 'tester'],
    ['', '', ''], ['  ', '', ''],
  ];
  for (const [user, password, saved] of cases) assert.equal(rule.previewLoginUser(user, password), saved, JSON.stringify([user, password]));

  // what the gate makes of it, with its operator's password and no user name of their own (PREVIEW_GATE_USER unset)
  const password = 'made-up gate password';
  const header = (user: string) => `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`; // lib/config: Basic base64(user:password)
  const gated = await makeApp({ env: { PREVIEW_GATE_PASSWORD: password } });
  try {
    const ask = (extra: Record<string, string>) => gated.app.inject({ method: 'GET', url: '/api/public/config', headers: { ...PHONE_APP, ...extra } });
    const alone = await ask({ 'x-bioptime-gate': header(rule.previewLoginUser('', password)) });
    assert.equal(alone.statusCode, 200, 'the password typed alone now lets the app in');
    assert.equal((alone.json() as { mode?: string }).mode, 'demo');
    // before: nothing was saved, so nothing was sent, and the app was told to enter a preview password
    const nothing = await ask({});
    assert.equal(nothing.statusCode, 401);
    assert.match(String(nothing.headers['www-authenticate']), /^Basic\b/);
    // a user name left empty would not have done either
    const empty = await ask({ 'x-bioptime-gate': header('') });
    assert.deepEqual([empty.statusCode, (empty.json() as { error: { code: string } }).error.code], [401, 'GATE_CREDENTIALS']);
  } finally { await gated.app.close(); gated.db.close(); }

  // lib/config saves what the rule gives, for the address's origin only; both fields empty remove the saved login
  const config = source('lib/config.ts');
  assert.ok(config.includes("import { previewLoginUser } from './previewLogin';"));
  inOrder(config, ['export async function setGateCredentials(address: string | null, user: string, password: string): Promise<void> {', 'const origin = address ? originOf(address) : null;', 'const u = previewLoginUser(user, password);',
    'if (origin && u) {', 'if (password) next = { origin, user: u, value: `Basic ${base64Utf8(`${u}:${password}`)}` };', 'else if (gate && gate.user === u) next = { ...gate, origin };'], 'setGateCredentials');
  assert.doesNotMatch(code(config), /const u = user\.trim\(\);/);
  // the Server screen's hint and the download page's step name the user name
  assert.ok(source('app/settings/server.tsx').includes("const USER_HINT = 'Only for an address behind a preview password, such as a shared preview link. Usually bioptime, which is also used when you type only the password. Leave both empty for none. This is not your Bioptime account: sign in with your own email afterwards.';"));
  const download = await site.app.inject({ method: 'GET', url: '/download' });
  assert.equal(download.statusCode, 200);
  const steps = download.body.slice(download.body.indexOf('<section class="section" id="connect"'), download.body.indexOf('</section>', download.body.indexOf('id="connect"')));
  assert.ok(steps.includes('<li>If the person who runs this server gave you a preview password, type bioptime into "Preview username" and that password into "Preview password". Otherwise leave both empty.</li>'));
  assert.ok(steps.includes('<li>Press "Use this address". The app answers with a line that starts "Now using", followed by the address. If it says instead that the address could not be reached, the server may be asleep (see below): the address is kept all the same.</li>'));
  assert.doesNotMatch(steps, /Leave "Preview username" and "Preview password" empty, unless/);
});

/* ---------- the workout player waits as long as the server says (C6) ---------- */

test('after a 429 the workout player tries a log again once the limit has passed, as the server\'s Retry-After says', async () => {
  const { retryAfterMs } = await appModule('lib/retryAfter.ts') as { retryAfterMs: (value: string | null | undefined, now?: number) => number | null };
  assert.doesNotMatch(code(source('lib/retryAfter.ts')), /\bimport\b|\brequire\b|process\.env/, 'plain: it runs here as it is');
  const now = Date.parse('Mon, 21 Dec 2026 12:00:00 GMT');
  const read: Array<[string | null | undefined, number | null]> = [
    ['600', 600_000], [' 5 ', 5_000], ['0', 0], ['Mon, 21 Dec 2026 12:00:30 GMT', 30_000], ['Mon, 21 Dec 2026 11:59:00 GMT', 0],
    [null, null], [undefined, null], ['', null], ['soon', null], ['-5', null], ['1.5', null], ['12:00:30', null],
  ];
  for (const [value, ms] of read) assert.equal(retryAfterMs(value, now), ms, JSON.stringify(value));

  // the server's real refusal on the log route (120 a member per ten minutes), with its limits on as on a hosted demo
  const limited = await makeApp({ env: { RATE_LIMITS: 'on' } });
  try {
    const member = client(limited.app);
    await member.login(DEMO.member, DEMO_PASSWORDS.member);
    let refused: Awaited<ReturnType<typeof member.post>> | null = null;
    for (let i = 0; i < 125 && !refused; i++) {
      const r = await member.post('/api/me/workouts/wks_not_a_session/complete', { sets: [] });
      if (r.status === 429) refused = r;
    }
    assert.ok(refused, 'the route refuses past its limit');
    assert.equal(refused.json.error?.code, 'RATE_LIMITED');
    const header = refused.headers['retry-after'];
    assert.equal(typeof header, 'string', 'with a Retry-After');
    const wait = retryAfterMs(header as string);
    assert.ok(wait !== null && wait > 60_000 && wait <= 600_000, `the real wait (${String(wait)} ms) is longer than the minute the player used to wait, and no longer than the route's ten minutes`);
    assert.match(refused.json.error?.message ?? '', /^Too many requests\. Try again in \d+ minutes\.$/, 'and says it in words');
  } finally { await limited.app.close(); limited.db.close(); }

  // lib/api.ts keeps it on every refusal it throws; the player waits that long (a minute when none was sent), quietly
  const api = source('lib/api.ts');
  assert.ok(api.includes("import { retryAfterMs } from './retryAfter';"));
  assert.ok(api.includes('retryAfterMs: number | null = null;'));
  inOrder(api, ['async function refused(res: Response, json: unknown, text = \'\'): Promise<ApiError> {', 'const error = new ApiError(res.status, json);', "error.retryAfterMs = retryAfterMs(res.headers.get('retry-after'));", 'return error;'], 'refused');
  const player = source('screens/train/player/PlayerScreen.tsx');
  inOrder(player, ["const kind = status === 0 ? 'unreached' : status === 429 || status >= 500 ? 'busy' : 'refused';",
    'const wait = status === 429 ? Math.max(1000, (e instanceof ApiError ? e.retryAfterMs : null) ?? 60_000) : RETRY_MS;', 'failedKey.current = { key, kind, wait, text: errorText(e), said: again };',
    'const timer = setTimeout(() => { cancelIdle = whenIdle(() => autoRef.current()); }, failed ? failed.wait : t.change);'], 'PlayerScreen');
  assert.doesNotMatch(code(player), /429 \? 60_000/);
});

/* ---------- the book-a-test address step takes no more than the server does (X-V2-4) ---------- */

test('the book-a-test address step stops each field where the server\'s booking stops, so a long address is not refused only at the last step', async () => {
  // the address step's three free-text fields, read from its own lines: each stops at a length (maxLength)
  const steps = code(source('screens/tests/Steps.tsx'));
  const step = steps.slice(steps.indexOf('export function StepAddress('), steps.indexOf('\n}\n', steps.indexOf('export function StepAddress(')));
  const cap = (field: string) => {
    const tag = new RegExp(`<IconInput icon="[a-z-]+" value=\\{value\\.${field}\\} onChangeText=\\{set\\('${field}'\\)\\}[^>]*/>`).exec(step);
    assert.ok(tag, `the ${field} field`);
    const n = /\bmaxLength=\{(\d+)\}/.exec(tag[0]);
    assert.ok(n, `the ${field} field stops at a length`);
    return Number(n[1]);
  };
  const caps = { address: cap('address'), city: cap('city'), state: cap('state'), pincode: cap('pincode') };
  assert.deepEqual(caps, { address: 400, city: 80, state: 80, pincode: 6 });
  assert.equal(step.split('<IconInput ').length - 1, 4, 'and no other field');
  // the server's booking, as a member sends it from the app: at each field's length it is not refused for that field;
  // one character more is (VALIDATION_FAILED on that field). An unknown test keeps anything from being booked.
  const hosted = await makeApp({ env: HOSTED });
  try {
    const phone = client(hosted.app);
    const opened = await phone.post('/api/auth/open-preview', { workspace: 'member' }, PHONE_APP);
    assert.equal(opened.status, 200);
    phone.useBearer((opened.json.session as { token: string }).token); // as the app sends it
    const base = { testId: 'tst_not_a_test', slotAt: '2027-01-05T06:00:00.000Z', pincode: '682001', address: '20 Lake View Road', city: 'Kochi', state: 'Kerala', idempotencyKey: 'app-x-v2-4-check' };
    for (const field of ['address', 'city', 'state'] as const) {
      const at = await phone.post('/api/me/bloodwork/bookings', { ...base, [field]: 'a'.repeat(caps[field]) }, PHONE_APP);
      assert.deepEqual([at.status, at.json.error?.code], [404, 'NOT_FOUND'], `${field} at ${caps[field]} characters reaches the booking itself (no such test)`);
      const over = await phone.post('/api/me/bloodwork/bookings', { ...base, [field]: 'a'.repeat(caps[field] + 1) }, PHONE_APP);
      assert.deepEqual([over.status, over.json.error?.code], [400, 'VALIDATION_FAILED'], `${field} at ${caps[field] + 1} characters`);
      assert.deepEqual((over.json.error?.details as Array<{ path: unknown }>).map((d) => d.path), [field], `refused for ${field} alone`);
    }
  } finally { await hosted.app.close(); hosted.db.close(); }
  // the step's own check still asks for the least each field needs (the server's minimums); the onboarding quiz's
  // address fields stop at the same lengths (F9)
  const book = code(source('screens/tests/BookTestScreen.tsx'));
  inOrder(book, ["if (address.address.trim().length < 5) e.address = 'Enter the house, street and area.';", "if (address.city.trim().length < 2) e.city = 'Enter the city.';", "if (address.state.trim().length < 2) e.state = 'Enter the state.';"], 'checkAddress');
  const quiz = code(source('flow/onboarding/Quiz.tsx'));
  for (const [field, n] of [['city', 80], ['state', 80], ['address', 400]] as const) assert.match(quiz, new RegExp(`value=\\{a\\.profile\\.${field} \\?\\? ''\\} onChangeText=\\{setProfile\\('${field}'\\)\\}[^>]*\\bmaxLength=\\{${n}\\}`), `the quiz's ${field}`);
});
