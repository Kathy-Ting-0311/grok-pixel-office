import {
  activityLabels, type BotActivity, type OfficeActivity,
  groupThreadId,
  type LiveAgent,
  type LiveGroup,
  type LiveMessage,
  type LiveSendResult,
  type LiveStatus,
  type LiveThreadStatus,
} from '../../../shared/liveControl';
import { MausbotCliError, scrub, type CliClient, type CliInfo, type SendWhere } from './cli';
import type { MausbotConfig } from './config';
import type { BotProfile } from '../../../shared/quickCreate';
import { botsSchema, channelSchema, channelsSchema, messagesSchema } from './schemas';
import { ThreadSync, type AttachmentResolver } from './transcript';
import type { HttpApi } from './http';
import {
  catalogKey,
  normalizeModels,
  parseModelRef,
  selectionError,
  type ModelCatalog,
  type ModelSelection,
} from '../../../shared/mausbotModels';

type Timers = {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (h: unknown) => void;
  now: () => number;
};
const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
  now: () => Date.now(),
};

/** One bot from a complete discovery. `role` from its title/description when present. */
export type DiscoveredBot = LiveAgent & { role?: string; department?: string; bio?: string };

/** Page size of a routine re-read, and of the one larger read after a gap is detected (the CLI's maximum). */
const INCREMENTAL_LIMIT = 50;
/** Roster re-read interval while an office page is open and live events are not available. */
const ACTIVE_DISCOVERY_MS = 4000;
/** A bot or room that vanished from a read is confirmed by one more read this soon (not at the next cycle). */
const CONFIRM_MS = 600;
/** On-demand refreshes (window focus, after a change) are coalesced to one per this interval. */
const REFRESH_MIN_MS = 1500;
const RECOVERY_LIMIT = 500;

type Job = { kind: 'discovery' } | { kind: 'models' } | { kind: 'thread'; id: string };

/** `modelSelection` from the bot list → the office's ModelSelection (ignored when malformed). */
function selectionOf(v: unknown): ModelSelection | undefined {
  const m = v as { instanceId?: unknown; model?: unknown; effort?: unknown } | undefined;
  if (typeof m?.instanceId !== 'string' || typeof m.model !== 'string') return undefined;
  if (!parseModelRef(`${m.instanceId}/${m.model}`)) return undefined;
  return {
    engine: m.instanceId,
    model: m.model,
    ...(typeof m.effort === 'string' && m.effort ? { effort: m.effort } : {}),
  };
}

/** Median / 95th percentile / last of a latency sample (ms), or undefined with no samples. */
function stats(v: number[]) {
  if (!v.length) return undefined;
  const s = [...v].sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return { samples: v.length, p50: at(0.5), p95: at(0.95), last: v[v.length - 1] };
}

/**
 * MausbotAdapter — reads OpenMausBot through the official CLI and issues commands to it.
 *
 * Discovers bots and syncs their conversations incrementally. One job at a time (concurrency 1) on a
 * single timer; exponential backoff on failure; after `maxFailures` consecutive failures (or a missing /
 * unverified CLI) it turns itself off until `reconnect()`. Messages are kept in memory and handed to
 * `onMessages`; nothing is written to disk.
 */
export class MausbotAdapter {
  private timer: unknown;
  private running = false;
  private jobInFlight?: Promise<void>;
  private stopped = true;
  private paused = false;
  private cli?: CliInfo;
  private state: LiveStatus['state'] = 'stopped';
  private reason?: string;
  private failures = 0;
  private lastSuccessAt?: number;
  private lastErrorAt?: number;
  private lastError?: string;
  private nextRunAt?: number;
  private lastDiscoveryAt = 0;
  private lastActiveAt = 0;
  private lastIdleAt = 0;
  private rr = 0;
  private retry?: Job;
  private activeThreadId?: string;
  private agents: LiveAgent[] = [];
  private groups: LiveGroup[] = [];
  private found: DiscoveredBot[] = [];
  private groupsError?: string;
  private groupThreads = new Map<string, string>();
  private catalog: ModelCatalog = { engines: [], rev: 0 };
  private catalogSig = '';
  private catalogLoaded = false;
  private catalogInflight?: Promise<ModelCatalog>;
  private lastModelsAt = 0;
  private modelListeners = new Set<(c: ModelCatalog) => void>();
  private threads = new Map<string, ThreadSync>();
  private counters = {
    calls: 0,
    failures: 0,
    timeouts: 0,
    duplicates: 0,
    malformed: 0,
    unknown: 0,
    autoReconnects: 0,
    placeholders: {} as Record<string, number>,
  };
  private listeners = new Set<(m: LiveMessage[]) => void>();
  private updateListeners = new Set<(m: LiveMessage[]) => void>();
  private threadListeners = new Set<(threadId: string) => void>();
  /**
   * Measured sync latency: OpenMausBot's own message time (`at`) → the office has the message in memory.
   * `via` says whether the live event carried it (no extra CLI read) or a `messages` read did.
   */
  private latency = { event: [] as number[], read: [] as number[] };
  private syncCounters = { eventApplied: 0, patched: 0, gapRecoveries: 0, reconciles: 0 };
  private discoveryListeners = new Set<(bots: DiscoveredBot[]) => void>();
  /** `botId` for a bot conversation, `roomId` for a room's (group chat) conversation. */
  private turnListeners = new Set<(t: { botId?: string; roomId?: string; taskId: string }) => void>();
  private httpApi?: HttpApi;
  /** Auto-reconnect probe after `off-error` (desktop app quit, restarted or self-updated). */
  private recoverTimer: unknown;
  private recoverGen = 0;
  /** Office pages connected now (SSE). While one is open without live events, the roster is re-read faster. */
  private viewers = 0;
  private confirmTimer: unknown;
  private resolver?: AttachmentResolver;
  private readonly t: Timers;

  constructor(
    private readonly cfg: MausbotConfig,
    private readonly client: CliClient,
    timers: Partial<Timers> = {},
  ) {
    this.t = { ...realTimers, ...timers };
  }

  /** Called only after a discovery whose bot list parsed in full. */
  onDiscovery(fn: (bots: DiscoveredBot[]) => void) {
    this.discoveryListeners.add(fn);
    return () => this.discoveryListeners.delete(fn);
  }

  /** Called whenever the model catalog read from OpenMausBot changes (new `rev`). */
  onModels(fn: (c: ModelCatalog) => void) {
    this.modelListeners.add(fn);
    return () => this.modelListeners.delete(fn);
  }

  /**
   * Called when a read brings a turn-closing digest (OpenMausBot writes one when a turn completes or fails),
   * including the first read of a conversation. The listener syncs results and files for that conversation.
   */
  onTurnSettled(fn: (t: { botId?: string; roomId?: string; taskId: string }) => void) {
    this.turnListeners.add(fn);
    return () => this.turnListeners.delete(fn);
  }

  /** OpenMausBot's HTTP API (room changes the CLI cannot make). Detected at start and on reconnect. */
  setHttp(api: HttpApi) {
    this.httpApi = api;
  }

  http() {
    return this.httpApi;
  }

  /** Number of office pages open now (the server counts SSE connections). */
  setViewers(n: number) {
    const before = this.viewers;
    this.viewers = Math.max(0, n);
    // A page just opened: bring the roster up to date for it now.
    if (!before && this.viewers) this.refreshNow();
  }

  private lastRefreshAt = 0;
  /** A page regained focus or a change was made: re-read the roster soon (coalesced, never in a loop). */
  refreshNow() {
    const now = this.t.now();
    if (this.commandBlocked() || this.paused || now - this.lastRefreshAt < REFRESH_MIN_MS) return false;
    this.lastRefreshAt = now;
    this.requestDiscovery();
    return true;
  }

  /** Lets user messages show their attachments as office artifacts instead of local paths. */
  setAttachmentResolver(fn: AttachmentResolver) {
    this.resolver = fn;
    for (const t of this.threads.values()) t.resolve = fn;
  }

  /** The bot's current model, as last read from OpenMausBot. */
  modelOf(id: string) {
    return this.agents.find((a) => a.id === id)?.model;
  }

  /** The conversation last read for a bot. */
  taskOf(id: string) {
    return this.threads.get(id)?.taskId;
  }

  isBot(id: string) {
    return this.agents.some((a) => a.id === id);
  }

  /**
   * `export` of one conversation into `out` (an empty folder the office made). Refused while Live Control is
   * off. Never counted toward Live Control turning itself off: a failed export only fails that sync.
   */
  async exportTask(botId: string, taskId: string, out: string): Promise<unknown> {
    const blocked = this.commandBlocked();
    if (blocked) throw new MausbotCliError('refused', blocked);
    if (!this.isBot(botId)) throw new MausbotCliError('refused', 'Target is not a discovered bot.');
    return this.client.exportTask(botId, taskId, out);
  }

  /** `export --channel ROOM --task TASK`: a room conversation's files and transcript (group chat results). */
  async exportRoomTask(roomId: string, taskId: string, out: string): Promise<unknown> {
    const blocked = this.commandBlocked();
    if (blocked) throw new MausbotCliError('refused', blocked);
    if (!this.groups.some((g) => g.id === roomId)) throw new MausbotCliError('refused', 'Target is not a discovered group chat.');
    return this.client.exportTask(roomId, taskId, out, true);
  }

  onMessages(fn: (m: LiveMessage[]) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Messages already seen whose content OpenMausBot changed (`message.patch`, or a later read). */
  onUpdated(fn: (m: LiveMessage[]) => void) {
    this.updateListeners.add(fn);
    return () => this.updateListeners.delete(fn);
  }

  /** A conversation's buffer changed (new or updated messages): open pages re-read it at once. */
  onThreadChange(fn: (threadId: string) => void) {
    this.threadListeners.add(fn);
    return () => this.threadListeners.delete(fn);
  }

  /** Hands a read's or an event's result to listeners and records how long OpenMausBot → office took. */
  private publish(s: ThreadSync, r: { fresh: LiveMessage[]; updated: LiveMessage[] }, via: 'event' | 'read', now: number) {
    if (this.stopped) return;
    if (r.fresh.length) for (const l of this.listeners) l(r.fresh);
    if (r.updated.length) {
      this.syncCounters.patched += r.updated.length;
      for (const l of this.updateListeners) l(r.updated);
    }
    if (!r.fresh.length && !r.updated.length) return;
    // Only messages written recently say anything about latency (a backfill of old history does not).
    const samples = this.latency[via];
    for (const m of r.fresh) {
      const age = now - Date.parse(m.timestamp);
      if (age >= 0 && age < 120_000) samples.push(age);
    }
    if (samples.length > 200) samples.splice(0, samples.length - 200);
    for (const l of this.threadListeners)
      try {
        l(s.id);
      } catch {
        /* a listener's failure never fails the sync */
      }
  }

  /** Verifies the CLI, discovers, then starts the polling loop (unless paused). */
  async start(opts: { paused?: boolean } = {}) {
    if (!this.stopped) return;
    this.stopped = false;
    this.paused = !!opts.paused;
    this.failures = 0;
    this.state = 'starting';
    this.reason = undefined;
    try {
      this.cli = await this.client.verify();
    } catch (err) {
      return this.turnOff('unavailable', err);
    }
    if (this.stopped) return;
    // The model list is read once at start even while paused, so pickers have it straight away.
    void this.refreshModels();
    void this.httpApi?.detect();
    if (this.paused) {
      this.state = 'paused';
      return;
    }
    await this.runJob({ kind: 'discovery' });
    this.startEvents();
  }

  /** Clears every timer. Safe to call any number of times. */
  stop() {
    this.cancelRecovery();
    this.stopEvents();
    this.t.clearTimeout(this.confirmTimer);
    this.stopped = true;
    this.retry = undefined;
    this.clearTimer();
    if (this.state !== 'off-error' && this.state !== 'unavailable') this.state = 'stopped';
  }

  pause() {
    if (this.stopped) return;
    this.paused = true;
    this.clearTimer();
    this.stopEvents();
    this.state = 'paused';
  }

  resume() {
    // "starting" means start() is still verifying the CLI; nothing is ready to resume yet.
    if (this.stopped || this.state === 'starting' || !this.paused) return;
    this.paused = false;
    this.state = this.failures ? 'degraded' : 'ok';
    this.schedule(0);
    this.startEvents();
  }

  /** The manual way back after Live Control has turned itself off (the recovery probe also calls it). */
  async reconnect() {
    const paused = this.paused;
    this.stop();
    this.state = 'stopped';
    await this.start({ paused });
  }

  /** The conversation open in the UI is polled at the faster `pollActiveMs`. */
  setActiveThread(id?: string) {
    this.activeThreadId = id && this.threads.has(id) ? id : undefined;
  }

  async creationDate(id: string): Promise<string | null> {
    if (!this.agents.some(a => a.id === id) || this.commandBlocked()) return null;
    const doc = await this.client.json({ cmd: 'botDetails', target: id }) as {
      id?: string; createdAt?: unknown; bot?: { id?: string; createdAt?: unknown };
    };
    const details = doc.bot ?? doc;
    if (details.id !== id) return null;
    const value = details.createdAt;
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }

  threadPolledAt(id: string) {
    return this.threads.get(id)?.lastPolledAt;
  }

  thread(id: string): LiveMessage[] | undefined {
    return this.threads.get(id)?.messages.slice();
  }

  /**
   * One send to a discovered bot. Refused while MAUSBOT_SEND_ENABLED is off. Never retried, whatever the
   * outcome; the CLI's `--send-id` makes a repeat idempotent at the source.
   */
  async send(id: string, text: string, messageFile?: string, where: SendWhere = {}): Promise<LiveSendResult> {
    const gate = this.sendGate();
    if (gate) return { ok: false, delivery: 'refused', error: gate };
    const target = where.channel
      ? this.groups.find((g) => g.id === id)?.id
      : this.agents.find((a) => a.id === id)?.id;
    if (!target)
      return { ok: false, delivery: 'refused', error: where.channel ? 'Target is not a discovered group chat.' : 'Target is not a discovered bot.' };
    let out;
    try {
      out = await this.client.send(target, text, undefined, messageFile, where);
    } catch (err) {
      const e = err as MausbotCliError;
      return { ok: false, delivery: 'refused', error: scrub(e.message ?? String(err)) };
    }
    const doc = out.doc as { messageId?: string; queued?: boolean; error?: unknown } | undefined;
    if (out.ok && (doc?.messageId || doc?.queued === true))
      return { ok: true, delivery: doc?.queued === true ? 'queued' : 'accepted' };
    if (out.ok && doc?.error !== undefined)
      return {
        ok: false,
        delivery: 'rejected',
        error: scrub(typeof doc.error === 'string' ? doc.error : 'Send rejected.'),
      };
    if (out.timedOut) return { ok: false, delivery: 'unknown', error: 'Timed out.' };
    return { ok: false, delivery: 'refused', error: scrub('Send failed.') };
  }

  private sendGate(): string | undefined {
    if (!this.cfg.sendEnabled) return 'Sending is off (MAUSBOT_SEND_ENABLED=false).';
    if (this.state === 'starting') return 'Live Control is still starting.';
    if (this.stopped || this.state === 'off-error' || this.state === 'unavailable') return 'Live Control is off.';
    return undefined;
  }

  /**
   * New Chat: a new OpenMausBot conversation with a bot (`send BOT TEXT --task new --title T`). The new
   * conversation becomes the bot's open one, so the office chat follows it. Sent once, never retried.
   */
  async newChat(botId: string, text: string, title?: string): Promise<LiveSendResult> {
    const r = await this.send(botId, text, undefined, { newTask: true, ...(title ? { title } : {}) });
    if (r.ok) {
      this.activeThreadId = botId;
      await this.runJob({ kind: 'thread', id: botId }).catch(() => undefined);
    }
    return r;
  }

  /** Bots from the last complete discovery, with their department (OpenMausBot team). */
  discovered(): DiscoveredBot[] {
    return this.found.map((b) => ({ ...b }));
  }

  /** Checks a model choice against the current catalog (undefined when it can be used). */
  async checkModel(model: string, effort?: string): Promise<string | undefined> {
    const ref = parseModelRef(model);
    if (!ref) return 'Model must look like INSTANCE/MODEL.';
    return this.checkSelection({ ...ref, ...(effort ? { effort } : {}) });
  }

  /** The rooms (group chats) from the last discovery. */
  groupList(): LiveGroup[] {
    return this.groups.map((g) => ({ ...g, memberIds: [...g.memberIds], ...(g.responder ? { responder: { ...g.responder } } : {}) }));
  }

  /** Creates a room in OpenMausBot (`new-channel NAME --members ID,ID [--team T]`), then re-discovers. */
  async createGroup(input: { name: string; memberIds: string[]; department?: string }): Promise<{ ok: boolean; group?: LiveGroup; error?: string }> {
    const blocked = this.commandBlocked();
    if (blocked) return { ok: false, error: blocked };
    const members = [...new Set(input.memberIds)];
    if (members.length < 2) return { ok: false, error: 'Choose at least two bots.' };
    const unknown = members.filter((id) => !this.agents.some((a) => a.id === id));
    if (unknown.length) return { ok: false, error: 'A chosen bot is no longer in OpenMausBot. Refresh and try again.' };
    try {
      const doc = (await this.client.command({
        cmd: 'newChannel',
        name: input.name,
        members,
        ...(input.department ? { team: input.department } : {}),
      })) as { success?: boolean; channel?: unknown; error?: unknown };
      const ch = channelSchema.safeParse(doc?.channel);
      if (!doc?.success || !ch.success)
        return { ok: false, error: scrub(typeof doc?.error === 'string' ? doc.error : 'OpenMausBot did not create the group chat.') };
      await this.runJob({ kind: 'discovery' });
      return { ok: true, group: this.groups.find((g) => g.id === ch.data.id) ?? this.toGroup(ch.data) };
    } catch (err) {
      return { ok: false, error: scrub(err instanceof Error ? err.message : String(err)) };
    }
  }

  /**
   * `team apply FILE [--dry-run] --json`: OpenMausBot's own way to create and change teams (departments),
   * bots (with soul, skills, model) and rooms. The plan and counts are returned as the CLI printed them.
   * After a real apply the office re-discovers.
   */
  async applyTeam(file: string, dryRun: boolean, prune = false): Promise<{ ok: boolean; plan: string[]; created: number; changed: number; applied: boolean; warnings: string[]; error?: string }> {
    const empty = { plan: [], created: 0, changed: 0, applied: false, warnings: [] };
    const blocked = this.commandBlocked();
    if (blocked) return { ok: false, ...empty, error: blocked };
    try {
      const doc = (await this.client.command({ cmd: 'teamApply', file, dryRun, prune }, 60_000)) as {
        ok?: boolean; plan?: unknown; created?: unknown; changed?: unknown; applied?: unknown; warnings?: unknown; error?: unknown;
      };
      const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => scrub(x, 400)) : []);
      const out = {
        plan: strings(doc?.plan),
        created: typeof doc?.created === 'number' ? doc.created : 0,
        changed: typeof doc?.changed === 'number' ? doc.changed : 0,
        applied: doc?.applied === true,
        warnings: strings(doc?.warnings),
      };
      if (doc?.ok !== true)
        return { ok: false, ...out, error: scrub(typeof doc?.error === 'string' ? doc.error : 'OpenMausBot refused the change.', 600) };
      if (!dryRun) await this.runJob({ kind: 'discovery' });
      return { ok: true, ...out };
    } catch (err) {
      return { ok: false, ...empty, error: scrub(err instanceof Error ? err.message : String(err)) };
    }
  }

  /**
   * `team export [--team T] --out FILE --json`: OpenMausBot's own team file of the workspace (read only), used to
   * read back team briefs, which no list command shows. Returns the parsed file, or an error.
   */
  async exportTeam(file: string, team?: string): Promise<{ ok: true; doc: unknown } | { ok: false; error: string }> {
    const blocked = this.commandBlocked();
    if (blocked) return { ok: false, error: blocked };
    try {
      const r = (await this.client.command({ cmd: 'teamExport', file, ...(team ? { team } : {}) }, 60_000)) as { ok?: boolean; error?: unknown };
      if (r?.ok !== true) return { ok: false, error: scrub(typeof r?.error === 'string' ? r.error : 'OpenMausBot did not export the team.') };
      const { readFileSync } = await import('node:fs');
      return { ok: true, doc: JSON.parse(readFileSync(file, 'utf8')) as unknown };
    } catch (err) {
      return { ok: false, error: scrub(err instanceof Error ? err.message : String(err)) };
    }
  }

  /** A bot's full settings as OpenMausBot has them now (`bots get ID`): soul, computer, model, team. */
  async botProfile(id: string): Promise<{ ok: true; profile: BotProfile } | { ok: false; error: string }> {
    const blocked = this.commandBlocked();
    if (blocked) return { ok: false, error: blocked };
    if (!this.isBot(id)) return { ok: false, error: 'That bot is no longer in OpenMausBot.' };
    try {
      const doc = (await this.client.json({ cmd: 'botDetails', target: id })) as { bot?: Record<string, unknown> } & Record<string, unknown>;
      const b = (doc.bot ?? doc) as Record<string, unknown>;
      if (b.id !== id) return { ok: false, error: 'OpenMausBot answered for a different bot.' };
      const s = (v: unknown) => (typeof v === 'string' ? v : '');
      const sel = selectionOf(b.modelSelection);
      return {
        ok: true,
        profile: {
          id,
          name: s(b.name),
          title: s(b.title),
          description: s(b.description),
          soul: s(b.soul),
          department: s(b.section),
          ...(typeof b.computer === 'string' ? { computer: b.computer } : {}),
          ...(sel ? { model: `${sel.engine}/${sel.model}`, ...(sel.effort ? { effort: sel.effort } : {}) } : {}),
        },
      };
    } catch (err) {
      return { ok: false, error: scrub(err instanceof Error ? err.message : String(err)) };
    }
  }

  /**
   * Deletes a bot in OpenMausBot (`bots delete ID --yes`), once, by id. Then reads the bots twice: the
   * office retires a character only after two complete discoveries without it.
   */
  async deleteBot(id: string): Promise<{ ok: boolean; error?: string }> {
    const blocked = this.commandBlocked();
    if (blocked) return { ok: false, error: blocked };
    if (!this.isBot(id)) return { ok: false, error: 'That bot is no longer in OpenMausBot.' };
    try {
      const doc = (await this.client.command({ cmd: 'deleteBot', id })) as {
        ok?: boolean; error?: unknown; results?: { id?: string; ok?: boolean; error?: unknown }[];
      };
      const mine = doc?.results?.find((r) => r.id === id);
      if (doc?.ok !== true || !mine?.ok) {
        const e = mine?.error ?? doc?.error;
        return { ok: false, error: scrub(typeof e === 'string' ? e : 'OpenMausBot did not delete the bot.') };
      }
    } catch (err) {
      return { ok: false, error: scrub(err instanceof Error ? err.message : String(err)) };
    }
    await this.runJob({ kind: 'discovery' });
    await this.runJob({ kind: 'discovery' });
    return this.isBot(id) ? { ok: false, error: 'OpenMausBot reported the delete, but the bot is still listed.' } : { ok: true };
  }

  /** Re-reads bots and rooms now (after a change made here or in OpenMausBot). */
  async rediscover() {
    if (this.commandBlocked()) return;
    await this.runJob({ kind: 'discovery' });
  }

  private toGroup(c: { id: string; name: string; memberIds: string[]; section?: string | null; bulletin?: string | null; defaultResponder?: unknown }): LiveGroup {
    const r = c.defaultResponder as { kind?: unknown; botId?: unknown } | undefined;
    const kind = r && ['auto', 'everyone', 'mentions', 'member'].includes(r.kind as string) ? (r.kind as NonNullable<LiveGroup['responder']>['kind']) : undefined;
    return {
      id: c.id,
      name: c.name.trim().slice(0, 100) || 'Group chat',
      memberIds: c.memberIds.filter((x) => typeof x === 'string').slice(0, 50),
      ...(typeof c.section === 'string' && c.section.trim() ? { department: c.section.trim().slice(0, 60) } : {}),
      ...(typeof c.bulletin === 'string' && c.bulletin.trim() ? { brief: c.bulletin.slice(0, 12000) } : {}),
      ...(kind ? { responder: { kind, ...(kind === 'member' && typeof r?.botId === 'string' ? { botId: r.botId } : {}) } } : {}),
    };
  }

  /** Stops the bot's current turn. */
  async interrupt(id: string): Promise<{ ok: boolean; error?: string }> {
    if (this.stopped || this.state === 'off-error' || this.state === 'unavailable')
      return { ok: false, error: 'Live Control is off.' };
    const bot = this.agents.find((a) => a.id === id);
    if (!bot) return { ok: false, error: 'Target is not a discovered bot.' };
    try {
      return await this.client.interrupt(bot.id);
    } catch (err) {
      return { ok: false, error: scrub(err instanceof Error ? err.message : String(err)) };
    }
  }

  /** Stop in a room (group chat): its conversation and the teammates working on it. */
  async interruptGroup(id: string): Promise<{ ok: boolean; error?: string }> {
    if (this.stopped || this.state === 'off-error' || this.state === 'unavailable')
      return { ok: false, error: 'Live Control is off.' };
    const g = this.groups.find((x) => x.id === id);
    if (!g) return { ok: false, error: 'Target is not a discovered group chat.' };
    try {
      return await this.client.interrupt(g.id, true);
    } catch (err) {
      return { ok: false, error: scrub(err instanceof Error ? err.message : String(err)) };
    }
  }

  /**
   * The model catalog: every engine connected to OpenMausBot and the models it offers. Cached; re-read
   * every `modelsMs` by the polling loop, and on demand with `refresh` (the picker's Refresh button).
   */
  async modelCatalog(opts: { refresh?: boolean } = {}): Promise<ModelCatalog> {
    if (opts.refresh || !this.catalogLoaded) return this.refreshModels();
    return this.catalogCopy();
  }

  private catalogCopy(): ModelCatalog {
    return { ...this.catalog, engines: this.catalog.engines.slice() };
  }

  /**
   * One `models --json` read (concurrent callers share it). Never throws: a failure keeps the last good
   * list and records `error`, and it never counts toward Live Control turning itself off.
   */
  refreshModels(): Promise<ModelCatalog> {
    if (this.catalogInflight) return this.catalogInflight;
    const run = async () => {
      this.lastModelsAt = this.t.now();
      try {
        if (!this.cli) throw new Error('Live Control is not connected to OpenMausBot.');
        const { engines } = normalizeModels(await this.client.json({ cmd: 'models' }));
        const sig = catalogKey(engines);
        const changed = sig !== this.catalogSig;
        this.catalogSig = sig;
        this.catalogLoaded = true;
        this.catalog = {
          engines,
          rev: changed ? this.catalog.rev + 1 : this.catalog.rev,
          fetchedAt: new Date(this.t.now()).toISOString(),
        };
        if (changed)
          for (const l of this.modelListeners)
            try {
              l(this.catalogCopy());
            } catch {
              /* a listener's failure never fails the read */
            }
      } catch (err) {
        this.catalog = {
          ...this.catalog,
          error: scrub(err instanceof Error ? err.message : String(err)),
        };
      }
      return this.catalogCopy();
    };
    this.catalogInflight = run().finally(() => (this.catalogInflight = undefined));
    return this.catalogInflight;
  }

  /** The `ready` guard shared by the commands that change OpenMausBot. */
  private commandBlocked(): string | undefined {
    if (this.state === 'starting') return 'Live Control is still starting.';
    if (this.stopped || this.state === 'off-error' || this.state === 'unavailable')
      return 'Live Control is off.';
    return undefined;
  }

  /** Validates a model choice against a FRESH catalog (OpenMausBot may have changed since the UI loaded). */
  private async checkSelection(sel: ModelSelection): Promise<string | undefined> {
    const c = await this.refreshModels();
    if (!this.catalogLoaded) return c.error ?? 'The model list could not be read from OpenMausBot.';
    return selectionError(c, sel);
  }

  /**
   * Changes a discovered bot's model in OpenMausBot (`set-model`). Checked against the current catalog
   * first. Safe to repeat (it sets, never adds), but never retried automatically.
   */
  async setModel(
    id: string,
    sel: ModelSelection,
  ): Promise<{ ok: boolean; model?: ModelSelection; error?: string }> {
    const blocked = this.commandBlocked();
    if (blocked) return { ok: false, error: blocked };
    const bot = this.agents.find((a) => a.id === id);
    if (!bot) return { ok: false, error: 'Target is not a discovered bot.' };
    const bad = await this.checkSelection(sel);
    if (bad) return { ok: false, error: bad };
    try {
      const doc = (await this.client.setModel(
        bot.id,
        `${sel.engine}/${sel.model}`,
        sel.effort,
      )) as { success?: boolean; ok?: boolean; error?: unknown; bot?: { modelSelection?: unknown } };
      if (!doc?.success)
        return {
          ok: false,
          error: scrub(typeof doc?.error === 'string' ? doc.error : 'OpenMausBot did not change the model.'),
        };
      const model = selectionOf(doc.bot?.modelSelection) ?? sel;
      this.agents = this.agents.map((a) => (a.id === id ? { ...a, model } : a));
      return { ok: true, model };
    } catch (err) {
      const e = err as MausbotCliError;
      return {
        ok: false,
        error:
          e?.kind === 'timeout'
            ? 'OpenMausBot did not answer in time; the model may or may not have changed. It shows here after the next refresh.'
            : scrub(err instanceof Error ? err.message : String(err)),
      };
    }
  }

  /** Creates a bot in OpenMausBot, then re-discovers so it syncs into the office. */
  async createBot(input: {
    name: string;
    title?: string;
    team?: string;
    model?: string;
    effort?: string;
  }): Promise<{ ok: boolean; bot?: { id: string; name: string }; error?: string }> {
    const blocked = this.commandBlocked();
    if (blocked) return { ok: false, error: blocked };
    if (input.model) {
      const ref = parseModelRef(input.model);
      if (!ref) return { ok: false, error: 'Model must look like INSTANCE/MODEL.' };
      const bad = await this.checkSelection({ ...ref, ...(input.effort ? { effort: input.effort } : {}) });
      if (bad) return { ok: false, error: bad };
    }
    try {
      const doc = (await this.client.newBot(input.name, input)) as {
        success?: boolean;
        bot?: { id: string; name: string };
        error?: string;
      };
      if (!doc?.success || !doc.bot)
        return { ok: false, error: doc?.error ?? 'Could not create the bot.' };
      // Refresh the roster so the new bot appears (and gets a desk) right away.
      await this.runJob({ kind: 'discovery' });
      return { ok: true, bot: { id: doc.bot.id, name: doc.bot.name } };
    } catch (err) {
      return { ok: false, error: scrub(err instanceof Error ? err.message : String(err)) };
    }
  }

  private activityRead?: Promise<Record<string, BotActivity>>;
  private activityAt = 0;

  // ------------------------------------------------------------------ live events
  private events?: { stop(): void };
  private eventsState: 'off' | 'connecting' | 'live' | 'unavailable' = 'off';
  private eventsReason?: string;
  private eventsFailures = 0;
  private eventsTimer: unknown;
  private eventsWatchdog: unknown;
  private lastEventAt?: number;
  private dueDiscovery = false;
  private dueThreads = new Set<string>();
  /** OpenMausBot conversation (task / thread) id → office thread key (bot id or `channel:<room id>`). */
  private threadIndex = new Map<string, string>();

  /**
   * Starts `openmausbot events`: every bot, room and message change in OpenMausBot (made there or here)
   * pulls a re-read at once instead of at the next poll. Deletions send no event, so the regular
   * discovery (MAUSBOT_DISCOVERY_MS, 30 s) still reconciles. A stream that ends is restarted with
   * back-off and followed by a full discovery; a CLI without the command leaves polling alone.
   */
  private startEvents() {
    if (this.cfg.eventsEnabled === false) {
      this.eventsState = 'off';
      this.eventsReason = 'MAUSBOT_EVENTS=false.';
      return;
    }
    if (!this.client.streamEvents) {
      this.eventsState = 'unavailable';
      this.eventsReason = 'This CLI client has no live events.';
      return;
    }
    if (this.events || this.stopped || this.paused || this.eventsState === 'unavailable') return;
    this.eventsState = 'connecting';
    let hello = false;
    try {
      this.events = this.client.streamEvents(
        (line) => {
          if (!hello) {
            hello = true;
            this.t.clearTimeout(this.eventsWatchdog);
            this.eventsState = 'live';
            this.eventsReason = undefined;
            // A reconnect may have missed changes (no events while it was down): reconcile the roster AND
            // every conversation already read, so missed messages come back without waiting for the
            // slow round-robin (rooms are not in it at all).
            if (this.eventsFailures) this.reconcileAll();
            this.eventsFailures = 0;
          }
          this.onEvent(line);
        },
        (code, stderr) => {
          this.events = undefined;
          this.t.clearTimeout(this.eventsWatchdog);
          if (this.stopped || this.paused) return;
          this.eventsFailures++;
          // Usage error before any event: this CLI has no `events`. Stay on polling.
          if (!hello && code === 2) {
            this.eventsState = 'unavailable';
            this.eventsReason = scrub(stderr || 'The CLI has no live events command.', 300);
            return;
          }
          this.eventsState = 'connecting';
          this.eventsReason = scrub(stderr || `The live event stream ended (exit ${code ?? 'signal'}).`, 300);
          const delay = Math.min(60_000, 2000 * 2 ** Math.min(5, this.eventsFailures - 1));
          this.eventsTimer = this.t.setTimeout(() => this.startEvents(), delay);
        },
      );
    } catch (err) {
      this.eventsState = 'unavailable';
      this.eventsReason = scrub(err instanceof Error ? err.message : String(err));
      return;
    }
    // No first event within 20 s: restart the stream (the end handler backs off).
    this.eventsWatchdog = this.t.setTimeout(() => {
      if (!hello) this.events?.stop();
    }, 20_000);
  }

  private stopEvents() {
    this.t.clearTimeout(this.eventsTimer);
    this.t.clearTimeout(this.eventsWatchdog);
    const e = this.events;
    this.events = undefined;
    e?.stop();
    if (this.eventsState !== 'unavailable') this.eventsState = 'off';
  }

  private onEvent(line: string) {
    let e: { kind?: unknown; threadId?: unknown; message?: unknown };
    try {
      e = JSON.parse(line) as typeof e;
    } catch {
      return;
    }
    this.lastEventAt = this.t.now();
    if (e.kind === 'bot' || e.kind === 'group') {
      // A bot's state changed (work, waiting, profile) or a room changed: statuses and the roster follow.
      this.activityAt = 0;
      return this.requestDiscovery();
    }
    if (e.kind === 'bot.deleted' || e.kind === 'group.deleted' || e.kind === 'thread.deleted' || e.kind === 'sections' || e.kind === 'departmentMeta') {
      // Deletions and team changes: re-read now. A vanished bot or room is confirmed right after (discover).
      this.activityAt = 0;
      this.dueDiscovery = true;
      return this.nudge(150);
    }
    if ((e.kind === 'message' || e.kind === 'message.patch') && typeof e.threadId === 'string') {
      const key = this.threadIndex.get(e.threadId);
      const s = key ? this.threads.get(key) : undefined;
      if (s) {
        // OpenMausBot's frame carries the whole message: apply it now instead of spawning a CLI read
        // (that read was most of the measured delay). Only for the conversation this thread follows; an
        // event from another conversation of the bot (or a thread never read) goes through a real read,
        // which also decides which conversation is the open one.
        if (s.synced && s.taskId === e.threadId && e.message && typeof e.message === 'object') {
          const now = this.t.now();
          const r = s.apply([e.message], now, e.threadId);
          this.counters.malformed += r.malformed;
          if (r.fresh.length || r.updated.length) this.syncCounters.eventApplied++;
          this.publish(s, r, 'event', now);
          this.afterApply(s, r.fresh);
          if (!r.malformed) return;
        }
        this.dueThreads.add(s.id);
        return this.nudge(400);
      }
      // A conversation the office has not mapped yet (a new chat started in OpenMausBot): find it, then read it.
      this.pendingThreads.add(e.threadId);
      return this.requestDiscovery();
    }
  }

  /** Conversation ids seen in events before discovery knew them; read as soon as they are mapped. */
  private pendingThreads = new Set<string>();

  /** Re-read the roster and every conversation already read (after a reconnect). */
  private reconcileAll() {
    this.syncCounters.reconciles++;
    for (const t of this.threads.values()) if (t.synced) this.dueThreads.add(t.id);
    this.requestDiscovery();
  }

  /** Re-read bots and rooms soon (coalesced). */
  requestDiscovery() {
    this.dueDiscovery = true;
    this.nudge(800);
  }

  private nudge(ms: number) {
    if (this.stopped || this.paused || this.running) return;
    const at = this.nextRunAt;
    if (at === undefined || at - this.t.now() > ms) this.schedule(ms);
  }

  async activity(): Promise<OfficeActivity> {
    if (this.state !== 'ok') return { state: this.state, bots: {} };
    if (!this.activityRead || this.t.now() - this.activityAt >= 3000) {
      this.activityAt = Infinity;
      this.activityRead = this.client.json({ cmd: 'status' }).then((doc) => {
        const rows = (doc as { bots?: unknown } | null)?.bots;
        if (!Array.isArray(rows)) throw new Error('Unreadable activity status.');
        return Object.fromEntries(rows.filter(row => row && typeof row.id === 'string' &&
          typeof row.state === 'string' && Object.hasOwn(activityLabels, row.state)).map(row => [row.id, row.state]));
      }).catch(() => ({})).finally(() => { this.activityAt = this.t.now(); });
    }
    const bots = await this.activityRead;
    return { state: this.state, bots: this.state === 'ok' ? bots : {} };
  }

  status(): LiveStatus {
    const iso = (n?: number) => (n ? new Date(n).toISOString() : undefined);
    const threads: LiveThreadStatus[] = [...this.threads.values()].map((s) => ({
      id: s.id,
      name: s.name,
      isGroup: !!s.group,
      lastPolledAt: s.lastPolledAt,
      messages: s.messages.length,
    }));
    return {
      enabled: true,
      state: this.state,
      reason: this.reason,
      paused: this.paused,
      cli: this.cli ? { version: this.cli.version } : undefined,
      lastSuccessAt: iso(this.lastSuccessAt),
      lastErrorAt: iso(this.lastErrorAt),
      lastError: this.lastError,
      consecutiveFailures: this.failures,
      nextRunAt: iso(this.nextRunAt),
      activeThreadId: this.activeThreadId,
      agents: this.agents.slice(),
      groups: this.groupList(),
      threads,
      counters: { ...this.counters, placeholders: { ...this.counters.placeholders } },
      models: {
        rev: this.catalog.rev,
        ...(this.catalog.fetchedAt ? { fetchedAt: this.catalog.fetchedAt } : {}),
        ...(this.catalog.error ? { error: this.catalog.error } : {}),
      },
      events: {
        state: this.eventsState,
        ...(this.eventsReason ? { reason: this.eventsReason } : {}),
        ...(this.lastEventAt ? { lastEventAt: iso(this.lastEventAt) } : {}),
      },
      ...(this.httpApi ? { http: this.httpApi.capability() } : {}),
      discoveryEveryMs: this.discoveryEvery(),
      sync: {
        ...this.syncCounters,
        latencyMs: { event: stats(this.latency.event), read: stats(this.latency.read) },
      },
      send: this.cfg.sendEnabled
        ? { enabled: true }
        : { enabled: false, reason: 'MAUSBOT_SEND_ENABLED=false.' },
    };
  }

  // ------------------------------------------------------------------ scheduling

  private clearTimer() {
    if (this.timer !== undefined) this.t.clearTimeout(this.timer);
    this.timer = undefined;
    this.nextRunAt = undefined;
  }

  private schedule(ms: number) {
    this.clearTimer();
    if (this.stopped || this.paused) return;
    this.nextRunAt = this.t.now() + ms;
    this.timer = this.t.setTimeout(() => {
      this.timer = undefined;
      void this.tick();
    }, ms);
  }

  private next(): { job: Job; at: number } {
    const c = this.cfg;
    const now = this.t.now();
    if (this.dueDiscovery) return { job: { kind: 'discovery' }, at: now };
    const due = [...this.dueThreads].find((id) => this.threads.has(id));
    if (due) return { job: { kind: 'thread', id: due }, at: now };
    this.dueThreads.clear();
    const options: { job: Job; at: number }[] = [
      { job: { kind: 'discovery' }, at: this.lastDiscoveryAt + this.discoveryEvery() },
      { job: { kind: 'models' }, at: this.lastModelsAt + c.modelsMs },
    ];
    if (this.activeThreadId)
      options.push({
        job: { kind: 'thread', id: this.activeThreadId },
        at: this.lastActiveAt + c.pollActiveMs,
      });
    // Rooms are read only while one is open in the office; bots' conversations rotate in the background.
    const idle = [...this.threads.values()].filter((t) => !t.group && t.id !== this.activeThreadId).map((t) => t.id);
    if (idle.length)
      options.push({
        job: { kind: 'thread', id: idle[this.rr % idle.length] },
        at: this.lastIdleAt + c.pollIdleMs,
      });
    return options.reduce((a, b) => (b.at < a.at ? b : a));
  }

  /**
   * How often the roster is re-read. With live events, deletions arrive as events and this is only the
   * safety net (MAUSBOT_DISCOVERY_MS). Without them, while an office page is open, it is fast enough to show
   * a deletion within a few seconds; with no page open it stays slow.
   */
  private discoveryEvery() {
    return this.eventsState !== 'live' && this.viewers > 0 ? Math.min(ACTIVE_DISCOVERY_MS, this.cfg.discoveryMs) : this.cfg.discoveryMs;
  }

  private async tick() {
    if (this.stopped || this.paused || this.running) return;
    if (this.retry) {
      const job = this.retry;
      this.retry = undefined;
      return this.runJob(job);
    }
    const { job, at } = this.next();
    const wait = at - this.t.now();
    if (wait > 0) return this.schedule(wait);
    await this.runJob(job);
  }

  private async runJob(job: Job): Promise<void> {
    // A create or reconnect can request discovery while the timer is reading a transcript.
    // Finish that read first so the newly created bot always reaches the roster.
    while (this.jobInFlight) await this.jobInFlight;
    if (this.stopped) return;
    this.jobInFlight = this.executeJob(job).finally(() => { this.jobInFlight = undefined; });
    return this.jobInFlight;
  }

  private async executeJob(job: Job) {
    if (job.kind === 'models') {
      // Kept out of the failure accounting: a model-list hiccup never turns Live Control off.
      this.running = true;
      try {
        await this.refreshModels();
      } finally {
        this.running = false;
      }
      return this.schedule(Math.max(250, this.next().at - this.t.now()));
    }
    this.running = true;
    if (job.kind === 'discovery') this.dueDiscovery = false;
    else this.dueThreads.delete(job.id);
    try {
      if (job.kind === 'discovery') await this.discover();
      else await this.syncThread(job.id);
      this.failures = 0;
      this.lastSuccessAt = this.t.now();
      if (this.state !== 'paused') this.state = 'ok';
      this.reason = undefined;
    } catch (err) {
      // The bot or room was deleted in OpenMausBot (deletions send no event): not a failure. Forget the
      // conversation and reconcile now, so the office follows instead of counting towards turning off.
      if (job.kind === 'thread' && /no bot or room named/i.test(err instanceof Error ? err.message : String(err))) {
        this.threads.delete(job.id);
        if (this.activeThreadId === job.id) this.activeThreadId = undefined;
        this.dueDiscovery = true;
        this.running = false;
        return this.schedule(250);
      }
      return this.fail(err, job);
    } finally {
      this.running = false;
    }
    const delay = Math.max(250, this.next().at - this.t.now());
    this.schedule(delay);
  }

  private fail(err: unknown, job: Job) {
    this.counters.failures++;
    this.failures++;
    this.lastErrorAt = this.t.now();
    const e = err instanceof MausbotCliError ? err : undefined;
    this.lastError = scrub(err instanceof Error ? err.message : String(err));
    if (e?.kind === 'timeout') this.counters.timeouts++;
    if (e && (e.kind === 'missing' || e.kind === 'unverified' || e.kind === 'config'))
      return this.turnOff('unavailable', err);
    if (this.failures >= this.cfg.maxFailures) return this.turnOff('off-error', err);
    this.state = 'degraded';
    this.retry = job;
    this.reason = `Retrying after ${this.failures} failure${this.failures > 1 ? 's' : ''}.`;
    const backoff = Math.min(
      this.cfg.backoffMaxMs,
      this.cfg.backoffBaseMs * 2 ** (this.failures - 1),
    );
    this.schedule(backoff);
  }

  private turnOff(state: 'off-error' | 'unavailable', err: unknown) {
    this.stopEvents();
    this.stopped = true;
    this.clearTimer();
    this.state = state;
    this.lastErrorAt = this.t.now();
    this.lastError = scrub(err instanceof Error ? err.message : String(err));
    this.retry = undefined;
    this.reason =
      state === 'unavailable'
        ? `Live Control is off: ${this.lastError} Monitoring, simulation and replay keep working.`
        : `Live Control turned itself off after ${this.failures} failures (${this.lastError}). ` +
          'Monitoring, simulation and replay keep working. ' +
          (this.cfg.autoReconnect === false
            ? 'Use Reconnect to try again.'
            : 'It reconnects on its own when OpenMausBot answers again, or use Reconnect.');
    if (state === 'off-error') this.scheduleRecovery();
  }

  private cancelRecovery() {
    this.recoverGen++;
    this.t.clearTimeout(this.recoverTimer);
    this.recoverTimer = undefined;
  }

  /**
   * After `off-error` only (never `unavailable`, which means a missing or unverified CLI): probe OpenMausBot's
   * `/api/health` every `recoverMs`; once it answers, run the normal reconnect. Reads only: nothing queued is
   * resent (turnOff dropped the retry job, and a send with unknown delivery is never retried).
   */
  private scheduleRecovery() {
    if (this.cfg.autoReconnect === false) return;
    this.cancelRecovery();
    const gen = this.recoverGen;
    this.recoverTimer = this.t.setTimeout(() => void this.tryRecover(gen), this.cfg.recoverMs ?? 15000);
  }

  private async tryRecover(gen: number) {
    if (gen !== this.recoverGen || this.state !== 'off-error') return;
    this.recoverTimer = undefined;
    const up = this.httpApi ? await this.httpApi.ping() : true;
    // A manual Reconnect or a shutdown during the ping wins.
    if (gen !== this.recoverGen || this.state !== 'off-error') return;
    if (!up) return this.scheduleRecovery();
    this.counters.autoReconnects++;
    await this.reconnect(); // fails again → turnOff('off-error') → the next probe is scheduled
  }

  // ------------------------------------------------------------------ jobs

  private async discover() {
    this.lastDiscoveryAt = this.t.now();
    this.counters.calls++;
    const doc = botsSchema.parse(await this.client.json({ cmd: 'bots' }));
    const before = new Set([...this.agents.map((a) => a.id), ...this.groups.map((g) => `g:${g.id}`)]);
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : undefined);
    this.agents = doc.bots.map((b) => {
      const model = selectionOf(b.modelSelection);
      return { id: b.id, name: b.name, owner: false, ...(model ? { model } : {}) };
    });
    const ids = new Set<string>();
    for (const b of doc.bots) {
      ids.add(b.id);
      const s = this.threads.get(b.id);
      if (s) s.name = b.name;
      else {
        const t = new ThreadSync(b.id, b.name, b.id);
        t.resolve = this.resolver;
        this.threads.set(b.id, t);
      }
    }
    await this.discoverGroups();
    for (const g of this.groups) {
      const tid = groupThreadId(g.id);
      ids.add(tid);
      const s = this.threads.get(tid);
      if (s) s.name = g.name;
      else {
        const t = new ThreadSync(tid, g.name, '');
        t.group = g.id;
        t.resolve = this.resolver;
        this.threads.set(tid, t);
      }
    }
    for (const id of [...this.threads.keys()]) if (!ids.has(id)) this.threads.delete(id);
    const index = new Map<string, string>();
    for (const b of doc.bots) {
      for (const t of b.tasks ?? []) {
        const id = (t as { taskId?: unknown })?.taskId;
        if (typeof id === 'string') index.set(id, b.id);
      }
      if (b.activeTaskId) index.set(b.activeTaskId, b.id);
      if (b.threadId) index.set(b.threadId, b.id);
    }
    for (const [k, g] of this.groupThreads) index.set(k, g);
    this.threadIndex = index;
    // Events for conversations that were not mapped yet: read them now that they are.
    for (const tid of [...this.pendingThreads]) {
      const key = index.get(tid);
      if (key && this.threads.has(key)) this.dueThreads.add(key);
      this.pendingThreads.delete(tid);
    }
    if (this.activeThreadId && !ids.has(this.activeThreadId)) this.activeThreadId = undefined;
    const discovered: DiscoveredBot[] = doc.bots.map((b) => ({
      id: b.id,
      name: b.name,
      owner: false,
      role: str(b.title) ?? str(b.description),
      department: str(b.section),
      bio: b.description?.trim().slice(0, 1000) || undefined,
    }));
    this.found = discovered;
    // Something vanished: the office retires it only after two reads without it, so confirm now instead of
    // at the next cycle (deletions then show in about a second, whatever the interval).
    const after = new Set([...doc.bots.map((b) => b.id), ...this.groups.map((g) => `g:${g.id}`)]);
    if ([...before].some((id) => !after.has(id))) {
      this.t.clearTimeout(this.confirmTimer);
      this.confirmTimer = this.t.setTimeout(() => this.requestDiscovery(), CONFIRM_MS);
    }
    for (const l of this.discoveryListeners)
      try {
        l(discovered);
      } catch {
        /* a listener's failure never fails discovery */
      }
  }

  /** Rooms. A failed read keeps the last list (and is shown), and never fails bot discovery. */
  private async discoverGroups() {
    try {
      this.counters.calls++;
      const doc = channelsSchema.parse(await this.client.json({ cmd: 'channels' }));
      const out: LiveGroup[] = [];
      const threads = new Map<string, string>();
      for (const raw of doc.channels) {
        const c = channelSchema.safeParse(raw);
        if (!c.success) {
          this.counters.malformed++;
          continue;
        }
        if (c.data.directMessage) continue;
        out.push(this.toGroup(c.data));
        // Every conversation of the room, not only the open one: a message event names its own conversation.
        const tasks = Array.isArray(c.data.tasks) ? c.data.tasks.map((t) => (t as { taskId?: unknown })?.taskId) : [];
        for (const t of [c.data.threadId, c.data.activeTaskId, ...tasks])
          if (typeof t === 'string' && t) threads.set(t, groupThreadId(c.data.id));
      }
      this.groups = out;
      this.groupThreads = threads;
      this.groupsError = undefined;
    } catch (err) {
      this.groupsError = scrub(err instanceof Error ? err.message : String(err));
    }
  }

  private async syncThread(id: string) {
    const s = this.threads.get(id);
    if (!s) return;
    const now = this.t.now();
    if (id === this.activeThreadId) this.lastActiveAt = now;
    else {
      this.lastIdleAt = now;
      this.rr++;
    }
    const read = async (limit: number) => {
      this.counters.calls++;
      return messagesSchema.parse(
        await this.client.json({
          cmd: 'messages',
          target: s.group ?? s.id,
          limit,
          ...(s.group ? { channel: true } : {}),
        }),
      );
    };
    const limit = s.synced ? INCREMENTAL_LIMIT : this.cfg.initialLimit;
    let out = await read(limit);
    // A full page that shares no message with what is already known means more arrived than one page holds
    // (a busy turn writes many tool-activity entries): read the largest page once so nothing is skipped.
    if (s.synced && out.taskId === s.taskId && out.messages.length >= limit && !s.knows(out.messages)) {
      this.syncCounters.gapRecoveries++;
      out = await read(RECOVERY_LIMIT);
    }
    if (out.taskId) s.taskId = out.taskId;
    const r = s.apply(out.messages, now, s.taskId);
    this.counters.duplicates += r.duplicates;
    this.counters.malformed += r.malformed;
    s.synced = true;
    this.publish(s, r, 'read', this.t.now());
    this.afterApply(s, r.fresh);
  }

  /** Counters, and the turn-settled signal (results and files) when a digest arrives. */
  private afterApply(s: ThreadSync, fresh: LiveMessage[]) {
    for (const m of fresh) {
      if (m.attribution === 'unknown') this.counters.unknown++;
      if (m.placeholder)
        this.counters.placeholders[m.placeholder.type] =
          (this.counters.placeholders[m.placeholder.type] ?? 0) + 1;
    }
    const settled = fresh.some((m) => m.raw.kind === 'digest');
    if (settled && s.taskId && !this.stopped)
      for (const l of this.turnListeners)
        try {
          l(s.group ? { roomId: s.group, taskId: s.taskId } : { botId: s.botId, taskId: s.taskId });
        } catch {
          /* a listener's failure never fails the poll */
        }
  }
}
