import type { LiveMessage } from '../../../shared/liveControl';

/** One line in the chat: a message plus the ids of the bot messages whose files belong to it. */
export type ChatItem = { message: LiveMessage; fileMessageIds: string[] };

const isBot = (m: LiveMessage) => m.attribution === 'verified' || m.attribution === 'thread-target';

/**
 * Present the owner's messages and, for each turn, the last bot text plus the files the bot sent in that turn.
 * Tool activity, digests, reasoning and other internal entries never show. `fileMessages` holds the
 * OpenMausBot message ids that carried files (from the synced artifacts): such a message has no text of
 * its own. Replies newer than `holdFrom` stay hidden until the turn settles (four dots show meanwhile).
 * Only the bot's newest OpenMausBot conversation shows (after New Chat the earlier one is not mixed in).
 */
export function chatTranscript(
  messages: LiveMessage[],
  holdFrom: number,
  fileMessages: ReadonlySet<string> = new Set(),
): ChatItem[] {
  const visible: ChatItem[] = [];
  let reply: LiveMessage | undefined;
  let carrier: LiveMessage | undefined;
  let files: string[] = [];
  const close = () => {
    const m = reply ?? (files.length ? carrier : undefined);
    if (m) visible.push({ message: m, fileMessageIds: files });
    reply = undefined;
    carrier = undefined;
    files = [];
  };
  const current = latestTask(messages);
  for (const message of messages) {
    if (current && message.taskId && message.taskId !== current) continue;
    if (message.raw.internal || message.placeholder || (message.raw.kind && message.raw.kind !== 'text')) continue;
    const hasText = !!message.text.trim();
    if (message.attribution === 'owner') {
      if (!hasText && !message.attachments?.length) continue;
      close();
      visible.push({ message, fileMessageIds: [] });
    } else if (isBot(message) && Date.parse(message.timestamp) < holdFrom) {
      if (fileMessages.has(message.entryId)) {
        files.push(message.entryId);
        carrier ??= message;
      }
      if (hasText) reply = message;
    }
  }
  close();
  return visible;
}

/** The conversation (OpenMausBot task) of the newest message that names one. */
export function latestTask(messages: LiveMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].taskId) return messages[i].taskId;
  return undefined;
}
