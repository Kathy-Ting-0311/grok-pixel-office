import { useState } from 'react';
import { ChevronDown, ChevronRight, Search, Settings2 } from 'lucide-react';
import { activityLabels } from '../../../shared/liveControl';
import { roster } from '../../../shared/roster';
import type { Bot } from '../../../shared/types';
import { ThinkingDots } from '../live/ThinkingDots';
import { useLiveFlag } from '../live/liveFlag';
import { qcCall, useWorkspace } from '../live/workspace';
import { stateIcon, stateLabel } from '../scene/Overlay';
import { useStore } from '../store';
import { useEmployeeDirectory } from '../systems/employeeProfiles';
import { world } from '../systems/world';
import { BotAvatar, GroupAvatar } from './BotAvatar';

const COLLAPSED_KEY = 'pixel-office:collapsed-departments';
/** Bot order inside the list. OpenMausBot has no bot order, so this stays in this office (browser). */
const ORDER_KEY = 'pixel-office:bot-order';
const DRAG_TYPE = 'application/x-pixel-office-bot';
function loadOrder(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(ORDER_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
const NONE = '\u0000none';

function loadCollapsed(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/**
 * The left dashboard's team: a search box, then one collapsible group per department (OpenMausBot team),
 * bots without one last, then the group chats (OpenMausBot rooms). Collapsed groups are remembered.
 */
export function TeamList() {
  const directory = useEmployeeDirectory((s) => s.entries);
  const live = useLiveFlag((s) => s.enabled);
  const activity = useLiveFlag((s) => s.activity);
  const mode = useStore((s) => s.mode);
  useStore((s) => s.rosterVersion);
  const layout = useStore((s) => s.layout);
  const selection = useStore((s) => s.selection);
  const departments = useWorkspace((s) => s.departments);
  const groups = useWorkspace((s) => s.groups);
  const [q, setQ] = useState('');
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const [order, setOrder] = useState(loadOrder);
  const [dropTarget, setDropTarget] = useState<string>();
  const [moving, setMoving] = useState<string>();
  const rank = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const byOrder = (list: Bot[]) => [...list].sort((a, b) => rank(a.id) - rank(b.id));

  /** Drop on a department: move the bot there in OpenMausBot (read back before the list changes). */
  const moveTo = async (botId: string, dept: string) => {
    setDropTarget(undefined);
    const from = departments.find((d) => d.botIds.includes(botId));
    if (dept === NONE) {
      if (from) useStore.getState().toast('OpenMausBot cannot take a bot out of a team. Drop it on another department.', 'warn');
      return;
    }
    const to = departments.find((d) => d.name === dept);
    if (!to || to.id === from?.id) return;
    setMoving(botId);
    const r = await qcCall(`/api/live-control/departments/${encodeURIComponent(to.id)}`, 'PATCH', { addBotIds: [botId] });
    setMoving(undefined);
    if (!r.ok) useStore.getState().toast(`Not moved: ${r.error ?? 'OpenMausBot refused the change.'}`, 'warn');
    await useWorkspace.getState().refresh();
  };
  /** Drop on a bot: put the dragged bot just before it (this office only). */
  const reorder = (botId: string, before: string) => {
    setDropTarget(undefined);
    if (botId === before) return;
    const ids = byOrder(roster).map((b) => b.id).filter((id) => id !== botId);
    ids.splice(Math.max(0, ids.indexOf(before)), 0, botId);
    setOrder(ids);
    localStorage.setItem(ORDER_KEY, JSON.stringify(ids));
  };
  const dragOver = (key: string) => (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDropTarget(key);
  };

  const toggle = (key: string) => {
    const next = new Set(collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setCollapsed(next);
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
  };

  const needle = q.trim().toLowerCase();
  const nameOf = (b: Bot) => directory[b.id]?.name || b.name;
  const roleOf = (b: Bot) => directory[b.id]?.role ?? b.role;
  // Cheap enough to rebuild on every render (rosterVersion above re-renders on roster changes).
  const sections = (() => {
    const deptOf = new Map<string, string>();
    for (const d of departments) for (const id of d.botIds) deptOf.set(id, d.name);
    const by = new Map<string, Bot[]>();
    for (const d of departments) by.set(d.name, []);
    for (const b of roster) {
      const key = deptOf.get(b.id) ?? NONE;
      by.set(key, [...(by.get(key) ?? []), b]);
    }
    return [...by.entries()].sort(([a], [b]) => (a === NONE ? 1 : b === NONE ? -1 : a.localeCompare(b)));
  })();
  const matches = (b: Bot, dept: string) =>
    !needle ||
    nameOf(b).toLowerCase().includes(needle) ||
    (roleOf(b) ?? '').toLowerCase().includes(needle) ||
    (dept !== NONE && dept.toLowerCase().includes(needle));
  const shownGroups = groups.filter((g) => !needle || g.name.toLowerCase().includes(needle));

  const row = (b: Bot) => {
    const brain = world.brains.get(b.id);
    const st = brain?.state ?? 'IDLE';
    const sel = selection?.kind === 'bot' && selection.id === b.id;
    const botActivity = activity?.bots[b.id];
    const hasDesk = !!layout.deskAssignments[b.id];
    return (
      <li
        key={b.id}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_TYPE, b.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragOver={dragOver(`bot:${b.id}`)}
        onDragLeave={() => setDropTarget(undefined)}
        onDrop={(e) => {
          const id = e.dataTransfer.getData(DRAG_TYPE);
          if (!id) return;
          e.preventDefault();
          e.stopPropagation();
          reorder(id, b.id);
        }}
        className={`${dropTarget === `bot:${b.id}` ? 'border-t-2 border-amber-500' : ''} ${moving === b.id ? 'opacity-50' : ''}`}
      >
        <button
          className={`flex w-full items-center gap-2 rounded-md border-2 px-2 py-1 text-left ${sel ? 'border-amber-500 bg-amber-50' : 'border-transparent hover:bg-paper'}`}
          onClick={() => {
            const s = useStore.getState();
            s.select({ kind: 'bot', id: b.id });
            s.focus({ kind: 'bot', id: b.id });
          }}
          data-testid={`roster-${b.id}`}
        >
          <BotAvatar id={b.id} size={24} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-extrabold">{nameOf(b)}</span>
            <span className="block truncate text-[10px] text-stone-600">
              {roleOf(b)}
              {!hasDesk && ' · no desk'}
            </span>
          </span>
          <span className="text-[10px]" title={live && mode === 'live' ? 'OpenMausBot status' : stateLabel[st]}>
            {live && mode === 'live' ? (
              botActivity === 'working' || botActivity === 'waiting on teammates' ? (
                <ThinkingDots compact />
              ) : botActivity ? (
                activityLabels[botActivity]
              ) : (
                'Status unavailable'
              )
            ) : (
              <>
                {stateIcon[st]} <span className="sr-only">{stateLabel[st]}</span>
              </>
            )}
          </span>
        </button>
      </li>
    );
  };

  const grouped = departments.length > 0;
  return (
    <div className="mb-3" data-testid="team-list">
      <div className="mb-1 flex items-center justify-between">
        <h3 className="panel-title">Team</h3>
        <span className="text-[10px] text-stone-500">{roster.length}</span>
      </div>
      <label className="relative mb-1 block">
        <Search size={11} className="pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 text-stone-500" />
        <input
          className="field !min-h-0 w-full !py-0.5 !pl-5 text-xs"
          placeholder="Search bots, roles, departments"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search team"
          data-testid="team-search"
        />
      </label>
      {!grouped ? (
        <ul className="space-y-1">{byOrder(roster).filter((b) => matches(b, NONE)).map(row)}</ul>
      ) : (
        sections.map(([dept, bots]) => {
          const visible = byOrder(bots).filter((b) => matches(b, dept));
          if (needle && !visible.length) return null;
          const label = dept === NONE ? 'No department' : dept;
          const shut = !needle && collapsed.has(dept);
          const deptId = dept !== NONE ? departments.find((d) => d.name === dept)?.id : undefined;
          const room = dept !== NONE ? departments.find((d) => d.name === dept)?.roomId : undefined;
          const roomName = room ? layout.rooms.find((r) => r.id === room)?.name : undefined;
          return (
            <section
              key={dept}
              className={`mb-1 rounded ${dropTarget === `dept:${dept}` ? 'bg-amber-100 ring-2 ring-amber-400' : ''}`}
              data-testid={`dept-${label}`}
              onDragOver={dragOver(`dept:${dept}`)}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropTarget(undefined)}
              onDrop={(e) => {
                const id = e.dataTransfer.getData(DRAG_TYPE);
                if (!id) return;
                e.preventDefault();
                void moveTo(id, dept);
              }}
            >
              <div className="group/dept flex items-center">
                <button
                  className="flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-0.5 text-left font-mono text-[10px] font-bold uppercase tracking-wide text-stone-600 hover:bg-paper"
                  onClick={() => toggle(dept)}
                  aria-expanded={!shut}
                  data-testid={`dept-toggle-${label}`}
                >
                  {shut ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
                  <span className="truncate">{label}</span>
                  <span className="font-normal normal-case text-stone-400">
                    {bots.length}
                    {roomName ? ` · ${roomName}` : ''}
                  </span>
                </button>
                {live && deptId && (
                  <button
                    className="rounded p-0.5 text-stone-500 hover:bg-paper hover:text-ink"
                    onClick={() => useStore.getState().openEditor('department-settings', deptId)}
                    aria-label={`${label} settings`}
                    title="Department settings"
                    data-testid={`dept-settings-${label}`}
                  >
                    <Settings2 size={11} />
                  </button>
                )}
              </div>
              {!shut && (
                <ul className="space-y-1">
                  {visible.map(row)}
                  {!bots.length && <li className="px-2 text-[10px] text-stone-400">No bots yet</li>}
                </ul>
              )}
            </section>
          );
        })
      )}
      {live && shownGroups.length > 0 && (
        <section className="mt-2" data-testid="group-list">
          <h3 className="panel-title mb-1">Group chats</h3>
          <ul className="space-y-0.5">
            {shownGroups.map((g) => (
              <li key={g.id} className="flex items-center">
                <button
                  className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-2 py-0.5 text-left text-xs hover:bg-paper"
                  onClick={() => useStore.getState().openGroupChat(g.id)}
                  data-testid={`group-${g.id}`}
                >
                  <GroupAvatar group={g} size={18} />
                  <span className="min-w-0 flex-1 truncate">{g.name}</span>
                  <span className="flex -space-x-1" aria-hidden>
                    {g.memberIds.slice(0, 3).map((m) => (
                      <BotAvatar key={m} id={m} size={14} />
                    ))}
                  </span>
                  <span className="text-[10px] text-stone-500">{g.memberIds.length}</span>
                </button>
                <button
                  className="rounded p-0.5 text-stone-500 hover:bg-paper hover:text-ink"
                  onClick={() => useStore.getState().openEditor('group-settings', g.id)}
                  aria-label={`${g.name} settings`}
                  title="Group chat settings"
                  data-testid={`group-settings-${g.id}`}
                >
                  <Settings2 size={11} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
