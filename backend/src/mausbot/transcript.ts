import type { LiveAttribution, LiveMessage, LiveRaw } from '../../../shared/liveControl';
import { splitAttachments, typeOf, type MessageAttachment } from '../../../shared/artifacts';
import { scrub } from './cli';
import { messageSchema, type Message } from './schemas';

/**
 * One OpenMausBot message (role "user" | "bot", kind "text" | "activity" | "digest" | …) becomes a
 * LiveMessage. Attribution is simple: role "user" is the owner; a bot text reply is the thread's bot;
 * tool activity and digests stay in the Live view only (they are never a speech bubble).
 */

const internalPhases = new Set(['analysis', 'reasoning', 'commentary', 'tool']);

const textOf = (m: Message): string => (typeof m.text === 'string' ? m.text : '');

export function attributeOf(m: Message, botId: string): {
  attribution: LiveAttribution;
  senderId?: string;
  basis: string;
} {
  if (m.role === 'user') return { attribution: 'owner', basis: 'role:user' };
  // In a room every bot message names its sender.
  const from = (m.from ?? undefined) as { botId?: unknown } | undefined;
  if (m.role === 'bot' && typeof from?.botId === 'string' && from.botId)
    return { attribution: 'verified', senderId: from.botId, basis: 'room:from.botId' };
  if (!botId) return { attribution: 'unknown', basis: 'room message without a sender' };
  // An empty bot text is how OpenMausBot carries a file the bot sent; it is still the bot's message
  // (it never becomes a speech bubble: the office bridge requires text).
  if (m.role === 'bot' && m.kind === 'text')
    return { attribution: 'thread-target', senderId: botId, basis: textOf(m).trim() ? '1:1 bot reply' : '1:1 bot file' };
  return { attribution: 'unknown', basis: `no rule (role=${m.role ?? 'none'}, kind=${m.kind ?? 'none'})` };
}

/** Non-text bot entries get a placeholder label; their contents never become a reply. */
function label(m: Message): string | undefined {
  const kind = m.kind;
  if (kind === 'text' || (!kind && textOf(m).trim())) return undefined;
  if (kind === 'digest') return textOf(m).trim() ? textOf(m).trim() : '[digest]';
  if (kind === 'activity') {
    const name = m.tool?.name;
    return typeof name === 'string' && name ? `[activity: ${scrub(name, 80)}]` : '[activity]';
  }
  return `[${kind ?? 'unknown'}]`;
}

/** Maps an attachment path to an office artifact id (only paths inside the office workspace resolve). */
export type AttachmentResolver = (path: string) => string | undefined;

export function toLiveMessage(
  m: Message,
  threadId: string,
  botId: string,
  now = Date.now(),
  resolve?: AttachmentResolver,
  taskId?: string,
  isGroup = false,
): LiveMessage {
  // Attachment tags carry local paths: they become chips (name, type, office artifact id) and never show.
  const split = splitAttachments(textOf(m));
  const text = split.text;
  const attachments: MessageAttachment[] = split.attached.map((a) => {
    const artifactId = resolve?.(a.path);
    return {
      name: a.name.slice(0, 120),
      kind: a.kind === 'image' ? 'image' : (typeOf(a.name)?.kind ?? 'file'),
      ...(artifactId ? { artifactId } : {}),
    };
  });
  const a = attributeOf(m, botId);
  const placeholder = label(m);
  const internal = !!m.tool || [m.phase, m.channel].some(
    v => typeof v === 'string' && internalPhases.has(v),
  );
  const raw: LiveRaw = {
    kind: m.kind ?? '',
    ...(m.role ? { role: m.role } : {}),
    ...(internal ? { internal: true } : {}),
  };
  return {
    key: `${threadId}:${m.id}`,
    threadId,
    isGroup,
    entryId: m.id,
    timestamp: new Date(m.at ?? now).toISOString(),
    text: placeholder ?? text,
    ...(attachments.length ? { attachments } : {}),
    ...(taskId ? { taskId } : {}),
    ...(placeholder ? { placeholder: { type: m.kind ?? 'unknown' } } : {}),
    senderId: a.senderId,
    attribution: a.attribution,
    basis: a.basis,
    raw,
  };
}

/** What makes a message "changed" when OpenMausBot patches it (`message.patch`): its visible content. */
const signatureOf = (m: LiveMessage) =>
  JSON.stringify([m.text, m.raw.kind, m.raw.internal ?? false, m.placeholder?.type ?? '', m.attachments ?? [], m.senderId ?? '']);

/** Per-conversation incremental state: bounded dedupe set and message buffer, kept in time order. */
export class ThreadSync {
  readonly messages: LiveMessage[] = [];
  lastPolledAt?: string;
  /** The OpenMausBot conversation last read for this bot. */
  taskId?: string;
  /** Set after the first read, so a backfill of the open conversation happens once. */
  synced = false;
  resolve?: AttachmentResolver;
  private seen = new Set<string>();
  private order: string[] = [];
  /** Content signature per message key, so a patched message is updated instead of dropped as a duplicate. */
  private sigs = new Map<string, string>();

  /** Set for a room: the OpenMausBot channel id (`botId` is then empty). */
  group?: string;

  constructor(
    readonly id: string,
    public name: string,
    readonly botId: string,
    private readonly keep = 200,
    private readonly seenCap = 4000,
  ) {}

  /**
   * Applies one `messages` read (or one live event). Returns the new messages (never ones seen before),
   * the ones whose content changed since they were seen (`message.patch`: streamed or edited text, a file
   * added), and whether the read overlapped what was already known (no overlap on a full page = a gap).
   * Malformed entries are counted, never silently shown. The buffer stays in OpenMausBot's time order.
   */
  apply(
    rawMessages: unknown[],
    now = Date.now(),
    taskId = this.taskId,
  ): { fresh: LiveMessage[]; updated: LiveMessage[]; duplicates: number; malformed: number; overlap: boolean } {
    const fresh: LiveMessage[] = [];
    const updated: LiveMessage[] = [];
    let duplicates = 0;
    let malformed = 0;
    let overlap = false;
    for (const raw of rawMessages) {
      const p = messageSchema.safeParse(raw);
      if (!p.success) {
        malformed++;
        continue;
      }
      const m = p.data;
      const key = `${this.id}:${m.id}`;
      if (this.seen.has(key)) {
        overlap = true;
        const i = this.messages.findIndex((x) => x.key === key);
        if (i < 0) {
          duplicates++;
          continue;
        }
        const prev = this.messages[i];
        // A patch keeps the message's identity, conversation and original time.
        const next = { ...toLiveMessage(m, this.id, this.botId, now, this.resolve, prev.taskId ?? taskId, !!this.group), timestamp: m.at !== undefined ? new Date(m.at).toISOString() : prev.timestamp };
        if (signatureOf(next) === this.sigs.get(key)) {
          duplicates++;
          continue;
        }
        this.messages[i] = next;
        this.sigs.set(key, signatureOf(next));
        updated.push(next);
        continue;
      }
      this.remember(key);
      const lm = toLiveMessage(m, this.id, this.botId, now, this.resolve, taskId, !!this.group);
      this.sigs.set(key, signatureOf(lm));
      fresh.push(lm);
    }
    this.lastPolledAt = new Date().toISOString();
    if (fresh.length) {
      this.messages.push(...fresh);
      // Stable sort by OpenMausBot's own time: a recovered (older) page or an event that overtook a read
      // lands in its place instead of at the end.
      const t = (x: LiveMessage) => Date.parse(x.timestamp) || 0;
      if (this.messages.some((x, i) => i > 0 && t(this.messages[i - 1]) > t(x)))
        this.messages.splice(0, this.messages.length, ...this.messages.map((x, i) => ({ x, i })).sort((a, b) => t(a.x) - t(b.x) || a.i - b.i).map((e) => e.x));
    }
    if (this.messages.length > this.keep)
      for (const gone of this.messages.splice(0, this.messages.length - this.keep)) this.sigs.delete(gone.key);
    return { fresh, updated, duplicates, malformed, overlap };
  }

  /** True when any of these raw messages was seen before (used to detect a gap between two reads). */
  knows(rawMessages: unknown[]) {
    return rawMessages.some((m) => typeof (m as { id?: unknown })?.id === 'string' && this.seen.has(`${this.id}:${(m as { id: string }).id}`));
  }

  private remember(key: string) {
    this.seen.add(key);
    this.order.push(key);
    if (this.order.length > this.seenCap) this.seen.delete(this.order.shift()!);
  }
}
