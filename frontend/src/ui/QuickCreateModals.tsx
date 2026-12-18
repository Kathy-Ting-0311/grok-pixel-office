import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Pencil, Send, Trash2, Upload } from 'lucide-react';
import { groupThreadId, type LiveMessage, type LiveSendResult } from '../../../shared/liveControl';
import { deptName, LIMITS, type BotConfig, type BotTemplate, type Department, type ImportPreview } from '../../../shared/quickCreate';
import { deskInRoom } from '../../../shared/staffing';
import { roster } from '../../../shared/roster';
import { ThinkingDots } from '../live/ThinkingDots';
import { Composer, type Pending } from '../live/Composer';
import type { MemberView } from '../live/ComposerAssist';
import { useLiveFlag } from '../live/liveFlag';
import { activityLabels } from '../../../shared/liveControl';
import { parseCommand, parseMentions, withoutMentions, type CommandId } from '../../../shared/chatCommands';
import { qcCall, useWorkspace } from '../live/workspace';
import { threadSignal } from '../live/signals';
import { useStore } from '../store';
import { useEmployeeDirectory } from '../systems/employeeProfiles';
import { BotConfigFields, cleanConfig, configOf } from './BotConfigFields';
import { Modal } from './common';
import { Markdown } from './Markdown';
import { BotAvatar, GroupAvatar } from './BotAvatar';

const small = 'btn !min-h-0 !px-1.5 !py-0.5 !text-[10px]';
const nameOf = (id: string) => useEmployeeDirectory.getState().entries[id]?.name || roster.find((b) => b.id === id)?.name || 'Unknown bot';

function ErrorLine({ error, testId }: { error?: string; testId?: string }) {
  return error ? (
    <p className="font-bold text-rose-700" role="alert" data-testid={testId}>
      {error}
    </p>
  ) : null;
}

/** Searchable bot list with single or multiple choice. */
export function BotPicker({
  multiple,
  value,
  onChange,
  exclude = [],
  testId,
}: {
  multiple?: boolean;
  value: string[];
  onChange: (ids: string[]) => void;
  exclude?: string[];
  testId: string;
}) {
  useStore((s) => s.rosterVersion);
  const [q, setQ] = useState('');
  const bots = roster.filter((b) => !exclude.includes(b.id) && nameOf(b.id).toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="rounded border border-ink/20 bg-white">
      <input
        className="field !min-h-0 w-full !rounded-b-none !border-0 !border-b !py-0.5 text-xs"
        placeholder="Search bots"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label="Search bots"
      />
      <ul className="scroll-thin max-h-40 overflow-y-auto p-1" role={multiple ? 'group' : 'radiogroup'} data-testid={testId}>
        {bots.map((b) => {
          const on = value.includes(b.id);
          return (
            <li key={b.id}>
              <label className="flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 hover:bg-paper">
                <input
                  type={multiple ? 'checkbox' : 'radio'}
                  checked={on}
                  onChange={() => onChange(multiple ? (on ? value.filter((x) => x !== b.id) : [...value, b.id]) : [b.id])}
                  data-testid={`${testId}-${b.id}`}
                />
                <BotAvatar id={b.id} size={18} />
                <span className="truncate">{nameOf(b.id)}</span>
                <span className="truncate text-[10px] text-stone-500">{b.role}</span>
              </label>
            </li>
          );
        })}
        {!bots.length && <li className="px-1 text-[10px] text-stone-500">No bots.</li>}
      </ul>
    </div>
  );
}

const deliveryText = (r: LiveSendResult) =>
  r.delivery === 'unknown'
    ? 'Delivery is unknown (the CLI timed out). It was not resent: check the conversation in OpenMausBot before sending again.'
    : (r.error ?? 'Not sent.');

// ------------------------------------------------------------------ New Chat

export function NewChatModal() {
  const sel = useStore((s) => s.selection);
  const [bot, setBot] = useState<string[]>(sel?.kind === 'bot' ? [sel.id] : []);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async () => {
    if (!bot[0] || !text.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    const r = await qcCall<LiveSendResult>('/api/live-control/chats', 'POST', { botId: bot[0], text, ...(title.trim() ? { title: title.trim() } : {}), confirm: true });
    setBusy(false);
    if (!r.ok) return setError(deliveryText(r as LiveSendResult));
    const s = useStore.getState();
    s.toast(`New conversation with ${nameOf(bot[0])} started in OpenMausBot.`, 'good');
    s.openModal(null);
    s.select({ kind: 'bot', id: bot[0] });
    s.focus({ kind: 'bot', id: bot[0] });
  };
  return (
    <Modal title="New Chat">
      <form className="space-y-2 text-xs" onSubmit={(e) => (e.preventDefault(), void submit())} data-testid="new-chat-form">
        <p className="text-stone-600">Starts a new conversation in OpenMausBot; the bot’s chat switches to it.</p>
        <span className="font-bold">Bot</span>
        <BotPicker value={bot} onChange={setBot} testId="new-chat-bot" />
        <label className="block">
          <span className="font-bold">Title</span> <span className="text-stone-500">(optional)</span>
          <input className="field mt-0.5 w-full" value={title} onChange={(e) => setTitle(e.target.value.slice(0, 100))} placeholder="From the first line" data-testid="new-chat-title" />
        </label>
        <label className="block">
          <span className="font-bold">First message</span>
          <textarea className="field mt-0.5 h-20 w-full" value={text} onChange={(e) => setText(e.target.value.slice(0, 4000))} data-testid="new-chat-text" />
        </label>
        <ErrorLine error={error} testId="new-chat-error" />
        <button className="btn w-full justify-center" disabled={!bot[0] || !text.trim() || busy} data-testid="new-chat-submit">
          {busy ? 'Starting…' : 'Start chat'}
        </button>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ New Group Chat

export function NewGroupModal() {
  const departments = useWorkspace((s) => s.departments);
  const [name, setName] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [department, setDepartment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    const r = await qcCall<{ group?: { id: string; name: string } }>('/api/live-control/groups', 'POST', {
      name: name.trim(),
      memberIds: members,
      ...(department ? { department } : {}),
    });
    setBusy(false);
    if (!r.ok || !r.group) return setError(r.error ?? 'OpenMausBot did not create the group chat.');
    await useWorkspace.getState().refresh();
    useStore.getState().toast(`Created ${r.group.name} in OpenMausBot.`, 'good');
    useStore.getState().openGroupChat(r.group.id);
  };
  return (
    <Modal title="New Group Chat">
      <form className="space-y-2 text-xs" onSubmit={(e) => (e.preventDefault(), void submit())} data-testid="new-group-form">
        <p className="text-stone-600">A room in OpenMausBot: several bots in one conversation. Its first member answers by default.</p>
        <label className="block">
          <span className="font-bold">Name</span>
          <input className="field mt-0.5 w-full" value={name} onChange={(e) => setName(e.target.value.slice(0, LIMITS.room))} placeholder="e.g. Launch room" data-testid="new-group-name" autoFocus />
        </label>
        <span className="font-bold">Bots</span> <span className="text-stone-500">({members.length} chosen, at least 2)</span>
        <BotPicker multiple value={members} onChange={setMembers} testId="new-group-members" />
        <label className="block">
          <span className="font-bold">Department</span> <span className="text-stone-500">(optional)</span>
          <select className="field mt-0.5 w-full" value={department} onChange={(e) => setDepartment(e.target.value)} data-testid="new-group-department">
            <option value="">None</option>
            {departments.map((d) => (
              <option key={d.name}>{d.name}</option>
            ))}
          </select>
        </label>
        <ErrorLine error={error} testId="new-group-error" />
        <button className="btn w-full justify-center" disabled={!name.trim() || members.length < 2 || busy} data-testid="new-group-submit">
          {busy ? 'Creating…' : 'Create group chat'}
        </button>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ Group chat window

export function GroupChatModal() {
  const id = useStore((s) => s.groupChatId);
  const group = useWorkspace((s) => s.groups.find((g) => g.id === id));
  const [messages, setMessages] = useState<LiveMessage[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [waiting, setWaiting] = useState(false);
  const [pending, setPending] = useState<Pending[]>([]);
  const [note, setNote] = useState<string>();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const activity = useLiveFlag((s) => s.activity?.bots);
  const departments = useWorkspace((s) => s.departments);
  const members: MemberView[] = useMemo(
    () =>
      (group?.memberIds ?? []).map((m) => {
        const r = roster.find((b) => b.id === m);
        const a = activity?.[m];
        return {
          id: m,
          name: nameOf(m),
          role: r?.role,
          color: r?.color,
          status: a ? activityLabels[a] : undefined,
          department: departments.find((d) => d.botIds.includes(m))?.name,
        };
      }),
    [group?.memberIds, activity, departments],
  );
  const mentions = useMemo(() => parseMentions(text, members), [text, members]);
  const end = useRef<HTMLDivElement>(null);
  const thread = id ? groupThreadId(id) : '';
  const [editing, setEditing] = useState<string[]>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editBusy, setBusyEdit] = useState(false);
  const saveMembers = async () => {
    if (!id || !editing) return;
    setBusyEdit(true);
    setError(undefined);
    const r = await qcCall(`/api/live-control/groups/${encodeURIComponent(id)}`, 'PATCH', { memberIds: editing });
    setBusyEdit(false);
    await useWorkspace.getState().refresh();
    if (!r.ok) return setError(r.error ?? 'OpenMausBot refused the change.');
    setEditing(undefined);
  };
  const removeGroup = async () => {
    if (!id) return;
    setBusyEdit(true);
    setError(undefined);
    const r = await qcCall(`/api/live-control/groups/${encodeURIComponent(id)}`, 'DELETE', { confirm: true });
    setBusyEdit(false);
    setConfirmDelete(false);
    if (!r.ok) return setError(r.error ?? 'OpenMausBot did not delete the group chat.');
    await useWorkspace.getState().refresh();
    useStore.getState().toast(`Deleted ${group?.name ?? 'the group chat'} in OpenMausBot.`, 'good');
    useStore.getState().openModal(null);
  };

  useEffect(() => {
    if (!thread) return;
    let alive = true;
    void fetch('/api/live-control/active', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: thread }) });
    const load = async () => {
      try {
        const r = await fetch(`/api/live-control/thread/${encodeURIComponent(thread)}`);
        if (r.ok && alive) setMessages(((await r.json()) as { messages: LiveMessage[] }).messages);
      } catch {
        /* next poll */
      }
    };
    void load();
    const onThread = (changed: string) => changed === thread && void load();
    threadSignal.listeners.add(onThread);
    const t = setInterval(load, 2500);
    return () => {
      alive = false;
      threadSignal.listeners.delete(onThread);
      clearInterval(t);
      const sel = useStore.getState().selection;
      void fetch('/api/live-control/active', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: sel?.kind === 'bot' ? sel.id : undefined }),
      });
    };
  }, [thread]);

  // The newest conversation only; tool activity, digests and reasoning stay hidden.
  const shown = useMemo(() => {
    const last = messages.at(-1)?.taskId;
    return messages.filter((m) => (!last || !m.taskId || m.taskId === last) && !m.placeholder && !m.raw.internal && m.text.trim());
  }, [messages]);
  const lastShown = shown.at(-1);
  const working = waiting || (!!lastShown && lastShown.attribution === 'owner');
  useEffect(() => {
    if (lastShown && lastShown.attribution !== 'owner') setWaiting(false);
    end.current?.scrollIntoView({ block: 'end' });
  }, [lastShown]);

  const ready = pending.filter((p) => p.artifact).map((p) => p.artifact!.id);
  const uploading = pending.some((p) => p.uploading);
  /**
   * One room message, sent once. Mentions travel as "@Name" in the text (OpenMausBot routes by them) plus
   * the members' ids, which the server checks against the room right before sending.
   */
  const send = async (opts: { task?: boolean; body?: string } = {}): Promise<string | void> => {
    const body = (opts.body ?? text).trim();
    if (!id || busy || uploading) return;
    if (!body) return opts.task ? 'Write the task: /task @bot TEXT' : undefined;
    const m = parseMentions(body, members);
    if (m.unknown.length) return `${m.unknown.map((n) => `@${n}`).join(', ')} is not a member of this group chat.`;
    if (opts.task && !m.ids.length && !m.all) return 'Say who does the task: /task @bot … or /task @all …';
    setBusy(true);
    setError(undefined);
    setNote(undefined);
    const title = withoutMentions(body.split('\n')[0], members).slice(0, 100);
    const r = await qcCall<LiveSendResult & { responders?: string[]; everyone?: boolean }>(`/api/live-control/groups/${encodeURIComponent(id)}/send`, 'POST', {
      text: body,
      confirm: true,
      mentionIds: m.ids,
      ...(opts.task ? { task: 'new', ...(title ? { title } : {}) } : {}),
      ...(ready.length ? { attachments: ready } : {}),
    });
    setBusy(false);
    if (!r.ok) return setError(deliveryText(r as LiveSendResult));
    setText('');
    setPending([]);
    setWaiting(true);
    const who = r.everyone ? 'everyone' : r.responders?.length ? r.responders.map((x) => `@${nameOf(x)}`).join(', ') : 'the room’s default responder';
    setNote(`${opts.task ? 'New task started' : 'Sent'} in OpenMausBot · answering: ${who}`);
  };

  const onCommand = async (cmd: CommandId, args: string): Promise<string | void> => {
    setNote(undefined);
    switch (cmd) {
      case 'task':
      case 'new':
        if (!args) return cmd === 'task' ? 'Write the task: /task @bot TEXT' : 'OpenMausBot starts a conversation with its first message: /new TEXT';
        return send({ task: true, body: args });
      case 'status': {
        const lines = members.map((x) => `@${x.name}: ${x.status ?? 'status unknown'}`);
        return void setNote(lines.join(' · ') || 'No members.');
      }
      case 'stop': {
        if (!id) return;
        const r = await qcCall(`/api/live-control/groups/${encodeURIComponent(id)}/interrupt`, 'POST', {});
        if (!r.ok) return r.error ?? 'OpenMausBot did not stop the turn.';
        setWaiting(false);
        return void setNote('Stop sent to OpenMausBot (the room and the teammates working on it).');
      }
      case 'results':
        useStore.getState().openModal('results');
        return;
      default:
        return `/${cmd} is not available in a group chat.`;
    }
  };

  if (!id) return null;
  return (
    <Modal title={group ? `# ${group.name}` : 'Group chat'} wide>
      <div className="flex h-[60vh] flex-col text-xs" data-testid="group-chat">
        {group?.brief && (
          <p className="mb-1 line-clamp-2 flex items-start gap-1 text-[10px] text-stone-600" title={group.brief} data-testid="group-chat-brief">
            <GroupAvatar group={group} size={16} /> {group.brief}
          </p>
        )}
        <div className="mb-1 flex flex-wrap gap-1 text-[10px]" data-testid="group-chat-members">
          {members.map((m) => (
            <span key={m.id} className="chip !py-0" title={m.status ? `${m.name}: ${m.status}` : m.name}>
              <BotAvatar id={m.id} size={14} className="mr-0.5 !border" />
              {m.name}
            </span>
          ))}
          {group?.department && <span className="chip !py-0 bg-amber-100">{group.department}</span>}
          <span className="flex-1" />
          <button className={small} onClick={() => id && useStore.getState().openEditor('group-settings', id)} disabled={!group} data-testid="group-open-settings">
            Settings
          </button>
          <button className={small} onClick={() => setEditing(editing ? undefined : [...(group?.memberIds ?? [])])} disabled={editBusy || !group} data-testid="group-edit-members">
            {editing ? 'Cancel' : 'Members'}
          </button>
          {confirmDelete ? (
            <>
              <button className={`${small} !bg-rose-100`} onClick={() => void removeGroup()} disabled={editBusy} data-testid="group-delete-yes">
                Delete in OpenMausBot?
              </button>
              <button className={small} onClick={() => setConfirmDelete(false)}>
                No
              </button>
            </>
          ) : (
            <button className={small} onClick={() => setConfirmDelete(true)} disabled={editBusy || !group} aria-label="Delete group chat" data-testid="group-delete">
              <Trash2 size={10} />
            </button>
          )}
        </div>
        {editing && (
          <div className="mb-1 space-y-1" data-testid="group-members-editor">
            <BotPicker multiple value={editing} onChange={setEditing} testId="group-members" />
            <button className={small} onClick={() => void saveMembers()} disabled={editBusy || editing.length < 2} data-testid="group-members-save">
              {editBusy ? 'Saving…' : `Save ${editing.length} members`}
            </button>
          </div>
        )}
        <div className="scroll-thin min-h-0 flex-1 space-y-1 overflow-y-auto rounded border border-ink/15 bg-white p-2" data-testid="group-chat-messages">
          {!shown.length && <p className="text-stone-500">No messages yet. Say hello to the room.</p>}
          {shown.map((m) => {
            const mine = m.attribution === 'owner';
            // The sender is the message's own bot id (OpenMausBot's `from.botId`), never guessed from a name.
            const sender = mine ? undefined : m.senderId;
            return (
              <div key={m.key} className={`flex items-start gap-1.5 ${mine ? 'flex-row-reverse' : ''}`} data-testid="group-msg">
                {!mine && <BotAvatar id={sender} size={22} className="mt-0.5" />}
                <div className={`min-w-0 max-w-[85%] rounded-lg border px-2 py-1 ${mine ? 'border-amber-300 bg-amber-50' : 'border-ink/15 bg-paper'}`}>
                  <div className="text-[9px] font-bold text-stone-500">{mine ? 'You' : sender ? nameOf(sender) : 'Unknown sender'}</div>
                  <Markdown text={m.text} />
                </div>
              </div>
            );
          })}
          {working && (
            <div className="w-fit rounded-lg border border-ink/15 bg-paper px-2 py-1">
              <ThinkingDots compact />
            </div>
          )}
          <div ref={end} />
        </div>
        <ErrorLine error={error} testId="group-chat-error" />
        {note && (
          <p className="font-mono text-[10px] text-stone-700" role="status" data-testid="group-chat-note">
            {note}
          </p>
        )}
        {mentions.ids.length > 0 || mentions.all ? (
          <p className="text-[10px] text-stone-600" data-testid="group-chat-recipients">
            To: {mentions.all ? 'everyone' : mentions.ids.map((x) => `@${nameOf(x)}`).join(', ')}
          </p>
        ) : null}
        <div className="mt-1 flex items-end gap-1">
          <div className="min-w-0 flex-1">
            <Composer
              inputRef={inputRef}
              draft={text}
              setDraft={(t) => {
                setText(t.slice(0, 4000));
                setError(undefined);
              }}
              pending={pending}
              setPending={setPending}
              disabled={busy}
              placeholder="Message the room · @ to mention · / for commands"
              label="Message the group"
              onSubmit={() => void send().then((e) => e && setError(e))}
              assist={{ scope: 'group', members, onCommand }}
              inputTestId="group-chat-input"
              dropHost='[data-testid="group-chat"]'
            />
          </div>
          <button
            className="btn mb-1"
            disabled={(!text.trim() && !ready.length) || busy || uploading || !!parseCommand(text)}
            onClick={() => void send().then((e) => e && setError(e))}
            data-testid="group-chat-send"
            aria-label="Send"
          >
            <Send size={13} />
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Departments

export function DepartmentsModal() {
  const departments = useWorkspace((s) => s.departments);
  const layout = useStore((s) => s.layout);
  const rooms = layout.rooms;
  /** Bots of a department whose desk is not in its linked room (the room had no free space). */
  const unseated = (d: Department) => {
    if (!d.roomId || !rooms.some((r) => r.id === d.roomId)) return 0;
    return d.botIds.filter((b) => {
      const f = layout.furniture.find((x) => x.uid === layout.deskAssignments[b]);
      return !f || !deskInRoom(layout, f, d.roomId!);
    }).length;
  };
  const [name, setName] = useState('');
  const [room, setRoom] = useState('');
  const [bots, setBots] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const [rename, setRename] = useState('');
  const [adding, setAdding] = useState<string>();
  const [addIds, setAddIds] = useState<string[]>([]);

  const run = async (fn: () => Promise<{ ok: boolean; error?: string; notes?: string[] }>, done?: () => void) => {
    setBusy(true);
    setError(undefined);
    setNote(undefined);
    const r = await fn();
    setBusy(false);
    if (!r.ok) return setError(r.error ?? 'OpenMausBot refused the change.');
    if (r.notes?.length) setNote(r.notes.join(' '));
    done?.();
    await useWorkspace.getState().refresh();
  };
  const url = (id: string) => `/api/live-control/departments/${encodeURIComponent(id)}`;
  const create = () => {
    const n = deptName.safeParse(name);
    if (!n.success) return setError(n.error.issues[0].message);
    void run(
      () => qcCall('/api/live-control/departments', 'POST', { name: n.data, ...(room ? { roomId: room } : {}), ...(bots.length ? { botIds: bots } : {}) }),
      () => {
        setName('');
        setRoom('');
        setBots([]);
        useStore.getState().toast(`Department ${n.data} created in OpenMausBot.`, 'good');
      },
    );
  };

  return (
    <Modal title="Departments" wide>
      <div className="grid grid-cols-1 gap-3 text-xs md:grid-cols-[1fr_1.4fr]">
        <form className="space-y-2" onSubmit={(e) => (e.preventDefault(), create())} data-testid="dept-form">
          <h3 className="panel-title">New department</h3>
          <p className="text-[10px] text-stone-600">A department is an OpenMausBot team. Link it to an office room and its bots get desks there.</p>
          <input className="field w-full" value={name} onChange={(e) => setName(e.target.value.slice(0, LIMITS.team))} placeholder="e.g. Research" aria-label="Department name" data-testid="dept-name" autoFocus />
          <select className="field w-full" value={room} onChange={(e) => setRoom(e.target.value)} aria-label="Office room" data-testid="dept-room">
            <option value="">No office room</option>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <span className="font-bold">Bots</span> <span className="text-stone-500">(optional; moved into it)</span>
          <BotPicker multiple value={bots} onChange={setBots} testId="dept-bots" />
          <button className="btn w-full justify-center" disabled={!name.trim() || busy} data-testid="dept-create">
            {busy ? 'Working…' : 'Create department'}
          </button>
        </form>
        <div>
          <h3 className="panel-title mb-1">Departments</h3>
          <ErrorLine error={error} testId="dept-error" />
          {note && (
            <p className="mb-1 rounded bg-amber-50 px-2 py-1 text-[10px] text-amber-900" data-testid="dept-note">
              {note}
            </p>
          )}
          {!departments.length && <p className="text-stone-500">No departments yet.</p>}
          <ul className="space-y-1.5" data-testid="dept-list">
            {departments.map((d) => (
              <li key={d.id} className="rounded border border-ink/20 bg-white p-1.5" data-testid={`dept-row-${d.name}`}>
                <div className="flex flex-wrap items-center gap-1">
                  {editing === d.name ? (
                    <form
                      className="flex flex-1 gap-1"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void run(() => qcCall(url(d.id), 'PATCH', { name: rename.trim() }), () => setEditing(undefined));
                      }}
                    >
                      <input className="field !min-h-0 flex-1 !py-0.5" value={rename} onChange={(e) => setRename(e.target.value.slice(0, LIMITS.team))} aria-label="New name" data-testid="dept-rename-input" autoFocus />
                      <button className={small} disabled={busy || !rename.trim()} data-testid="dept-rename-save">
                        Save
                      </button>
                      <button type="button" className={small} onClick={() => setEditing(undefined)}>
                        Cancel
                      </button>
                    </form>
                  ) : (
                    <>
                      <b className="flex-1 truncate">{d.name}</b>
                      <button className={small} onClick={() => (setEditing(d.name), setRename(d.name))} disabled={busy} data-testid="dept-rename">
                        <Pencil size={10} /> Rename
                      </button>
                      <button
                        className={small}
                        onClick={() => void run(() => qcCall(url(d.id), 'DELETE'))}
                        disabled={busy || d.botIds.length > 0}
                        title={d.botIds.length ? 'Move its bots to another department first.' : 'Delete'}
                        data-testid="dept-delete"
                      >
                        <Trash2 size={10} />
                      </button>
                    </>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px]">
                  <span className="text-stone-500">Room</span>
                  <select
                    className="field !min-h-0 !py-0 text-[10px]"
                    value={d.roomId ?? ''}
                    onChange={(e) => void run(() => qcCall(url(d.id), 'PATCH', { roomId: e.target.value || null }))}
                    disabled={busy}
                    aria-label={`Office room for ${d.name}`}
                    data-testid="dept-row-room"
                  >
                    <option value="">None</option>
                    {rooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                  {!d.inOpenMausBot && <span className="chip !py-0" title="OpenMausBot lists a team once it has a bot.">empty</span>}
                </div>
                {unseated(d) > 0 && (
                  <p className="mt-1 text-[10px] text-amber-800" data-testid="dept-room-full">
                    {unseated(d)} bot(s) keep their old desk: {rooms.find((r) => r.id === d.roomId)?.name} has no free space for a workstation. Add one
                    there in Build mode and they move in.
                  </p>
                )}
                <div className="mt-1 flex flex-wrap gap-1">
                  {d.botIds.map((b) => (
                    <span key={b} className="chip !py-0 text-[10px]">
                      {nameOf(b)}
                    </span>
                  ))}
                  <button className={small} onClick={() => (setAdding(adding === d.name ? undefined : d.name), setAddIds([]))} disabled={busy} data-testid="dept-add">
                    + Bots
                  </button>
                </div>
                {adding === d.name && (
                  <div className="mt-1 space-y-1">
                    <BotPicker multiple value={addIds} onChange={setAddIds} exclude={d.botIds} testId="dept-add-bots" />
                    <button
                      className={small}
                      disabled={!addIds.length || busy}
                      onClick={() => void run(() => qcCall(url(d.id), 'PATCH', { addBotIds: addIds }), () => setAdding(undefined))}
                      data-testid="dept-add-save"
                    >
                      Move {addIds.length} bot(s) here
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Templates

export function TemplatesModal() {
  const templates = useWorkspace((s) => s.templates);
  const [edit, setEdit] = useState<{ id?: string; name: string; config: BotConfig }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirm, setConfirm] = useState<string>();
  const save = async () => {
    if (!edit || busy) return;
    setBusy(true);
    setError(undefined);
    const body = cleanConfig({ ...edit.config, name: edit.name.trim() });
    const r = edit.id ? await qcCall(`/api/templates/${edit.id}`, 'PUT', body) : await qcCall('/api/templates', 'POST', body);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setEdit(undefined);
    await useWorkspace.getState().refresh();
  };
  const remove = async (t: BotTemplate) => {
    const r = await qcCall(`/api/templates/${t.id}`, 'DELETE');
    if (!r.ok) setError(r.error);
    setConfirm(undefined);
    await useWorkspace.getState().refresh();
  };
  return (
    <Modal title="Templates" wide>
      <div className="text-xs" data-testid="templates">
        {edit ? (
          <form className="space-y-2" onSubmit={(e) => (e.preventDefault(), void save())} data-testid="template-form">
            <label className="block">
              <span className="font-bold">Template name</span>
              <input className="field mt-0.5 w-full" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value.slice(0, 80) })} data-testid="template-name" autoFocus />
            </label>
            <BotConfigFields value={edit.config} onChange={(config) => setEdit({ ...edit, config })} disabled={busy} testId="template" />
            <ErrorLine error={error} testId="template-error" />
            <div className="flex gap-1">
              <button className="btn flex-1 justify-center" disabled={!edit.name.trim() || busy} data-testid="template-save">
                Save template
              </button>
              <button type="button" className="btn" onClick={() => setEdit(undefined)}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="mb-2 flex flex-wrap items-center gap-1">
              <p className="flex-1 text-stone-600">Reusable bot setups: role, system prompt, model, skills and department. Kept in this office.</p>
              <button className={small} onClick={() => setEdit({ name: '', config: {} })} data-testid="template-new">
                + New template
              </button>
              <a className={small} href="/api/templates/export" download data-testid="template-export">
                <Download size={10} /> Export
              </a>
            </div>
            <ErrorLine error={error} />
            {!templates.length && <p className="text-stone-500">No templates yet.</p>}
            <ul className="space-y-1" data-testid="template-list">
              {templates.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-1 rounded border border-ink/20 bg-white p-1.5" data-testid={`template-row-${t.name}`}>
                  <span className="min-w-0 flex-1">
                    <b className="block truncate">{t.name}</b>
                    <span className="block truncate text-[10px] text-stone-500">
                      {[t.title, t.department, t.model, t.skills?.length ? `${t.skills.length} skill(s)` : undefined].filter(Boolean).join(' · ') || 'Empty setup'}
                    </span>
                  </span>
                  <button className={small} onClick={() => useStore.getState().openNewBot(t)} data-testid="template-use">
                    Use
                  </button>
                  <button className={small} onClick={() => setEdit({ id: t.id, name: t.name, config: configOf(t) })} data-testid="template-edit">
                    <Pencil size={10} />
                  </button>
                  {confirm === t.id ? (
                    <button className={`${small} !bg-rose-100`} onClick={() => void remove(t)} data-testid="template-delete-yes">
                      Delete?
                    </button>
                  ) : (
                    <button className={small} onClick={() => setConfirm(t.id)} aria-label="Delete template" data-testid="template-delete">
                      <Trash2 size={10} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Modal>
  );
}


// ------------------------------------------------------------------ Import

export function ImportModal() {
  const [content, setContent] = useState('');
  const [fileName, setFileName] = useState('');
  const [mode, setMode] = useState<'skip' | 'update'>('skip');
  const [preview, setPreview] = useState<ImportPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const call = async (apply: boolean) => {
    setBusy(true);
    setError(undefined);
    const r = await qcCall<{ preview?: ImportPreview; applied?: boolean }>(`/api/live-control/import/${apply ? 'apply' : 'preview'}`, 'POST', { content, mode });
    setBusy(false);
    setPreview(r.preview);
    if (!r.ok) return setError(r.error);
    if (apply) {
      setDone(true);
      await useWorkspace.getState().refresh();
      useStore.getState().toast(r.applied ? 'Imported.' : 'Nothing new to import.', r.applied ? 'good' : 'info');
    }
  };
  const pick = async (f?: File) => {
    if (!f) return;
    if (f.size > LIMITS.importBytes) return setError('The file is larger than 512 KB.');
    setContent(await f.text());
    setFileName(f.name);
    setPreview(undefined);
    setDone(false);
  };
  const canApply = !!preview && !preview.refused.length && preview.plan.length > 0 && !done && !preview.plan[0]?.startsWith('Nothing new');
  return (
    <Modal title="Import" wide>
      <div className="space-y-2 text-xs" data-testid="import">
        <p className="text-stone-600">
          An OpenMausBot team file (JSON, from <code>openmausbot team export --out team.json</code>) creates bots, departments and group chats in
          OpenMausBot. A Pixel Office templates file adds templates. Everything is checked first; nothing changes until you press Import.
        </p>
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" className={small} onClick={() => input.current?.click()} data-testid="import-pick">
            <Upload size={10} /> Choose file
          </button>
          <input ref={input} type="file" accept=".json,application/json" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} data-testid="import-file" />
          <span className="truncate text-stone-500">{fileName || 'or paste JSON below'}</span>
        </div>
        <textarea
          className="field h-28 w-full font-mono text-[11px]"
          value={content}
          onChange={(e) => (setContent(e.target.value), setPreview(undefined), setDone(false))}
          placeholder='{"version": 1, "bots": [ … ]}'
          aria-label="File contents"
          data-testid="import-text"
        />
        <fieldset className="flex flex-wrap gap-3">
          <legend className="font-bold">Already existing (same name)</legend>
          <label className="flex items-center gap-1">
            <input type="radio" checked={mode === 'skip'} onChange={() => (setMode('skip'), setPreview(undefined))} data-testid="import-skip" /> Skip them
          </label>
          <label className="flex items-center gap-1">
            <input type="radio" checked={mode === 'update'} onChange={() => (setMode('update'), setPreview(undefined))} data-testid="import-update" /> Update them
          </label>
        </fieldset>
        <div className="flex gap-1">
          <button className="btn flex-1 justify-center" disabled={!content.trim() || busy} onClick={() => void call(false)} data-testid="import-check">
            {busy && !preview ? 'Checking…' : 'Check'}
          </button>
          <button className="btn flex-1 justify-center" disabled={!canApply || busy} onClick={() => void call(true)} data-testid="import-apply">
            {busy && preview ? 'Importing…' : 'Import'}
          </button>
        </div>
        <ErrorLine error={error} testId="import-error" />
        {preview && (
          <div className="rounded border border-ink/20 bg-white p-2" data-testid="import-preview">
            <p className="text-[10px] text-stone-600">
              {preview.kind === 'templates'
                ? `${preview.counts.templates} template(s)`
                : `${preview.counts.bots} bot(s), ${preview.counts.teams} department(s), ${preview.counts.rooms} group chat(s)`}
            </p>
            {preview.refused.length > 0 && (
              <ul className="mt-1 list-disc pl-4 text-rose-800" data-testid="import-refused">
                {preview.refused.map((r) => (
                  <li key={r}>Not imported: {r}</li>
                ))}
              </ul>
            )}
            {preview.duplicates.length > 0 && (
              <p className="mt-1 text-amber-800" data-testid="import-duplicates">
                Already there: {preview.duplicates.join(', ')} — {mode === 'skip' ? 'skipped' : 'will be updated'}.
              </p>
            )}
            {preview.plan.length > 0 && (
              <pre className="mt-1 whitespace-pre-wrap rounded bg-ink p-1.5 font-mono text-[10px] text-cream" data-testid="import-plan">
                {preview.plan.map((l) => `+ ${l}`).join('\n')}
              </pre>
            )}
            {preview.warnings.map((w) => (
              <p key={w} className="mt-1 text-[10px] text-stone-500">
                ⚠ {w}
              </p>
            ))}
            {done && <p className="mt-1 font-bold text-emerald-700" data-testid="import-done">Done.</p>}
          </div>
        )}
      </div>
    </Modal>
  );
}
