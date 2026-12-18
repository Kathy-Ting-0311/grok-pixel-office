import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isLocalHost } from './hostCheck';

/**
 * Browser session for the office's own pages. The server makes a random secret at every start; the page gets
 * it once from GET /api/session as an HttpOnly, SameSite=Strict cookie scoped to /api. Guarded routes (files,
 * results, uploads) require it, so another site, a link opened elsewhere or a stale page from a previous run
 * cannot read or change them. The server already listens on 127.0.0.1 only and checks the Host header.
 */

export const SESSION_COOKIE = 'po_session';
export const SESSION_GUARDED = ['/api/artifacts', '/api/results'];

export function cookieValue(header: string | undefined, name: string) {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

export function registerSession(
  app: FastifyInstance,
  secret = randomBytes(32).toString('base64url'),
  opts: { secure?: boolean } = {},
) {
  const expected = Buffer.from(secret);
  const valid = (req: FastifyRequest) => {
    const got = Buffer.from(cookieValue(req.headers.cookie, SESSION_COOKIE) ?? '');
    return got.length === expected.length && timingSafeEqual(got, expected);
  };
  // A public (HTTPS) origin sets Secure, so the cookie can never be sent over plain HTTP. Loopback
  // requests stay non-Secure: `npm run dev` is plain HTTP on 127.0.0.1:5173 even when a public
  // hostname is configured, and a Secure cookie there would never be stored.
  const attributesFor = (req: FastifyRequest) =>
    `Path=/api; HttpOnly; SameSite=Strict${opts.secure && !isLocalHost(req.headers.host) ? '; Secure' : ''}`;

  app.get('/api/session', async (req, reply) => {
    // Only the office's own page (same origin) or a direct visit may start a session.
    const site = req.headers['sec-fetch-site'];
    if (typeof site === 'string' && site !== 'same-origin' && site !== 'none')
      return reply.code(403).send({ error: 'Cross-site request refused.' });
    reply.header('Set-Cookie', `${SESSION_COOKIE}=${secret}; ${attributesFor(req)}`);
    return { ok: true };
  });

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    if (
      !SESSION_GUARDED.some(
        (p) => req.url === p || req.url.startsWith(`${p}/`) || req.url.startsWith(`${p}?`),
      )
    )
      return;
    if (!valid(req)) return reply.code(401).send({ error: 'Session expired. Reload the office.' });
  });

  return { secret, cookie: `${SESSION_COOKIE}=${secret}` };
}
