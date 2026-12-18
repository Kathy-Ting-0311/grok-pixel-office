import { BotAvatar } from '../ui/BotAvatar';
import { useMemo, useState } from 'react';
import {
  COMMANDS,
  EVERYONE_TAGS,
  matchCommands,
  mentionQuery,
  parseCommand,
  type ChatScope,
  type CommandId,
  type CommandSpec,
} from '../../../shared/chatCommands';

/**
 * The composer's CLI-style helpers: a "/" command menu and, in group chats, an "@" member menu. Arrow keys
 * move, Tab completes, Enter picks, Esc closes; with no menu open, ↑/↓ on an empty box (or one showing a
 * recalled command) walk the command history. Commands run real actions through `onCommand`; nothing typed
 * as a command is ever sent to a bot as text.
 */

export type MemberView = { id: string; name: string; role?: string; color?: string; status?: string; department?: string };

export type Assist = {
  scope: ChatScope;
  /** Group chats: the room's members now (the "@" menu). */
  members?: MemberView[];
  /** Runs a command; resolve with an error text to show it under the box. */
  onCommand: (id: CommandId, args: string) => Promise<string | void> | string | void;
};

const HISTORY_KEY = 'pixel-office:command-history';
const HISTORY_MAX = 50;
const readHistory = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-HISTORY_MAX) : [];
  } catch {
    return [];
  }
};
const pushHistory = (line: string) => {
  const h = readHistory().filter((x) => x !== line);
  h.push(line);
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(h.slice(-HISTORY_MAX)));
  } catch {
    /* private mode: history just isn't kept */
  }
};

/** Commands that need no argument run as soon as they are picked. */
const RUN_ON_PICK = new Set<CommandId>(['help', 'status', 'stop', 'skills', 'attach', 'results', 'clear']);

type Item =
  | { kind: 'command'; spec: CommandSpec; reason?: string }
  | { kind: 'member'; member: MemberView }
  | { kind: 'everyone'; tag: string };

export function useComposerAssist(opts: {
  assist?: Assist;
  draft: string;
  setDraft: (t: string) => void;
  caret: number;
  /** Menus show only while the box has focus. */
  focused: boolean;
  focusAt: (pos: number) => void;
  /** Handled by the composer itself. */
  local: { attach: () => void; clear: () => void };
}) {
  const { assist, draft, setDraft, caret } = opts;
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState<string>();
  const [help, setHelp] = useState(false);
  const [error, setError] = useState<string>();
  const [running, setRunning] = useState(false);
  const [recall, setRecall] = useState<number>();

  const menu = useMemo((): { kind: 'command' | 'mention'; items: Item[]; start: number } | undefined => {
    if (!assist || !opts.focused || dismissed === draft) return undefined;
    const cmd = /^\/([a-z]*)$/i.exec(draft);
    if (cmd && caret === draft.length) {
      const items = matchCommands(cmd[1]).map((spec) => ({ kind: 'command' as const, spec, reason: spec.unsupported?.[assist.scope] }));
      return items.length ? { kind: 'command', items, start: 0 } : undefined;
    }
    if (assist.scope !== 'group' || !assist.members) return undefined;
    const q = mentionQuery(draft, caret);
    if (!q) return undefined;
    const needle = q.query.toLowerCase();
    const members = assist.members
      .filter((m) => m.name.toLowerCase().includes(needle) || (m.role ?? '').toLowerCase().includes(needle))
      .sort((a, b) => Number(!a.name.toLowerCase().startsWith(needle)) - Number(!b.name.toLowerCase().startsWith(needle)));
    const tags = EVERYONE_TAGS.filter((t) => t.startsWith(needle)).slice(0, 1);
    const items: Item[] = [...members.map((member) => ({ kind: 'member' as const, member })), ...tags.map((tag) => ({ kind: 'everyone' as const, tag }))];
    return items.length ? { kind: 'mention', items, start: q.start } : undefined;
  }, [assist, draft, caret, dismissed, opts.focused]);

  const active = menu ? Math.min(index, menu.items.length - 1) : 0;

  const run = async (id: CommandId, args: string, line: string) => {
    if (!assist) return;
    const spec = COMMANDS.find((c) => c.id === id)!;
    const reason = spec.unsupported?.[assist.scope];
    pushHistory(line.trim());
    setRecall(undefined);
    if (reason) return setError(`/${id} is not supported here: ${reason}`);
    setError(undefined);
    if (id === 'help') {
      setHelp(true);
      return setDraft('');
    }
    if (id === 'attach') {
      setDraft('');
      return opts.local.attach();
    }
    if (id === 'clear') {
      setHelp(false);
      return opts.local.clear();
    }
    setRunning(true);
    try {
      const err = await assist.onCommand(id, args);
      // Done: the box empties, like a terminal. On an error the line stays, to fix and run again.
      if (err) setError(err);
      else setDraft('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const pick = (item: Item, how: 'tab' | 'enter' | 'click') => {
    setIndex(0);
    if (item.kind === 'command') {
      if (how !== 'tab' && RUN_ON_PICK.has(item.spec.id)) return void run(item.spec.id, '', `/${item.spec.id}`);
      const next = `/${item.spec.id} `;
      setDraft(next);
      return opts.focusAt(next.length);
    }
    const label = item.kind === 'member' ? item.member.name : item.tag;
    const start = menu?.start ?? caret;
    const next = `${draft.slice(0, start)}@${label} ${draft.slice(caret).replace(/^\s+/, '')}`;
    setDraft(next);
    opts.focusAt(start + label.length + 2);
  };

  /** Returns true when the key was handled. `submit` is the composer's normal send. */
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>, submit: () => void): boolean => {
    if (!assist) return false;
    if (menu) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = menu.items.length;
        setIndex((active + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
        return true;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing)) {
        e.preventDefault();
        const it = menu.items[active];
        // Enter on a command typed out in full runs it (Tab still completes).
        if (e.key === 'Enter' && it.kind === 'command' && draft.trim().toLowerCase() === `/${it.spec.id}`) {
          void run(it.spec.id, '', draft);
          return true;
        }
        pick(menu.items[active], e.key === 'Tab' ? 'tab' : 'enter');
        return true;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setDismissed(draft);
        return true;
      }
    }
    if (e.key === 'Escape' && help) {
      e.preventDefault();
      e.stopPropagation();
      setHelp(false);
      return true;
    }
    // History: only on an empty box or one still showing a recalled line, so editing text is unaffected.
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && (draft === '' || recall !== undefined)) {
      const h = readHistory();
      if (!h.length) return false;
      const at = recall ?? h.length;
      const next = e.key === 'ArrowUp' ? Math.max(0, at - 1) : at + 1;
      if (e.key === 'ArrowDown' && next >= h.length) {
        setRecall(undefined);
        setDraft('');
      } else {
        setRecall(next);
        setDraft(h[next]);
      }
      e.preventDefault();
      return true;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      const c = parseCommand(draft);
      if (!c) return false;
      e.preventDefault();
      if (!c.spec) {
        setError(`Unknown command /${c.name}. Type /help for the list.`);
        return true;
      }
      void run(c.spec.id, c.args, draft);
      return true;
    }
    void submit;
    return false;
  };

  const onDraftChange = () => {
    setError(undefined);
    setRecall(undefined);
    setIndex(0);
  };

  const view = (
    <>
      {menu && (
        <ul
          role="listbox"
          aria-label={menu.kind === 'command' ? 'Commands' : 'Mention a member'}
          className="absolute bottom-full left-0 right-0 z-30 mb-1 max-h-60 overflow-auto rounded-xl border-2 border-ink bg-white p-1 font-mono text-[11px] shadow-lg"
          data-testid={menu.kind === 'command' ? 'command-menu' : 'mention-menu'}
        >
          {menu.items.map((item, i) => (
            <li
              key={item.kind === 'command' ? item.spec.id : item.kind === 'member' ? item.member.id : item.tag}
              role="option"
              aria-selected={i === active}
              aria-disabled={item.kind === 'command' && !!item.reason}
              className={`flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 ${i === active ? 'bg-amber-100' : 'hover:bg-paper'} ${item.kind === 'command' && item.reason ? 'opacity-50' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(item, 'click');
              }}
              onMouseEnter={() => setIndex(i)}
              data-testid={item.kind === 'command' ? `command-${item.spec.id}` : item.kind === 'member' ? `mention-${item.member.id}` : `mention-${item.tag}`}
            >
              {item.kind === 'command' ? (
                <>
                  <span className="w-28 shrink-0 font-bold">/{item.spec.id}</span>
                  <span className="min-w-0 flex-1 truncate font-sans text-stone-600">{item.reason ? `Not here: ${item.reason}` : item.spec.summary}</span>
                </>
              ) : item.kind === 'member' ? (
                <>
                  <BotAvatar id={item.member.id} size={20} />
                  <span className="font-bold">@{item.member.name}</span>
                  <span className="min-w-0 flex-1 truncate font-sans text-stone-500">{item.member.role}</span>
                  {item.member.status && <span className="shrink-0 font-sans text-[9px] text-stone-500">{item.member.status}</span>}
                </>
              ) : (
                <>
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-ink text-[9px] font-bold text-white" aria-hidden>
                    *
                  </span>
                  <span className="font-bold">@{item.tag}</span>
                  <span className="font-sans text-stone-500">every member of this group</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {help && assist && (
        <div className="mb-1 rounded-xl border-2 border-ink/20 bg-white p-2 font-mono text-[10px]" data-testid="command-help">
          <div className="mb-0.5 flex items-center font-sans font-bold">
            Commands <span className="ml-1 font-normal text-stone-500">(↑ recalls the last ones · Esc closes)</span>
            <button type="button" className="ml-auto rounded px-1 hover:bg-paper" onClick={() => setHelp(false)} aria-label="Close help">
              ×
            </button>
          </div>
          {COMMANDS.map((c) => (
            <div key={c.id} className={`flex gap-2 ${c.unsupported?.[assist.scope] ? 'text-stone-400' : ''}`}>
              <span className="w-36 shrink-0 font-bold">{c.usage}</span>
              <span className="font-sans">{c.unsupported?.[assist.scope] ? `Not here: ${c.unsupported[assist.scope]}` : c.summary}</span>
            </div>
          ))}
          {assist.scope === 'group' && (
            <p className="mt-1 font-sans text-stone-600">
              @name sends to that member (by its OpenMausBot id), @all to everyone; with no @, the room&apos;s default responder answers.
            </p>
          )}
        </div>
      )}
      {error && (
        <p className="mb-1 text-[10px] font-bold text-rose-700" role="alert" data-testid="command-error">
          {error}
        </p>
      )}
    </>
  );

  return { onKeyDown, onDraftChange, view, running, menuOpen: !!menu };
}
