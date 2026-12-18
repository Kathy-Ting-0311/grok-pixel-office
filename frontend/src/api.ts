import type { Appearance, BotEvent, OfficeLayout } from '../../shared/types';
import { threadSignal, workspaceSignal } from './live/signals';
import type { ArtifactMeta } from '../../shared/artifacts';
import type { ResultEntry, ResultRecord } from '../../shared/results';
import type { Progression } from '../../shared/progression';
import { saveLocal, useStore, type Settings, type SourcesStatus } from './store';
import { setLiveControlEnabled, useLiveFlag } from './live/liveFlag';
import { loadEmployees } from './systems/employeeProfiles';
import { applyRoster } from './systems/staff';

let source: EventSource | undefined;
let retryTimer: number | undefined;
let backendUp = false;

const json = async <T>(url: string, init?: RequestInit): Promise<T> => {
  const r = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${r.status}`);
  return body as T;
};

async function healthy() {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 1500);
    const r = await fetch('/api/health', { signal: ctl.signal });
    clearTimeout(t);
    return r.ok;
  } catch {
    return false;
  }
}

/** The local server is not reachable: say so (no invented activity) and keep checking. */
function startFallback() {
  useStore.getState().setConnection(useLiveFlag.getState().enabled ? 'connecting' : 'fallback');
  useLiveFlag.setState({ activity: undefined });
  scheduleRetry();
}
function scheduleRetry() {
  if (retryTimer) return;
  retryTimer = window.setTimeout(async () => {
    retryTimer = undefined;
    if (await healthy()) void connectStream();
    else scheduleRetry();
  }, 5000);
}

let streamFailures = 0;
async function recoverStream() {
  // Reconnect while the server answers; report it offline only when it is really down.
  if (++streamFailures <= 3 && (await healthy())) return void connectStream();
  backendUp = false;
  startFallback();
}

/** Starts the browser session that guarded routes (files, results) require. */
export async function ensureSession() {
  try {
    await fetch('/api/session', { credentials: 'same-origin' });
  } catch {
    /* the next guarded call reports the error */
  }
}

/** Results changed on the server (a turn finished and was synced). */
export const resultsSignal = { listeners: new Set<() => void>() };

/**
 * When the page comes back into view, ask the office to re-read OpenMausBot now (bots or rooms deleted
 * meanwhile show at once). The server coalesces these; at most one request every few seconds from here.
 */
let lastRefresh = 0;
function refreshOnFocus() {
  if (document.visibilityState !== 'visible' || !source || !useLiveFlag.getState().enabled || Date.now() - lastRefresh < 3000) return;
  lastRefresh = Date.now();
  void fetch('/api/live-control/refresh', { method: 'POST' }).catch(() => undefined);
}
if (typeof window !== 'undefined') {
  window.addEventListener('focus', refreshOnFocus);
  document.addEventListener('visibilitychange', refreshOnFocus);
}

async function connectStream() {
  source?.close();
  await ensureSession();
  const es = new EventSource('/api/stream');
  source = es;
  let opened = false;
  es.addEventListener('snapshot', (m) => {
    opened = true;
    streamFailures = 0;
    backendUp = true;
    void loadEmployees();
    const data = JSON.parse((m as MessageEvent).data) as {
      events: BotEvent[];
      sources: SourcesStatus;
    };
    const st = useStore.getState();
    st.setConnection('backend');
    st.setSources(data.sources);
    st.ingest(data.events, { snapshot: true });
    setLiveControlEnabled((data as { liveControl?: boolean }).liveControl === true);
  });
  es.addEventListener('event', (m) =>
    useStore.getState().ingest([JSON.parse((m as MessageEvent).data)]),
  );
  es.addEventListener('roster', (m) => applyRoster(JSON.parse((m as MessageEvent).data)));
  es.addEventListener('results', () => resultsSignal.listeners.forEach((l) => l()));
  es.addEventListener('workspace', () => workspaceSignal.listeners.forEach((l) => l()));
  es.addEventListener('thread', (m) => {
    const id = (JSON.parse((m as MessageEvent).data) as { id?: unknown }).id;
    if (typeof id === 'string') threadSignal.listeners.forEach((l) => l(id));
  });
  es.addEventListener('notice', (m) => {
    const text = (JSON.parse((m as MessageEvent).data) as { text?: unknown }).text;
    if (typeof text === 'string') useStore.getState().toast(text.slice(0, 400), 'warn');
  });
  es.addEventListener('sources', (m) =>
    useStore.getState().setSources(JSON.parse((m as MessageEvent).data)),
  );
  es.onerror = () => {
    // Decide here whether to reconnect, instead of EventSource's own retry.
    es.close();
    if (source !== es) return;
    window.setTimeout(() => void recoverStream(), opened ? 3000 : 0);
  };
}

const persisted = ['layout', 'appearances', 'progression', 'settings', 'staff'] as const;

async function loadBackendState() {
  const st = useStore.getState();
  for (const key of persisted) {
    try {
      const { value } = await json<{ value: unknown }>(`/api/state/${key}`);
      if (!value) continue;
      if (key === 'layout') useStore.setState({ layout: value as OfficeLayout });
      if (key === 'appearances')
        useStore.setState({
          appearances: { ...st.appearances, ...(value as Record<string, Appearance>) },
        });
      if (key === 'progression') useStore.setState({ progression: value as Progression });
      if (key === 'staff') useStore.setState({ staff: value as { ackSeq?: number } });
      if (key === 'settings') {
        const v = value as Settings;
        useStore.setState({
          settings: {
            ...st.settings,
            ...v,
            audio: { ...st.settings.audio, ...v.audio, enabled: false },
          },
        });
      }
    } catch {
      /* keep local copy */
    }
  }
}

function persistChanges() {
  const timers: Record<string, number> = {};
  useStore.subscribe((s, prev) => {
    for (const key of persisted) {
      if (key === 'appearances' || s[key] === prev[key]) continue;
      clearTimeout(timers[key]);
      timers[key] = window.setTimeout(() => {
        const value = useStore.getState()[key];
        saveLocal(key, value);
        if (backendUp)
          void json(`/api/state/${key}`, { method: 'PUT', body: JSON.stringify({ value }) }).catch(
            () => undefined,
          );
      }, 600);
    }
  });
}

export async function startConnection() {
  const up = await healthy();
  if (up) {
    backendUp = true;
    await ensureSession();
    await loadBackendState();
    void connectStream();
  } else startFallback();
  persistChanges();
}

export const api = {
  get backend() {
    return backendUp;
  },
  async setLocalCache(dir: string | null, authorize: boolean) {
    if (!backendUp) throw new Error('The local event folder needs the local server (npm run dev).');
    useStore.getState().setSources(
      await json('/api/sources/local', {
        method: 'POST',
        body: JSON.stringify({ dir, authorize }),
      }),
    );
  },
};

export class TaskApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly field?: string,
  ) {
    super(message);
  }
}
// ---- Results (synced OpenMausBot turns) and artifacts (files) ----
export type { ResultEntry, ResultRecord, ArtifactMeta };
export type ResultDetail = ResultRecord & { artifacts: ArtifactMeta[] };

async function call<T>(method: string, url: string, body?: unknown, retried = false): Promise<T> {
  const r = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // The server restarted (new session secret): start a new session once and try again.
  if (r.status === 401 && !retried) {
    await ensureSession();
    return call<T>(method, url, body, true);
  }
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new TaskApiError(data.error ?? `Request failed (HTTP ${r.status})`, r.status);
  return data as T;
}

export type SyncStatus = {
  enabled: boolean;
  running?: boolean;
  exports?: number;
  failures?: number;
  lastRunAt?: string;
  lastError?: string;
  stored?: number;
  skipped?: string[];
};

export const resultsApi = {
  list: () => call<{ keep: number; results: ResultEntry[] }>('GET', '/api/results'),
  get: (id: number) => call<ResultDetail>('GET', `/api/results/${id}`),
  patch: (id: number, p: { pinned?: boolean; read?: boolean }) =>
    call<ResultEntry>('PATCH', `/api/results/${id}`, p),
  remove: (id: number) => call<{ ok: true }>('DELETE', `/api/results/${id}`),
  setKeep: (keep: number) => call<{ keep: number }>('PUT', '/api/results/settings', { keep }),
  sync: (botId: string) => call<{ sync: SyncStatus }>('POST', '/api/results/sync', { botId }),
  syncStatus: () => call<{ sync: SyncStatus }>('GET', '/api/results/sync'),
  downloadUrl: (id: number) => `/api/results/${id}/download`,
  exportUrl: (kind: 'md' | 'zip') => `/api/results/export.${kind}`,
};

export type ArtifactPreview = {
  kind: 'text' | 'table' | 'entries' | 'none';
  text?: string;
  truncated?: boolean;
  entries?: { name: string; size: number }[];
};

export const artifactsApi = {
  list: (q: { bot?: string; task?: string; origin?: 'bot' | 'upload' } = {}) => {
    const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]);
    return call<{ artifacts: ArtifactMeta[]; usage: { count: number; bytes: number; uploads: number } }>(
      'GET',
      `/api/artifacts${p.size ? `?${p}` : ''}`,
    );
  },
  preview: (id: string) => call<ArtifactPreview>('GET', `/api/artifacts/${id}/preview`),
  patch: (id: string, pinned: boolean) => call('PATCH', `/api/artifacts/${id}`, { pinned }),
  remove: (id: string) => call<{ ok: true }>('DELETE', `/api/artifacts/${id}`),
  fileUrl: (id: string, download = false) => `/api/artifacts/${id}/file${download ? '?download=1' : ''}`,
  /** Uploads one file into the office workspace (validated by type and content on the server). */
  async upload(file: Blob, name: string, retried = false): Promise<ArtifactMeta> {
    const r = await fetch('/api/artifacts', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name) },
      body: file,
    });
    if (r.status === 401 && !retried) {
      await ensureSession();
      return artifactsApi.upload(file, name, true);
    }
    const data = (await r.json().catch(() => ({}))) as { artifact?: ArtifactMeta; error?: string };
    if (!r.ok || !data.artifact)
      throw new TaskApiError(
        data.error ?? (r.status === 413 ? `${name} is too large.` : `Upload failed (HTTP ${r.status})`),
        r.status,
      );
    return data.artifact;
  },
};

/** Read-only server facts for Settings. */
export type SettingsInfo = {
  liveControl: {
    enabled: boolean;
    sendEnabled: boolean;
    artifactSync: boolean;
    headless: boolean;
    port: number;
    cliConfigured: boolean;
    startPaused: boolean;
    pollActiveMs: number;
    discoveryMs: number;
  };
  storage: {
    results: number;
    keep: number;
    artifacts: { count: number; bytes: number; uploads: number };
    legacyBackups: string[];
  };
};
export const settingsInfo = () => json<SettingsInfo>('/api/settings/info');
