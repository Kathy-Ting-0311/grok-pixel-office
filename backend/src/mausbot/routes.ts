import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LiveMapping } from '../../../shared/liveControl';
import type { MausbotAdapter } from './adapter';
import { EFFORT_LEVELS } from '../../../shared/mausbotModels';
import type { Prepared } from './attachments';

/** Builds the message file for a send with attachments (the office's artifact store does the work). */
export type PrepareAttachments = (
  botId: string,
  text: string,
  ids: unknown,
) => Promise<{ ok: true; prepared: Prepared } | { ok: false; error: string }>;

/**
 * /api/live-control/* — registered ONLY when ENABLE_MAUSBOT_LIVE_CONTROL=true. With the flag off these
 * routes do not exist (404). The server already listens on 127.0.0.1 only.
 */
export function registerMausbotRoutes(
  app: FastifyInstance,
  live: MausbotAdapter,
  mapping: () => LiveMapping[] = () => [],
  prepare?: PrepareAttachments,
) {
  const status = () => ({ ...live.status(), mapping: mapping() });

  app.get('/api/live-control/activity', () => live.activity());
  app.get('/api/live-control/status', async () => status());

  app.get('/api/live-control/thread/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const messages = live.thread(id);
    if (!messages) return reply.code(404).send({ error: 'Unknown conversation.' });
    return { messages, polledAt: live.threadPolledAt(id) };
  });

  app.post('/api/live-control/active', async (req) => {
    const id = (req.body as { id?: unknown } | undefined)?.id;
    live.setActiveThread(typeof id === 'string' ? id : undefined);
    return status();
  });

  /** A page regained focus: re-read OpenMausBot's roster now (coalesced; never in a loop). */
  app.post('/api/live-control/refresh', async () => ({ refreshing: live.refreshNow() }));
  app.post('/api/live-control/reconnect', async () => {
    await live.reconnect();
    return status();
  });

  // Pause / resume polling. In memory only: every server start begins paused again.
  app.post('/api/live-control/pause', async () => {
    live.pause();
    return status();
  });
  app.post('/api/live-control/resume', async () => {
    live.resume();
    return status();
  });

  /** Stop the bot's current turn. */
  app.post('/api/live-control/interrupt/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const r = await live.interrupt(id);
    return reply.code(r.ok ? 200 : 409).send(r);
  });

  /**
   * The model catalog: every engine connected to the local OpenMausBot and its models. `?refresh=1`
   * re-reads it from OpenMausBot now; otherwise the cached copy (re-read every MAUSBOT_MODELS_MS).
   */
  app.get('/api/live-control/models', async (req) => {
    const q = (req.query ?? {}) as { refresh?: string };
    return { catalog: await live.modelCatalog({ refresh: q.refresh === '1' }) };
  });

  const effort = z.enum(EFFORT_LEVELS).optional();

  /** Create a bot in OpenMausBot, then re-discover so it syncs into the office. */
  app.post('/api/live-control/bots', async (req, reply) => {
    const b = z
      .object({
        name: z.string().min(1, 'Give the bot a name.').max(100),
        title: z.string().max(200).optional(),
        model: z.string().max(300).optional(),
        effort,
      })
      .safeParse(req.body ?? {});
    if (!b.success) return reply.code(400).send({ ok: false, error: b.error.issues[0].message });
    const r = await live.createBot(b.data);
    return reply.code(r.ok ? 201 : 409).send(r);
  });

  /** Change a bot's model in OpenMausBot (`set-model`), checked against the current catalog. */
  app.post('/api/live-control/bots/:id/model', async (req, reply) => {
    const { id } = req.params as { id: string };
    const b = z
      .object({
        engine: z.string().min(1).max(64),
        model: z.string().min(1).max(200),
        effort,
      })
      .safeParse(req.body ?? {});
    if (!b.success)
      return reply.code(400).send({ ok: false, error: 'Choose an engine and a model.' });
    const r = await live.setModel(id, b.data);
    return reply.code(r.ok ? 200 : 409).send(r);
  });

  /**
   * Sending. The request must carry `confirm: true` (set only by the UI's explicit confirmation) and is
   * sent exactly once; the CLI's `--send-id` makes a repeat idempotent at the source.
   */
  app.post('/api/live-control/send', async (req, reply) => {
    const gate = live.status().send;
    if (!gate.enabled)
      return reply.code(403).send({ ok: false, delivery: 'refused', error: gate.reason });
    const b = (req.body ?? {}) as { id?: unknown; text?: unknown; confirm?: unknown; attachments?: unknown; task?: unknown; title?: unknown };
    // /task and /new: a new OpenMausBot conversation (`--task new`, titled), files included.
    const where =
      b.task === 'new'
        ? { newTask: true, ...(typeof b.title === 'string' && b.title.trim() ? { title: b.title.trim().slice(0, 100) } : {}) }
        : {};
    if (b.confirm !== true || typeof b.id !== 'string' || typeof b.text !== 'string')
      return reply
        .code(400)
        .send({ ok: false, delivery: 'refused', error: 'Send needs id, text and confirm: true.' });
    const withFiles = Array.isArray(b.attachments) && b.attachments.length > 0;
    if (!withFiles) {
      const r = await live.send(b.id, b.text, undefined, where);
      return reply.code(r.ok ? 200 : r.delivery === 'refused' ? 400 : 502).send(r);
    }
    if (!prepare)
      return reply.code(400).send({ ok: false, delivery: 'refused', error: 'Attachments are not available.' });
    if (!live.status().agents.some((a) => a.id === b.id))
      return reply.code(400).send({ ok: false, delivery: 'refused', error: 'Target is not a discovered bot.' });
    const p = await prepare(b.id, b.text, b.attachments);
    if (!p.ok) return reply.code(400).send({ ok: false, delivery: 'refused', error: p.error });
    try {
      const r = await live.send(b.id, b.text, p.prepared.file, where);
      return reply.code(r.ok ? 200 : r.delivery === 'refused' ? 400 : 502).send(r);
    } finally {
      p.prepared.cleanup();
    }
  });
}
