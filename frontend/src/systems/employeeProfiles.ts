import type { Appearance } from '../../../shared/types';
import { create } from 'zustand';
import type { EmployeeDetails, EmployeeDirectory } from '../../../shared/employeeProfile';
import { loadLocal, saveLocal, useStore } from '../store';

type EmployeeEdit = EmployeeDetails & { appearance?: Appearance };
const pending = loadLocal<Record<string, EmployeeEdit>>('pendingEmployeeEdits') ?? {};
/**
 * Office-only profile notes. Name, role and department belong to OpenMausBot (the source of truth, edited
 * through OpenMausBot settings); a local copy of them would hide renames made there, so only the office's
 * own fields are kept here.
 */
const OFFICE_FIELDS = ['specialty', 'personalityText'] as const;
function officeOnly(d: EmployeeDirectory): EmployeeDirectory {
  const out: EmployeeDirectory = {};
  for (const [id, e] of Object.entries(d ?? {})) {
    const keep: Record<string, string | undefined> = {};
    for (const k of OFFICE_FIELDS) if (e?.[k] !== undefined) keep[k] = e[k];
    if (Object.keys(keep).length) out[id] = keep;
  }
  return out;
}

export const useEmployeeDirectory = create<{ entries: EmployeeDirectory }>(() => ({
  entries: officeOnly(loadLocal<EmployeeDirectory>('employeeDirectory') ?? {}),
}));
let inFlight = false;
let retryTimer: ReturnType<typeof setTimeout>;

async function flush() {
  if (inFlight || !Object.keys(pending).length) return;
  inFlight = true;
  try {
    for (const [id, patch] of Object.entries(pending)) {
      const r = await fetch('/api/employee-profiles/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw new Error('Profile sync unavailable');
      if (pending[id] === patch) delete pending[id];
      saveLocal('pendingEmployeeEdits', pending);
    }
  } catch {
    useStore.getState().toast('Profile saved on this device. Office sync will retry.', 'warn');
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => void flush(), 15000);
    return;
  } finally {
    inFlight = false;
  }
  if (Object.keys(pending).length) void flush();
}

export function editEmployee(id: string, patch: EmployeeEdit) {
  pending[id] = { ...pending[id], ...patch };
  saveLocal('pendingEmployeeEdits', pending);
  const { appearance, ...all } = patch;
  const details = officeOnly({ [id]: all })[id] ?? {};
  if (appearance) {
    useStore.getState().setAppearance(id, appearance);
    saveLocal('appearances', useStore.getState().appearances);
  }
  const current = useEmployeeDirectory.getState().entries;
  const entries = { ...current, [id]: { ...current[id], ...details } };
  useEmployeeDirectory.setState({ entries });
  saveLocal('employeeDirectory', entries);
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => void flush(), 300);
}

export async function loadEmployees() {
  try {
    const response = await fetch('/api/employee-profiles', { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return;
    const entries: EmployeeDirectory = await response.json();
    const looks = { ...useStore.getState().appearances };
    for (const [id, { appearance, ...patch }] of Object.entries(pending)) {
      entries[id] = { ...entries[id], ...patch };
      if (appearance) looks[id] = appearance;
    }
    useStore.setState({ appearances: looks });
    const clean = officeOnly(entries);
    useEmployeeDirectory.setState({ entries: clean });
    saveLocal('employeeDirectory', clean);
    void flush();
  } catch {
    /* Offline profiles and pending edits are available from this device. */
  }
}
