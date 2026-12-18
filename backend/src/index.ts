import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { baseRoster as roster } from '../../shared/roster';
import type { EmployeeDirectory } from '../../shared/employeeProfile';
import type { RosterSnapshot } from '../../shared/staffRoster';
import type { Appearance } from '../../shared/types';
import { openStore } from './db';
import { ProviderManager } from './providers';
import { loadOfficeConfig, redact, type OfficeConfig } from './config';
import { ResultStore } from './results';
import { ArtifactStore } from './artifacts';
import { registerArtifactRoutes } from './artifactRoutes';
import { registerSession } from './session';
import { prepareMessage } from './mausbot/attachments';
import { createResultSync } from './mausbot/resultSync';
import { loadMausbotConfig, type MausbotConfig } from './mausbot/config';
import { createCliClient, type CliClient } from './mausbot/cli';
import { createHttpApi } from './mausbot/http';
import { MausbotAdapter } from './mausbot/adapter';
import { registerMausbotRoutes } from './mausbot/routes';
import { bridgeToOffice } from './mausbot/bridge';
import { parseAgentMap } from './mausbot/mapping';
import { createRosterSync } from './mausbot/rosterSync';
import {
  createQuickCreate,
  registerQuickCreateRoutes,
  registerTemplateRoutes,
} from './mausbot/quickCreate';
import { hostGuarded, isAllowedHost, parsePublicHosts } from './hostCheck';

const port = Number(process.env.OFFICE_PORT ?? 4319);
const dbPath = process.env.OFFICE_DATABASE ?? resolve('data/office.db');
const production = process.env.NODE_ENV === 'production';

export async function buildServer(opts: {
  dbPath: string;
  cacheDir?: string;
  logger?: boolean;
  /** Results folder; ':memory:' for tests. */
  resultsDir?: string;
  /** Workspace for artifacts and temp files (data/workspace). */
  workspaceDir?: string;
  /** Fixed session secret (tests). */
  sessionSecret?: string;
  /** Server config override (tests inject resultsKeep). */
  office?: OfficeConfig;
  /** OpenMausBot Live Control (tests inject config and a fake CLI). Off unless enabled. */
  liveControl?: { config?: MausbotConfig; client?: CliClient };
}) {
  const store = openStore(opts.dbPath);
  const providers = new ProviderManager(store);
  const office = opts.office ?? loadOfficeConfig();
  // After shutdown, late events are dropped instead of hitting the closed database.
  let closed = false;
  const resultsDir = opts.resultsDir ?? process.env.OFFICE_RESULTS_DIR ?? resolve('data/results');
  const results = new ResultStore(resultsDir, office.resultsKeep);
  // An in-memory (test) server never touches the real workspace: it gets a fresh temp folder.
  const tempWorkspace =
    !opts.workspaceDir && (resultsDir === ':memory:' || opts.dbPath === ':memory:');
  const workspaceDir =
    opts.workspaceDir ??
    (resultsDir === ':memory:' || opts.dbPath === ':memory:'
      ? mkdtempSync(join(tmpdir(), 'pixel-office-ws-'))
      : (process.env.OFFICE_WORKSPACE_DIR ?? resolve('data/workspace')));
  const artifacts = new ArtifactStore(workspaceDir);
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 4 * 1024 * 1024 });
  // Remote access is opt-in: by default only loopback Host headers pass the guard. When a public hostname
  // is configured, it is assumed to sit behind an HTTPS proxy, so the session cookie gets Secure.
  const publicHosts = parsePublicHosts(process.env.OFFICE_PUBLIC_HOST);
  const cookieSecureEnv = process.env.OFFICE_COOKIE_SECURE?.trim().toLowerCase();
  const secureCookie =
    cookieSecureEnv === 'true' || (cookieSecureEnv !== 'false' && publicHosts.length > 0);
  const session = registerSession(app, opts.sessionSecret, { secure: secureCookie });

  app.get('/api/health', async () => ({ ok: true, time: new Date().toISOString() }));
  app.get('/api/roster', async () => ({
    bots: roster,
    source: 'OpenMausBot staff (shared/roster.ts)',
  }));
  app.get('/api/sources', async () => providers.status());

  app.post('/api/sources/local', async (req, reply) => {
    const body = z
      .object({ dir: z.string().min(1).max(1024).nullable(), authorize: z.boolean().optional() })
      .parse(req.body);
    if (body.dir && body.authorize !== true)
      return reply
        .code(400)
        .send({ error: 'Read access must be explicitly authorised for this folder.' });
    try {
      await providers.setLocalCache(body.dir);
      return providers.status();
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/events', async (req) => {
    const q = z
      .object({ limit: z.coerce.number().int().min(1).max(5000).optional() })
      .parse(req.query);
    return { events: store.recent(q.limit ?? 500) };
  });

  // DNS-rebinding guard for the event stream and Live Control: non-local Host headers get 403.
  app.addHook('onRequest', async (req, reply) => {
    if (hostGuarded(req.url) && !isAllowedHost(req.headers.host, publicHosts))
      return reply.code(403).send({ error: 'Forbidden host.' });
  });
  let viewers = 0;
  // Server-Sent Events: snapshot then live events.
  app.get('/api/stream', (req, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (event: string, data: unknown) =>
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    // `liveControl` is added only when the adapter exists, so with the flag off the snapshot is unchanged.
    send('snapshot', {
      // With Live Control on, buffered live messages (memory only) are added so a reload keeps them.
      events: bridge ? bridge.snapshot(store.recent(800)) : store.recent(800),
      sources: providers.status(),
      ...(live ? { liveControl: true } : {}),
    });
    const off = providers.subscribe((e) => send('event', e));
    // Synced staff: current snapshot first, then every confirmed change. Absent with Live Control off.
    const rosterSnap = staff?.snapshot();
    if (rosterSnap) send('roster', rosterSnap);
    const onRoster = (snap: RosterSnapshot) => send('roster', snap);
    rosterListeners.add(onRoster);
    const onResults = () => send('results', { at: Date.now() });
    resultsListeners.add(onResults);
    const onWorkspace = () => send('workspace', { at: Date.now() });
    workspaceListeners.add(onWorkspace);
    const onNotice = (text: string) => send('notice', { text });
    noticeListeners.add(onNotice);
    // A conversation's messages changed: an open chat re-reads it now instead of at its next poll.
    const onThread = (id: string) => send('thread', { id });
    threadListeners.add(onThread);
    // Open office pages: while one is, deletions without live events are picked up within a few seconds.
    viewers++;
    live?.setViewers(viewers);
    const beat = setInterval(() => reply.raw.write(`: ping\n\n`), 15000);
    const sourcesBeat = setInterval(() => send('sources', providers.status()), 5000);
    req.raw.on('close', () => {
      off();
      rosterListeners.delete(onRoster);
      resultsListeners.delete(onResults);
      workspaceListeners.delete(onWorkspace);
      noticeListeners.delete(onNotice);
      threadListeners.delete(onThread);
      viewers = Math.max(0, viewers - 1);
      live?.setViewers(viewers);
      clearInterval(beat);
      clearInterval(sourcesBeat);
    });
  });

  // OpenMausBot Live Control: nothing below is constructed, registered or scheduled when the flag is off.
  const liveCfg = opts.liveControl?.config ?? loadMausbotConfig();
  const client = liveCfg.enabled
    ? (opts.liveControl?.client ?? createCliClient(liveCfg))
    : undefined;
  const live = client ? new MausbotAdapter(liveCfg, client) : undefined;
  // Live messages are broadcast over SSE only, never stored.
  const bridge = live
    ? bridgeToOffice(
        live,
        (e) => !closed && providers.broadcast(e),
        parseAgentMap(liveCfg.agentMap),
      )
    : undefined;
  if (live) {
    live.setAttachmentResolver((path) => artifacts.idForPath(path));
    // OpenMausBot's local HTTP API, for room changes the CLI cannot make. Same local trust as the CLI.
    live.setHttp(
      createHttpApi({
        port: liveCfg.port,
        enabled: liveCfg.httpEnabled !== false,
        timeoutMs: liveCfg.timeoutMs,
      }),
    );
    registerMausbotRoutes(app, live, bridge!.mapping, (botId, text, ids) =>
      prepareMessage(live, artifacts, botId, text, ids),
    );
  }
  // Rooms (group chats) changed in OpenMausBot: tell open pages to re-read departments and group chats.
  // Bots travel in the `roster` snapshot; rooms are not part of it.
  const workspaceListeners = new Set<() => void>();
  const noticeListeners = new Set<(text: string) => void>();
  // Coalesced per conversation (a burst of patches is one signal per 120 ms).
  const threadListeners = new Set<(id: string) => void>();
  const threadDue = new Map<string, NodeJS.Timeout>();
  live?.onThreadChange((id) => {
    if (closed || threadDue.has(id)) return;
    threadDue.set(
      id,
      setTimeout(() => {
        threadDue.delete(id);
        if (!closed) for (const l of threadListeners) l(id);
      }, 120),
    );
  });
  let roomsSig = '';
  live?.onDiscovery(() => {
    const sig = JSON.stringify(
      live.groupList().map((g) => [g.id, g.name, [...g.memberIds].sort(), g.department ?? '']),
    );
    if (sig === roomsSig) return;
    roomsSig = sig;
    if (!closed) for (const l of workspaceListeners) l();
  });
  // Finished turns and their files, synced into Results through the official `export` (MAUSBOT_ARTIFACT_SYNC).
  const resultsListeners = new Set<() => void>();
  const resultSync = live
    ? createResultSync({
        live,
        artifacts,
        results,
        mapping: bridge!.mapping,
        enabled: liveCfg.artifactSync,
        onChange: () => {
          if (!closed) for (const l of resultsListeners) l();
        },
      })
    : undefined;
  // Office staff synced from OpenMausBot: persisted snapshot, pushed to pages over SSE on change.
  const rosterListeners = new Set<(s: RosterSnapshot) => void>();
  const staff = live
    ? createRosterSync(live, store, bridge!.mapping, (snap) => {
        if (!closed) for (const l of rosterListeners) l(snap);
      })
    : undefined;
  if (staff)
    app.get('/api/live-control/roster', async () => ({ roster: staff.snapshot() ?? null }));
  const color = z.string().regex(/^#[0-9a-f]{6}$/i);
  const appearance = z.object({
    hairStyle: z.enum(['short', 'bob', 'spiky', 'long', 'bun', 'bald']),
    top: z.enum(['shirt', 'hoodie', 'suit', 'dress']),
    glasses: z.enum(['none', 'round', 'square', 'shades']),
    hat: z.enum(['none', 'cap', 'beanie', 'crown', 'headphones']),
    accessory: z.enum(['none', 'tie', 'scarf', 'badge', 'backpack']),
    expression: z.enum(['happy', 'neutral', 'focused', 'sleepy', 'wink']),
    idle: z.enum(['sway', 'stretch', 'look', 'bounce']),
    hairColor: color,
    skin: color,
    topColor: color,
    bottomColor: color,
    shoes: color,
  });
  const profilePatch = z
    .object({
      appearance: appearance.optional(),
      name: z.string().max(100).optional(),
      team: z.string().max(100).optional(),
      role: z.string().max(120).optional(),
      specialty: z.string().max(160).optional(),
      personalityText: z.string().max(1000).optional(),
    })
    .strict();
  const directoryKey = 'source:office-employee-profiles';
  app.get('/api/employee-profiles', () => store.getState<EmployeeDirectory>(directoryKey) ?? {});
  app.patch('/api/employee-profiles/:id', (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = profilePatch.safeParse(req.body);
    if (!patch.success || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || Object.hasOwn(Object.prototype, id))
      return reply.code(400).send({ error: 'Invalid employee profile.' });
    const directory = store.getState<EmployeeDirectory>(directoryKey) ?? {};
    const { appearance: look, ...details } = patch.data;
    if (look) {
      const looks = store.getState<Record<string, Appearance>>('appearances') ?? {};
      store.setState('appearances', { ...looks, [id]: look });
    }
    directory[id] = { ...directory[id], ...details };
    store.setState(directoryKey, directory);
    return { ok: true };
  });
  if (live)
    app.get('/api/live-control/bots/:id/created', async (req) => {
      const { id } = req.params as { id: string };
      const key = 'source:bot-created:' + id;
      const cached = store.getState<string>(key);
      if (cached) return { createdAt: cached };
      const createdAt = await live.creationDate(id).catch(() => null);
      if (createdAt) store.setState(key, createdAt);
      return { createdAt };
    });
  registerArtifactRoutes(app, artifacts, results, resultSync);
  // Quick Create: templates are office data (always available); the rest changes OpenMausBot.
  registerTemplateRoutes(app, store);
  if (live) {
    const qc = createQuickCreate({
      live,
      kv: store,
      tempDir: (p) => artifacts.tempDir(p),
      autoRename: liveCfg.uniqueNames !== false && liveCfg.sendEnabled,
      onRenamed: (list) => {
        if (closed) return;
        const text = list.map((r) => `“${r.from}” → “${r.to}”`).join(', ');
        const notice = `Bots shared a name, which OpenMausBot cannot tell apart in team changes, so one was renamed: ${text}. Rename it again in its profile if you like.`;
        for (const l of noticeListeners) l(notice);
      },
    });
    registerQuickCreateRoutes(app, live, qc, (target, text, ids) =>
      prepareMessage(live, artifacts, target, text, ids),
    );
    // Duplicate names (made in OpenMausBot, or by an older office) are fixed as soon as they are seen.
    // A failure is not retried until the bot list changes or 10 minutes pass.
    let failedSig = '';
    let failedAt = 0;
    let fixing = false;
    live.onDiscovery((bots) => {
      if (!liveCfg.uniqueNames || !liveCfg.sendEnabled || fixing) return;
      const names = bots.map((b) => b.name.trim().toLowerCase());
      if (new Set(names).size === names.length) return;
      const sig = JSON.stringify(bots.map((b) => [b.id, b.name]));
      if (sig === failedSig && Date.now() - failedAt < 600_000) return;
      // The first discovery runs while Live Control is still starting (writes refused then): wait for it.
      if (live.status().state !== 'ok') {
        setTimeout(() => live.requestDiscovery(), 3000).unref?.();
        return;
      }
      fixing = true;
      void qc
        .ensureUnique()
        .then((err) => {
          if (err && /still starting|Live Control is off/.test(err)) return;
          if (err) {
            failedSig = sig;
            failedAt = Date.now();
            app.log.warn({ err }, 'duplicate bot names not fixed');
            if (!closed) for (const l of noticeListeners) l(err);
          }
        })
        .finally(() => (fixing = false));
    });
  }

  /** Read-only facts for Settings. No paths outside the project, no secrets. */
  app.get('/api/settings/info', async () => {
    const backups = join(
      dirname(resultsDir === ':memory:' ? resolve('data/x') : resultsDir),
      'backups',
    );
    let legacyBackups: string[];
    try {
      legacyBackups = existsSync(backups)
        ? readdirSync(backups)
            .filter((n) => /^legacy-/.test(n))
            .sort()
        : [];
    } catch {
      legacyBackups = [];
    }
    return {
      liveControl: {
        enabled: !!live,
        sendEnabled: liveCfg.sendEnabled,
        artifactSync: !!resultSync && liveCfg.artifactSync,
        headless: !!liveCfg.headless,
        port: liveCfg.port,
        cliConfigured: !!liveCfg.cliPath,
        startPaused: liveCfg.startPaused,
        pollActiveMs: liveCfg.pollActiveMs,
        discoveryMs: liveCfg.discoveryMs,
      },
      storage: {
        results: results.list().results.length,
        keep: results.list().keep,
        artifacts: artifacts.usage(),
        legacyBackups,
      },
    };
  });

  const keySchema = z.string().regex(/^[a-z0-9:_-]{1,64}$/);
  app.get('/api/state/:key', async (req, reply) => {
    const key = keySchema.safeParse((req.params as { key: string }).key);
    if (!key.success) return reply.code(400).send({ error: 'bad key' });
    return { value: store.getState(key.data) ?? null };
  });
  app.put('/api/state/:key', async (req, reply) => {
    const key = keySchema.safeParse((req.params as { key: string }).key);
    if (!key.success || key.data.startsWith('source:'))
      return reply.code(400).send({ error: 'bad key' });
    store.setState(key.data, (req.body as { value: unknown })?.value ?? null);
    return { ok: true };
  });

  const dist = resolve('dist');
  if (production && existsSync(join(dist, 'index.html'))) {
    await app.register(fastifyStatic, { root: dist });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith('/api')
        ? reply.code(404).send({ error: 'not found' })
        : reply.sendFile('index.html'),
    );
  }

  const prune = setInterval(() => store.prune(), 10 * 60 * 1000);
  app.addHook('onClose', async () => {
    closed = true;
    for (const t of threadDue.values()) clearTimeout(t);
    resultSync?.stop();
    clearInterval(prune);
    live?.stop();
    client?.close?.();
    staff?.stop();
    providers.stop();
    store.close();
    if (tempWorkspace) rmSync(workspaceDir, { recursive: true, force: true });
  });
  await providers.restore({ cacheDir: opts.cacheDir });
  // Not awaited: a slow or missing CLI must never delay or break server start.
  if (live) void live.start({ paused: liveCfg.startPaused });
  return { app, store, providers, live, staff, results, artifacts, resultSync, session };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()!)) {
  const { app } = await buildServer({
    dbPath,
    cacheDir: process.env.OFFICE_CACHE_DIR,
    logger: !!process.env.OFFICE_LOG,
  });
  try {
    await app.listen({ host: '127.0.0.1', port });
  } catch (err) {
    // `npm run dev` / `npm start` free the port first (scripts/free-port.mjs); this covers other launches.
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      console.error(
        `Port ${port} is already in use: Pixel Office (or another program) is already running there.\n` +
          `Open http://127.0.0.1:${port}, stop the other one, or use another port: OFFICE_PORT=4329 npm run dev`,
      );
      process.exit(1);
    }
    throw err;
  }
  const shutdown = () => {
    app.server.closeAllConnections();
    void app.close();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  // Leave a trace if the server ever dies (secrets removed from the text).
  for (const ev of ['uncaughtException', 'unhandledRejection'] as const)
    process.on(ev, (err: unknown) => {
      console.error(
        `Server error (${ev}):`,
        redact(err instanceof Error ? (err.stack ?? err.message) : String(err)),
      );
      if (ev === 'uncaughtException') process.exit(1);
    });
  console.log(
    `Pixel Office API on http://127.0.0.1:${port}${production ? ' (serving dist/)' : ''}`,
  );
  const publicHosts = parsePublicHosts(process.env.OFFICE_PUBLIC_HOST);
  if (publicHosts.length) {
    console.log(
      `Public host allowlist: ${publicHosts.join(', ')}. The office has no login of its own: ` +
        'put Cloudflare Access, Tailscale, or another authenticating proxy in front of it.',
    );
    if (process.env.OFFICE_COOKIE_SECURE?.trim().toLowerCase() === 'false')
      console.warn('OFFICE_COOKIE_SECURE=false: the session cookie can be sent over plain HTTP.');
  }
}
