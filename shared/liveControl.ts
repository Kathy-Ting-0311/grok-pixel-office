// OpenMausBot Live Control types shared by the backend adapter and the frontend.
import type { ModelSelection } from './mausbotModels';
import type { MessageAttachment } from './artifacts';

/**
 * How the sender of a live message is known.
 * - verified: kept for compatibility (OpenMausBot 1:1 replies carry no author id, so this is unused).
 * - thread-target: a bot reply in a 1:1 conversation (role "bot", kind "text").
 * - owner: the person typing (role "user").
 * - unknown: anything else (tool activity, digests). Shown only in the Live Control view, never as a bubble.
 */
export type LiveAttribution = 'verified' | 'thread-target' | 'owner' | 'unknown';

/** The message fields the attribution was derived from, kept for debugging. */
export type LiveRaw = { kind: string; role?: string; internal?: boolean };

export type LiveMessage = {
  /** `${threadId}:${messageId}` — the dedupe key. */
  key: string;
  threadId: string;
  isGroup: boolean;
  entryId: string;
  timestamp: string;
  /** Message text, or a placeholder label (e.g. "[activity]") for non-text entries. Attachment tags removed. */
  text: string;
  /** Files attached to the message (from its attachment tags). Never a local path. */
  attachments?: MessageAttachment[];
  /** The OpenMausBot conversation (task) this message was read from. */
  taskId?: string;
  /** Set for non-text entries (tool activity, digests). Their contents are never treated as a reply. */
  placeholder?: { type: string };
  /** OpenMausBot bot id of the sender, when attributed to the bot. */
  senderId?: string;
  attribution: LiveAttribution;
  /** The rule that decided the attribution, e.g. "role:user" or "1:1 bot reply". */
  basis: string;
  raw: LiveRaw;
};

/** A send is a first-class capability of OpenMausBot, so it is on by default when the feature is enabled. */
export type LiveSendResult = {
  ok: boolean;
  delivery: 'accepted' | 'rejected' | 'queued' | 'unknown' | 'refused';
  error?: string;
};

/** Whether a direct-send attempt was safe. Nothing is ever retried automatically. */
export type LiveSendOutcome = 'sent' | 'refused' | 'unknown';

/**
 * Classify `POST /api/live-control/send`. `sent` means accepted, so the reply will arrive through the
 * normal poll. `refused` means definitely not sent, so retrying cannot duplicate it. `unknown` means it
 * may have landed; the user must check the conversation first.
 */
export function classifySend(status: number, body: unknown): LiveSendOutcome {
  const r = body as Partial<LiveSendResult> | undefined;
  if (status === 200) return r?.ok === true && (r.delivery === 'accepted' || r.delivery === 'queued') ? 'sent' : 'unknown';
  if (r?.delivery === 'refused' || r?.delivery === 'rejected') return 'refused';
  if (r?.delivery === 'unknown' || r?.delivery === 'queued') return 'unknown';
  return status >= 500 ? 'unknown' : 'refused';
}

export type LiveState =
  'starting' | 'ok' | 'degraded' | 'paused' | 'off-error' | 'unavailable' | 'stopped';

/** `model`: the bot's current OpenMausBot model (`modelSelection`), when the bot list reports it. */
export type LiveAgent = { id: string; name: string; owner: boolean; model?: ModelSelection };
export const activityLabels = {
  idle: 'Idle', working: 'Thinking / working', 'waiting on you': 'Waiting for you',
  'waiting on teammates': 'Waiting for teammates', paused: 'Paused', failed: 'Failed',
} as const;
export type BotActivity = keyof typeof activityLabels;
export type OfficeActivity = { state: LiveState; bots: Record<string, BotActivity> };
/** An OpenMausBot room (group chat). `department`: the room's team, when it has one. */
export type LiveGroup = {
  id: string;
  name: string;
  memberIds: string[];
  department?: string;
  /** The room's brief in OpenMausBot (shown as its description). */
  brief?: string;
  /** Who answers a message without a mention: OpenMausBot's default (`auto`), everyone, mentions only, or one member. */
  responder?: { kind: 'auto' | 'everyone' | 'mentions' | 'member'; botId?: string };
};
/** The thread id the office uses for a room's conversation (bots use their own id). */
export const groupThreadId = (groupId: string) => `channel:${groupId}`;

export type LiveThreadStatus = {
  id: string;
  name: string;
  isGroup: boolean;
  lastPolledAt?: string;
  messages: number;
};

/** Real bot → existing office character. Unmapped bots are listed, never drawn. */
export type LiveMapping = {
  agentId: string;
  name: string;
  rosterId?: string;
  reason: string;
};

/** The live event stream from OpenMausBot (`openmausbot events`). Polling continues whatever its state. */
export type LiveEventsStatus = {
  state: 'off' | 'connecting' | 'live' | 'unavailable';
  reason?: string;
  lastEventAt?: string;
};

export type LatencyStats = { samples: number; p50: number; p95: number; last: number };

export type LiveStatus = {
  enabled: true;
  events?: LiveEventsStatus;
  state: LiveState;
  reason?: string;
  paused: boolean;
  cli?: { version: string };
  lastSuccessAt?: string;
  lastErrorAt?: string;
  lastError?: string;
  consecutiveFailures: number;
  nextRunAt?: string;
  activeThreadId?: string;
  agents: LiveAgent[];
  groups: LiveGroup[];
  threads: LiveThreadStatus[];
  mapping?: LiveMapping[];
  /** Sending is on by default for OpenMausBot; `MAUSBOT_SEND_ENABLED=false` turns it off. */
  send: { enabled: boolean; reason?: string };
  /** The model catalog's revision; a client refetches `/api/live-control/models` when `rev` changes. */
  models: { rev: number; fetchedAt?: string; error?: string };
  /** OpenMausBot's local HTTP API (room rename, responder reset, delete): detected, refused or off. */
  http?: { state: 'off' | 'unknown' | 'ok' | 'unavailable'; reason?: string; version?: string; roomWrites: 'unknown' | 'ok' | 'refused' | 'unsupported' };
  /** Current roster re-read interval (faster while an office page is open without live events). */
  discoveryEveryMs?: number;
  /** How the message sync is doing: measured latency (OpenMausBot message time → office), patches, recoveries. */
  sync?: {
    eventApplied: number;
    patched: number;
    gapRecoveries: number;
    reconciles: number;
    latencyMs: { event?: LatencyStats; read?: LatencyStats };
  };
  counters: {
    calls: number;
    failures: number;
    timeouts: number;
    duplicates: number;
    malformed: number;
    unknown: number;
    autoReconnects?: number;
    placeholders: Record<string, number>;
  };
};
