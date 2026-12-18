import { useCallback, useEffect, useRef, useState } from 'react';
import type { ModelCatalog, ModelSelection } from '../../../shared/mausbotModels';

/** How often an open picker checks for a new catalog revision. The server answers from its cache. */
export const MODELS_POLL_MS = 10000;

type Loaded = { catalog?: ModelCatalog; error?: string; refreshing: boolean };

async function getCatalog(refresh: boolean): Promise<ModelCatalog> {
  const r = await fetch(`/api/live-control/models${refresh ? '?refresh=1' : ''}`);
  const d = (await r.json().catch(() => ({}))) as { catalog?: ModelCatalog; error?: string };
  if (r.status === 404) throw new Error('OpenMausBot Live Control is off.');
  if (!r.ok || !d.catalog) throw new Error(d.error ?? `HTTP ${r.status}`);
  return d.catalog;
}

/**
 * The OpenMausBot model catalog for a picker. Loaded on mount, then re-checked every MODELS_POLL_MS, so a
 * change in OpenMausBot (an engine connected or removed, new models) reaches the open picker by itself.
 * `refresh()` re-reads it from OpenMausBot right now.
 */
export function useModelCatalog(enabled = true) {
  const [state, setState] = useState<Loaded>({ refreshing: false });
  const alive = useRef(true);

  const load = useCallback(async (refresh: boolean) => {
    if (refresh) setState((s) => ({ ...s, refreshing: true }));
    try {
      const catalog = await getCatalog(refresh);
      if (!alive.current) return;
      // An older revision (a poll that started before a Refresh and finished after it) is dropped;
      // same revision and timestamp keeps the old object so nothing re-renders.
      setState((s) =>
        s.catalog && catalog.rev < s.catalog.rev
          ? s
          : s.catalog &&
              !refresh &&
              s.catalog.rev === catalog.rev &&
              s.catalog.fetchedAt === catalog.fetchedAt &&
              s.catalog.error === catalog.error
            ? s.error
              ? { ...s, error: undefined }
              : s
            : { catalog, refreshing: false },
      );
    } catch (e) {
      if (alive.current)
        setState((s) => ({ ...s, refreshing: false, error: (e as Error).message }));
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    if (!enabled) return;
    void load(false);
    const t = setInterval(() => void load(false), MODELS_POLL_MS);
    return () => {
      alive.current = false;
      clearInterval(t);
    };
  }, [enabled, load]);

  return { ...state, refresh: () => load(true) };
}

/** Changes a bot's model in OpenMausBot. Resolves with the applied selection or throws the reason. */
export async function setBotModel(agentId: string, sel: ModelSelection): Promise<ModelSelection> {
  const r = await fetch(`/api/live-control/bots/${encodeURIComponent(agentId)}/model`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(sel),
  });
  const d = (await r.json().catch(() => ({}))) as {
    ok?: boolean;
    model?: ModelSelection;
    error?: string;
  };
  if (!r.ok || !d.ok) throw new Error(d.error ?? `Request failed (HTTP ${r.status})`);
  return d.model ?? sel;
}
