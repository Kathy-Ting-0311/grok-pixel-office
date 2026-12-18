import { useEffect } from 'react';
import { create } from 'zustand';
import type { LiveGroup } from '../../../shared/liveControl';
import type { BotTemplate, Department } from '../../../shared/quickCreate';
import { useStore } from '../store';
import { useLiveFlag } from './liveFlag';
import { workspaceSignal } from './signals';

/**
 * Departments (OpenMausBot teams), group chats (rooms) and templates, as the server last read them.
 * Refreshed after every Quick Create action, when the roster changes, and every 10 s while Live Control
 * is on, so changes made in OpenMausBot show up here too.
 */
/** The office's look for a group chat (OpenMausBot rooms have no avatar). */
export type GroupMeta = { emoji?: string; color?: string };

type Workspace = {
  departments: Department[];
  groups: LiveGroup[];
  groupMeta: Record<string, GroupMeta>;
  templates: BotTemplate[];
  loaded: boolean;
  error?: string;
  refresh: () => Promise<void>;
};

export const useWorkspace = create<Workspace>((set) => ({
  departments: [],
  groups: [],
  groupMeta: {},
  templates: [],
  loaded: false,
  refresh: async () => {
    const live = useLiveFlag.getState().enabled;
    try {
      const [d, g, t, m] = await Promise.all([
        live ? getJson<{ departments: Department[] }>('/api/live-control/departments') : { departments: [] },
        live ? getJson<{ groups: LiveGroup[] }>('/api/live-control/groups') : { groups: [] },
        getJson<{ templates: BotTemplate[] }>('/api/templates'),
        live ? getJson<{ items: Record<string, GroupMeta> }>('/api/live-control/group-meta').catch(() => ({ items: {} })) : { items: {} },
      ]);
      set({ departments: d.departments, groups: g.groups, groupMeta: m.items, templates: t.templates, loaded: true, error: undefined });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err), loaded: true });
    }
  },
}));

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()) as T;
}

/** One JSON request; resolves to the server's document, with `error` filled on failure. */
export async function qcCall<T extends object = Record<string, unknown>>(
  url: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  body?: unknown,
): Promise<T & { ok: boolean; error?: string }> {
  try {
    const r = await fetch(url, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(120000),
    });
    const d = (await r.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
    return { ...d, ok: r.ok && d.ok !== false, error: r.ok ? d.error : (d.error ?? `Request failed (HTTP ${r.status})`) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) } as T & { ok: boolean; error?: string };
  }
}

/** Mount once: keeps the workspace fresh. */
export function useWorkspaceSync() {
  const live = useLiveFlag((s) => s.enabled);
  const rosterVersion = useStore((s) => s.rosterVersion);
  useEffect(() => {
    void useWorkspace.getState().refresh();
  }, [live, rosterVersion]);
  useEffect(() => {
    const on = () => void useWorkspace.getState().refresh();
    workspaceSignal.listeners.add(on);
    return () => void workspaceSignal.listeners.delete(on);
  }, []);
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => void useWorkspace.getState().refresh(), 10000);
    return () => clearInterval(id);
  }, [live]);
}

/** The office room each department is linked to, by department name (lower case). */
export function roomOfDepartment(): Map<string, string> {
  return new Map(
    useWorkspace
      .getState()
      .departments.filter((d) => d.roomId)
      .map((d) => [d.name.toLowerCase(), d.roomId!]),
  );
}
