/* Where a member finds the link that confirms their email address, for the member portal's welcome and home pages
   (pages/client/Welcome.tsx, ClientHome.tsx), from the server's settings (GET /public/config): in the email, where the
   server sends one (emailDelivered); a demonstration sends none and hands the link out on the website's confirmation
   page instead (/verify, which asks the API for a new one and shows it); any other server that sends no email keeps
   the message in its outbox, which only the people who run it can read. Plain, with no imports, so the API's tests run
   this file as it is against the settings the server really sends. */

export type ConfirmLink = 'email' | 'page' | 'outbox';

/** Where the confirmation link is, or null while the settings are not known (the pages then say nothing yet). */
export function confirmLinkFrom(config: unknown): ConfirmLink | null {
  if (!config || typeof config !== 'object') return null;
  const c = config as { emailDelivered?: unknown; demo?: unknown };
  if (c.emailDelivered === true) return 'email';
  return c.demo === true ? 'page' : 'outbox';
}
