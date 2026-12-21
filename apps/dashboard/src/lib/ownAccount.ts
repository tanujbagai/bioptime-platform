/* Two rules of the member sign-in page (pages/auth/Logins.tsx), kept apart as plain functions without React so the API's
   tests load this file as it is.
   - ?account=own: the website's links to "the account you made" use it (apps/home: SIGN_IN_OF.member in site.js, the
     own-account line under the doors, the register, confirmation, reset and payment pages). Where the open preview opens
     the member workspace, the plain member page opens the shared sample account and shows no form; with the switch it
     shows the form, also over a session the browser holds already, unless that session is a member account of the
     visitor's own: that one goes on into the member portal, as on the plain page. A link that also carries `next` comes
     from a page that has already looked at the member account the browser holds and needs another one (the payment
     page's "Sign in as another member"), so over a member account it shows the form on every server. Anywhere else, and
     on the coach and administrator pages, the switch changes nothing.
   - `next` after a member signs in (already a same-site path: safeNext in Logins.tsx): into the member portal, or to a
     page of the website such as the payment page. Never into the coach or administrator workspace, and never to a
     sign-in page: the member is signed in by then, and a sign-in page hands the visit on (in the open preview the coach
     and administrator ones open their shared accounts in place of the member's own; the phone page follows a `next` of
     its own). Such a `next` is not followed; the member goes to their home. */

/** The demonstration's own accounts all live on this reserved domain (README, demo accounts): the shared sample account
    the open preview opens is one of them, and none is made on the website. */
export const DEMO_ACCOUNT_DOMAIN = '@demo.bioptime.test';

/** The account the browser holds, as GET /auth/me reports it (null when none). */
export type HeldAccount = { role: string; email: string } | null | undefined;

/** Whether the member sign-in page shows its form where it would otherwise go on without one: with ?account=own, where
    the open preview opens the member workspace (instead of the shared sample account), but not when the browser already
    holds a member account of the visitor's own; and, on every server, over a member account the page that sent the
    visitor (`next`) has found is not the one it needs. */
export function ownAccountForm(page: 'client' | 'coach' | 'admin', account: string | null, memberOpens: boolean, held: HeldAccount, next?: string | null): boolean {
  if (page !== 'client' || account !== 'own') return false;
  const member = !!held && held.role === 'member';
  if (member && next) return true;
  if (!memberOpens) return false;
  return !(member && !held.email.toLowerCase().endsWith(DEMO_ACCOUNT_DOMAIN));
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
