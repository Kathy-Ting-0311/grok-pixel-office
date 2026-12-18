import { z } from 'zod';

// Shapes observed from `openmausbot <cmd> --json` (0.1.192). The CLI output is loose by design:
// extra fields are kept, and each entry is parsed so a malformed one can be counted, not crash.

export const botSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string().default(''),
  title: z.string().optional(),
  description: z.string().optional(),
  activeTaskId: z.string().optional(),
  section: z.string().nullable().optional(),
  /** The bot's conversations; message events name them by `taskId`. */
  tasks: z.array(z.unknown()).optional(),
  threadId: z.string().optional(),
  activity: z.string().optional(),
  /** `{ instanceId, model, effort? }`; read leniently by the adapter. */
  modelSelection: z.unknown().optional(),
});
export const botsSchema = z.looseObject({ bots: z.array(botSchema) });

export const messageSchema = z.looseObject({
  id: z.string().min(1),
  at: z.number().optional(),
  role: z.string().optional(),
  kind: z.string().optional(),
  text: z.string().optional(),
  tool: z
    .looseObject({ name: z.string().optional(), ok: z.boolean().optional() })
    .optional(),
  /** In a room: which bot wrote the message. */
  from: z.unknown().optional(),
});
export type Message = z.infer<typeof messageSchema>;
/** `taskId`: the conversation the messages belong to (the bot's open one unless `--task` picked another). */
export const messagesSchema = z.looseObject({
  taskId: z.string().optional(),
  messages: z.array(messageSchema),
});

export const channelSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string().default(''),
  memberIds: z.array(z.string()).default([]),
  section: z.string().nullable().optional(),
  directMessage: z.boolean().optional(),
  threadId: z.string().optional(),
  activeTaskId: z.string().nullable().optional(),
  /** The room's conversations; message events name them by `taskId`. */
  tasks: z.array(z.unknown()).optional(),
  /** The room's brief (team file `rooms[].brief`). */
  bulletin: z.string().nullable().optional(),
  /** Who answers a message without a mention: `{ kind: auto | everyone | mentions | member, botId? }`. */
  defaultResponder: z.unknown().optional(),
});
export const channelsSchema = z.looseObject({ channels: z.array(z.unknown()) });

/** The idempotency receipt from `send --json --send-id`. */
export const sendReceiptSchema = z.looseObject({
  messageId: z.string().optional(),
  at: z.number().optional(),
  queued: z.boolean().optional(),
  error: z.unknown().optional(),
});
