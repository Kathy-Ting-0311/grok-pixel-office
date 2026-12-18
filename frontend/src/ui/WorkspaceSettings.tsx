import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { LiveGroup, LiveStatus } from '../../../shared/liveControl';
import { deptName, LIMITS } from '../../../shared/quickCreate';
import { roster } from '../../../shared/roster';
import { qcCall, useWorkspace } from '../live/workspace';
import { useStore } from '../store';
import { useEmployeeDirectory } from '../systems/employeeProfiles';
import { BotAvatar, GroupAvatar } from './BotAvatar';
import { Modal } from './common';
import { BotPicker } from './QuickCreateModals';

/**
 * Settings for one group chat (OpenMausBot room) and one department (OpenMausBot team), opened from the
 * left dashboard. Everything OpenMausBot's CLI can change is written there and read back before the dialog
 * shows it as saved (the server compares field by field). What it cannot change is shown read-only with the
 * reason, never faked; the group chat avatar is office-only (rooms have no avatar in OpenMausBot).
 */

const small = 'btn !min-h-0 !px-1.5 !py-0.5 !text-[10px]';
const nameOf = (id: string) => useEmployeeDirectory.getState().entries[id]?.name || roster.find((b) => b.id === id)?.name || 'Unknown bot';
const EMOJI = ['', '💬', '🚀', '🧪', '📊', '🎨', '🛠️', '📚', '🤝', '⚡', '🧠', '🎯'];
const COLORS = ['#e7e0cf', '#fde68a', '#bbf7d0', '#bfdbfe', '#fbcfe8', '#ddd6fe', '#fecaca', '#d9f99d'];

function Field({ label, note, children }: { label: string; note?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-0.5">
      <span className="font-bold">{label}</span>
      {note && <span className="ml-1 text-[10px] text-stone-500">{note}</span>}
      {children}
    </label>
  );
}

function Status({ error, note }: { error?: string; note?: string }) {
  return (
    <>
      {error && (
        <p className="rounded bg-rose-50 px-2 py-1 text-[10px] font-bold text-rose-700" role="alert" data-testid="settings-error">
          {error}
        </p>
      )}
      {note && !error && (
        <p className="rounded bg-emerald-50 px-2 py-1 text-[10px] text-emerald-800" role="status" data-testid="settings-note">
          {note}
        </p>
      )}
    </>
  );
}

const responderValue = (r?: LiveGroup['responder']) => (!r || r.kind === 'auto' ? 'auto' : r.kind === 'member' ? `member:${r.botId ?? ''}` : r.kind);

// ------------------------------------------------------------------ group chat

/** Whether OpenMausBot's room API (rename, back to automatic, delete by id) is usable from this office. */
function useRoomApi(open: boolean) {
  const [http, setHttp] = useState<LiveStatus['http']>();
  useEffect(() => {
    if (!open) return;
    let live = true;
    void fetch('/api/live-control/status')
      .then((r) => (r.ok ? (r.json() as Promise<LiveStatus>) : undefined))
      .then((s) => live && setHttp(s?.http))
      .catch(() => undefined);
    return () => void (live = false);
  }, [open]);
  const usable = http?.state === 'ok' && http.roomWrites !== 'refused' && http.roomWrites !== 'unsupported';
  return { usable, reason: http?.reason ?? (http ? `OpenMausBot room API: ${http.state}` : 'checking…') };
}

export function GroupSettingsModal() {
  const id = useStore((s) => s.editTarget);
  const group = useWorkspace((s) => s.groups.find((g) => g.id === id));
  const departments = useWorkspace((s) => s.departments);
  const meta = useWorkspace((s) => (id ? s.groupMeta[id] : undefined));
  const roomApi = useRoomApi(!!id);
  const [name, setName] = useState(group?.name ?? '');
  const [brief, setBrief] = useState(group?.brief ?? '');
  const [members, setMembers] = useState<string[]>(group?.memberIds ?? []);
  const [dept, setDept] = useState(group?.department ?? '');
  const [responder, setResponder] = useState(responderValue(group?.responder));
  const [emoji, setEmoji] = useState(meta?.emoji ?? '');
  const [color, setColor] = useState(meta?.color ?? COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  // When OpenMausBot changes the room while the dialog is open, unedited fields follow it.
  const [base, setBase] = useState(group);
  if (group && group !== base) {
    if ((base?.name ?? '') === name) setName(group.name);
    if ((base?.brief ?? '') === brief) setBrief(group.brief ?? '');
    if ((base?.department ?? '') === dept) setDept(group.department ?? '');
    if (responderValue(base?.responder) === responder) setResponder(responderValue(group.responder));
    if (JSON.stringify(base?.memberIds) === JSON.stringify(members)) setMembers(group.memberIds);
    setBase(group);
  }
  if (!id) return null;
  if (!group)
    return (
      <Modal title="Group chat settings">
        <p className="text-xs text-stone-500">This group chat is no longer in OpenMausBot.</p>
      </Modal>
    );

  const memberSet = (a: string[]) => [...a].sort().join(',');
  const patch: Record<string, unknown> = {};
  if (name.trim() && name.trim() !== group.name) patch.name = name.trim();
  if (brief.trimEnd() !== (group.brief ?? '').trimEnd()) patch.brief = brief;
  if (memberSet(members) !== memberSet(group.memberIds)) patch.memberIds = members;
  if (dept !== (group.department ?? '')) patch.department = dept;
  if (responder !== responderValue(group.responder))
    patch.responder = responder.startsWith('member:') ? { kind: 'member', botId: responder.slice(7) } : { kind: responder };
  const lookChanged = emoji !== (meta?.emoji ?? '') || (!!emoji || !!meta) && color !== (meta?.color ?? COLORS[0]);
  const dirty = Object.keys(patch).length > 0 || lookChanged;
  const responderGone = responder.startsWith('member:') && !members.includes(responder.slice(7));

  const save = async () => {
    setBusy(true);
    setError(undefined);
    setNote(undefined);
    const notes: string[] = [];
    if (lookChanged) {
      const r = await qcCall(`/api/live-control/groups/${encodeURIComponent(id)}/meta`, 'PUT', emoji || color !== COLORS[0] ? { ...(emoji ? { emoji } : {}), color } : null);
      if (!r.ok) {
        setBusy(false);
        return setError(r.error ?? 'The avatar was not saved.');
      }
      notes.push('Avatar saved in the office.');
    }
    if (Object.keys(patch).length) {
      const r = await qcCall(`/api/live-control/groups/${encodeURIComponent(id)}`, 'PATCH', patch);
      if (!r.ok) {
        setBusy(false);
        await useWorkspace.getState().refresh();
        return setError(r.error ?? 'OpenMausBot refused the change.');
      }
      notes.push('Saved in OpenMausBot and read back.');
    }
    await useWorkspace.getState().refresh();
    setBusy(false);
    setNote(notes.join(' '));
  };

  const remove = async () => {
    setBusy(true);
    setError(undefined);
    const r = await qcCall(`/api/live-control/groups/${encodeURIComponent(id)}`, 'DELETE', { confirm: true });
    setBusy(false);
    setConfirmDelete(false);
    if (!r.ok) return setError(r.error ?? 'OpenMausBot did not delete the group chat.');
    await useWorkspace.getState().refresh();
    useStore.getState().toast(`Deleted ${group.name} in OpenMausBot.`, 'good');
    useStore.getState().openModal(null);
  };

  return (
    <Modal title={`Settings · # ${group.name}`} wide>
      <form
        className="grid grid-cols-1 gap-3 text-xs md:grid-cols-2"
        onSubmit={(e) => (e.preventDefault(), void save())}
        data-testid="group-settings"
      >
        <div className="space-y-2">
          <Field label="Name" note={roomApi.usable ? 'renamed in OpenMausBot (same room, history kept)' : `cannot rename from here: ${roomApi.reason}`}>
            <input
              className="field w-full"
              value={roomApi.usable ? name : group.name}
              readOnly={!roomApi.usable}
              aria-readonly={!roomApi.usable}
              onChange={(e) => setName(e.target.value.replace(/[\r\n]/g, ' ').slice(0, 100))}
              data-testid="group-settings-name"
            />
          </Field>
          <div className="space-y-0.5">
            <span className="font-bold">Avatar</span> <span className="text-[10px] text-stone-500">(office only: OpenMausBot rooms have none)</span>
            <div className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label="Group avatar">
              <GroupAvatar group={group} size={28} />
              {EMOJI.map((e) => (
                <button type="button" key={e || 'none'} className={`${small} ${emoji === e ? 'btn-active' : ''}`} onClick={() => setEmoji(e)} role="radio" aria-checked={emoji === e} aria-label={e || 'No emoji'}>
                  {e || '#'}
                </button>
              ))}
            </div>
            <div className="flex gap-1" role="radiogroup" aria-label="Group avatar colour">
              {COLORS.map((c) => (
                <button type="button" key={c} className={`h-5 w-5 rounded border-2 ${color === c ? 'border-ink' : 'border-ink/20'}`} style={{ background: c }} onClick={() => setColor(c)} role="radio" aria-checked={color === c} aria-label={`Colour ${c}`} />
              ))}
            </div>
          </div>
          <Field label="Description" note="OpenMausBot's room brief: every member reads it.">
            <textarea className="field h-24 w-full" value={brief} onChange={(e) => setBrief(e.target.value.slice(0, 12000))} data-testid="group-settings-brief" />
          </Field>
          <Field label="Department">
            <select className="field w-full" value={dept} onChange={(e) => setDept(e.target.value)} data-testid="group-settings-dept">
              {!group.department && <option value="">No department</option>}
              {departments.filter((d) => d.inOpenMausBot).map((d) => (
                <option key={d.id} value={d.name}>
                  {d.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Answered by" note="who replies to a message without an @mention">
            <select className="field w-full" value={responder} onChange={(e) => setResponder(e.target.value)} data-testid="group-settings-responder">
              <option value="auto" disabled={!roomApi.usable && !!group.responder && group.responder.kind !== 'auto'}>
                Automatic (OpenMausBot default)
              </option>
              <option value="everyone">Everyone</option>
              <option value="mentions">Only @mentioned bots</option>
              {members.map((m) => (
                <option key={m} value={`member:${m}`}>
                  {nameOf(m)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="space-y-2">
          <span className="font-bold">Members</span> <span className="text-[10px] text-stone-500">({members.length}; at least 2)</span>
          <div className="flex flex-wrap gap-1">
            {members.map((m) => (
              <span key={m} className="chip !py-0">
                <BotAvatar id={m} size={16} className="mr-0.5" />
                {nameOf(m)}
              </span>
            ))}
          </div>
          <BotPicker multiple value={members} onChange={setMembers} testId="group-settings-members" />
          <Status error={error ?? (responderGone ? 'The default responder must stay a member.' : undefined)} note={note} />
          <div className="flex flex-wrap gap-1">
            <button className="btn flex-1 justify-center" disabled={!dirty || busy || members.length < 2 || responderGone} data-testid="group-settings-save">
              {busy ? 'Saving…' : 'Save'}
            </button>
            {confirmDelete ? (
              <>
                <button type="button" className="btn !bg-rose-100" onClick={() => void remove()} disabled={busy} data-testid="group-settings-delete-yes">
                  Delete in OpenMausBot?
                </button>
                <button type="button" className="btn" onClick={() => setConfirmDelete(false)}>
                  No
                </button>
              </>
            ) : (
              <button type="button" className="btn" onClick={() => setConfirmDelete(true)} disabled={busy} aria-label="Delete group chat" data-testid="group-settings-delete">
                <Trash2 size={12} />
              </button>
            )}
          </div>
          {!group.department && !roomApi.usable && <p className="text-[10px] text-stone-500">Deleting from here needs a department (OpenMausBot deletes rooms only by pruning a team).</p>}
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ department

export function DepartmentSettingsModal() {
  const id = useStore((s) => s.editTarget);
  const dept = useWorkspace((s) => s.departments.find((d) => d.id === id));
  const departments = useWorkspace((s) => s.departments);
  const rooms = useStore((s) => s.layout.rooms);
  useStore((s) => s.rosterVersion);
  const [name, setName] = useState(dept?.name ?? '');
  const [brief, setBrief] = useState<string>();
  const [loadedBrief, setLoadedBrief] = useState<string>();
  const [briefError, setBriefError] = useState<string>();
  const [room, setRoom] = useState(dept?.roomId ?? '');
  const [add, setAdd] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);

  // The description is OpenMausBot's team brief, which no list shows: read it when the dialog opens.
  useEffect(() => {
    if (!id) return;
    let alive = true;
    void fetch(`/api/live-control/departments/${encodeURIComponent(id)}/brief`)
      .then(async (r) => {
        const d = (await r.json().catch(() => ({}))) as { brief?: string; error?: string };
        if (!alive) return;
        if (r.ok && typeof d.brief === 'string') {
          setLoadedBrief(d.brief);
          setBrief(d.brief);
        } else setBriefError(d.error ?? 'The description could not be read from OpenMausBot.');
      })
      .catch(() => alive && setBriefError('The description could not be read from OpenMausBot.'));
    return () => {
      alive = false;
    };
  }, [id]);

  if (!id) return null;
  if (!dept)
    return (
      <Modal title="Department settings">
        <p className="text-xs text-stone-500">This department no longer exists.</p>
      </Modal>
    );

  const url = `/api/live-control/departments/${encodeURIComponent(dept.id)}`;
  const patch: Record<string, unknown> = {};
  if (name.trim() && name.trim() !== dept.name) patch.name = name.trim();
  if (brief !== undefined && loadedBrief !== undefined && brief.trimEnd() !== loadedBrief.trimEnd()) patch.brief = brief;
  if (room !== (dept.roomId ?? '')) patch.roomId = room || null;
  if (add.length) patch.addBotIds = add;
  const nameError = patch.name ? (deptName.safeParse(patch.name).success ? undefined : deptName.safeParse(patch.name).error?.issues[0].message) : undefined;

  const save = async () => {
    setBusy(true);
    setError(undefined);
    setNote(undefined);
    const r = await qcCall<{ notes?: string[] }>(url, 'PATCH', patch);
    await useWorkspace.getState().refresh();
    setBusy(false);
    if (!r.ok) return setError(r.error ?? 'OpenMausBot refused the change.');
    if (patch.brief !== undefined) setLoadedBrief(brief);
    setAdd([]);
    setNote(['Saved in OpenMausBot and read back.', ...(r.notes ?? [])].join(' '));
  };

  /** Moves one bot to another department (OpenMausBot cannot leave a bot without a team). */
  const moveBot = async (botId: string, to: string) => {
    const target = departments.find((d) => d.id === to);
    if (!target) return;
    setBusy(true);
    setError(undefined);
    const r = await qcCall(`/api/live-control/departments/${encodeURIComponent(target.id)}`, 'PATCH', { addBotIds: [botId] });
    await useWorkspace.getState().refresh();
    setBusy(false);
    if (!r.ok) return setError(r.error ?? 'OpenMausBot refused the move.');
    setNote(`${nameOf(botId)} moved to ${target.name} in OpenMausBot.`);
  };

  const remove = async () => {
    setBusy(true);
    setError(undefined);
    const r = await qcCall<{ notes?: string[] }>(url, 'DELETE');
    setBusy(false);
    setConfirmDelete(false);
    if (!r.ok) return setError(r.error ?? 'The department was not deleted.');
    await useWorkspace.getState().refresh();
    useStore.getState().toast(`Deleted department ${dept.name}.${r.notes?.length ? ` ${r.notes.join(' ')}` : ''}`, 'good');
    useStore.getState().openModal(null);
  };

  return (
    <Modal title={`Settings · ${dept.name}`} wide>
      <form className="grid grid-cols-1 gap-3 text-xs md:grid-cols-2" onSubmit={(e) => (e.preventDefault(), void save())} data-testid="dept-settings">
        <div className="space-y-2">
          <Field label="Name" note="renames the OpenMausBot team (its bots move to the new name)">
            <input className="field w-full" value={name} onChange={(e) => setName(e.target.value.slice(0, LIMITS.team))} data-testid="dept-settings-name" />
          </Field>
          <Field label="Description" note="OpenMausBot's team brief">
            <textarea
              className="field h-28 w-full"
              value={brief ?? ''}
              onChange={(e) => setBrief(e.target.value.slice(0, 20000))}
              disabled={brief === undefined || !dept.inOpenMausBot}
              placeholder={brief === undefined && !briefError ? 'Reading from OpenMausBot…' : !dept.inOpenMausBot ? 'Add a bot first: OpenMausBot lists a team once it has bots.' : ''}
              data-testid="dept-settings-brief"
            />
          </Field>
          {briefError && <p className="text-[10px] text-rose-700">{briefError}</p>}
          <Field label="Office room" note="its bots get desks there">
            <select className="field w-full" value={room} onChange={(e) => setRoom(e.target.value)} data-testid="dept-settings-room">
              <option value="">No office room</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="space-y-2">
          <span className="font-bold">Members</span> <span className="text-[10px] text-stone-500">({dept.botIds.length}) · OpenMausBot cannot leave a bot without a team: move it to another department</span>
          <ul className="space-y-0.5" data-testid="dept-settings-members">
            {dept.botIds.map((b) => (
              <li key={b} className="flex items-center gap-1.5">
                <BotAvatar id={b} size={18} />
                <span className="min-w-0 flex-1 truncate">{nameOf(b)}</span>
                <select
                  className="field !min-h-0 !py-0 text-[10px]"
                  value=""
                  onChange={(e) => e.target.value && void moveBot(b, e.target.value)}
                  disabled={busy}
                  aria-label={`Move ${nameOf(b)} to another department`}
                >
                  <option value="">Move to…</option>
                  {departments.filter((d) => d.id !== dept.id).map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </li>
            ))}
            {!dept.botIds.length && <li className="text-[10px] text-stone-500">No bots yet.</li>}
          </ul>
          <span className="font-bold">Add bots</span>
          <BotPicker multiple value={add} onChange={setAdd} exclude={dept.botIds} testId="dept-settings-add" />
          <Status error={error ?? nameError} note={note} />
          <div className="flex flex-wrap gap-1">
            <button className="btn flex-1 justify-center" disabled={!Object.keys(patch).length || busy || !!nameError} data-testid="dept-settings-save">
              {busy ? 'Saving…' : 'Save'}
            </button>
            {confirmDelete ? (
              <>
                <button type="button" className="btn !bg-rose-100" onClick={() => void remove()} disabled={busy} data-testid="dept-settings-delete-yes">
                  Delete department?
                </button>
                <button type="button" className="btn" onClick={() => setConfirmDelete(false)}>
                  No
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn"
                onClick={() => setConfirmDelete(true)}
                disabled={busy || dept.botIds.length > 0}
                title={dept.botIds.length ? 'Move its bots to another department first.' : 'Delete department'}
                aria-label="Delete department"
                data-testid="dept-settings-delete"
              >
                <Trash2 size={12} />
              </button>
            )}
          </div>
        </div>
      </form>
    </Modal>
  );
}
