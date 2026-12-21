/* The rules about a member's own account (the member sign-in page pages/auth/Logins.tsx, the phone page and lib/auth.tsx),
   kept apart as plain functions without React so the API's tests load this file as it is.
   - ?account=own: the website's links to "the account you made" use it (apps/home: SIGN_IN_OF.member in site.js, the
     own-account line under the doors, the register, confirmation, reset and payment pages). Where the open preview opens
     the member workspace, the plain member page opens the shared sample account and shows no form; with the switch it
     shows the form, also over a session the browser holds already, unless that session is a member account of the
     visitor's own: that one goes on into the member portal, as on the plain page. A link that also carries `next` comes
     from a page that has already looked at the member account the browser holds and needs another one (the payment
     page's "Sign in as another member"), so over a member account it shows the form on every server. Anywhere else, and
     on the coach and administrator pages, the switch changes nothing.
   - `next` after a member signs in (already a same-site path: safeNext in Logins.tsx; the phone page, PhoneSignIn.tsx,
     follows its own by the same rule): into the member portal, or to a page of the website such as the payment page.
     Never into the coach or administrator workspace, and never to a sign-in page: the member is signed in by then, and
     a sign-in page hands the visit on (in the open preview the coach and administrator ones open their shared accounts
     in place of the member's own; the phone page follows a `next` of its own). Such a `next` is not followed; the
     member goes to their home.
   - A member account of the visitor's own (ownMemberAccount) is never replaced by the shared sample account behind the
     visitor's back (lib/auth.tsx). Where the open preview opens the member workspace, a tab whose own account ended
     (the session expired, or was signed out elsewhere, or another tab's account took the browser's one session) goes
     to this form again, saying the session ended, and back to the page it was on afterwards (ownAccountAgain); and a
     tab of a sample account does not take the browser's session back by itself from an own account. */

/** The demonstration's own accounts all live on this reserved domain (README, demo accounts): the shared sample account
    the open preview opens is one of them, and none is made on the website. */
export const DEMO_ACCOUNT_DOMAIN = '@demo.bioptime.test';

/** The account the browser holds, as GET /auth/me reports it (null when none). */
export type HeldAccount = { role: string; email: string } | null | undefined;

/** A member account of the visitor's own: a member's, and not one of the demonstration's own accounts (made on the
    website or by invitation). Nothing but its password opens it again: the open preview opens only its shared
    accounts. */
export function ownMemberAccount(held: HeldAccount): boolean {
  return !!held && held.role === 'member' && typeof held.email === 'string' && !held.email.toLowerCase().endsWith(DEMO_ACCOUNT_DOMAIN);
}

/** Where the member workspace sends a tab whose own member account ended, where the open preview opens that workspace:
    this page's form for the account, saying the session ended, and then back to `path` (the page the tab was on). */
export function ownAccountAgain(path: string): string {
  return `/login/client?account=own&expired=1&next=${encodeURIComponent(path)}`;
}

/** Whether the member sign-in page shows its form where it would otherwise go on without one: with ?account=own, where
    the open preview opens the member workspace (instead of the shared sample account), but not when the browser already
    holds a member account of the visitor's own; and, on every server, over a member account the page that sent the
    visitor (`next`) has found is not the one it needs. */
export function ownAccountForm(page: 'client' | 'coach' | 'admin', account: string | null, memberOpens: boolean, held: HeldAccount, next?: string | null): boolean {
  if (page !== 'client' || account !== 'own') return false;
  const member = !!held && held.role === 'member';
  if (member && next) return true;
  if (!memberOpens) return false;
  return !ownMemberAccount(held);
}

/** The paths that lead into another workspace or to a sign-in page (the portal's routes, App.tsx, where /dashboard/login
    leads to the coach sign-in; React Router matches them in any letter case). */
const NOT_AFTER_SIGN_IN = /^\/(coach|admin|login|dashboard\/login)(\/|$)/i;

/** Where a member goes for `next` once signed in: { app } inside the member portal, { page } loaded in full (a page of
    the website), or null: not followed. The path is also read as a browser or the portal's router may yet read it
    (percent-encoded slashes and dots spelled out, dot segments resolved), so no other spelling of those paths gets
    through; anything that cannot be read is not followed either. */
export function memberNext(next: string, origin: string): { app: string } | { page: string } | null {
  try {
    const url = new URL(next, origin);
    if (url.origin !== origin) return null;
    const decoded = decodeURIComponent(url.pathname);
    const resolved = new URL(decoded.replace(/^[/\\]+/, '/'), origin).pathname;
    if ([url.pathname, decoded, resolved].some((p) => NOT_AFTER_SIGN_IN.test(p))) return null;
    const path = url.pathname + url.search + url.hash;
    return url.pathname.startsWith('/client') ? { app: path } : { page: path };
  } catch { return null; }
}
