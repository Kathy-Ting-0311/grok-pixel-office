import { useEffect } from 'react';
import { create } from 'zustand';
import { api, resultsApi, resultsSignal, type ResultDetail, type ResultEntry } from '../api';
import { useStore } from '../store';

// Shared state for the Results workspace. The server syncs finished OpenMausBot turns and pushes a
// `results` event over SSE; the list is then re-read. Nothing here invents a result.

type ResultsState = {
  entries: ResultEntry[];
  keep: number;
  loaded: boolean;
  error: string | null;
  records: Record<number, ResultDetail>;
  selected?: number;
  refresh: () => Promise<void>;
  load: (id: number) => Promise<ResultDetail | undefined>;
  markRead: (id: number) => void;
  openBoard: (id?: number) => void;
};

/** Read marks made here win over a list fetched before the server saw them. */
const readHere = new Set<number>();

export const useResults = create<ResultsState>((set, get) => ({
  entries: [],
  keep: 500,
  loaded: false,
  error: null,
  records: {},
  refresh: async () => {
    if (!api.backend) return;
    try {
      const r = await resultsApi.list();
      const entries = r.results.map((e) => (readHere.has(e.id) ? { ...e, read: true } : e));
      set({ entries, keep: r.keep, loaded: true, error: null });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err), loaded: true });
    }
  },
  load: async (id) => {
    try {
      const rec = await resultsApi.get(id);
      set((s) => ({ records: { ...s.records, [id]: rec } }));
      return rec;
    } catch {
      return undefined;
    }
  },
  markRead: (id) => {
    if (readHere.has(id) || get().entries.find((x) => x.id === id)?.read) return;
    readHere.add(id);
    set((s) => ({ entries: s.entries.map((x) => (x.id === id ? { ...x, read: true } : x)) }));
    void resultsApi.patch(id, { read: true }).catch(() => undefined);
  },
  openBoard: (id) => {
    set({ selected: id ?? get().selected });
    useStore.getState().openModal('results');
  },
}));

/** Mount once: loads the list, re-reads it when the server syncs a turn, and announces finished ones. */
export function useResultsSync() {
  useEffect(() => {
    let timer: number | undefined;
    let first = true;
    const known = new Map<number, string>();
    const reload = async () => {
      const st = useResults.getState();
      await st.refresh();
      const entries = useResults.getState().entries;
      const quiet = first;
      first = false;
      for (const e of entries) {
        const before = known.get(e.id);
        known.set(e.id, e.status);
        // Only announce what finished while the office is open (never the backlog on load).
        if (quiet || e.status === 'running' || before === e.status || (before === undefined && e.read)) continue;
        if (before === undefined && Date.now() - Date.parse(e.time) > 120_000) continue;
        if (!useStore.getState().settings.notifyResults) continue;
        // Refresh an open detail so new files show without reopening it.
        if (useResults.getState().records[e.id]) void st.load(e.id);
        useStore
          .getState()
          .toast(
            `${e.botName}: ${e.title} ${e.status === 'failed' ? 'failed' : 'is done'}${e.artifacts ? ` · ${e.artifacts} file${e.artifacts > 1 ? 's' : ''}` : ''}`,
            e.status === 'failed' ? 'warn' : 'good',
            { label: 'Open', run: () => useResults.getState().openBoard(e.id) },
          );
      }
    };
    const onSignal = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => void reload(), 150);
    };
    resultsSignal.listeners.add(onSignal);
    // The server may already be up before this hook mounts; poll gently as a fallback to SSE.
    const slow = window.setInterval(onSignal, 30_000);
    onSignal();
    return () => {
      resultsSignal.listeners.delete(onSignal);
      clearTimeout(timer);
      clearInterval(slow);
    };
  }, []);
}
