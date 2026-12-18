import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { ARTIFACT_LIMITS, type ArtifactMeta } from '../../shared/artifacts';
import { ArtifactError, isArtifactId, type ArtifactStore } from './artifacts';
import type { ResultStore } from './results';

/**
 * /api/artifacts/* and /api/results/*. Both are session-guarded (session.ts) and Host-guarded (hostCheck.ts).
 * Files are only ever read through ArtifactStore.filePath (id → checked path inside the workspace).
 */

/** Content-Disposition with an ASCII fallback and the exact UTF-8 name. */
export function disposition(kind: 'inline' | 'attachment', name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** Images (and PDFs) may be shown inline; everything else is a download. Never active content. */
function fileHeaders(reply: FastifyReply, a: ArtifactMeta, download: boolean) {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Cache-Control', 'private, no-store');
  reply.header('Cross-Origin-Resource-Policy', 'same-origin');
  const inline = !download && (a.kind === 'image' || a.kind === 'pdf');
  // A sandbox CSP for everything but PDFs (the browser's PDF viewer does not run in a sandboxed document).
  reply.header(
    'Content-Security-Policy',
    a.kind === 'pdf'
      ? "default-src 'none'; frame-ancestors 'self'"
      : "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'",
  );
  reply.header('Content-Disposition', disposition(inline ? 'inline' : 'attachment', a.name));
  reply.type(inline ? a.mime : a.kind === 'image' || a.kind === 'pdf' ? a.mime : 'application/octet-stream');
}

export function registerArtifactRoutes(
  app: FastifyInstance,
  artifacts: ArtifactStore,
  results: ResultStore,
  sync?: { syncNow: (botId: string) => Promise<unknown>; status: () => unknown },
) {
  // ---------------------------------------------------------------- artifacts
  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer', bodyLimit: ARTIFACT_LIMITS.bytes + 1024 },
    (_req, body, done) => done(null, body),
  );

  app.get('/api/artifacts', async (req) => {
    const q = z
      .object({
        bot: z.string().max(128).optional(),
        task: z.string().max(128).optional(),
        origin: z.enum(['bot', 'upload']).optional(),
      })
      .parse(req.query ?? {});
    return {
      artifacts: artifacts.list({ botId: q.bot, taskId: q.task, origin: q.origin }),
      usage: artifacts.usage(),
    };
  });

  /** Upload one file (raw body). The name comes from X-File-Name (URI-encoded); the type is checked by content. */
  app.post('/api/artifacts', { bodyLimit: ARTIFACT_LIMITS.bytes + 1024 }, async (req, reply) => {
    const body = req.body;
    const raw = req.headers['x-file-name'];
    if (!Buffer.isBuffer(body) || typeof raw !== 'string')
      return reply.code(400).send({ error: 'Send the file as application/octet-stream with X-File-Name.' });
    let name: string;
    try {
      name = decodeURIComponent(raw).slice(0, 200);
    } catch {
      return reply.code(400).send({ error: 'Invalid file name.' });
    }
    try {
      const r = artifacts.put({ name, data: body, origin: 'upload' });
      return reply.code(r.duplicate ? 200 : 201).send(r);
    } catch (err) {
      if (err instanceof ArtifactError) return reply.code(415).send({ error: err.message });
      throw err;
    }
  });

  const artifactOf = (params: unknown) => {
    const id = (params as { id?: string }).id;
    return isArtifactId(id) ? artifacts.get(id) : undefined;
  };

  app.get('/api/artifacts/:id', async (req, reply) => {
    const a = artifactOf(req.params);
    if (!a) return reply.code(404).send({ error: 'File not found.' });
    return { artifact: a, results: results.usersOf(a.id) };
  });

  app.get('/api/artifacts/:id/file', async (req, reply) => {
    const a = artifactOf(req.params);
    const data = a && artifacts.read(a.id);
    if (!a || !data) return reply.code(404).send({ error: 'File not found.' });
    fileHeaders(reply, a, (req.query as { download?: string })?.download === '1');
    return reply.send(data);
  });

  app.get('/api/artifacts/:id/preview', async (req, reply) => {
    const a = artifactOf(req.params);
    if (!a) return reply.code(404).send({ error: 'File not found.' });
    reply.header('Cache-Control', 'no-store');
    return artifacts.preview(a.id);
  });

  app.patch('/api/artifacts/:id', async (req, reply) => {
    const a = artifactOf(req.params);
    const body = z.object({ pinned: z.boolean() }).safeParse(req.body ?? {});
    if (!a || !body.success) return reply.code(a ? 400 : 404).send({ error: 'Invalid change.' });
    return { artifact: artifacts.patch(a.id, body.data) };
  });

  app.delete('/api/artifacts/:id', async (req, reply) => {
    const a = artifactOf(req.params);
    if (!a) return reply.code(404).send({ error: 'File not found.' });
    artifacts.delete(a.id);
    return { ok: true };
  });

  // ---------------------------------------------------------------- results
  const idParam = (req: { params: unknown }) => Number((req.params as { id: string }).id);
  const fileFor = (id: string) => {
    const a = artifacts.get(id);
    const data = a && artifacts.read(id);
    return a && data ? { name: a.name, data } : undefined;
  };

  app.get('/api/results', async () => results.list());
  app.get('/api/results/sync', async () => ({ sync: sync?.status() ?? { enabled: false } }));
  app.post('/api/results/sync', async (req, reply) => {
    const b = z.object({ botId: z.string().min(1).max(128) }).safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ error: 'Choose a bot.' });
    if (!sync) return reply.code(409).send({ error: 'OpenMausBot Live Control is off.' });
    try {
      return { sync: await sync.syncNow(b.data.botId) };
    } catch (err) {
      return reply.code(409).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  app.get('/api/results/export.md', async (_req, reply) =>
    reply
      .header('Content-Type', 'text/markdown; charset=utf-8')
      .header('Content-Disposition', disposition('attachment', 'pixel-office-results.md'))
      .send(results.exportMarkdown((a) => artifacts.get(a)?.name)),
  );
  app.get('/api/results/export.zip', async (_req, reply) =>
    reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', disposition('attachment', 'pixel-office-results.zip'))
      .send(results.exportZip(fileFor)),
  );
  app.put('/api/results/settings', async (req, reply) => {
    const body = z
      .object({ keep: z.number().int().min(10, 'Keep at least 10 results.').max(100000) })
      .safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0].message });
    return { keep: results.setKeep(body.data.keep) };
  });
  app.get('/api/results/:id', async (req, reply) => {
    const rec = results.get(idParam(req));
    if (!rec) return reply.code(404).send({ error: 'Result not found.' });
    return { ...rec, artifacts: rec.artifactIds.map((a) => artifacts.get(a)).filter(Boolean) };
  });
  app.get('/api/results/:id/download', async (req, reply) => {
    const rec = results.get(idParam(req));
    if (!rec) return reply.code(404).send({ error: 'Result not found.' });
    reply.header('X-Content-Type-Options', 'nosniff');
    return reply
      .header('Content-Disposition', disposition('attachment', `result-${rec.id}.md`))
      .type('text/markdown; charset=utf-8')
      .send(`# ${rec.title}\n\n**Request**\n\n${rec.request}\n\n**Result**\n\n${rec.output || rec.error || ''}\n`);
  });
  app.patch('/api/results/:id', async (req, reply) => {
    const body = z
      .object({ pinned: z.boolean().optional(), read: z.boolean().optional() })
      .safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'Invalid change.' });
    return results.patch(idParam(req), body.data) ?? reply.code(404).send({ error: 'Result not found.' });
  });
  /** Deletes the result and its bot files that no other result uses (pinned files are kept). */
  app.delete('/api/results/:id', async (req, reply) => {
    const rec = results.get(idParam(req));
    if (!rec || !results.delete(rec.id)) return reply.code(404).send({ error: 'Result not found.' });
    for (const a of rec.artifactIds) {
      const meta = artifacts.get(a);
      if (meta?.origin === 'bot' && !meta.pinned && !results.usersOf(a).length) artifacts.delete(a);
    }
    return { ok: true };
  });
}
