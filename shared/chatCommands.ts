/**
 * Chat composer commands ("/task …") and group-chat mentions ("@Maple"), shared by the office UI and the
 * server (which re-checks every mention before anything is sent).
 *
 * Commands are never sent as text: each one runs a real office or OpenMausBot action, or says why it can't.
 * Mentions follow OpenMausBot's own room rules (an "@" at a word start, the longest member name that
 * matches, case-insensitive; "@all"/"@everyone" for every member; "@Department" for its members), because
 * OpenMausBot itself decides who answers a room message by reading those mentions.
 */

export type ChatScope = 'bot' | 'group';

export type CommandId = 'help' | 'task' | 'status' | 'stop' | 'model' | 'skills' | 'attach' | 'results' | 'new' | 'clear';

export type CommandSpec = {
  id: CommandId;
  usage: string;
  summary: string;
  /** Why it cannot run in this kind of chat (shown, never simulated). */
  unsupported?: Partial<Record<ChatScope, string>>;
};

export const COMMANDS: CommandSpec[] = [
  { id: 'help', usage: '/help', summary: 'List the commands.' },
  {
    id: 'task',
    usage: '/task [@bot …] TEXT',
    summary: 'Start a new OpenMausBot conversation with this task (in a group: for the mentioned bots).',
  },
  { id: 'status', usage: '/status', summary: 'Live status, model and current work.' },
  { id: 'stop', usage: '/stop', summary: 'Press Stop on the current turn in OpenMausBot.' },
  {
    id: 'model',
    usage: '/model [NAME]',
    summary: 'Change the model (no name: open the picker).',
    unsupported: { group: 'A group chat has no model of its own: change a bot’s model in its chat.' },
  },
  {
    id: 'skills',
    usage: '/skills',
    summary: 'Open the bot’s OpenMausBot settings, where skills are added.',
    unsupported: { group: 'Skills belong to a bot: open a bot’s profile to add skills.' },
  },
  { id: 'attach', usage: '/attach', summary: 'Attach files to the next message.' },
  { id: 'results', usage: '/results', summary: 'Open Results (files and outputs bots produced).' },
  { id: 'new', usage: '/new TEXT', summary: 'Start a new conversation with this first message.' },
  { id: 'clear', usage: '/clear', summary: 'Clear the message box (OpenMausBot keeps the history).' },
];

export const commandById = (id: string) => COMMANDS.find((c) => c.id === id);

/** Commands whose name starts with what was typed after "/" (empty: all). */
export function matchCommands(typed: string): CommandSpec[] {
  const q = typed.toLowerCase();
  return COMMANDS.filter((c) => c.id.startsWith(q));
}

/** `/name rest` → the command and its argument text; undefined when the draft is not a command. */
export function parseCommand(draft: string): { name: string; spec?: CommandSpec; args: string } | undefined {
  const m = /^\/([a-z]*)(?:\s+([\s\S]*))?$/i.exec(draft.trimStart());
  if (!m || !draft.trimStart().startsWith('/')) return undefined;
  const name = m[1].toLowerCase();
  return { name, spec: commandById(name), args: (m[2] ?? '').trim() };
}

// ------------------------------------------------------------------ mentions

export type Mentionable = { id: string; name: string; department?: string };

export const EVERYONE_TAGS = ['all', 'everyone'] as const;

/** A character that continues a name ("@Maple2" is not "@Maple"). */
const continues = (ch: string | undefined) => !!ch && /[\p{L}\p{N}_-]/u.test(ch);
/** "@" starts a mention only at a word start (not in "a@b.com"). */
const boundary = (text: string, at: number) => at === 0 || !/[\p{L}\p{N}._-]/u.test(text[at - 1]);

export type MentionParse = {
  /** Mentioned members, in order, by id. */
  ids: string[];
  /** "@all" / "@everyone": every member. */
  all: boolean;
  /** "@word" that names no member, department or everyone tag. */
  unknown: string[];
  /** Names more than one member has (OpenMausBot could not tell them apart). */
  ambiguous: string[];
};

export function parseMentions(text: string, members: Mentionable[]): MentionParse {
  const out: MentionParse = { ids: [], all: false, unknown: [], ambiguous: [] };
  const names = members.filter((m) => m.name.trim());
  const depts = [...new Set(members.map((m) => m.department?.trim()).filter((d): d is string => !!d))];
  type Cand = { label: string; ids: string[]; all?: boolean };
  const cands: Cand[] = [
    ...names.map((m) => ({ label: m.name.trim(), ids: [m.id] })),
    ...depts.map((d) => ({ label: d, ids: members.filter((m) => m.department?.trim() === d).map((m) => m.id) })),
    ...EVERYONE_TAGS.map((t) => ({ label: t, ids: [] as string[], all: true })),
  ].sort((a, b) => b.label.length - a.label.length);
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    if (!boundary(text, at)) continue;
    const rest = text.slice(at + 1);
    const hit = cands.find((c) => rest.slice(0, c.label.length).toLowerCase() === c.label.toLowerCase() && !continues(rest[c.label.length]));
    if (!hit) {
      const word = /^[\p{L}\p{N}._-]+/u.exec(rest)?.[0];
      if (word && !out.unknown.includes(word)) out.unknown.push(word);
      continue;
    }
    // A member named like a tag or a department wins, as in OpenMausBot.
    const same = cands.filter((c) => c.label.toLowerCase() === hit.label.toLowerCase());
    const people = same.filter((c) => !c.all && names.some((n) => n.id === c.ids[0] && n.name.trim().toLowerCase() === c.label.toLowerCase()));
    if (people.length > 1) {
      if (!out.ambiguous.includes(hit.label)) out.ambiguous.push(hit.label);
      continue;
    }
    const chosen = people[0] ?? hit;
    if (chosen.all) out.all = true;
    for (const id of chosen.ids) if (!out.ids.includes(id)) out.ids.push(id);
  }
  return out;
}

/** The "@" word being typed at the caret, for the mention menu. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | undefined {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at === -1 || !boundary(text, at)) return undefined;
  const query = before.slice(at + 1);
  // Names may hold spaces ("Maple 2"), so the query runs to the caret, on one line, briefly.
  if (/\n/.test(query) || query.length > 40) return undefined;
  return { start: at, query };
}

/** The text without its "@member" / "@all" mentions (a task's title). */
export function withoutMentions(text: string, members: Mentionable[]): string {
  const labels = [...members.map((m) => m.name.trim()).filter(Boolean), ...EVERYONE_TAGS].sort((a, b) => b.length - a.length);
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '@' && boundary(text, i)) {
      const rest = text.slice(i + 1);
      const hit = labels.find((l) => rest.slice(0, l.length).toLowerCase() === l.toLowerCase() && !continues(rest[l.length]));
      if (hit) {
        i += hit.length;
        continue;
      }
    }
    out += text[i];
  }
  return out.replace(/\s+/g, ' ').trim();
}
