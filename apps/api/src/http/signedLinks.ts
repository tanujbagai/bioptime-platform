/* The document links the phone app opens in its in-app browser: a laboratory report, a billing document (an invoice, a
   receipt, a credit note) and a private file (the data export, a file on a message, a member's private file). Each is
   one exact address with one token of a few minutes, which only a caller who is signed in, and who passed the preview
   gate, can ask for (POST .../file-token, audited). The browser that opens it carries neither the app's preview-gate
   header nor, as a rule, the gate's cookie, so the gate (api/http/previewGate.ts) lets exactly these requests through
   on their own: GET or HEAD of one of these addresses, spelt exactly so, with one token that this server signed for
   that address and that still counts. The token is read with the code the route reads it with
   (api/domain/linkTokens.ts), and the route then checks again who may open what, as for any other caller. */
import { readBillingLink, readFileLink, readReportLink } from '../domain/linkTokens.js';

/** The addresses, and how each reads its token. app.ts refuses to start with the gate on when one of them is not a
 *  route, so that a route moved without this list never leaves its documents behind the gate unseen. */
export const SIGNED_LINKS: Readonly<Record<string, (secret: string, token: string, nowMs: number) => boolean>> = {
  '/api/reports/file': (secret, token) => readReportLink(secret, token) !== null,
  '/api/billing/documents/file': (secret, token) => readBillingLink(secret, token) !== null,
  '/api/files/download': (secret, token, nowMs) => readFileLink(secret, token, Math.floor(nowMs / 1000)) !== null,
};

/** Is this request the opening of a document link this server signed, at its own address, while it counts? Decided on
 *  the method, the raw path compared as it is, and the token, which must be the only one in the query. */
export function opensSignedLink(method: string, rawUrl: string, secret: string, nowMs: number): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  const q = rawUrl.indexOf('?');
  if (q === -1) return false;
  const address = rawUrl.slice(0, q);
  const read = Object.hasOwn(SIGNED_LINKS, address) ? SIGNED_LINKS[address] : undefined;
  if (!read) return false;
  const tokens = new URLSearchParams(rawUrl.slice(q + 1)).getAll('token');
  return tokens.length === 1 && read(secret, tokens[0]!, nowMs);
}
