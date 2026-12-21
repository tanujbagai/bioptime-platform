/* The preview gate: one shared password in front of the whole server, for a demo that lives on a public address. With
   PREVIEW_GATE_PASSWORD set (api/config.ts), a caller who has not given the password gets nothing this server holds:
   no page, no file, no API answer and no "not found" either. Off, with no hook and no route registered, when the
   variable is unset or blank.

   Ways in, any one of them:
   - the gate cookie, set by the password page below;
   - X-Bioptime-Gate: Basic base64(user:password), the phone app's header (apps/mobile/src/lib/config.ts);
   - Authorization: Basic with the same value. The API reads Authorization only when it starts with Bearer, so this
     does not disturb a session;
   - only for the one document it opens: a link of a few minutes that the phone app opens in its in-app browser,
     which carries neither of the above (api/http/signedLinks.ts: GET or HEAD of exactly that address, with a token
     this server signed for it that still counts, read as the route reads it). Only a caller who passed the gate and
     is signed in can ask for one.

   Always open, matched on the raw request path with exact strings: GET and HEAD of /api/health (the host's health
   check), /favicon.ico, /portal/manifest.webmanifest and the icon files of /portal/icons/ (a browser fetches the
   manifest and its icons without cookies), and POST /preview-gate (the password page's form). A path with "..", a
   percent sign, a backslash or two slashes in a row is never open, and neither is a name the server would answer
   with something else: an icon or a manifest that is not a file of the portal build would be answered with the
   portal's page, and a favicon without its route with the site's "not found" page.

   Refusals:
   - a browser opening a page (GET that accepts text/html, not under /api/) gets 401 and the password page: one form,
     no script, nothing fetched from anywhere, its own content policy. The form's own answers are pages too;
   - everything else gets 401 JSON in the API's error shape: GATE_EXPIRED when no password came with the request (the
     portal and the built-in site load the page again on it, which brings up the password page), GATE_CREDENTIALS
     when the one that came is wrong (the phone app reads that code). A caller that is not a browser (no
     Sec-Fetch-Site header) also gets WWW-Authenticate: Basic, which is how the phone app tells a gate from a dead
     session; a browser never does, or it would raise its own password box inside the portal;
   - never HTML under /api/, and never 502, 503 or 504: the phone app reads those as "Service not reached".

   Wrong passwords: ten different wrong ones from one address within ten minutes close the gate to that address (429
   with Retry-After) until the oldest is ten minutes old. A request that passes never counts, and neither does one
   that only shows a cookie. The same wrong value sent again is the same attempt: the phone app sends its saved
   password with every request, and one mistyped password must not lock out everybody behind the same address. The
   list of addresses is bounded; while it is full, an address that is not on it is refused until an entry runs out,
   so nobody gains guesses by filling it. Passwords are compared in constant time, as keyed digests, and a wrong user
   name costs the same work as a wrong password.

   The gate runs before every other hook except the host-name guard (api/http/app.ts), so it reads the Cookie header
   itself and sets its own security headers: on a refusal, the hooks that would have set them never ran. What it lets
   through is marked private, so that a cache between the server and the visitor never hands it to someone else. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';

export const GATE_COOKIE = 'bp_gate';
export const GATE_HEADER = 'x-bioptime-gate';
/** The password page's form posts here. */
export const GATE_PATH = '/preview-gate';
export const GATE_CHALLENGE = 'Basic realm="Bioptime preview"';
/** The file names of the portal's web-app icons: the only files of /portal/icons/ the gate leaves open. */
export const ICON_NAME = /^[a-z0-9-]+\.png$/;
const ICONS_PREFIX = '/portal/icons/';
const COOKIE_SECONDS = 30 * 24 * 60 * 60;

/* ---------- the always-open list ---------- */

/** What the always-open list asks about this server's files. None of the three is given a path from the request. */
export type OpenFiles = {
  /** Does the server have its own /favicon.ico route? */
  favicon: () => boolean;
  /** Is the web-app manifest a file of the portal build? */
  manifest: () => boolean;
  /** Is this name a file of the portal build's icons folder? */
  icon: (name: string) => boolean;
};

/** Is this request one the gate leaves open? Decided on the method and the raw request path, with exact strings. */
export function alwaysOpen(method: string, rawUrl: string, files: OpenFiles): boolean {
  const p = pathOf(rawUrl);
  if (p.includes('..') || p.includes('%') || p.includes('\\') || p.includes('//')) return false;
  if (method === 'POST') return p === GATE_PATH;
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (p === '/api/health') return true;
  if (p === '/favicon.ico') return files.favicon();
  if (p === '/portal/manifest.webmanifest') return files.manifest();
  if (!p.startsWith(ICONS_PREFIX)) return false;
  const name = p.slice(ICONS_PREFIX.length);
  return ICON_NAME.test(name) && files.icon(name);
}

/** The path of a raw request URL: everything before the first question mark. */
function pathOf(rawUrl: string): string {
  const q = rawUrl.indexOf('?');
  return q === -1 ? rawUrl : rawUrl.slice(0, q);
}

/** Is this path under /api, however it is spelt? Judged generously (decoded, slashes merged, lower case), because an
 *  API caller must never be handed the password page. */
function underApi(p: string): boolean {
  let d = p.split('#', 1)[0]!;
  try { d = decodeURIComponent(d); } catch { /* not decodable: judged as it is */ }
  d = d.replace(/[\\/]+/g, '/').toLowerCase();
  return d === '/api' || d.startsWith('/api/');
}

/** The icon files of the portal build: read from the folder's own listing, so no path is ever built from a request. */
function iconFiles(dir: string): Set<string> {
  try { return new Set(fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && ICON_NAME.test(e.name)).map((e) => e.name)); } catch { return new Set(); }
}

function isFile(file: string): boolean {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

/* ---------- where the password page leads ---------- */

/** Where a visitor goes once the password is right: `next` when it is a path on this server (one leading slash, then
 *  neither a slash nor a backslash, plain printable characters only, not the form's own address), else the front page.
 *  Anything else could send the visitor to another site. */
export function safeNext(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2000) return '/';
  if (value[0] !== '/' || value[1] === '/' || value[1] === '\\') return '/';
  for (let i = 0; i < value.length; i++) { const c = value.charCodeAt(i); if (c < 0x20 || c > 0x7e) return '/'; }
  return pathOf(value) === GATE_PATH ? '/' : value;
}

/* ---------- credentials ---------- */

/** A password or user name as it is compared: one Unicode form (as the account sign-in compares), no spaces around it. */
const tidy = (s: string): string => s.normalize('NFKC').trim();

/** The user name and password of a Basic credential (RFC 7617), or null when the value is not one. */
export function basicCredentials(value: string): { user: string; password: string } | null {
  const m = /^basic\s+([a-z0-9+/_=-]+)$/i.exec(value.trim());
  if (!m) return null;
  const text = Buffer.from(m[1]!, 'base64').toString('utf8');
  const colon = text.indexOf(':');
  return colon === -1 ? null : { user: text.slice(0, colon), password: text.slice(colon + 1) };
}

/** The gate credential a request carries: the phone app's header, else Authorization when it is Basic. */
function presentedCredential(req: FastifyRequest): string | undefined {
  const own = req.headers[GATE_HEADER];
  const gateValue = (Array.isArray(own) ? own[0] : own)?.trim();
  if (gateValue) return gateValue;
  const authorization = req.headers.authorization?.trim();
  return authorization && /^basic(\s|$)/i.test(authorization) ? authorization : undefined;
}

/* ---------- the cookie ---------- */

/** The key that signs the gate cookie. It depends on the session secret, the user name and the password, so changing
 *  any of them ends every gate sign-in. */
export function gateCookieKey(sessionSecret: string, user: string, password: string): Buffer {
  return createHmac('sha256', sessionSecret).update(`bioptime preview gate\0${user}\0${password}`).digest();
}

/** A gate cookie value: the second it stops counting, a dot, and the signature over that number. */
export function signGateCookie(key: Buffer, expiresAtSeconds: number): string {
  return `${expiresAtSeconds}.${createHmac('sha256', key).update(`gate cookie ${expiresAtSeconds}`).digest('base64url')}`;
}

/** Is this cookie value one this server signed, and still inside its 30 days? */
export function gateCookieValid(key: Buffer, value: string, nowMs: number): boolean {
  const m = /^(\d{1,11})\.[A-Za-z0-9_-]{43}$/.exec(value);
  if (!m) return false;
  const given = Buffer.from(value);
  const signed = Buffer.from(signGateCookie(key, Number(m[1])));
  return given.length === signed.length && timingSafeEqual(given, signed) && Number(m[1]) * 1000 > nowMs;
}

/** The values a Cookie header gives for one name (a few at most: nobody needs more). */
function cookieValues(header: string | undefined, name: string): string[] {
  const values: string[] = [];
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq !== -1 && part.slice(0, eq).trim() === name) values.push(part.slice(eq + 1).trim());
    if (values.length === 4) break;
  }
  return values;
}

/* ---------- wrong attempts ---------- */

/** The name one caller's wrong attempts are counted under: the address, or for IPv6 the /64 network around it (a
 *  provider hands one customer at least that much, so single addresses would be free to change). */
export function addressKey(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (v4) return v4[1]!;
  if (!ip.includes(':')) return ip.slice(0, 64);
  const [head = '', tail] = ip.split('%', 1)[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...new Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':')}::/64`;
}

type Attempt = { mark: string; at: number };

/** The wrong attempts of the last ten minutes, by address. `mark` tells one wrong value from another without keeping
 *  it: a value sent again inside the window is the same attempt. */
export class WrongAttempts {
  private readonly byAddress = new Map<string, Attempt[]>();
  private sweptAt = 0;

  constructor(private readonly max = 10, private readonly windowMs = 10 * 60 * 1000, private readonly maxAddresses = 10_000) {}

  /** The attempts of an address that are still inside the window, oldest first. */
  private live(address: string, now: number): Attempt[] | undefined {
    const list = this.byAddress.get(address);
    if (!list) return undefined;
    // out of the window, or from a clock that has since been set back
    while (list.length && (now - list[0]!.at >= this.windowMs || list[0]!.at > now)) list.shift();
    if (!list.length) { this.byAddress.delete(address); return undefined; }
    return list;
  }

  /** Is there room for one more address? A full list is first cleared of the addresses whose attempts have all left
   *  the window (at most once a second: that reads the whole list). */
  private room(now: number): boolean {
    if (this.byAddress.size < this.maxAddresses) return true;
    if (Math.abs(now - this.sweptAt) >= 1000) { this.sweptAt = now; for (const address of [...this.byAddress.keys()]) this.live(address, now); }
    return this.byAddress.size < this.maxAddresses;
  }

  /** The seconds this address must wait before a password from it is looked at again; 0 when it may try now. */
  lockedFor(address: string, now: number): number {
    const list = this.live(address, now);
    if (list && list.length >= this.max) return Math.max(1, Math.ceil((list[0]!.at + this.windowMs - now) / 1000));
    if (!list && !this.room(now)) return 60; // the list is full of other addresses: nothing more is taken for now
    return 0;
  }

  /** Notes one wrong attempt. */
  record(address: string, mark: string, now: number): void {
    const list = this.live(address, now);
    if (list) { if (list.length < this.max && !list.some((a) => a.mark === mark)) list.push({ mark, at: now }); return; }
    if (this.room(now)) this.byAddress.set(address, [{ mark, at: now }]);
  }

  /** How many addresses the list holds. */
  get addresses(): number { return this.byAddress.size; }
}

/* ---------- the password page ---------- */

/* The look of the built-in site (apps/home/assets/site.css): black, white and the one red, the red kept for the single
   action. The page may fetch nothing, so the typefaces are whatever the device has. */
const PAGE_STYLE = [
  '*,*::before,*::after{box-sizing:border-box}',
  'html{-webkit-text-size-adjust:100%;text-size-adjust:100%;color-scheme:dark}',
  "body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#000000;color:#FFFFFF;font:400 16px/24px Montserrat,system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;overflow-wrap:break-word}",
  'main{width:100%;max-width:420px}',
  '.name{margin:0 0 20px;font-weight:700}',
  "h1{margin:0 0 16px;font:400 clamp(2.25rem,9vw,3rem)/1.08 'Bebas Neue',system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;text-transform:uppercase;letter-spacing:0.01em}",
  'p{margin:0}',
  '.hint{margin-top:8px;color:rgba(255,255,255,0.64)}',
  '.problem{margin-top:24px;padding-left:10px;border-left:3px solid #EE3324;font-weight:700}',
  'form{display:flex;flex-direction:column;gap:8px;margin-top:24px}',
  'label{font-size:14px;line-height:20px;font-weight:700}',
  'input{width:100%;min-height:48px;padding:0 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.64);background:#000000;color:#FFFFFF;font:inherit}',
  'input:hover{border-color:#FFFFFF}',
  'input:focus,button:focus-visible{outline:2px solid #FFFFFF;outline-offset:2px}',
  'button{width:100%;min-height:48px;margin-top:16px;padding:10px 24px;border-radius:28px;border:2px solid #EE3324;background:#EE3324;color:#FFFFFF;font:inherit;font-weight:700;font-size:19px;cursor:pointer}',
  'button:hover{border-color:#FFFFFF}',
].join('');

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The password page. `next` is where the form sends the visitor afterwards; `problem` is one line about the last try. */
export function gatePage(next: string, problem = ''): string {
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#000000">
<title>Preview password · Bioptime</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<main>
<p class="name">Bioptime</p>
<h1>Private preview</h1>
<p>This preview of Bioptime is shared by invitation. Enter the preview password to go on.</p>
<p class="hint">The person who gave you this address has the password.</p>
${problem ? `<p class="problem" role="alert">${escapeHtml(problem)}</p>\n` : ''}<form method="post" action="${GATE_PATH}">
<input type="hidden" name="next" value="${escapeHtml(safeNext(next))}">
<label for="password">Preview password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
<button type="submit">Continue</button>
</form>
</main>
</body>
</html>
`;
}

/** The content policy of the password page: its own style and its own form, and nothing else. */
export function gatePagePolicy(): string {
  return `default-src 'none'; img-src 'self'; style-src 'sha256-${createHash('sha256').update(PAGE_STYLE).digest('base64')}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;
}

/* ---------- refusals ---------- */

const waitText = (seconds: number): string => { const m = Math.max(1, Math.ceil(seconds / 60)); return m === 1 ? '1 minute' : `${m} minutes`; };

type Reason = 'missing' | 'wrong' | 'locked' | 'elsewhere';
const REFUSALS: Record<Reason, { status: number; code: string; message: (wait: number) => string; onPage: (wait: number) => string }> = {
  missing: {
    status: 401, code: 'GATE_EXPIRED', onPage: () => '',
    message: () => 'This preview is behind a password. Open the front page of this site in a browser and enter the password, then load this page or open this link again.',
  },
  wrong: { status: 401, code: 'GATE_CREDENTIALS', message: () => 'The preview user name or password is not right.', onPage: () => 'That password is not right. Check it and try again.' },
  locked: { status: 429, code: 'GATE_LOCKED', message: (wait) => `Too many wrong preview passwords. Try again in ${waitText(wait)}.`, onPage: (wait) => `Too many wrong passwords. Try again in ${waitText(wait)}.` },
  elsewhere: { status: 403, code: 'GATE_CROSS_SITE', message: () => 'The preview password is entered on this site\'s own password page.', onPage: () => 'Enter the password on this page.' },
};

/** Marks an answer the gate let through as private: a cache shared between visitors (a proxy, a content network) must
 *  not keep it and hand it to someone who never gave the password. An answer that already says private or no-store
 *  stays as it is. */
function keepOutOfSharedCaches(reply: FastifyReply): void {
  const own = reply.getHeader('cache-control');
  const text = Array.isArray(own) ? own.join(', ') : own === undefined ? '' : String(own);
  if (/\b(?:private|no-store)\b/i.test(text)) return;
  reply.header('cache-control', /\bpublic\b/i.test(text) ? text.replace(/\bpublic\b/gi, 'private') : text ? `private, ${text}` : 'private');
}

/* ---------- registration ---------- */

export type PreviewGate = {
  /** Adds the gate's own response headers and the password form's routes. Call it once, after the app's own onSend
   *  hooks and before its routes: the headers of a gate answer are then the last word, and the form's routes run
   *  every hook of the app. */
  finish(): void;
};

/** Registers the gate as an onRequest hook and returns it, or registers nothing and returns null when no preview
 *  password is set. Call it before anything but the host-name guard adds a hook (api/http/app.ts). `signedLink` says
 *  whether a request opens a document link that is let through on its own (api/http/signedLinks.ts); without it, none
 *  is. */
export function registerPreviewGate(app: FastifyInstance, config: Pick<Config, 'previewGate' | 'SESSION_SECRET' | 'PUBLIC_ORIGIN' | 'dashboardDir'>, now: () => number = Date.now, signedLink?: (method: string, rawUrl: string, nowMs: number) => boolean): PreviewGate | null {
  const gate = config.previewGate;
  if (!gate) return null;
  const secure = /^https:\/\//i.test(config.PUBLIC_ORIGIN);
  const cookieKey = gateCookieKey(config.SESSION_SECRET, gate.user, gate.password);
  // credentials are compared as digests under a key of this start: equal lengths whatever was sent, and nothing of
  // the password in how long the comparison takes
  const compareKey = randomBytes(32);
  const digest = (value: string): Buffer => createHmac('sha256', compareKey).update(value).digest();
  const wantUser = digest(tidy(gate.user));
  const wantPassword = digest(tidy(gate.password));
  const right = (user: string, password: string): boolean => {
    const userOk = timingSafeEqual(digest(tidy(user)), wantUser);
    const passwordOk = timingSafeEqual(digest(tidy(password)), wantPassword); // worked out whatever the user name was
    return userOk && passwordOk;
  };
  const mark = (value: string): string => digest(`wrong attempt\0${value}`).toString('base64url').slice(0, 16);

  const iconsDir = path.join(config.dashboardDir, 'icons');
  const manifestFile = path.join(config.dashboardDir, 'manifest.webmanifest');
  const files: OpenFiles = {
    favicon: () => app.hasRoute({ method: 'GET', url: '/favicon.ico' }),
    manifest: () => isFile(manifestFile),
    icon: (name) => iconFiles(iconsDir).has(name),
  };

  const attempts = new WrongAttempts();
  // what became of each request: the gate answered it itself, or let it through on a password or a cookie
  const answered = new WeakMap<object, 'own' | 'passed'>();

  const refuse = (req: FastifyRequest, reply: FastifyReply, reason: Reason, next: string, wait = 0): FastifyReply => {
    answered.set(req.raw, 'own');
    const refusal = REFUSALS[reason];
    reply.code(refusal.status);
    if (wait) reply.header('retry-after', String(wait));
    const p = pathOf(req.url);
    const browserPage = String(req.headers.accept ?? '').toLowerCase().includes('text/html') && !underApi(p) && (req.method === 'GET' || (req.method === 'POST' && p === GATE_PATH));
    if (browserPage) return reply.type('text/html; charset=utf-8').send(gatePage(next, refusal.onPage(wait)));
    if (refusal.status === 401 && req.headers['sec-fetch-site'] === undefined) reply.header('www-authenticate', GATE_CHALLENGE);
    return reply.send({ error: { code: refusal.code, message: refusal.message(wait) } });
  };

  app.addHook('onRequest', async (req, reply) => {
    if (alwaysOpen(req.method, req.url, files)) return;
    if (cookieValues(req.headers.cookie, GATE_COOKIE).some((value) => gateCookieValid(cookieKey, value, now()))) { answered.set(req.raw, 'passed'); return; }
    if (signedLink?.(req.method, req.url, now())) { answered.set(req.raw, 'passed'); return; }
    const presented = presentedCredential(req);
    if (presented === undefined) return refuse(req, reply, 'missing', req.url);
    const address = addressKey(req.ip);
    const wait = attempts.lockedFor(address, now());
    if (wait) return refuse(req, reply, 'locked', req.url, wait);
    const credentials = basicCredentials(presented);
    if (credentials && right(credentials.user, credentials.password)) { answered.set(req.raw, 'passed'); return; }
    attempts.record(address, mark(credentials ? `${tidy(credentials.user)}\0${tidy(credentials.password)}` : presented), now());
    return refuse(req, reply, 'wrong', req.url);
  });

  let finished = false;
  // a gate without its second half would answer with another page's headers and have no form: better not to start
  app.addHook('onReady', async () => { if (!finished) throw new Error('preview gate: finish() was not called (api/http/app.ts must call it after its onSend hooks)'); });
  return {
    finish(): void {
      if (finished) return;
      finished = true;
      const ownHeaders: Array<[string, string]> = [
        ['cache-control', 'no-store'], ['content-security-policy', gatePagePolicy()], ['x-content-type-options', 'nosniff'],
        ['x-frame-options', 'DENY'], ['referrer-policy', 'no-referrer'], ['x-robots-tag', 'noindex, nofollow'],
        ...(secure ? [['strict-transport-security', 'max-age=31536000; includeSubDomains'] as [string, string]] : []),
      ];
      app.addHook('onSend', async (req, reply, payload) => {
        const state = answered.get(req.raw);
        if (state === 'own') for (const [name, value] of ownHeaders) reply.header(name, value);
        else if (state === 'passed') keepOutOfSharedCaches(reply);
        return payload;
      });

      // the password page's form. A browser says where a form was sent from: one sent from another site is refused
      // unread, so no other page can try passwords through its visitors
      app.post(GATE_PATH, async (req, reply) => {
        const body = (req.body !== null && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
        const field = (name: string): string => (typeof body[name] === 'string' ? (body[name] as string) : '');
        const next = safeNext(field('next'));
        const from = req.headers['sec-fetch-site'];
        if (from !== undefined && from !== 'same-origin' && from !== 'none') return refuse(req, reply, 'elsewhere', next);
        if (!tidy(field('password'))) return refuse(req, reply, 'missing', next);
        const address = addressKey(req.ip);
        const wait = attempts.lockedFor(address, now());
        if (wait) return refuse(req, reply, 'locked', next, wait);
        const user = tidy(field('user')) || gate.user;
        if (!right(user, field('password'))) {
          attempts.record(address, mark(`${user}\0${tidy(field('password'))}`), now());
          return refuse(req, reply, 'wrong', next);
        }
        answered.set(req.raw, 'own');
        reply.header('set-cookie', `${GATE_COOKIE}=${signGateCookie(cookieKey, Math.floor(now() / 1000) + COOKIE_SECONDS)}; Max-Age=${COOKIE_SECONDS}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
        if (String(req.headers.accept ?? '').toLowerCase().includes('text/html')) return reply.redirect(next, 303);
        return reply.send({ ok: true, next });
      });
      // only a caller the gate has let in gets this far: there is nothing to show at the form's own address
      app.get(GATE_PATH, async (_req, reply) => reply.redirect('/', 303));
    },
  };
}
