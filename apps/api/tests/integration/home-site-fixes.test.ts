/* The built-in start pages (apps/home) after their review (HS findings), served by the server as a hosted demo serves
   them, and the two portal changes they need (apps/dashboard: the member sign-in page's ?account=own, and the note
   the portal shows without script). No browser here: the pages are read as the server sends them, the portal's sign-in
   page as its source, in the style of shared-link-lockdown.test.ts. Where a rule can run without a browser it is run as
   it is: the doors' script on a stand-in page, the site's phone rule, and the portal's own-account rules.
   - HS-R-01: where the open preview opens the member workspace, every site link that means "sign in to the account you
     made" led to the shared sample account. The member page now takes ?account=own, and those links use it.
   - HS-V-01: a demonstration hands out reset links on the page, so the register and privacy pages say so.
   - HS-R-02: the contact page promised that an administrator reads each message and that someone can reply.
   - HS-R-04: the confirmation and reset pages said a message was or would be sent.
   - HS-R-05: the mobile number field cut formatted numbers at 16 characters.
   - HS-R-06: the portal stayed an empty page without script.
   - HS-R-07: the tick boxes were drawn in the browser's greys.
   - HS-R-03, HS-R-08: wording for the administrators' door on a hosted demo, and for a missing full release.
   And what the check of those fixes found (round 2):
   - E1: the own-account links showed the form again to someone already signed in to their own member account. The
     rule now lives in the portal's lib/ownAccount.ts, a plain file run here as it is, against the accounts the server
     really reports (the open preview's shared member, a member made on the website). The payment page's "Sign in as
     another member" (a link with `next`) still shows the form over a member account, now on every server.
   - E8: a member's `next` could lead into the coach or administrator workspace, where the open preview replaced the
     member's own session with the shared coach account (same file, same way).
   - E4: the coach and administrator forms sent a member who used the wrong door to the plain member door; so did a
     used activation link's "Sign in" and the phone page's "Sign in with email and password".
   - E2: when a member's own session ended (it expired, or was signed out elsewhere), the next step in the member
     portal opened the shared sample account in its place, without a word; a reload did the same.
   - E3: a tab of a sample account took the browser's one session back from a member's own account in another tab,
     which then went on as the sample account. Now the sample tab waits, paused, until the person chooses, and a tab
     whose own account was replaced is signed out and asked to sign in to it again. The register page says no more
     than that. The portal's own-account rules are run here as they are (lib/ownAccount.ts, lib/api.ts sessionHolder),
     the rest of the wiring (lib/auth.tsx, a React provider) is read as its source.
   - E5: the member's welcome and home pages said "Use the link in the email we sent" on servers that send no email
     (lib/confirmEmail.ts, run here as it is, against the settings the server really sends).
   - E6: the contact page's description and the privacy page still pointed real questions at a reader.
   - E7: a number written with a "(0)" after the country code was stored with the 0.
   - E9: the phone sign-in page (and the member activation page, the same frame) had no landmarks; the phone page's
     `next` now follows E8's rule too.
   And what the check of those found (round 3):
   - X-C5: an account made on the register page holds the browser's one session, but only the portal wrote the note
     the tabs share, so a portal tab of the shared sample account still read that account's records under the sample
     account's name at its next step. The register page now writes the note too.
   - X-C4: a paused tab whose page showed only the request that was not sent had no main heading (axe
     page-has-heading-one); the paused bar's title is now the tab's level-1 heading.
   And what the check of those found (round 4):
   - X-V2-3: the privacy page said that the registration page writes that note whenever it signs someone in; it writes
     it only where some part of the portal opens without signing in, and the page now says so. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeApp, client, DEMO, DEMO_PASSWORDS } from '../helpers.js';
import { PLATFORM_ROOT } from '../../src/config.js';
import { OPEN_PREVIEW_ACCOUNTS } from '../../src/auth/openPreview.js';

const HOME = path.join(PLATFORM_ROOT, 'apps', 'home');
const DASHBOARD = path.join(PLATFORM_ROOT, 'apps', 'dashboard');
let h: Awaited<ReturnType<typeof makeApp>>;
let c: ReturnType<typeof client>;
let dist = '';
before(async () => {
  // the portal's own index.html and manifest, as a build puts them (the build copies both as they are)
  dist = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-home-fixes-'));
  fs.copyFileSync(path.join(DASHBOARD, 'index.html'), path.join(dist, 'index.html'));
  fs.copyFileSync(path.join(DASHBOARD, 'public', 'manifest.webmanifest'), path.join(dist, 'manifest.webmanifest'));
  h = await makeApp({ env: { WEBSITE_DIR: HOME, DASHBOARD_DIR: dist } });
  c = client(h.app);
});
after(async () => { await h.app.close(); h.db.close(); fs.rmSync(dist, { recursive: true, force: true }); });

/** A page or file as the server sends it. */
async function served(url: string): Promise<string> {
  const r = await c.get(url);
  assert.equal(r.status, 200, `${url} is served`);
  return r.text;
}
/** The words of a piece of markup, without its tags. */
const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
/** The element with this id (one without a nested element of its own kind), whole. */
function byId(html: string, id: string): string {
  const m = new RegExp(`<([a-z0-9]+)\\b[^>]*\\bid="${id}"[^>]*>[\\s\\S]*?</\\1>`).exec(html);
  assert.ok(m, `#${id} is in the page`);
  return m[0];
}
const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
const portalSource = (rel: string) => fs.readFileSync(path.join(DASHBOARD, 'src', rel), 'utf8');
/** A plain file of the portal, run as it is (a computed specifier keeps it out of the API's typecheck). */
const portalModule = async (rel: string): Promise<any> => await import(pathToFileURL(path.join(DASHBOARD, 'src', rel)).href);
/** The site's shared helpers, run as the server sends them (the file touches no page when it is loaded). */
const siteHelpers = async (): Promise<any> => await import(`data:text/javascript;base64,${Buffer.from(await served('/assets/site.js')).toString('base64')}`);
/** doors.js run as `app` sends it, on a stand-in page: the three door hints and the own-account line (hidden, as in the
    markup), for a visitor who is not signed in (no hint cookie, so no session is asked for), with `app` answering. */
async function runDoors(app: Awaited<ReturnType<typeof makeApp>>['app'], run: string) {
  const get = async (url: string) => (await app.inject({ method: 'GET', url })).body;
  // the run's name makes its site.js a module of its own, so no server answer is kept from an earlier run
  const site = `data:text/javascript;base64,${Buffer.from(`${await get('/assets/site.js')}\n// ${run}\n`).toString('base64')}`;
  const doors = (await get('/assets/doors.js')).replace(`from './site.js'`, `from '${site}'`);
  const hints = Object.fromEntries(['member', 'coach', 'admin'].map((w) => [w, { textContent: '', hidden: true, getAttribute: () => w }]));
  const own = { hidden: true };
  const g = globalThis as unknown as { document?: unknown; fetch: typeof fetch };
  const saved = { document: g.document, fetch: g.fetch };
  g.document = { cookie: '', querySelector: () => null, querySelectorAll: (s: string) => s === '[data-door-hint]' ? Object.values(hints) : s === '[data-own-account]' ? [own] : [] };
  g.fetch = (async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const r = await app.inject({ method: init.method as 'GET', url, headers: init.headers, payload: init.body });
    return { ok: r.statusCode < 400, status: r.statusCode, json: async () => JSON.parse(r.body), headers: { get: (n: string) => r.headers[n.toLowerCase()] ?? null } };
  }) as unknown as typeof fetch;
  try {
    await import(`data:text/javascript;base64,${Buffer.from(doors).toString('base64')}`);
    for (let i = 0; i < 200 && !hints.member!.textContent; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 100)); // and whatever the page would do after that
  } finally { g.document = saved.document; g.fetch = saved.fetch; }
  return { hint: (w: string) => hints[w]!.textContent, own };
}
type OwnRules = {
  DEMO_ACCOUNT_DOMAIN: string;
  ownMemberAccount: (held: { role: string; email: string } | null | undefined) => boolean;
  ownAccountAgain: (path: string) => string;
  ownAccountForm: (page: 'client' | 'coach' | 'admin', account: string | null, memberOpens: boolean, held: { role: string; email: string } | null, next?: string | null) => boolean;
  memberNext: (next: string, origin: string) => { app: string } | { page: string } | null;
};

test('HS-R-01 the member sign-in page takes ?account=own: the form where the preview opens the member workspace, nothing else changes', () => {
  const logins = portalSource('pages/auth/Logins.tsx');
  // the switch is read on the member page only; the coach and administrator pages ignore it
  assert.match(logins, /const askedOwn = variant === 'client' && params\.get\('account'\) === 'own';/);
  // it means something only where the open preview opens the member workspace, and not over a member account of the
  // visitor's own (lib/ownAccount.ts: run in the next test)
  assert.match(logins, /import \{ memberNext, ownAccountForm \} from '\.\.\/\.\.\/lib\/ownAccount';/);
  assert.match(logins, /const own = ownAccountForm\(variant, params\.get\('account'\), previewOpens\(variant\), user, next\);/);
  // with it the page does not open the workspace by itself, so the usual form is shown (the pinned opening line stays)
  assert.match(logins, /const opens = previewOpens\(variant\) && !own;/);
  assert.match(logins, /const opening = opens && !openErr && !signedInHere;/);
  // a session the browser already holds (the shared sample account, say) is not taken into the workspace: the page
  // waits for the server's settings, then goes on only after the form's own sign-in
  assert.match(logins, /const settling = askedOwn && loading;/);
  assert.match(logins, /const signedInByForm = useRef\(false\);/, 'nothing counts as the form\'s sign-in before the form has signed in');
  assert.match(logins, /if \(settling \|\| \(own && !signedInByForm\.current\)\) return;\n\s*if \(!user \|\| !c\.roles\.includes\(user\.role\)\) return;/);
  assert.match(logins, /\}, \[user, settling\]\);/, 'without the switch the effect runs exactly as before: settling stays false');
  assert.match(logins, /onSignedIn\?\.\(\);\n\s*setSession\(r\.user, r\.permissions \?\? \[\]\);/, 'the form marks its own sign-in before the session changes');
  assert.match(logins, /<LoginForm variant=\{variant\} initialError=\{openErr\} own=\{own\} onSignedIn=\{\(\) => \{ signedInByForm\.current = true; \}\} \/>/);
  // where the member door opens the shared sample account, the line under the heading says what the form is for and
  // leads to that account through the plain door, keeping `next` (already limited to same-site paths by safeNext); it
  // takes the usual line's place, so the card is no taller than without the switch
  assert.match(logins, /const ownLead = own && previewOpens\(variant\) \? <>This form is for an account you made on this website\. To look around without signing in, <a href=\{`\/login\/client\$\{next \? `\?next=\$\{encodeURIComponent\(next\)\}` : ''\}`\}>open the shared sample account<\/a>\.<\/> : undefined;/);
  assert.match(logins, /return <AuthFrame variant=\{variant\} opening=\{showOpening\} lead=\{ownLead\}>/);
  assert.match(logins, /<p className="small authLead">\{lead \?\? \(opening \? c\.leadOpen \?\? c\.lead : c\.lead\)\}<\/p>/, 'without it the line is as before');
  assert.equal((logins.match(/This form is for an account/g) ?? []).length, 1, 'said once, not also in the form');
  assert.match(logins, /const from = loc\.state\?\.from;\n\s*const next = safeNext\(params\.get\('next'\)\);/, 'the page reads `next` through safeNext');
  assert.match(logins, /const next = safeNext\(params\.get\('next'\)\);\n\n\s*const submit/, 'the form reads `next` through safeNext');
  assert.match(logins, /function safeNext\(v: string \| null\): string \| null \{ return v && \/\^\\\/\(\?!\[\\\/\\\\\]\)\[\\w\\-\.\/\?=&%\]\*\$\/\.test\(v\) \? v : null; \}/, 'safeNext is unchanged');
  // the phone page goes on with whatever member session the browser holds, so it is not offered with the switch
  assert.match(logins, /\{phoneSignIn && !own && <div className="authLinks">/);
});

test('E1 and E8: the member page\'s own rules, run as they are, against the accounts the server really reports', async () => {
  const rules = await portalModule('lib/ownAccount.ts') as OwnRules;
  // E1: the form for the visitor's own account over no session, the shared sample account or an account of another
  // kind; a member account of the visitor's own goes on (as on the plain page); nothing anywhere else
  const preview = await makeApp({ env: { OPEN_PREVIEW: '1', OPEN_PREVIEW_WORKSPACES: 'member,coach', WEBSITE_DIR: HOME, DASHBOARD_DIR: dist } });
  try {
    const config = (await client(preview.app).get('/api/public/config')).json as { openPreviewWorkspaces: string[]; termsVersion: string };
    assert.deepEqual(config.openPreviewWorkspaces, ['member', 'coach']);
    const sample = await client(preview.app).post('/api/auth/open-preview', { workspace: 'member' });
    const sampleCoach = await client(preview.app).post('/api/auth/open-preview', { workspace: 'coach' });
    const visitor = client(preview.app);
    assert.equal((await visitor.post('/api/auth/register', { name: 'Testy Ownheld', email: 'testy.ownheld@example.com', password: 'made-up-password-3', acceptTerms: true, acceptPrivacy: true, termsVersion: config.termsVersion })).status, 201);
    const own = (await visitor.get('/api/auth/me')).json.user as { role: string; email: string };
    const seededMember = client(preview.app);
    assert.equal((await seededMember.post('/api/auth/login', { email: DEMO.member, password: DEMO_PASSWORDS.member, workspace: 'client' })).status, 200);
    const held = {
      none: null,
      'the shared sample account': sample.json.user as { role: string; email: string },
      'the shared sample account, with the address in capitals': { ...(sample.json.user as { role: string; email: string }), email: OPEN_PREVIEW_ACCOUNTS.member.toUpperCase() },
      'the shared sample coach': sampleCoach.json.user as { role: string; email: string },
      'another seeded member, signed in with its published password': (await seededMember.get('/api/auth/me')).json.user as { role: string; email: string },
      "a member's own account, made on the website": own,
      'the same, with the address in capitals': { ...own, email: own.email.toUpperCase() },
    };
    assert.equal(held['the shared sample account'].email, OPEN_PREVIEW_ACCOUNTS.member);
    assert.ok(OPEN_PREVIEW_ACCOUNTS.member.endsWith(rules.DEMO_ACCOUNT_DOMAIN) && OPEN_PREVIEW_ACCOUNTS.coach.endsWith(rules.DEMO_ACCOUNT_DOMAIN), 'the accounts the open preview opens are on the demonstration\'s domain');
    const formOver = (label: keyof typeof held) => rules.ownAccountForm('client', 'own', true, held[label]);
    const pay = '/checkout/pay?checkout=chk_123';
    assert.equal(formOver('none'), true);
    assert.equal(formOver('the shared sample account'), true, 'HS-R-01: the form, not the shared account');
    assert.equal(formOver('the shared sample account, with the address in capitals'), true);
    assert.equal(formOver('the shared sample coach'), true);
    assert.equal(formOver('another seeded member, signed in with its published password'), true);
    assert.equal(formOver("a member's own account, made on the website"), false, 'E1: the visitor\'s own account goes on');
    assert.equal(formOver('the same, with the address in capitals'), false);
    for (const account of Object.values(held)) {
      assert.equal(rules.ownAccountForm('client', 'own', false, account), false, 'where the member workspace does not open without signing in: no change');
      assert.equal(rules.ownAccountForm('client', null, true, account), false, 'without the switch: no change');
      assert.equal(rules.ownAccountForm('client', 'OWN', true, account), false);
      assert.equal(rules.ownAccountForm('coach', 'own', true, account), false, 'the coach page ignores it');
      assert.equal(rules.ownAccountForm('admin', 'own', true, account), false, 'the administrator page ignores it');
      for (const opens of [true, false]) {
        assert.equal(rules.ownAccountForm('client', null, opens, account, pay), false, 'with `next` but without the switch: no change');
        assert.equal(rules.ownAccountForm('coach', 'own', opens, account, pay), false);
      }
    }
    // the payment page's "Sign in as another member" (?account=own with `next`): over a member account, the visitor's
    // own included, the form, on every server; over anything else as without `next`
    for (const opens of [true, false]) {
      for (const label of ['the shared sample account', 'another seeded member, signed in with its published password', "a member's own account, made on the website"] as const) {
        assert.equal(rules.ownAccountForm('client', 'own', opens, held[label], pay), true, `${label}, member door ${opens ? 'open' : 'closed'}: the form`);
      }
      assert.equal(rules.ownAccountForm('client', 'own', opens, null, pay), opens, 'nobody signed in: as without `next`');
      assert.equal(rules.ownAccountForm('client', 'own', opens, held['the shared sample coach'], pay), opens, 'a coach: as without `next`');
    }
  } finally { await preview.app.close(); preview.db.close(); }
  // E8: a member's `next` leads into the member portal or to a page of the website, never into another workspace, to a
  // sign-in page or to another site, however it is spelt; anything unreadable is not followed either
  const origin = 'http://127.0.0.1:4050';
  for (const next of ['/coach', '/coach/clients', '/Coach', '/COACH/clients', '/admin', '/admin/users', '/login/coach', '/login/coach/activate', '/login/admin', '/login', '/login/client', '/login/client?account=own',
    '/login/client/phone?next=%2Fcoach', '/dashboard/login', '/client/../coach', '/client/%2e%2e/coach', '/client/.%2e/coach', '/client%2F..%2Fcoach', '/coach%2Fclients', '/%2Fcoach', '/%5Ccoach', '/%',
    '//example.net/download', 'https://example.net/client/program']) {
    assert.equal(rules.memberNext(next, origin), null, `not followed: ${next}`);
  }
  assert.deepEqual(rules.memberNext('/client/program', origin), { app: '/client/program' });
  assert.deepEqual(rules.memberNext('/client', origin), { app: '/client' });
  assert.deepEqual(rules.memberNext('/coach/../client/program', origin), { app: '/client/program' });
  assert.deepEqual(rules.memberNext('/checkout/pay?checkout=chk_123', origin), { page: '/checkout/pay?checkout=chk_123' }, 'the payment page, as pay.js asks for it');
  assert.deepEqual(rules.memberNext('/download', origin), { page: '/download' });
  assert.deepEqual(rules.memberNext('/', origin), { page: '/' });
  // the page goes through the rule for every member `next`, and the member's home for one that is not followed
  const logins = portalSource('pages/auth/Logins.tsx');
  assert.match(logins, /const to = next && user\.role === 'member' \? memberNext\(next, window\.location\.origin\) : null;\n\s*if \(to\) \{ if \('app' in to\) nav\(to\.app, \{ replace: true \}\); else window\.location\.assign\(to\.page\); return; \}\n\s*nav\(from && from\.startsWith\(home\) \? from : home, \{ replace: true \}\);/);
  assert.doesNotMatch(logins, /window\.location\.assign\(next\)|nav\(next[,)]/, 'no other way to `next`');
});

test('E4 the coach and administrator forms send a member who used the wrong door to the form for their own account', () => {
  const logins = portalSource('pages/auth/Logins.tsx');
  const wrong = /ex\.code === 'WRONG_WORKSPACE'\) setErr\(([\s\S]*?)\);\n/.exec(logins)?.[1] ?? '';
  assert.equal((wrong.match(/Members use the <a href="\/login\/client\?account=own">member sign-in<\/a>/g) ?? []).length, 2, 'from the coach form and from the administrator form');
  assert.match(wrong, /Coaches use the <a href="\/login\/coach">coach workspace<\/a>; administrators the <a href="\/login\/admin">administrative portal<\/a>\./, 'the member form\'s own text is unchanged');
  assert.doesNotMatch(logins, /href="\/login\/client"/, 'no plain member door is offered as "the member sign-in" any more');
  // a used activation link, and the phone page's way back to the password form, lead to the same form (keeping `next`)
  const activate = portalSource('pages/auth/MemberActivate.tsx');
  assert.ok(activate.includes(`code === 'TOKEN_USED' ? <Alert kind="error" title="This link was already used">{preview.error} <a href="/login/client?account=own">Sign in</a>.</Alert>`));
  const phone = portalSource('pages/auth/PhoneSignIn.tsx');
  assert.ok(phone.includes('const back = `/login/client?account=own${next ? `&next=${encodeURIComponent(next)}` : \'\'}`;'));
  assert.equal((phone.match(/<a href=\{back\}>Sign in with email and password<\/a>/g) ?? []).length, 2, 'both of its "Sign in with email and password" links');
  // and no page of the portal offers the plain member door as a member's own sign-in: what is left of it are the routes,
  // the guards' sign-in pages, a table of addresses for administrators, and the own form's link to the sample account
  const pages: string[] = [];
  (function walk(dir: string) { for (const f of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, f.name); if (f.isDirectory()) walk(p); else if (/\.tsx?$/.test(p)) pages.push(p); } })(path.join(DASHBOARD, 'src'));
  const plain = pages.flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/[^\n]*['"`]\/login\/client(?![\w/?])[^\n]*/g)].map((m) => `${path.relative(path.join(DASHBOARD, 'src'), f)}: ${m[0].trim().slice(0, 60)}`));
  assert.deepEqual(plain.map((l) => l.split(':')[0]).sort(), ['App.tsx', 'App.tsx', 'App.tsx', 'lib/auth.tsx', 'pages/admin/Users.tsx', 'pages/auth/Logins.tsx'], plain.join('\n'));
  assert.match(plain.find((l) => l.startsWith('pages/auth/Logins.tsx'))!, /const ownLead = own && previewOpens\(variant\)/, 'the own form\'s link to the shared sample account');
});

test('E2 and E3: a member account of the visitor\'s own is never swapped for the shared sample account behind the visitor\'s back', async () => {
  const rules = await portalModule('lib/ownAccount.ts') as OwnRules;
  const portalApi = await portalModule('lib/api.ts') as { sessionHolder: () => Promise<{ id: string; role: string; email: string } | null | undefined>; sessionUserId: () => Promise<string | null | undefined> };
  const preview = await makeApp({ env: { OPEN_PREVIEW: '1', OPEN_PREVIEW_WORKSPACES: 'member,coach', WEBSITE_DIR: HOME, DASHBOARD_DIR: dist } });
  /** The portal's own question "who holds the session now?", asked with this browser's cookie. */
  const holderFor = async (cookie: string) => {
    const g = globalThis as unknown as { fetch: typeof fetch };
    const saved = g.fetch;
    g.fetch = (async (url: string, init: { headers: Record<string, string> }) => {
      const r = await preview.app.inject({ method: 'GET', url, headers: { ...init.headers, ...(cookie ? { cookie } : {}) } });
      return { ok: r.statusCode < 400, status: r.statusCode, json: async () => JSON.parse(r.body) };
    }) as unknown as typeof fetch;
    try { return { holder: await portalApi.sessionHolder(), id: await portalApi.sessionUserId() }; } finally { g.fetch = saved; }
  };
  try {
    const config = (await client(preview.app).get('/api/public/config')).json as { termsVersion: string };
    const sample = client(preview.app);
    assert.equal((await sample.post('/api/auth/open-preview', { workspace: 'member' })).status, 200);
    const sampleCoach = client(preview.app);
    assert.equal((await sampleCoach.post('/api/auth/open-preview', { workspace: 'coach' })).status, 200);
    const seeded = client(preview.app);
    assert.equal((await seeded.post('/api/auth/login', { email: DEMO.member, password: DEMO_PASSWORDS.member, workspace: 'client' })).status, 200);
    const visitor = client(preview.app);
    assert.equal((await visitor.post('/api/auth/register', { name: 'Testy Ownend', email: 'testy.ownend@example.com', password: 'made-up-password-5', acceptTerms: true, acceptPrivacy: true, termsVersion: config.termsVersion })).status, 201);
    // which sessions are a member's own, asked as the portal asks the server (lib/api.ts sessionHolder, run as it is)
    const held: Record<string, Awaited<ReturnType<typeof holderFor>>> = {};
    for (const [label, who] of [['sample', sample], ['sample coach', sampleCoach], ['seeded member', seeded], ['own', visitor]] as const) held[label] = await holderFor(who.cookie);
    assert.equal(held.sample!.holder!.email, OPEN_PREVIEW_ACCOUNTS.member);
    assert.equal(held.own!.holder!.email, 'testy.ownend@example.com');
    for (const label of Object.keys(held)) assert.equal(held[label]!.id, held[label]!.holder!.id, `${label}: sessionUserId reads the same answer`);
    assert.deepEqual(Object.fromEntries(Object.entries(held).map(([k, v]) => [k, rules.ownMemberAccount(v.holder)])), { sample: false, 'sample coach': false, 'seeded member': false, own: true });
    assert.equal(rules.ownMemberAccount({ ...held.own!.holder!, email: held.own!.holder!.email.toUpperCase() }), true);
    assert.equal(rules.ownMemberAccount({ role: 'coach', email: 'testy.coach@example.com' }), false, 'only a member account');
    for (const nobody of [null, undefined]) assert.equal(rules.ownMemberAccount(nobody), false);
    // E2: the own account's session ends elsewhere (signed out from another browser with the same session): this
    // browser then holds no session at all (null, not "cannot tell"), which is what ends it in the portal
    const elsewhere = client(preview.app);
    assert.equal((await elsewhere.post('/api/auth/logout', {}, { cookie: visitor.cookie })).status, 200);
    assert.deepEqual(await holderFor(visitor.cookie), { holder: null, id: null });
    assert.equal((await visitor.get('/api/auth/me')).status, 401);
    // the member workspace sends the tab to the form for that account, saying the session ended, and back to the page
    // it was on afterwards: the address the portal answers, the `next` the sign-in page follows
    const again = rules.ownAccountAgain('/client/nutrition?day=2026-12-21');
    assert.equal(again, '/login/client?account=own&expired=1&next=%2Fclient%2Fnutrition%3Fday%3D2026-12-21');
    const params = new URL(again, 'http://127.0.0.1:4050').searchParams;
    assert.deepEqual([params.get('account'), params.get('expired')], ['own', '1']);
    assert.deepEqual(rules.memberNext(params.get('next')!, 'http://127.0.0.1:4050'), { app: '/client/nutrition?day=2026-12-21' });
    assert.equal(rules.ownAccountForm('client', params.get('account'), true, null, params.get('next')), true, 'the form, not the shared sample account');
    const page = await client(preview.app).get(again);
    assert.equal(page.status, 200);
    assert.match(page.text, /<div id="root"><\/div>/);
  } finally { await preview.app.close(); preview.db.close(); }

  // the portal's wiring (lib/auth.tsx is a React provider, read here as its source)
  const auth = portalSource('lib/auth.tsx');
  const inOrder = (parts: string[], what: string) => { let at = -1; for (const p of parts) { const next = auth.indexOf(p, at + 1); assert.ok(next > at, `${what}: ${p}`); at = next; } };
  assert.ok(auth.includes("import { ownAccountAgain, ownMemberAccount } from './ownAccount';"));
  // the note the tabs share says whether the session it names is a member's own, so a page loaded later knows it too
  assert.ok(auth.includes('type SessionMark = { uid: string | null; ws: Workspace | null; at: number; own?: boolean };'));
  assert.ok(auth.includes('JSON.stringify({ uid: u?.id ?? null, ws: u ? ROLE_WORKSPACE[u.role] ?? null : null, own: ownMemberAccount(u), at: Date.now() })'));
  // E2: an own account that ends, in this tab or (the note) in this browser before the page loaded, is noted ...
  assert.ok(auth.includes('setUnauthorisedHandler(() => { if (had.current) setSessionExpired(true); if (had.current && ownMemberAccount(userRef.current)) setOwnEnded(true); had.current = false; setUser(null); setPermissions([]); });'));
  inOrder(['const r = await api.get<{ user: User; permissions?: string[] }>(\'/auth/me\');', 'catch {', 'if (ownMemberAccount(userRef.current) || readMark()?.own === true) setOwnEnded(true);', 'setUser(null); setPermissions([]);'], 'refresh');
  // ... until a session starts or the person signs out
  assert.ok(auth.includes('if (u) { mfaRefused.current = false; setMfaEnrolmentRequired(false); setOwnEnded(false); }'));
  assert.ok(auth.includes('had.current = false; setSessionExpired(false); setMfaEnrolmentRequired(false); setOwnEnded(false); setUser(null); setPermissions([]);'));
  // ... and the member workspace then leads to its form, before it would open the shared sample account
  inOrder(['export function RequireRole(', "if (opens(ws) && !user && ownEnded && ws === 'client') return <Navigate to={ownAccountAgain(loc.pathname + loc.search)} replace />;",
    'if (opens(ws) && (!user || !roles.includes(user.role))) return <OpenWorkspace ws={ws} roles={roles} />;'], 'RequireRole');
  // E3: a tab whose own account another tab replaced is signed out (nothing could open that account again) ...
  inOrder(['const takeBack = useCallback(async (ws: Workspace, kind: OpenKind) => {', 'const mine = userRef.current;', 'if (!opensRef(ws) || ownMemberAccount(mine)) {', 'if (ownMemberAccount(mine)) setOwnEnded(true);',
    'setSessionExpired(true); setUser(null); setPermissions([]);', 'throw ended;',
    // ... and a tab of a shared account takes nothing back by itself from an own account: it waits, paused, for a tap
    "if (kind !== 'tap' && ownMemberAccount(await sessionHolder())) {", 'pausedRef.current = true;', 'setPaused({ ws, reason: `Another tab of this browser is signed in to an account made on this website, and this tab does not replace it by itself. Opening the ${WORKSPACE_TITLE[ws]} here signs that account out of this browser.` });',
    "throw new ApiRequestError(409, 'OPEN_PREVIEW_HELD',", 'await openWorkspace(ws, kind);'], 'takeBack');
  assert.equal((auth.match(/takeBack\(ws, 'switch'\)/g) ?? []).length, 3, 'the three automatic take-backs');
  assert.ok(auth.includes("const openHere = useCallback((ws: Workspace) => { if (!syncing.current) void runSync(() => takeBack(ws, 'tap')).then(release, () => {}); }, [runSync, takeBack, release]);"), 'the paused bar\'s button is the tap');
  // lib/api.ts: one question to the server, without the handlers, for both answers
  const api = portalSource('lib/api.ts');
  assert.match(api, /export async function sessionUserId\(\): Promise<string \| null \| undefined> \{\n\s*const holder = await sessionHolder\(\);\n\s*return holder \? holder\.id : holder;\n\}/);
  assert.ok(api.includes("export async function sessionHolder(): Promise<{ id: string; role: string; email: string } | null | undefined> {\n  try {\n    const res = await fetch('/api/auth/me', { credentials: 'include', headers: { 'x-bioptime-client': 'web' } });"));
});

test('X-C5 the register page writes the portal\'s note for the account it made, so a portal tab of the shared sample account pauses instead of reading that account', async () => {
  const register = await served('/assets/register.js');
  // the note, written only while the server says openPreview (as the portal writes it), once the account is made and
  // before the page says so
  assert.ok(register.includes("if (!cfg || cfg.openPreview !== true || !user || typeof user.id !== 'string') return;"));
  assert.ok(register.includes("try { window.localStorage.setItem('bp.previewSession', JSON.stringify({ uid: user.id, ws: 'client', own, at: Date.now() })); } catch {"));
  const made = register.indexOf("const answer = await api('POST', '/auth/register', {");
  const noted = register.indexOf('noteOwnAccount(cfg, answer.user);', made);
  assert.ok(made > 0 && noted > made && register.indexOf('done(cfg, answer, v.email);', made) > noted, 'noted after the answer, before the page says the account is ready');
  assert.equal(register.split('noteOwnAccount(').length - 1, 2, 'defined once, called once');
  // it is the portal's note: its key, its shape, the member workspace's name; and a tab's reads go out without asking
  // the server only while the note names that tab's own account
  const auth = portalSource('lib/auth.tsx');
  assert.ok(auth.includes("const SESSION_MARK_KEY = 'bp.previewSession';"));
  assert.ok(auth.includes('type SessionMark = { uid: string | null; ws: Workspace | null; at: number; own?: boolean };'));
  assert.ok(auth.includes("return m && typeof m === 'object' && (typeof m.uid === 'string' || m.uid === null) ? m : undefined;"));
  assert.ok(auth.includes("const ROLE_WORKSPACE: Record<Role, Workspace> = { member: 'client', coach: 'coach', admin: 'admin', owner: 'admin' };"));
  assert.ok(auth.includes("if (method === 'GET' && !syncing.current && !pausedRef.current) { const mark = readMark(); if (!mark || mark.uid === me.id) return null; }"));
  // the page's "own" is the portal's own-account rule (lib/ownAccount.ts, run as it is), on the accounts the server reports
  const rules = await portalModule('lib/ownAccount.ts') as { ownMemberAccount: (held: unknown) => boolean };
  const line = /\n\s*const own = (.+);\n/.exec(register);
  assert.ok(line, 'the page names its reading of "own"');
  const own = new Function('user', `return ${line[1]};`) as (user: unknown) => boolean;
  const preview = await makeApp({ env: { OPEN_PREVIEW: '1', OPEN_PREVIEW_WORKSPACES: 'member,coach' } });
  try {
    const visitor = client(preview.app);
    const config = (await visitor.get('/api/public/config')).json as { openPreview?: boolean; termsVersion: string };
    assert.equal(config.openPreview, true, 'a server where the page writes the note');
    const r = await visitor.post('/api/auth/register', { name: 'Testy Notewriter', email: 'testy.notewriter@example.com', password: 'made-up-password-7', acceptTerms: true, acceptPrivacy: true, termsVersion: config.termsVersion });
    assert.equal(r.status, 201);
    const user = r.json.user as { id: string; role: string; email: string };
    assert.equal(typeof user.id, 'string', 'the answer names the account the note names');
    const me = (await visitor.get('/api/auth/me')).json.user as { id: string };
    assert.equal(me.id, user.id, 'which holds the browser\'s session now');
    const sample = (await client(preview.app).post('/api/auth/open-preview', { workspace: 'member' })).json.user as { role: string; email: string };
    for (const held of [user, sample, { role: 'member', email: 'Someone@Demo.Bioptime.Test' }, { role: 'coach', email: 'someone@example.com' }, { role: 'member', email: 'someone@example.com' }]) {
      assert.equal(own(held), rules.ownMemberAccount(held), JSON.stringify(held));
    }
    assert.deepEqual([own(user), own(sample)], [true, false]);
  } finally { await preview.app.close(); preview.db.close(); }
});

test('X-V2-3 the privacy page says when the registration page writes the portal\'s note: where any part of the portal opens without signing in, as the page does', async () => {
  const privacy = await served('/privacy');
  const at = privacy.indexOf('<h2>Cookies and browser storage</h2>');
  assert.ok(at > 0);
  const storage = privacy.slice(privacy.indexOf('<p>', at), privacy.indexOf('</p>', at) + 4);
  assert.ok(storage.includes(' The portal also keeps a few notes in the browser\'s own storage, such as which workspace a tab has open. Where any part of the portal opens without signing in, the registration page writes one of them when it signs you in. None of this follows you to other websites.</p>'), storage);
  assert.equal(storage.split('registration page').length - 1, 1, 'one sentence about it, with its condition');
  // the page's own note writer, run as the server sends it, on a stand-in storage, with what each server really sends
  const register = await served('/assets/register.js');
  const writer = /\nfunction noteOwnAccount\(cfg, user\) \{\n[\s\S]*?\n\}\n/.exec(register);
  assert.ok(writer, 'the page\'s note writer');
  const run = new Function('window', 'cfg', 'user', `${writer[0]}\nnoteOwnAccount(cfg, user);`) as (w: unknown, cfg: unknown, user: unknown) => void;
  async function registerOn(app: Awaited<ReturnType<typeof makeApp>>['app'], email: string) {
    const visitor = client(app);
    const config = (await visitor.get('/api/public/config')).json as { openPreview?: boolean; openPreviewWorkspaces?: string[]; termsVersion: string };
    const r = await visitor.post('/api/auth/register', { name: 'Testy Storage', email, password: 'made-up-password-7', acceptTerms: true, acceptPrivacy: true, termsVersion: config.termsVersion });
    assert.equal(r.status, 201);
    const store = new Map<string, string>();
    run({ localStorage: { setItem: (k: string, v: string) => { store.set(k, v); } } }, config, r.json.user);
    return { config, note: store.get('bp.previewSession') ?? null, id: (r.json.user as { id: string }).id };
  }
  // no part of the portal opens without signing in (this file's server): no note
  const plain = await registerOn(h.app, 'testy.storage@example.com');
  assert.equal(plain.config.openPreview, undefined);
  assert.equal(plain.note, null, 'nothing written where every part of the portal asks for a sign-in');
  // one part only (the coach workspace) opens without signing in: the note all the same
  const preview = await makeApp({ env: { OPEN_PREVIEW: '1', OPEN_PREVIEW_WORKSPACES: 'coach' } });
  try {
    const coachOnly = await registerOn(preview.app, 'testy.storage.coach@example.com');
    assert.deepEqual([coachOnly.config.openPreview, coachOnly.config.openPreviewWorkspaces], [true, ['coach']]);
    assert.ok(coachOnly.note, 'written where any part of the portal opens without signing in');
    assert.equal((JSON.parse(coachOnly.note) as { uid: string }).uid, coachOnly.id);
  } finally { await preview.app.close(); preview.db.close(); }
});

test('X-C4 a paused tab has a main heading: the paused bar\'s title, whatever the page under it still shows', () => {
  const auth = portalSource('lib/auth.tsx');
  const bar = auth.slice(auth.indexOf('{paused && <div data-open-preview="paused"'), auth.indexOf('</Ctx.Provider>;'));
  assert.ok(bar.includes('<div className="bp-alert bp-alert-warning" role="alert">'), 'still the warning alert');
  assert.ok(bar.includes('<div><b role="heading" aria-level={1}>This tab is paused</b>{paused.reason}<div className="bp-alert-actions">'), 'its title is a level-1 heading');
  assert.equal(bar.split('role="heading"').length - 1, 1);
});

test('E5 the member\'s welcome and home pages say where the confirmation link is: in the email only where one is sent', async () => {
  const rule = await portalModule('lib/confirmEmail.ts') as { confirmLinkFrom: (config: unknown) => 'email' | 'page' | 'outbox' | null };
  // the settings this server really sends (a demonstration with the outbox: no email), and the other kinds of server
  const sent = (await c.get('/api/public/config')).json as { emailDelivered: boolean; demo: boolean };
  assert.deepEqual([sent.emailDelivered, sent.demo], [false, true]);
  assert.equal(rule.confirmLinkFrom(sent), 'page');
  assert.equal(rule.confirmLinkFrom({ ...sent, demo: false }), 'outbox', 'development mode: the outbox, which the people who run the server read');
  assert.equal(rule.confirmLinkFrom({ ...sent, emailDelivered: true }), 'email');
  assert.equal(rule.confirmLinkFrom({ ...sent, emailDelivered: true, demo: false }), 'email');
  for (const unknown of [null, undefined, 'x', 7]) assert.equal(rule.confirmLinkFrom(unknown), null, 'nothing said before the settings are known');
  // what the page promises in a demonstration holds: the confirmation page hands out the link (as verify.js asks for
  // it) and the link confirms the address; and setup may be finished before that, as the server allows
  const member = client(h.app);
  assert.equal((await member.post('/api/auth/register', { name: 'Testy Confirm', email: 'testy.confirm@example.com', password: 'made-up-password-6', acceptTerms: true, acceptPrivacy: true, termsVersion: (sent as unknown as { termsVersion: string }).termsVersion })).status, 201);
  assert.equal(((await member.get('/api/auth/me')).json.user as { state: string }).state, 'pending_verification');
  for (const [step, data] of [['profile', {}], ['goals', { goals: [] }], ['programme_info', { seen: true }], ['how_it_works', { seen: true }], ['consents', { healthData: true, coachSharing: true, labConsent: true, marketing: false, version: 'web-test' }], ['done', {}]] as const) {
    assert.equal((await member.post('/api/me/onboarding', { step, data })).status, 200, step);
  }
  assert.equal(((await member.get('/api/auth/me')).json.user as { state: string }).state, 'active', 'set up before the address was confirmed');
  const link = await client(h.app).post('/api/auth/resend-verification', { email: 'testy.confirm@example.com' });
  assert.equal(typeof link.json.demoToken, 'string', 'the confirmation page gets the link');
  assert.equal((await client(h.app).post('/api/auth/verify-email', { token: link.json.demoToken })).status, 200);
  assert.equal(((await member.get('/api/auth/me')).json.user as { emailVerified: boolean }).emailVerified, true);

  // the pages: the words for each kind, the email's exactly as before
  const welcome = portalSource('pages/client/Welcome.tsx');
  assert.ok(welcome.includes("import { confirmLinkFrom } from '../../lib/confirmEmail';"));
  assert.ok(welcome.includes('const confirmLink = confirmLinkFrom(config.data);'));
  assert.ok(welcome.includes(`{d.member?.state === 'pending_verification' && confirmLink && <Alert kind="warning" title={d.demo ? 'Confirm your email' : 'Confirm your email first'}>{confirmLink === 'email' ? 'Use the link in the email we sent.' : confirmLink === 'page' ? <>This server sends no email: get your confirmation link on the <a className="bp-link" href="/verify">confirmation page</a>.</> : 'This server sends no email: the people who run it can find your confirmation link in its outbox.'} {d.demo ? 'In this demonstration you can finish setting up first.' : 'Setup continues once the address is confirmed.'}</Alert>}`));
  assert.ok(welcome.includes("disabled={d.member?.state === 'pending_verification' && !d.demo}"), 'the button the demonstration line describes');
  const home = portalSource('pages/client/ClientHome.tsx');
  assert.ok(home.includes("const config = useApi(() => api.get('/public/config'), []);"));
  assert.ok(home.includes(`{d.member?.state === 'pending_verification' && confirmLink && <Alert kind="warning" title="Confirm your email">Blood test bookings wait until your email address is confirmed. {confirmLink === 'email' ? <>Use the link in the email, or <a href="/verify">request it again</a>.</> : confirmLink === 'page' ? <>This server sends no email: get your confirmation link on the <a className="bp-link" href="/verify">confirmation page</a>.</> : 'This server sends no email: the people who run it can find your confirmation link in its outbox.'}</Alert>}`));
  for (const [rel, src] of [['Welcome.tsx', welcome], ['ClientHome.tsx', home]] as const) assert.equal((src.match(/Use the link in the email/g) ?? []).length, 1, `${rel}: the email is named only where one is sent`);
  // the confirmation page those lines link to is served
  assert.match(await served('/verify'), /<h1>Confirm your email<\/h1>/);
});

test('E9 the phone sign-in page and the member activation page have the sign-in page\'s landmarks; the phone page follows a member\'s `next` by E8\'s rule', () => {
  for (const rel of ['pages/auth/PhoneSignIn.tsx', 'pages/auth/MemberActivate.tsx']) {
    const src = portalSource(rel);
    assert.match(src, /<main className="authLayout">\n\s*<BrandMark3D className="authMark" hosted \/>\n\s*<div className="authCard bp-card">[\s\S]*?\n\s*<\/div>\n\s*<\/main>\n\s*<footer className="authFoot small">Bioptime offers general wellbeing guidance and coaching, not medical advice\. <a href="\/privacy">Privacy<\/a> · <a href="\/terms">Terms<\/a> · <a href="\/contact">Support<\/a><\/footer>/, rel);
    assert.doesNotMatch(src, /<div className="authLayout"|<p className="authFoot/, rel);
  }
  const phone = portalSource('pages/auth/PhoneSignIn.tsx');
  assert.ok(phone.includes("import { memberNext } from '../../lib/ownAccount';"));
  assert.match(phone, /const to = next \? memberNext\(next, window\.location\.origin\) : null;\n\s*if \(to\) \{ if \('app' in to\) nav\(to\.app, \{ replace: true \}\); else window\.location\.assign\(to\.page\); return; \}\n\s*nav\(ROLE_HOME\.member, \{ replace: true \}\);/);
  assert.doesNotMatch(phone, /window\.location\.assign\(next\)|nav\(next[,)]/, 'no other way to `next`');
});

test('HS-R-01 the sign-in frame it changed has landmarks: the card in the main one, the small print in a footer', () => {
  // an accessibility check of the changed page asks for one main landmark and all content inside landmarks; the two
  // elements keep their classes, so the page looks as before
  const frame = /function AuthFrame\([\s\S]*?\n\}\n/.exec(portalSource('pages/auth/Logins.tsx'))?.[0] ?? '';
  assert.match(frame, /<main className="authLayout">\n\s*<BrandMark3D className="authMark" hosted \/>\n\s*<div className="authCard bp-card">[\s\S]*\{children\}\n\s*<\/div>\n\s*<\/main>/);
  assert.match(frame, /<footer className="authFoot small">Bioptime offers general wellbeing guidance and coaching, not medical advice\. <a href="\/privacy">Privacy<\/a> · <a href="\/terms">Terms<\/a> · <a href="\/contact">Support<\/a><\/footer>/);
  assert.doesNotMatch(frame, /className="authLayout">[\s\S]*<\/div>\n\s*<\/div>\n\s*<footer|<div className="authLayout"|<p className="authFoot/);
  // no stylesheet of the portal styles these elements by name, so the classes alone place them
  const sheets = [path.join(PLATFORM_ROOT, 'packages', 'design-system', 'tokens.css'), path.join(PLATFORM_ROOT, 'packages', 'design-system', 'components.css')];
  (function walk(dir: string) { for (const f of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, f.name); if (f.isDirectory()) walk(p); else if (p.endsWith('.css')) sheets.push(p); } })(path.join(DASHBOARD, 'src'));
  assert.ok(sheets.some((s) => s.endsWith(path.join('styles', 'dashboard.css'))));
  for (const sheet of sheets) {
    const selectors = [...fs.readFileSync(sheet, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)].map((m) => m[1]);
    assert.deepEqual(selectors.filter((s) => /(^|[\s,>}+~(])(main|footer)(?![\w-])/.test(s)), [], sheet);
  }
});

test('HS-R-01 every site link to "the account you made" asks for the own-account form; the three doors stay plain', async () => {
  // the shared map of sign-in pages, evaluated as the server sends it (it touches no page when loaded)
  const site = await served('/assets/site.js');
  const { SIGN_IN_OF } = await import(`data:text/javascript;base64,${Buffer.from(site).toString('base64')}`) as { SIGN_IN_OF: Record<string, string> };
  assert.deepEqual(SIGN_IN_OF, { member: '/login/client?account=own', coach: '/login/coach', admin: '/login/admin', owner: '/login/admin' });
  // the register page: "Already have an account? Sign in", and the script's "This email already has an account"
  assert.equal(attr(/<a [^>]*>Sign in<\/a>/.exec(byId(await served('/register'), 'below'))![0], 'href'), '/login/client?account=own');
  const register = await served('/assets/register.js');
  assert.match(register, /el\('a', \{ href: SIGN_IN_OF\.member \}, 'Sign in'\)/);
  // the confirmation page's three Sign in buttons, the reset page's button after a new password
  const verify = await served('/assets/verify.js');
  assert.equal((verify.match(/href: SIGN_IN_OF\.member \}, 'Sign in'\)/g) ?? []).length, 2, 'used link and "No link for this address"');
  assert.match(verify, /const where = here \? HOME_OF\[user\.role\] : SIGN_IN_OF\[user\.role\];/, 'confirmed in another browser');
  assert.match(await served('/assets/reset-password.js'), /href: SIGN_IN_OF\[user\.role\] \|\| '\/login' \}, 'Sign in'\)/);
  // the payment page: signed out, and signed in to another kind of account or to another member
  const pay = await served('/assets/pay.js');
  assert.equal((pay.match(/href: `\/login\/client\?account=own&next=\$\{encodeURIComponent\(here\)\}`/g) ?? []).length, 3);
  assert.match(pay, /const here = `\/checkout\/pay\?checkout=\$\{checkoutId\}`;/, 'the page to come back to names the order');
  // no site script or page links a member's own sign-in to the plain member door any more
  for (const file of ['/assets/register.js', '/assets/verify.js', '/assets/reset-password.js', '/assets/pay.js', '/assets/contact.js', '/assets/doors.js']) {
    assert.doesNotMatch(await served(file), /['`]\/login\/client(['`]|\?(?!account=own&|account=own['`]))/, `${file} has no plain member sign-in link`);
  }
  // the doors are unchanged; the member card adds the own-account link, shown by doors.js only where the member door
  // opens the shared sample account
  for (const page of ['/', '/login']) {
    const html = await served(page);
    for (const door of ['/login/client', '/login/coach', '/login/admin']) assert.match(html, new RegExp(`<a class="btn [^"]+" href="${door}">Enter<span class="vh">`), `${page}: the door ${door}`);
    assert.match(html, /<p class="doorHint muted" data-own-account hidden>Made a member account here\? <a href="\/login\/client\?account=own">Sign in to your own account<\/a><\/p>/, `${page}: the own-account link`);
  }
  assert.match(await served('/assets/doors.js'), /for \(const own of document\.querySelectorAll\('\[data-own-account\]'\)\) own\.hidden = !opensWithoutSignIn\(cfg, 'member'\);/);
  // what the pages say about it is true where the doors open without signing in
  const lead = words(/<p class="lead">[\s\S]*?<\/p>/.exec(await served('/login'))![0]);
  assert.equal(lead, 'Members, coaches and the Bioptime team each have their own sign-in. Pick yours: an account signs in only through its own door.');
  const reset = await served('/assets/reset-password.js');
  assert.match(reset, /if \(workspace === 'member' && opensWithoutSignIn\(cfg, workspace\)\) lines\.push\('On this server the member door opens a shared sample account\. To use your own account, sign in with the button below and this password\.'\);/);
  // E3: a tab of a sample account no longer takes the browser's one session back by itself from the visitor's own
  // account (the portal's "One session for every tab", read in the E2 and E3 test below), so the promise names what
  // does end it: signing out, or opening a shared account in its place
  assert.match(register, /if \(opensWithoutSignIn\(cfg, 'member'\)\) lines\.push\('On this server the member door opens a shared sample account\. Your own account stays open in this browser until you sign out or open a shared account in its place, through another door or in another tab\. After that, sign in to it again with your password\.'\);/);
  assert.match(portalSource('lib/auth.tsx'), /const takeBack = useCallback\(async \(ws: Workspace, kind: OpenKind\) => \{/, 'the take-back the note describes is still there');
  // and the portal answers the address with the switch as any member sign-in page, under the portal's policy
  const r = await c.get('/login/client?account=own');
  assert.equal(r.status, 200);
  assert.match(r.text, /<div id="root"><\/div>/);
});

test('HS-R-01 and HS-R-03 doors.js, run as the server sends it: the own-account line where the member door opens the shared sample account, and only there', async () => {
  const OPEN = 'Opens without signing in on this server.';
  const SIGN_IN_MEMBER = 'Sign in with your member account.';
  // no open preview (a desktop app, a server that asks everyone to sign in): the line stays hidden
  const plain = await runDoors(h.app, 'no open preview');
  assert.equal(plain.own.hidden, true);
  assert.equal(plain.hint('member'), SIGN_IN_MEMBER);
  assert.equal(plain.hint('admin'), 'Sign in with your password and a code from your authenticator app.');
  for (const [workspaces, helpers, opensMember] of [['member,coach', '0', true], ['coach', '', false]] as const) {
    const app = await makeApp({ env: { OPEN_PREVIEW: '1', OPEN_PREVIEW_WORKSPACES: workspaces, DEMO_STAFF_HELPERS: helpers, WEBSITE_DIR: HOME, DASHBOARD_DIR: dist } });
    try {
      const page = await runDoors(app.app, `open preview of ${workspaces}`);
      assert.equal(page.own.hidden, !opensMember, `${workspaces}: the own-account line ${opensMember ? 'shows' : 'stays hidden'}`);
      assert.equal(page.hint('member'), opensMember ? OPEN : SIGN_IN_MEMBER);
      assert.equal(page.hint('coach'), OPEN);
      // HS-R-03: a hosted demonstration that keeps its staff helpers back says who the administrators' door is for
      if (helpers === '0') assert.equal(page.hint('admin'), 'For the people who run this server. It asks for a password and a code from an authenticator app.');
    } finally { await app.app.close(); app.db.close(); }
  }
});

test('HS-V-01 the register and privacy pages say that a demonstration hands out reset links, and it does', async () => {
  const page = await served('/register');
  const notice = byId(page, 'madeUp');
  assert.equal(words(notice), 'Use made-up details. A demonstration shows the password reset link on the page instead of emailing it, so anyone who knows the email address of an account made here can choose a new password for it and read what is in it.');
  assert.ok(page.indexOf('id="intro"') < page.indexOf('id="madeUp"') && page.indexOf('id="madeUp"') < page.indexOf('<form'), 'right under the intro, before the form');
  assert.match(await served('/assets/register.js'), /show\(\$\('#intro'\), false\); show\(\$\('#madeUp'\), false\);/, 'it steps aside with the intro once the account is made');
  const privacy = await served('/privacy');
  const who = privacy.slice(privacy.indexOf('<h2>Who can read it</h2>'), privacy.indexOf('</ul>', privacy.indexOf('<h2>Who can read it</h2>')));
  assert.match(words(who), /A demonstration shows a password reset link on the page instead of emailing it, so anyone who knows the email address of an account made here can choose a new password for it and read everything in it\./);
  // what the sentences describe: on a demonstration a stranger gets the reset link of a member made on /register
  const config = (await c.get('/api/public/config')).json as { demo: boolean; termsVersion: string };
  assert.equal(config.demo, true);
  const stranger = client(h.app);
  assert.equal((await client(h.app).post('/api/auth/register', { name: 'Testy Example', email: 'testy.example@example.com', password: 'made-up-password-1', acceptTerms: true, acceptPrivacy: true, termsVersion: config.termsVersion })).status, 201);
  assert.equal(typeof (await stranger.post('/api/auth/password/forgot', { email: 'testy.example@example.com' })).json.demoToken, 'string');
});

test('HS-R-02 the contact page promises no reader and no reply: only who can read a message, and that a free host may lose it', async () => {
  const page = await served('/contact');
  const kept = 'kept on this server as an enquiry that only the people who run the server can read. On a free host it may be deleted when the server restarts.';
  assert.equal(words(byId(page, 'intro')), `Your message is ${kept} A demonstration server sends no email, so do not wait for a reply in your inbox.`);
  assert.match(words(byId(page, 'sent')), new RegExp(`It is ${kept.replace(/\./g, '\\.')} On a demonstration server no email is sent`));
  assert.equal(words(byId(page, 'error')), 'Your message was not sent Give your name, your email address and a message of at least 10 characters, then send it again.');
  const script = await served('/assets/contact.js');
  assert.match(script, new RegExp(`'It is ${kept.replace(/\./g, '\\.')} This demonstration sends no email`));
  for (const [where, text] of [['/contact', page], ['/assets/contact.js', script]] as const) {
    assert.doesNotMatch(text, /administrator (reads|can read)|for the Bioptime team|we can reply to/, `${where} promises no reader and no reply`);
  }
  const privacy = await served('/privacy');
  assert.doesNotMatch(privacy, /administrators (of this server )?can read|The administrators of this server/);
  assert.match(privacy, /<li>The people who run this server can read all of it\.<\/li>/);
  assert.match(privacy, /kept in an outbox that the people who run this server can read\./);
  // E6: the description search and share previews show, and the privacy page's last word on questions, say the same
  assert.equal(attr(/<meta name="description"[^>]*>/.exec(page)![0], 'content'), 'Send a question from this Bioptime demonstration. It is kept on this server for the people who run it.');
  assert.doesNotMatch(page, /Bioptime team/, 'the contact page names no team that reads the message');
  const please = privacy.slice(privacy.indexOf('<h2>So, please</h2>'), privacy.indexOf('</p>', privacy.indexOf('<h2>So, please</h2>')));
  assert.equal(words(please), 'So, please Use made-up details. Do not enter real health information, real blood test results or real card numbers. Questions sent through the contact form stay on this server, and no reply comes by email.');
  assert.match(please, /<a href="\/contact">contact form<\/a>/);
  assert.doesNotMatch(privacy, /If you have a question, use the/);
});

test('HS-R-04 the confirmation and reset pages do not say a message was or will be sent', async () => {
  const verify = await served('/verify');
  assert.equal(words(byId(verify, 'intro')), 'A link confirms your email address. If you do not have yours, or it is too old, get a new one here.');
  assert.equal(words(byId(verify, 'submit')), 'Get a new link');
  const reset = await served('/reset-password');
  const intro = 'Enter the email address of your account to get a link for choosing a new password.';
  assert.equal(words(byId(reset, 'intro')), intro);
  assert.equal(words(byId(reset, 'requestSubmit')), 'Get a reset link');
  const resetScript = await served('/assets/reset-password.js');
  assert.match(resetScript, new RegExp(`intro\\.textContent = '${intro.replace(/\./g, '\\.')}';`), 'the script writes the same intro');
  const verifyScript = await served('/assets/verify.js');
  for (const [where, text] of [['/verify', verify], ['/reset-password', reset], ['/assets/verify.js', verifyScript], ['/assets/reset-password.js', resetScript]] as const) {
    assert.doesNotMatch(text, /we sent|we will send|we send|Send a new link|Send the reset link|The link was not sent/, `${where} says nothing was or will be sent`);
  }
  assert.match(verifyScript, /notice\(status, 'error', 'No new link yet',/);
  assert.match(resetScript, /notice\(status, 'error', 'No reset link yet',/);
});

test('HS-R-05 the mobile number field keeps a number written with spaces, brackets or dashes whole', async () => {
  const phone = /<input [^>]*\bid="phone"[^>]*>/.exec(await served('/register'))![0];
  const limit = attr(phone, 'maxlength');
  for (const written of ['+1 (415) 555-0123', '+44 (0)20 7946 0958', '+91 98123 45678']) {
    assert.ok(limit === undefined || Number(limit) >= written.length, `"${written}" fits the field (maxlength ${limit})`);
  }
  // the script takes the spaces, brackets and dashes out before it sends the number (site.js phoneForApi, run here as
  // the server sends it), and E7: a "(0)" after the country code as well, the digit dialled only from inside the country
  assert.match(await served('/assets/register.js'), /const phone = phoneForApi\(input\.phone\.value\);/);
  const { phoneForApi } = await siteHelpers() as { phoneForApi: (value: string) => string };
  const written: Array<[string, string]> = [
    ['+1 (415) 555-0123', '+14155550123'], ['+91 98123 45678', '+919812345678'], ['+91-981-234-5678', '+919812345678'], [' +919812345678 ', '+919812345678'],
    ['+44 (0)20 7946 0958', '+442079460958'], ['+44(0)20 7946 0958', '+442079460958'], ['+44 (0) 20 7946 0958', '+442079460958'], ['(+44) (0)20 7946 0958', '+442079460958'],
    ['020 7946 0958', '02079460958'], ['', ''],
  ];
  for (const [as, sent] of written) assert.equal(phoneForApi(as), sent, JSON.stringify(as));
  const config = (await c.get('/api/public/config')).json as { termsVersion: string };
  for (const [as, stored, email] of [['+1 (415) 555-0123', '+14155550123', 'testy.phone@example.com'], ['+44 (0)20 7946 0958', '+442079460958', 'testy.trunk@example.com']] as const) {
    const member = client(h.app);
    const made = await member.post('/api/auth/register', { name: 'Testy Phone', email, password: 'made-up-password-2', phone: phoneForApi(as), acceptTerms: true, acceptPrivacy: true, termsVersion: config.termsVersion });
    assert.equal(made.status, 201, as);
    assert.equal(((await member.get('/api/auth/me')).json.user as { phone?: string }).phone, stored, as);
  }
});

test('HS-R-06 without script the portal says why it is empty, under its own policy; the doors say it too', async () => {
  for (const url of ['/login/client', '/login/client?account=own', '/client']) {
    const r = await c.get(url);
    assert.equal(r.status, 200, url);
    const note = /<noscript>([\s\S]*?)<\/noscript>/.exec(r.text);
    assert.ok(note, `${url}: the portal page has a note for a browser without script`);
    assert.equal(words(note[1]!), 'The Bioptime portal needs JavaScript It is switched off in this browser. Switch it on and load the page again.');
    // a page of its own, then: one main landmark holding everything, with a heading
    assert.match(note[1]!, /^<main style="[^"]*"><h1 style="[^"]*">The Bioptime portal needs JavaScript<\/h1><p style="[^"]*">It is switched off in this browser\. Switch it on and load the page again\.<\/p><\/main>$/);
    assert.doesNotMatch(note[1]!, /<script|on[a-z]+=/i, 'the note carries no script');
    // its inline style is allowed by the portal's policy, which still allows no inline script
    const csp = String(r.headers['content-security-policy']);
    assert.match(csp, /(^|; )style-src 'self' 'unsafe-inline'(;|$)/, csp);
    assert.match(csp, /(^|; )script-src 'self'(;|$)/, csp);
    // the portal stays installable: the manifest link and the theme colour are still there, and the manifest is served
    assert.match(r.text, /<link rel="manifest" href="\/portal\/manifest\.webmanifest" \/>/);
    assert.match(r.text, /<meta name="theme-color" content="#[0-9A-Fa-f]{6}" \/>/);
  }
  const manifest = await c.get('/portal/manifest.webmanifest');
  assert.equal(manifest.status, 200);
  assert.equal((JSON.parse(manifest.text) as { start_url: string }).start_url, '/login');
  for (const page of ['/', '/login']) {
    const html = await served(page);
    const note = /<\/div>\n<noscript><p class="note">([\s\S]*?)<\/p><\/noscript>/.exec(html);
    assert.ok(note, `${page}: a note right under the doors`);
    assert.equal(note[1], 'The portal behind these doors needs JavaScript, which is switched off in this browser. Switch it on and load the page again.');
  }
});

test('HS-R-07 the tick boxes are drawn in the brand colours, and the system draws its own under forced colours', async () => {
  const css = await served('/assets/site.css');
  const rule = (selector: string) => {
    const m = new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\:]/g, '\\$&')} \\{([^}]*)\\}`, 'm').exec(css);
    assert.ok(m, `${selector} has a rule`);
    return m[1]!;
  };
  const box = rule('.check input');
  assert.match(box, /appearance: none; -webkit-appearance: none;/, 'the browser does not draw its grey box');
  assert.doesNotMatch(box, /accent-color/);
  assert.match(box, /border: 1px solid var\(--white-64\);/);
  assert.match(box, /background: var\(--black\) center \/ 16px 16px no-repeat;/);
  const ticked = rule('.check input:checked');
  assert.match(ticked, /border-color: var\(--white\); background-color: var\(--white\);/);
  assert.match(ticked, /background-image: url\("data:image\/svg\+xml,[^"]*stroke='%23000000'[^"]*"\);/, 'a black tick');
  assert.match(rule('.check input:hover'), /border-color: var\(--white\);/);
  assert.match(rule('.check input:focus-visible'), /outline: 2px solid var\(--white\); outline-offset: 2px;/, 'the focus ring stays');
  // only the brand's black, white and white tints in these rules (the tick is black, written for a data address)
  for (const text of [box, ticked]) {
    for (const colour of text.match(/#[0-9a-f]{3,8}\b|%23[0-9a-f]{6}|rgba?\([^)]*\)|var\(--[a-z0-9-]+\)/gi) ?? []) {
      assert.ok(['var(--black)', 'var(--white)', 'var(--white-64)', '%23000000'].includes(colour), `brand colour: ${colour}`);
    }
  }
  assert.match(css, /@media \(forced-colors: active\) \{\n\s*\.check input \{ appearance: auto; -webkit-appearance: auto; \}\n\}/);
  // the boxes stay real tick boxes inside their labels, so a click on the words and the keyboard still work
  const register = await served('/register');
  for (const id of ['acceptTerms', 'acceptPrivacy', 'marketing', 'showPassword']) assert.match(register, new RegExp(`<label class="check[^"]*"><input type="checkbox" id="${id}"[^>]*> <span>`), id);
});

test('HS-R-03 and HS-R-08: the administrators\' door on a demonstration that keeps its staff helpers back, and a missing full release', async () => {
  const doors = await served('/assets/doors.js');
  assert.match(doors, /const ADMIN_RUN = 'For the people who run this server\. It asks for a password and a code from an authenticator app\.';/);
  assert.match(doors, /hint\.textContent = opensWithoutSignIn\(cfg, workspace\) \? OPEN : workspace === 'admin' && cfg\.demoStaffHelpers === false \? ADMIN_RUN : SIGN_IN\[workspace\] \|\| '';/);
  const download = await served('/download');
  assert.match(words(/<p class="notice"><strong>If a button answers "Not Found"<\/strong>[\s\S]*?<\/p>/.exec(download)![0]), /^If a button answers "Not Found" , no full release has been published yet: look at the releases page , where test builds marked Pre-release may already be\.$/);
});
