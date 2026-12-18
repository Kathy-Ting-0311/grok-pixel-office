import { readFileSync, rmSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { splitAttachments } from '../../../shared/artifacts';
import type { LiveMapping } from '../../../shared/liveControl';
import { ArtifactError, ArtifactStore } from '../artifacts';
import type { ResultStore, TurnInput } from '../results';
import type { MausbotAdapter } from './adapter';
import { scrub } from './cli';

/**
 * Results and artifacts synced from real OpenMausBot conversations.
 *
 * When a read brings a turn-closing digest, the conversation is exported with the official CLI
 * (`export BOT --task TASK --out DIR --json`) into a private temp folder inside the office workspace. The
 * export's transcript gives each turn's request, final reply, status and attachments; its `files` are the
 * bot's real files. Each file is validated and stored once (stable id from bot/task/message/name), each turn
 * becomes one Result (stable key bot/task/request) only when it produced at least one stored file, and the
 * temp folder is removed. One export at a time;
 * repeated triggers for the same conversation coalesce. A failed export only records an error.
 */

type TranscriptMessage = {
  id: string;
  at?: number | string;
  role?: string;
  kind?: string;
  text?: string;
  from?: unknown;
  turnId?: string;
  sentInTurn?: string;
  requestMessageId?: string;
  turnSucceeded?: boolean;
  turnCompletedAt?: number | string;
  digest?: { error?: unknown };
  /** `fromTool`: an image the engine's Read tool loaded (an input the bot looked at, not a file it made). */
  attachments?: { kind?: string; path?: string; name?: string; mime?: string; fromTool?: boolean }[];
};

type ExportDoc = {
  ok?: boolean;
  threadId?: string;
  transcripts?: { threadId?: string; label?: string; file?: string }[];
  files?: { threadId?: string; messageId?: string; link?: string; file?: string; bytes?: number }[];
};

export type Turn = {
  requestId: string;
  request: string;
  requestedAt: string;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  replyId?: string;
  reply?: string;
  finishedAt?: string;
  error?: string;
  /** The bot's message ids in this turn (to match exported files; the owner's own uploads are not results). */
  messageIds: Set<string>;
  /** Attachment name by original path (from the transcript). */
  names: Map<string, string>;
  /** Paths of images the bot only read (e.g. the owner's upload), never stored as its output. */
  readOnly: Set<string>;
  /** Room conversations: the bot that sent each message (`from.botId`). */
  senders: Map<string, string>;
  /** Room conversations: each sender's last text reply in the turn. */
  replies: Map<string, { id: string; text: string }>;
};

const iso = (v: unknown) => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? new Date(n).toISOString() : undefined;
};

/** Splits an exported conversation into turns: one per user request, closed by its digest. */
export function turnsOf(messages: TranscriptMessage[]): Turn[] {
  const turns = new Map<string, Turn>();
  const byTurnId = new Map<string, string>();
  const order: Turn[] = [];
  for (const m of messages) {
    if (!m || typeof m.id !== 'string') continue;
    if (m.role === 'user' && (m.kind ?? 'text') === 'text' && !m.from) {
      const t: Turn = {
        requestId: m.id,
        request: splitAttachments(m.text ?? '').text,
        requestedAt: iso(m.at) ?? new Date(0).toISOString(),
        status: 'running',
        messageIds: new Set(),
        names: new Map(),
        readOnly: new Set(),
        senders: new Map(),
        replies: new Map(),
      };
      turns.set(m.id, t);
      order.push(t);
      continue;
    }
    if (m.role !== 'bot') continue;
    const turnId = m.turnId ?? m.sentInTurn;
    let reqId = m.requestMessageId;
    if (reqId && turnId) byTurnId.set(turnId, reqId);
    if (!reqId && turnId) reqId = byTurnId.get(turnId);
    // A bot message without a known request belongs to the latest open turn (e.g. a file sent mid-turn).
    const t = (reqId && turns.get(reqId)) || order.at(-1);
    if (!t) continue;
    t.messageIds.add(m.id);
    const sender = (m.from as { botId?: unknown } | undefined)?.botId;
    if (typeof sender === 'string' && sender) t.senders.set(m.id, sender);
    for (const a of m.attachments ?? [])
      if (typeof a?.path === 'string' && a.fromTool) t.readOnly.add(a.path);
      else if (typeof a?.path === 'string') t.names.set(a.path, typeof a.name === 'string' && a.name ? a.name : a.path.split(/[\\/]/).pop()!);
    if (m.kind === 'text' && typeof m.text === 'string' && m.text.trim()) {
      t.reply = m.text;
      t.replyId = m.id;
      if (typeof sender === 'string' && sender) t.replies.set(sender, { id: m.id, text: m.text });
    }
    if (m.kind === 'digest') {
      const error = typeof m.digest?.error === 'string' ? m.digest.error : undefined;
      t.status = error || m.turnSucceeded === false ? 'failed' : 'done';
      if (error) t.error = scrub(error, 500);
      t.finishedAt = iso(m.at);
    } else if (m.turnSucceeded !== undefined && m.turnCompletedAt !== undefined && t.status === 'running') {
      t.status = m.turnSucceeded ? 'done' : 'failed';
      t.finishedAt = iso(m.turnCompletedAt);
    }
  }
  // A turn the user moved on from without a digest was stopped or superseded.
  for (const t of order.slice(0, -1)) if (t.status === 'running') t.status = t.reply ? 'done' : 'cancelled';
  return order;
}

export type ResultSyncStatus = {
  enabled: boolean;
  running: boolean;
  exports: number;
  failures: number;
  lastRunAt?: string;
  lastError?: string;
  stored: number;
  skipped: string[];
};

export function createResultSync(opts: {
  live: MausbotAdapter;
  artifacts: ArtifactStore;
  results: ResultStore;
  mapping: () => LiveMapping[];
  onChange: () => void;
  enabled: boolean;
  now?: () => number;
}) {
  const { live, artifacts, results, mapping } = opts;
  const now = opts.now ?? Date.now;
  const status: ResultSyncStatus = {
    enabled: opts.enabled,
    running: false,
    exports: 0,
    failures: 0,
    stored: 0,
    skipped: [],
  };
  /** `botId` set: a bot's conversation. `roomId` set: a room (group chat) conversation. */
  type Job = { botId?: string; roomId?: string; taskId: string };
  const queue = new Map<string, Job>();
  let draining: Promise<void> | undefined;
  let stopped = false;

  const botName = (id: string) => live.status().agents.find((a) => a.id === id)?.name ?? 'OpenMausBot';
  const agentOf = (id: string) => mapping().find((m) => m.agentId === id)?.rosterId;

  const roomName = (id: string) => live.status().groups.find((g) => g.id === id)?.name;

  /**
   * Exports one conversation and applies it. Exported for the tests and the "Sync now" route.
   * A room conversation is exported with `export --channel ROOM --task TASK`; each file is attributed to the
   * bot that sent the message carrying it (`from.botId`), and files without a known sender are skipped
   * (never guessed). One result per (room turn, sender bot).
   */
  async function syncTask(botIdOrJob: string | Job, taskIdArg?: string) {
    const job: Job = typeof botIdOrJob === 'string' ? { botId: botIdOrJob, taskId: taskIdArg! } : botIdOrJob;
    const { roomId, taskId } = job;
    const dir = artifacts.tempDir('export');
    let changed = false;
    try {
      const doc = (roomId ? await live.exportRoomTask(roomId, taskId, dir) : await live.exportTask(job.botId!, taskId, dir)) as ExportDoc;
      status.exports++;
      const inDir = (rel: unknown) => {
        if (typeof rel !== 'string') return undefined;
        const p = resolve(dir, rel);
        return p.startsWith(resolve(dir) + sep) ? p : undefined;
      };
      const tr = (doc.transcripts ?? []).find((t) => t.threadId === taskId) ?? doc.transcripts?.[0];
      const trPath = inDir(tr?.file);
      if (!trPath) throw new Error('The export has no transcript for this conversation.');
      const transcript = JSON.parse(readFileSync(trPath, 'utf8')) as { messages?: TranscriptMessage[] };
      const turns = turnsOf(Array.isArray(transcript.messages) ? transcript.messages : []);
      const files = (doc.files ?? []).filter((f) => !f.threadId || f.threadId === taskId);
      for (const t of turns) {
       // Per sender bot: a bot conversation has one; a room has one per bot that sent a file.
       const bySender = new Map<string, { ids: string[]; kinds: Record<string, string>; fileMessages: Set<string> }>();
       for (const f of files) {
          if (typeof f.messageId !== 'string' || !t.messageIds.has(f.messageId)) continue;
          if (f.link && t.readOnly.has(f.link)) continue;
          const botId = roomId ? t.senders.get(f.messageId) : job.botId;
          if (!botId) continue;
          const g = bySender.get(botId) ?? { ids: [], kinds: {}, fileMessages: new Set<string>() };
          bySender.set(botId, g);
          const { ids, kinds, fileMessages } = g;
          const local = inDir(f.file);
          if (!local) continue;
          const name = (f.link && t.names.get(f.link)) || local.split(sep).pop()!;
          const id = ArtifactStore.botId(botId, taskId, f.messageId, name);
          if (artifacts.wasDeleted(id)) continue;
          try {
            const r = artifacts.put(
              {
                name,
                data: readFileSync(local),
                origin: 'bot',
                botId,
                taskId,
                messageId: f.messageId,
                ...(roomId ? { roomId } : {}),
                createdAt: t.finishedAt ?? t.requestedAt,
              },
              id,
            );
            if (!r.duplicate) {
              status.stored++;
              changed = true;
            }
            ids.push(r.artifact.id);
            kinds[r.artifact.id] = r.artifact.kind;
            fileMessages.add(f.messageId);
          } catch (err) {
            if (!(err instanceof ArtifactError)) throw err;
            status.skipped = [...status.skipped.slice(-19), scrub(err.message, 160)];
          }
        }
       for (const [botId, { ids, kinds, fileMessages }] of bySender) {
        const input: TurnInput = {
          botId,
          ...(roomId ? { roomId, roomName: roomName(roomId) } : {}),
          botName: botName(botId),
          agent: agentOf(botId),
          taskId,
          requestId: t.requestId,
          request: t.request,
          requestedAt: t.requestedAt,
          status: t.status,
          ...(roomId
            ? (t.replies.get(botId) ? { replyId: t.replies.get(botId)!.id, reply: t.replies.get(botId)!.text } : {})
            : t.replyId ? { replyId: t.replyId, reply: t.reply } : {}),
          ...(t.finishedAt ? { finishedAt: t.finishedAt } : {}),
          ...(t.error ? { error: t.error } : {}),
          artifacts: ids,
          artifactKinds: kinds,
          fileMessageIds: [...fileMessages],
        };
        // Results are file outputs only: a turn becomes a result once at least one of its files was exported,
        // validated and stored. Text-only turns (ordinary conversation) never do.
        if (!ids.length) continue;
        if (results.upsertTurn(input)?.changed) changed = true;
       }
      }
      status.lastError = undefined;
    } catch (err) {
      status.failures++;
      status.lastError = scrub(err instanceof Error ? err.message : String(err));
    } finally {
      status.lastRunAt = new Date(now()).toISOString();
      rmSync(dir, { recursive: true, force: true });
    }
    if (changed && !stopped) opts.onChange();
  }

  async function drain() {
    status.running = true;
    try {
      while (queue.size && !stopped) {
        const [key, job] = queue.entries().next().value!;
        queue.delete(key);
        await syncTask(job);
      }
    } finally {
      status.running = false;
      draining = undefined;
    }
  }

  const schedule = (job: Job) => {
    if (!status.enabled || stopped) return Promise.resolve();
    queue.set(`${job.roomId ? `room:${job.roomId}` : job.botId}:${job.taskId}`, job);
    draining ??= drain();
    return draining;
  };

  const offTurn = live.onTurnSettled((t) => void schedule(t));
  // No result is made when a request is sent: until a file is exported and stored there is nothing to show
  // (a "running" placeholder for every message made ordinary chats count as results).
  const offMessages = () => undefined;

  return {
    status: () => ({ ...status, skipped: status.skipped.slice() }),
    /** Exports a bot's open conversation now (the "Sync now" button). */
    syncNow: async (botId: string) => {
      const taskId = live.taskOf(botId);
      if (!taskId) throw new Error('That conversation has not been read yet.');
      await schedule({ botId, taskId });
      return { ...status };
    },
    syncTask,
    stop: () => {
      stopped = true;
      queue.clear();
      offTurn();
      offMessages();
    },
  };
}
