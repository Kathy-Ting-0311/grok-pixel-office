import type { LiveMapping, LiveMessage } from '../../../shared/liveControl';
import { baseRoster, botById, isBaseBot, roster } from '../../../shared/roster';
import type { BotEvent } from '../../../shared/types';
import type { MausbotAdapter } from './adapter';
import { mapAgents, withSyncedStaff } from './mapping';

/** Only these reach the office (conversation panels and speech bubbles). Everything else stays in the Live view. */
export function officeEligible(m: LiveMessage) {
  return (
    (m.attribution === 'verified' || m.attribution === 'thread-target') &&
    !m.placeholder &&
    !m.raw.internal &&
    !!m.senderId &&
    !!m.text.trim()
  );
}

/** A live message as an existing `message` event. No meetingId: no meeting, nobody moves. */
export function toOfficeEvent(m: LiveMessage, rosterId: string): BotEvent {
  return {
    id: `mausbot-live:${m.key}`,
    botId: rosterId,
    timestamp: m.timestamp,
    type: 'message',
    source: 'real',
    payload: {
      text: m.text,
      kind: 'mausbot-live',
      threadId: m.threadId,
      isGroup: m.isGroup,
      agentId: m.senderId,
      attribution: m.attribution,
      basis: m.basis,
      raw: m.raw,
    },
  };
}

/** Live office events kept per conversation so a reloaded page gets them back in its SSE snapshot. */
export const LIVE_BUFFER_PER_THREAD = 100;

/**
 * Feeds live messages into the existing event stream through `broadcast` (SSE only, NOT stored).
 * The existing frontend `ingest` turns them into conversation lines and speech bubbles.
 * The last LIVE_BUFFER_PER_THREAD broadcast events per conversation are also kept IN MEMORY ONLY
 * (cleared on restart, never written to any database) and returned by `snapshot()`.
 */
export function bridgeToOffice(
  live: MausbotAdapter,
  broadcast: (e: BotEvent) => void,
  overrides: Map<string, string>,
  perThread = LIVE_BUFFER_PER_THREAD,
) {
  const isStaff = (id: string) => !isBaseBot(id) && roster.some((b) => b.id === id);
  const mapping = (): LiveMapping[] => {
    const agents = live.status().agents;
    return withSyncedStaff(mapAgents(agents, baseRoster, overrides), agents, isStaff);
  };
  const buffer = new Map<string, BotEvent[]>();
  const keep = (threadId: string, e: BotEvent) => {
    const list = buffer.get(threadId) ?? [];
    list.push(e);
    if (list.length > perThread) list.splice(0, list.length - perThread);
    buffer.set(threadId, list);
  };
  // Each message reaches the office once, when it first has something to show. A reply that arrives empty
  // and is filled by a later `message.patch` is shown then; a message already shown is never repeated.
  const sent = new Set<string>();
  const sentOrder: string[] = [];
  const forward = (ms: LiveMessage[]) => {
    const to = new Map(mapping().flatMap((m) => (m.rosterId ? [[m.agentId, m.rosterId]] : [])));
    for (const m of ms) {
      if (sent.has(m.key)) continue;
      // By the sender's stable OpenMausBot id only; a message without one never gets a character.
      const rosterId = m.senderId ? (to.get(m.senderId) ?? botById(m.senderId)?.id) : undefined;
      if (!rosterId || !officeEligible(m)) continue;
      sent.add(m.key);
      sentOrder.push(m.key);
      if (sentOrder.length > 20_000) sent.delete(sentOrder.shift()!);
      const e = toOfficeEvent(m, rosterId);
      keep(m.threadId, e);
      broadcast(e);
    }
  };
  const offFresh = live.onMessages(forward);
  const offUpdated = live.onUpdated(forward);
  const off = () => {
    offFresh();
    offUpdated();
  };
  /** Stored events plus the buffered live ones, in time order (stable for equal timestamps). */
  const snapshot = (stored: BotEvent[]): BotEvent[] => {
    const extra = [...buffer.values()].flat();
    if (!extra.length) return stored;
    return [...stored, ...extra]
      .map((e, i) => ({ e, i, t: Date.parse(e.timestamp) || 0 }))
      .sort((a, b) => a.t - b.t || a.i - b.i)
      .map((x) => x.e);
  };
  return {
    mapping,
    snapshot,
    buffered: () => [...buffer.values()].reduce((n, l) => n + l.length, 0),
    stop: () => {
      off();
      buffer.clear();
    },
  };
}
