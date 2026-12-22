/* Staff lockdown of a hosted demo (api/hosted/prepare.ts). The seed gives the administrator and owner accounts passwords
   that the README publishes, with an authenticator key that is published too, so on a public address anyone could sign
   in as the owner. Every hosted start therefore replaces those passwords: with the operator's DEMO_ADMIN_PASSWORD, or
   with a random value that nobody knows, which closes administrator sign-in. The authenticator enrolment stays as
   seeded: with DEMO_ADMIN_PASSWORD set, the operator signs in with that password and a code from the README's key. */
import type { Ctx } from '../context.js';
import { hashPassword, randomToken } from '../lib/crypto.js';
import { revokeAllSessions } from '../auth/sessions.js';
import { audit } from '../domain/audit.js';

export type StaffLockdown = { accounts: number; sessionsEnded: number };

/** Gives every seeded administrator and owner account (those of the demo's reserved address domain) the password, or
 *  one nobody knows when it is null; clears their lockout and ends their sessions, reset links and half-finished
 *  authenticator set-ups, which would otherwise still open the account. The password is hashed once: the rows share
 *  the hash, because a slow host pays for every hash at every start. Nothing here logs or returns the password. */
export function lockStaffAccounts(ctx: Ctx, password: string | null): StaffLockdown {
  const hash = hashPassword(password ?? randomToken(32));
  return ctx.db.tx(() => {
    const now = ctx.now();
    const staff = ctx.db.all<{ id: string }>("SELECT id FROM users WHERE role IN ('admin', 'owner') AND email LIKE '%@demo.bioptime.test'");
    let sessionsEnded = 0;
    for (const { id } of staff) {
      ctx.db.run('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ?', [hash, now, id]);
      sessionsEnded += revokeAllSessions(ctx, id);
      ctx.db.run("UPDATE auth_tokens SET used_at = ? WHERE user_id = ? AND kind = 'password_reset' AND used_at IS NULL", [now, id]);
      ctx.db.run('UPDATE mfa_enrolments SET used_at = ? WHERE user_id = ? AND used_at IS NULL', [now, id]);
    }
    const reason = password === null ? 'Hosted start: administrator sign-in is closed (DEMO_ADMIN_PASSWORD is not set)' : 'Hosted start: administrator sign-in uses the password in DEMO_ADMIN_PASSWORD';
    audit(ctx, 'auth.staff_lockdown', null, reason, { accounts: staff.length, sessionsEnded });
    return { accounts: staff.length, sessionsEnded };
  });
}
