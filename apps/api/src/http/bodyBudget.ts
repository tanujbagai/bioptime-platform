/* Request bodies in flight: how much of them the server holds at once, from one address and from everybody.

   The server keeps a request's body in memory from the moment it starts reading it until the answer has gone, and a
   route that takes a photo reads up to 7.5 MB before its handler runs. Nothing bounded the sum: a burst of large
   bodies, or bodies sent almost whole and then never finished, pushed a host with 512 MB past its memory within
   seconds, and the host killed the server (review findings HC-A-01 and HC-OPS-01, 19 December 2026).

   So the bytes of every body are counted as they arrive, against two allowances: 16 MiB for its address (an IPv6
   address counts by its /64, as the preview gate's limiter does) and 32 MiB for the whole server. Only bytes that have
   arrived count: a connection that announces a body and sends none of it holds nothing. (Holding the announced size
   instead let 32 such connections from two addresses, a few kilobytes in all, refuse every sign-in.) What is left: from
   two addresses or more, someone who really sends 32 MiB and then stops keeps other bodies out until those requests
   time out (below). Requests without a body, the health check among them, are never held up.

   A body that does not fit is answered 429 SERVER_BUSY with Retry-After, never 502, 503 or 504, which the phone app
   reads as "Service not reached". When the size it announces (its Content-Length, at most the route's own body limit,
   or that limit for a body sent in chunks) does not fit now, the answer comes at once and the body is never read.
   When a part of it arrives that does not fit (bodies that arrive together share what is left), its bytes come back at
   once, the rest of it is read and dropped, and the answer comes when the body has ended: an answer sent while the
   caller is still sending can be lost with the connection, which Fastify closes after a body it could not read. Every
   other body gives its bytes back as soon as its answer has gone or its connection has closed. A request without a
   body (every GET) never counts.

   The largest body any route takes (7.5 MB, a photo or a message attachment) fits twice into one address's allowance,
   so a person who sends two photos at once is not refused. A body that stops arriving gives its bytes back when
   Fastify stops waiting for the request (api/http/app.ts, requestTimeout: ten minutes, generous for a 7.5 MB photo from
   a slow phone connection). Before any of this, a route with a raised body limit refuses a caller who may not use it
   without reading the body at all (api/http/route.ts). */
import { Transform, finished, type Readable, type TransformCallback } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { AppError } from '../lib/errors.js';
import { addressKey } from './previewGate.js';

/** What one address may have in flight. */
export const BODY_BYTES_PER_ADDRESS = 16 * 1024 * 1024;
/** What the whole server may have in flight. */
export const BODY_BYTES_IN_ALL = 32 * 1024 * 1024;
/** The Retry-After of a refusal, in seconds. */
export const BODY_RETRY_SECONDS = 10;

/** The bytes held for the bodies being read now, by address and in all. */
export class BodyBudget {
  private readonly held = new Map<string, number>();
  private total = 0;

  constructor(readonly perAddress = BODY_BYTES_PER_ADDRESS, readonly inAll = BODY_BYTES_IN_ALL) {}

  /** Whether `bytes` more for `address` would fit now; nothing is taken. */
  fits(address: string, bytes: number): boolean {
    return (this.held.get(address) ?? 0) + bytes <= this.perAddress && this.total + bytes <= this.inAll;
  }

  /** Takes `bytes` for `address`; false, with nothing taken, when they do not fit. */
  take(address: string, bytes: number): boolean {
    if (!this.fits(address, bytes)) return false;
    this.held.set(address, (this.held.get(address) ?? 0) + bytes);
    this.total += bytes;
    return true;
  }

  /** Gives back bytes that take() took. */
  give(address: string, bytes: number): void {
    const left = (this.held.get(address) ?? 0) - bytes;
    if (left > 0) this.held.set(address, left);
    else this.held.delete(address);
    this.total = Math.max(0, this.total - bytes);
  }

  /** The bytes held now in all, and how many addresses hold some. */
  inFlight(): { bytes: number; addresses: number } { return { bytes: this.total, addresses: this.held.size }; }
}

/** The bytes a request's body may bring: its Content-Length, at most `routeLimit`; `routeLimit` for a body sent in
 *  chunks; 0 when it announces none, and for GET and HEAD, whose bodies the server never reads. */
export function announcedBodyBytes(method: string, headers: Record<string, string | string[] | undefined>, routeLimit: number): number {
  if (method === 'GET' || method === 'HEAD') return 0;
  if (headers['transfer-encoding'] !== undefined) return routeLimit;
  const length = Number(headers['content-length']);
  return Number.isFinite(length) && length > 0 ? Math.min(length, routeLimit) : 0;
}

/** A request body as it arrives, counted: each part is passed on only once `admit` has taken its bytes. From the first
 *  part `admit` refuses, the rest of the body is read and dropped (at most `limit` bytes of it), and the body then ends
 *  with the error `refusal` returns. Nothing is read from the connection before the body itself is read, so a route
 *  that refuses its caller first (api/http/route.ts) reads none of it. */
class CountedBody extends Transform {
  private started = false;
  private released = false;
  private refused = false;
  private dropped = 0;

  constructor(private readonly source: Readable, private readonly limit: number, private readonly admit: (bytes: number) => boolean, private readonly refusal: () => Error) {
    super();
    // an error reaches the body's reader while it reads; once the answer has gone there is nobody left to tell
    this.on('error', () => undefined);
  }

  override _read(size: number): void {
    if (!this.started) {
      this.started = true;
      // a connection closed half-way ends the body with an error, as it would without the count
      finished(this.source, (err) => { if (err && !this.released) this.destroy(err); });
      this.source.pipe(this);
    }
    super._read(size);
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    if (this.released) { done(); return; }
    if (!this.refused && this.admit(chunk.length)) { done(null, chunk); return; }
    this.refused = true;
    this.dropped += chunk.length;
    // a body sent in chunks has no end of its own: past the route's limit it is refused at once
    done(this.dropped > this.limit ? this.refusal() : undefined);
  }

  override _flush(done: TransformCallback): void {
    done(this.refused ? this.refusal() : undefined);
  }

  /** Stops reading into this body once its answer has gone. The rest of it, if any is still to come, is read and
   *  dropped, as Node does with a body nobody reads. */
  release(): void {
    if (this.released) return;
    this.released = true;
    if (this.started) { this.source.unpipe(this); this.source.resume(); }
  }
}

/** Counts every body the server reads against `budget`: one preParsing hook, which runs after every onRequest hook, so a
 *  request the host-name guard, the preview gate, the session check or a rate limit refused never counts. A route with
 *  a raised body limit checks its caller in a preParsing hook of its own, just after this one (api/http/route.ts), and
 *  a caller it refuses never has a byte of the body read. */
export function registerBodyBudget(app: FastifyInstance, budget: BodyBudget = new BodyBudget()): BodyBudget {
  const serverLimit = app.initialConfig.bodyLimit ?? 1024 * 1024;
  app.addHook('preParsing', async (req, reply, payload) => {
    const announced = announcedBodyBytes(req.method, req.headers, req.routeOptions.bodyLimit ?? serverLimit);
    if (announced === 0) return payload;
    const address = addressKey(req.ip ?? '');
    const busy = () => {
      reply.header('retry-after', String(BODY_RETRY_SECONDS));
      return new AppError('SERVER_BUSY', 429, 'The server is receiving too much at once. Try again in a few seconds.');
    };
    if (!budget.fits(address, announced)) throw busy();
    let taken = 0;
    let holding = true;
    const giveBack = () => { if (!holding) return; holding = false; budget.give(address, taken); };
    const body = new CountedBody(payload, announced, (bytes) => {
      if (holding && budget.take(address, bytes)) { taken += bytes; return true; }
      giveBack(); // refused: what it took comes back now, while the rest of it is dropped
      return false;
    }, busy);
    const answered = () => { giveBack(); body.release(); };
    reply.raw.once('finish', answered);
    reply.raw.once('close', answered);
    return body;
  });
  return budget;
}
