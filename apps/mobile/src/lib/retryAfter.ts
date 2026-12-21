/* How long the server asks a client to wait before it tries again: the Retry-After header of a refusal, read as HTTP
   defines it (whole seconds, or a date). The API's rate limits send it with every 429, in seconds, from the limiter's
   own count: on a route limited per ten minutes that can be up to ten minutes. lib/api.ts keeps it on the error it
   throws (ApiError.retryAfterMs), and the workout player waits that long before it sends a log again by itself. No
   imports at all, so the API's tests run this file as it is against the server's real answer. */

/** Retry-After in milliseconds, or null when there is none or it cannot be read. `now`: for a date. */
export function retryAfterMs(value: string | null | undefined, now: number = Date.now()): number | null {
  if (value == null) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  if (!/[A-Za-z]/.test(v)) return null; // a date has a day or month name; anything else is not one
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}
