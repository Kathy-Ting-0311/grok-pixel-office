/** Synthetic ids and data for the OpenMausBot stub CLI used by unit and browser tests. */

export const COZ = 'coz-agent';
export const ORION = 'orion-agent';

export const BOT_COZ = { id: COZ, name: 'Coz' };
export const BOT_ORION = { id: ORION, name: 'Orion' };

/** Text the stub's initial Coz transcript carries, and the reply it appends after a send. */
export const STUB_INITIAL_REPLY = 'STUB_INITIAL_REPLY';
export const STUB_SEND_REPLY = 'STUB_SEND_REPLY';

export type StubBot = {
  id: string;
  name: string;
  title?: string;
  state?: string;
  section?: string;
  modelSelection?: { instanceId: string; model: string; effort?: string };
};
export type StubMessage = { id: string; at: number; role: string; kind: string; text: string; phase?: string; [k: string]: unknown };

/** `models`: what `openmausbot models --json` prints (defaults to an empty catalog). */
export type StubState = {
  bots: StubBot[];
  messages: Record<string, StubMessage[]>;
  models?: unknown;
  /** Rooms (group chats); their messages are under `messages[roomId]`. */
  channels?: { id: string; name: string; memberIds: string[]; section?: string | null; directMessage?: boolean }[];
  /** The open conversation per bot, when one was started with `send --task new`. */
  tasks?: Record<string, string>;
  /** Every `interrupt` the stub was asked for (its arguments). */
  interrupts?: string[];
};

/** A stub workspace: the given bots, and one Coz conversation (owner + bot reply). */
export function stateWith(bots: StubBot[]): StubState {
  const now = Date.now();
  const messages: Record<string, StubMessage[]> = {
    [COZ]: [
      { id: 'm1', at: now - 4000, role: 'user', kind: 'text', text: 'Draft a poster idea' },
      { id: 'm2', at: now - 3000, role: 'bot', kind: 'text', text: STUB_INITIAL_REPLY },
    ],
    [ORION]: [],
  };
  return { bots, messages };
}
