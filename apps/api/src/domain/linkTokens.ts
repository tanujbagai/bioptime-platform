/* The links of a few minutes that open one document without a session: a laboratory report (api/domain/bloodwork.ts,
   GET /api/reports/file), a billing document (api/domain/billing.ts, GET /api/billing/documents/file) and a private
   file (api/domain/files.ts, GET /api/files/download). Each carries a token signed with TOKEN_SECRET that names what
   it opens, for whom, and when it stops working. Reading a token here checks exactly that: its signature, its kind and
   its time. Who may open what is checked again by the route that serves it, as the token's holder.

   A file of its own that loads no other part of the server: the routes read their tokens with these functions, and the
   preview gate (api/http/previewGate.ts) reads them with the same functions, without loading the rest. */
import { createHmac } from 'node:crypto';
import { safeEqual, verifyToken } from '../lib/crypto.js';

/** A report link's token: the report and the account it was made for, or null when it is not one, or no longer
 *  counts. Signed as api/lib/crypto.ts signToken signs ({ r, u, exp }). */
export function readReportLink(secret: string, token: string): { r: string; u: string } | null {
  const p = verifyToken<{ r?: unknown; u?: unknown }>(secret, token);
  return p && typeof p.r === 'string' && typeof p.u === 'string' ? { r: p.r, u: p.u } : null;
}

/** A billing document link's token ({ k: 'billing', d, u, exp }, signed as signToken signs): the document and the
 *  account it was made for, or null. */
export function readBillingLink(secret: string, token: string): { d: string; u: string } | null {
  if (!token || token.length > 2000) return null;
  const p = verifyToken<{ k?: unknown; d?: unknown; u?: unknown }>(secret, token);
  return p && p.k === 'billing' && typeof p.d === 'string' && typeof p.u === 'string' ? { d: p.d, u: p.u } : null;
}

/** A private file link's token: its own signature (over "file:" and the body, so that no other token of this server
 *  can pass for one), the file, the account it was made for, and the second it stops counting. */
export type FileLink = { k: 'file'; f: string; u: string; exp: number };

export function signFileLink(secret: string, payload: FileLink): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${createHmac('sha256', secret).update(`file:${body}`).digest('base64url')}`;
}

/** The file link of this token while it still counts at `nowSeconds`, or null. */
export function readFileLink(secret: string, token: string, nowSeconds: number): FileLink | null {
  const dot = token.lastIndexOf('.');
  if (dot <= 0 || token.length > 2000) return null;
  const body = token.slice(0, dot), sig = token.slice(dot + 1);
  if (!safeEqual(sig, createHmac('sha256', secret).update(`file:${body}`).digest('base64url'))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<FileLink>;
    if (p.k !== 'file' || typeof p.f !== 'string' || typeof p.u !== 'string' || typeof p.exp !== 'number') return null;
    return p.exp < nowSeconds ? null : (p as FileLink);
  } catch { return null; }
}
