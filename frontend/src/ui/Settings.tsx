import { useEffect, useState, type ReactNode } from 'react';
import { Image as ImageIcon, RefreshCw } from 'lucide-react';
import { fmtBytes } from '../../../shared/artifacts';
import type { LiveStatus } from '../../../shared/liveControl';
import { selectionLabel, sortedEngines } from '../../../shared/mausbotModels';
import { api, resultsApi, settingsInfo, type SettingsInfo, type SyncStatus } from '../api';
import { useLiveFlag } from '../live/liveFlag';
import { useModelCatalog } from '../live/models';
import { perf } from '../scene/Scene';
import { useStore } from '../store';
import { audio } from '../systems/audio';
import { ago, Modal, Section } from './common';
import { useResults } from './results';

/**
 * Settings, in six tabs. Only what this office and its OpenMausBot integration use. Server-side switches
 * (ENABLE_MAUSBOT_LIVE_CONTROL, MAUSBOT_*) are shown read-only: they live in .env, never in the browser.
 */

const TABS = [
  ['general', 'General'],
  ['connections', 'Connections'],
  ['models', 'Models & Harness'],
  ['graphics', 'Graphics'],
  ['environment', 'Environment'],
  ['storage', 'Storage & Artifacts'],
] as const;
type Tab = (typeof TABS)[number][0];

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-ink/10 py-0.5 text-xs">
      <span className="text-stone-600">{k}</span>
      <span className="text-right font-bold">{children}</span>
    </div>
  );
}
const onOff = (v: boolean | undefined) => (v === undefined ? '—' : v ? 'On' : 'Off');

function useInfo() {
  const [info, setInfo] = useState<SettingsInfo>();
  const [error, setError] = useState<string>();
  const load = () =>
    settingsInfo().then(
      (i) => (setInfo(i), setError(undefined)),
      (e: Error) => setError(e.message),
    );
  useEffect(() => void load(), []);
  return { info, error, reload: load };
}

function useLiveStatus(enabled: boolean) {
  const [status, setStatus] = useState<LiveStatus>();
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () =>
      fetch('/api/live-control/status')
        .then((r) => (r.ok ? r.json() : undefined))
        .then((s) => alive && setStatus(s), () => undefined);
    void load();
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [enabled]);
  return status;
}

export function SettingsModal() {
  const [tab, setTab] = useState<Tab>('general');
  const settings = useStore((s) => s.settings);
  const patch = useStore.getState().patchSettings;
  const live = useLiveFlag((s) => s.enabled);
  const { info, error, reload } = useInfo();
  const status = useLiveStatus(live);
  return (
    <Modal title="Settings" wide>
      <div className="flex flex-col gap-3 sm:flex-row">
        <nav className="flex shrink-0 flex-row flex-wrap gap-1 sm:w-40 sm:flex-col" role="tablist" aria-label="Settings sections">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              className={`btn justify-start !text-xs ${tab === id ? 'btn-active' : ''}`}
              onClick={() => setTab(id)}
              data-testid={`settings-tab-${id}`}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1" role="tabpanel" data-testid={`settings-panel-${tab}`}>
          {error && <p className="mb-2 text-[11px] font-bold text-rose-700">Server settings unavailable: {error}</p>}
          {tab === 'general' && <General />}
          {tab === 'connections' && <Connections info={info} status={status} onChange={reload} />}
          {tab === 'models' && <Models info={info} status={status} live={live} />}
          {tab === 'graphics' && <Graphics />}
          {tab === 'environment' && (
            <Section title="Environment">
              <label className="mb-1 flex items-center gap-2 text-xs">
                Season
                <select
                  className="field"
                  value={settings.season}
                  onChange={(e) => patch({ season: e.target.value as typeof settings.season })}
                >
                  <option value="auto">Follow the calendar</option>
                  <option value="spring">Spring</option>
                  <option value="summer">Summer</option>
                  <option value="autumn">Autumn</option>
                  <option value="winter">Winter</option>
                </select>
              </label>
              <label className="mb-1 flex items-center gap-2 text-xs">
                Day / night
                <select
                  className="field"
                  value={settings.dayNight}
                  onChange={(e) => patch({ dayNight: e.target.value as typeof settings.dayNight })}
                >
                  <option value="off">Off (afternoon)</option>
                  <option value="clock">Follow my clock</option>
                  <option value="fast">Fast cycle (12 min)</option>
                </select>
              </label>
              <label className="flex items-center gap-2 text-xs">
                Effects
                <select
                  className="field min-w-0 max-w-full flex-1 sm:flex-none"
                  value={settings.weather}
                  onChange={(e) => patch({ weather: e.target.value as typeof settings.weather })}
                >
                  <option value="auto">Seasonal (petals / clouds / leaves / snow)</option>
                  <option value="clear">Clear</option>
                  <option value="clouds">Clouds</option>
                  <option value="rain">Rain</option>
                  <option value="snow">Snow</option>
                </select>
              </label>
              <p className="text-[10px] text-stone-500">Decorative only — no live weather source is used.</p>
            </Section>
          )}
          {tab === 'storage' && <Storage info={info} onChange={reload} />}
        </div>
      </div>
    </Modal>
  );
}

function General() {
  const settings = useStore((s) => s.settings);
  const s = useStore.getState;
  const patch = s().patchSettings;
  return (
    <>
      <Section title="Office">
        <label className="mb-1 flex items-center gap-2 text-xs">
          Office name
          <input
            className="field flex-1"
            maxLength={40}
            value={settings.officeName}
            onChange={(e) => patch({ officeName: e.target.value })}
            aria-label="Office name"
          />
        </label>
        <label className="flex items-center gap-1 text-xs">
          <input
            type="checkbox"
            checked={settings.notifyResults}
            onChange={(e) => patch({ notifyResults: e.target.checked })}
            data-testid="notify-results"
          />
          Notify me when an OpenMausBot task finishes (with an Open button)
        </label>
      </Section>
      <Section title="Audio">
        {!settings.audio.enabled && (
          <button
            className="btn mb-1"
            onClick={async () => {
              await audio.enable();
              s().patchAudio({ enabled: true, muted: false });
            }}
          >
            Enable sound
          </button>
        )}
        <label className="flex items-center gap-1 text-xs">
          <input type="checkbox" checked={settings.audio.muted} onChange={(e) => s().patchAudio({ muted: e.target.checked })} />{' '}
          Mute all
        </label>
        {(['master', 'ambient', 'character', 'notification'] as const).map((k) => (
          <label key={k} className="flex items-center gap-2 text-xs capitalize">
            <span className="w-20">{k}</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.audio[k]}
              onChange={(e) => s().patchAudio({ [k]: Number(e.target.value) })}
              aria-label={`${k} volume`}
            />
            {Math.round(settings.audio[k] * 100)}%
          </label>
        ))}
        <p className="text-[10px] text-stone-500">All sounds are synthesised in the browser. Audio starts only after you enable it.</p>
      </Section>
    </>
  );
}

function Connections({ info, status, onChange }: { info?: SettingsInfo; status?: LiveStatus; onChange: () => void }) {
  const connection = useStore((s) => s.connection);
  const sources = useStore((s) => s.sources);
  const [busy, setBusy] = useState(false);
  const [dir, setDir] = useState(sources?.localCache.dir ?? '');
  const [authorize, setAuthorize] = useState(false);
  const lc = sources?.localCache;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      onChange();
    } catch (err) {
      useStore.getState().toast(err instanceof Error ? err.message : String(err), 'warn');
    } finally {
      setBusy(false);
    }
  };
  const control = async (action: 'resume' | 'pause' | 'reconnect') => {
    const r = await fetch(`/api/live-control/${action}`, { method: 'POST', signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`OpenMausBot control failed (HTTP ${r.status}).`);
    const s = (await r.json()) as LiveStatus;
    if (s.reason) useStore.getState().toast(s.reason, 'warn');
  };
  const lcInfo = info?.liveControl;
  return (
    <>
      <Section title="OpenMausBot">
        {!lcInfo?.enabled ? (
          <p className="text-xs text-stone-600">
            Live Control is off. Set <code>ENABLE_MAUSBOT_LIVE_CONTROL=true</code> in <code>.env</code> and restart the office.
          </p>
        ) : (
          <>
            <div className="mb-1 flex items-center gap-2 text-xs">
              <b>Live Control</b>
              <span data-testid="settings-live-state">{status?.state ?? 'Connecting…'}</span>
              {status && (
                <button
                  className="btn ml-auto"
                  disabled={busy}
                  onClick={() => void run(() => control(status.state === 'ok' ? 'pause' : status.paused ? 'resume' : 'reconnect'))}
                  data-testid="settings-live-action"
                >
                  {status.state === 'ok' ? 'Pause' : status.paused ? 'Resume' : 'Reconnect'}
                </button>
              )}
            </div>
            <Row k="CLI">{status?.cli?.version ? `openmausbot ${status.cli.version}` : lcInfo.cliConfigured ? 'configured' : 'not found'}</Row>
            <Row k="Harness port">{lcInfo.port}</Row>
            <Row k="Start a local engine if none answers">{onOff(lcInfo.headless)}</Row>
            <Row k="Bots">{status?.agents.length ?? '—'}</Row>
            <Row k="Last successful read">{ago(status?.lastSuccessAt)}</Row>
            <Row k="Live updates">
              <span data-testid="live-events-state" title={status?.events?.reason}>
                {status?.events?.state === 'live'
                  ? `live (${ago(status.events.lastEventAt)})`
                  : status?.events?.state === 'connecting'
                    ? `reconnecting — ${status.events.reason ?? ''}`
                    : status?.events?.state === 'unavailable'
                      ? `unavailable, polling only — ${status.events.reason ?? ''}`
                      : 'off (polling only)'}
              </span>
            </Row>
            <Row k="Message sync latency">
              <span data-testid="live-sync-latency" title="Measured: OpenMausBot's message time → the office has it (median / 95th percentile).">
                {status?.sync?.latencyMs.event
                  ? `${status.sync.latencyMs.event.p50} / ${status.sync.latencyMs.event.p95} ms (live events, ${status.sync.latencyMs.event.samples})`
                  : status?.sync?.latencyMs.read
                    ? `${status.sync.latencyMs.read.p50} / ${status.sync.latencyMs.read.p95} ms (reads)`
                    : 'no recent messages measured'}
                {status?.sync && (status.sync.gapRecoveries || status.sync.reconciles)
                  ? ` · ${status.sync.gapRecoveries} gap recover${status.sync.gapRecoveries === 1 ? 'y' : 'ies'}, ${status.sync.reconciles} reconnect reconcile${status.sync.reconciles === 1 ? '' : 's'}`
                  : ''}
              </span>
            </Row>
            {status?.lastError && <Row k="Last error">{status.lastError}</Row>}
            <p className="mt-1 text-[10px] text-stone-500">
              Changed in <code>.env</code>: <code>MAUSBOT_PORT</code>, <code>MAUSBOT_CLI_PATH</code>, <code>MAUSBOT_HEADLESS</code>.
            </p>
          </>
        )}
      </Section>
      <Section title="Local server">
        <Row k="Connection">{connection === 'backend' ? 'Connected' : connection === 'fallback' ? 'Offline — retrying' : 'Connecting…'}</Row>
        <Row k="Stored events">{sources?.storedEvents ?? '—'}</Row>
      </Section>
      <details className="rounded border-2 border-ink/20 bg-white p-2 text-xs">
        <summary className="cursor-pointer font-bold">Local event folder (advanced, read-only)</summary>
        <p className="my-1 text-[11px] text-stone-600">
          Watches one folder of <code>*.jsonl</code> event files you control (format in README). Credential stores are refused.
          State: <b>{lc?.state ?? 'unavailable'}</b>
          {lc?.state === 'watching' && ` · ${lc.files} files · ${lc.accepted} events`}
          {lc?.lastError && <span className="text-rose-700"> · {lc.lastError}</span>}
        </p>
        <input
          className="field mb-1 w-full font-pixel"
          placeholder="/absolute/path/to/events-folder"
          value={dir}
          onChange={(e) => setDir(e.target.value)}
          aria-label="Local event folder"
        />
        <label className="mb-1 flex items-start gap-1 text-[11px]">
          <input type="checkbox" checked={authorize} onChange={(e) => setAuthorize(e.target.checked)} />I authorise read-only
          access to this folder only (no subfolders).
        </label>
        <div className="flex gap-1">
          <button className="btn" disabled={busy || !dir || !authorize || connection !== 'backend'} onClick={() => void run(() => api.setLocalCache(dir, true))}>
            Connect
          </button>
          <button className="btn" disabled={busy || lc?.state === 'disabled' || connection !== 'backend'} onClick={() => void run(() => api.setLocalCache(null, false))}>
            Disconnect
          </button>
        </div>
      </details>
    </>
  );
}

function Models({ info, status, live }: { info?: SettingsInfo; status?: LiveStatus; live: boolean }) {
  const models = useModelCatalog(live);
  const catalog = models.catalog;
  const lc = info?.liveControl;
  return (
    <>
      <Section
        title="Engines connected to OpenMausBot"
        right={
          live && (
            <button className="btn !min-h-0 !px-1.5 !py-0.5 !text-[10px]" disabled={models.refreshing} onClick={() => void models.refresh()}>
              <RefreshCw size={10} /> Refresh
            </button>
          )
        }
      >
        {!live && <p className="text-xs text-stone-600">Turn on OpenMausBot Live Control to see engines and models.</p>}
        {models.error && <p className="text-[11px] text-rose-700">{models.error}</p>}
        <ul className="text-xs" data-testid="settings-engines">
          {catalog &&
            sortedEngines(catalog.engines).map((e) => (
              <li key={e.id} className="flex items-center gap-2 border-b border-ink/10 py-0.5">
                <span className={`h-2 w-2 rounded-full ${e.ready ? 'bg-emerald-500' : 'bg-stone-300'}`} aria-hidden />
                <span className="flex-1 truncate">{e.name}</span>
                <span className="text-[10px] text-stone-500">{e.models.length} models</span>
                <span
                  className={`flex items-center gap-0.5 text-[10px] ${e.images === false ? 'text-rose-700' : 'text-stone-600'}`}
                  title="Whether OpenMausBot reports that this engine accepts images"
                >
                  <ImageIcon size={10} /> {e.images === false ? 'no images' : e.images ? 'images' : '?'}
                </span>
                <span className="w-24 text-right text-[10px]">{e.ready ? 'Ready' : 'Setup required'}</span>
              </li>
            ))}
        </ul>
      </Section>
      <Section title="Bots">
        {status?.agents.map((a) => (
          <Row key={a.id} k={a.name}>
            {a.model ? (catalog ? selectionLabel(catalog, a.model) : `${a.model.engine}/${a.model.model}`) : 'Agent default'}
          </Row>
        )) ?? <p className="text-xs text-stone-500">—</p>}
        <p className="mt-1 text-[10px] text-stone-500">Change a bot’s model from its Live MausBot chat (applies in OpenMausBot at once).</p>
      </Section>
      <Section title="Harness">
        <Row k="Direct send">{onOff(lc?.sendEnabled)}</Row>
        <Row k="Results & file sync">{onOff(lc?.artifactSync)}</Row>
        <Row k="Open chat refresh">{lc ? `${lc.pollActiveMs / 1000} s` : '—'}</Row>
        <Row k="Bot list refresh">{lc ? `${Math.round(lc.discoveryMs / 60000)} min` : '—'}</Row>
        <p className="mt-1 text-[10px] text-stone-500">
          Images go only to engines that report image support. Documents are read by the bot’s engine from the office
          workspace on this computer. Set in <code>.env</code>: <code>MAUSBOT_SEND_ENABLED</code>, <code>MAUSBOT_ARTIFACT_SYNC</code>.
        </p>
      </Section>
    </>
  );
}

function Graphics() {
  const settings = useStore((s) => s.settings);
  const patch = useStore.getState().patchSettings;
  const check = (label: string, v: boolean, set: (v: boolean) => void, testId?: string) => (
    <label className="flex items-center gap-1 text-xs">
      <input type="checkbox" checked={v} onChange={(e) => set(e.target.checked)} data-testid={testId} /> {label}
    </label>
  );
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <Section title="Graphics">
      <div className="mb-1 flex gap-1">
        {(['low', 'medium', 'high'] as const).map((q) => (
          <button key={q} className={`btn capitalize ${settings.quality === q ? 'btn-active' : ''}`} onClick={() => patch({ quality: q })}>
            {q}
          </button>
        ))}
      </div>
      {check('Pixel-art rendering (low-res, nearest-neighbour)', settings.pixelArt, (v) => patch({ pixelArt: v }))}
      {check('Full-height interior walls', settings.walls === 'full', (v) => patch({ walls: v ? 'full' : 'cutaway' }))}
      {check('Allow camera rotation (right/middle drag or two-finger twist)', settings.enableRotate, (v) => patch({ enableRotate: v }))}
      {check('Show performance overlay', settings.showStats, (v) => patch({ showStats: v }), 'stats-toggle')}
      <label className="mt-1 flex items-center gap-2 text-xs">
        Max speech bubbles
        <input type="range" min={1} max={6} value={settings.maxBubbles} onChange={(e) => patch({ maxBubbles: Number(e.target.value) })} />
        {settings.maxBubbles}
      </label>
      <p className="mt-1 text-[10px] text-stone-500">
        Now: {perf.fps} FPS · {perf.calls} draw calls · {perf.triangles.toLocaleString()} triangles · {perf.geometries} geometries ·{' '}
        {perf.textures} textures
      </p>
    </Section>
  );
}

function Storage({ info, onChange }: { info?: SettingsInfo; onChange: () => void }) {
  const keep = useResults((r) => r.keep);
  const [draft, setDraft] = useState(String(keep));
  const [msg, setMsg] = useState<string>();
  const [sync, setSync] = useState<SyncStatus>();
  useEffect(() => setDraft(String(keep)), [keep]);
  useEffect(() => {
    resultsApi.syncStatus().then((r) => setSync(r.sync), () => undefined);
  }, []);
  const save = async () => {
    const n = Number(draft);
    if (!Number.isInteger(n) || n < 10) return setMsg('Enter a whole number of at least 10.');
    try {
      await resultsApi.setKeep(n);
      await useResults.getState().refresh();
      onChange();
      setMsg('Saved.');
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const st = info?.storage;
  return (
    <>
      <Section title="Results">
        <Row k="Results">{st?.results ?? '—'}</Row>
        <label className="flex items-center justify-between gap-2 border-b border-ink/10 py-0.5 text-xs">
          <span className="text-stone-600">Keep the newest (pinned are always kept)</span>
          <input
            className="field !min-h-0 w-20 !py-0 text-xs"
            inputMode="numeric"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => void save()}
            onKeyDown={(e) => e.key === 'Enter' && void save()}
            aria-label="Results to keep"
          />
        </label>
        {msg && <p className="text-[10px] text-stone-600">{msg}</p>}
        <div className="mt-1 flex gap-1">
          <a className="btn !text-[10px]" href={resultsApi.exportUrl('md')}>Export .md</a>
          <a className="btn !text-[10px]" href={resultsApi.exportUrl('zip')}>Export .zip (with files)</a>
        </div>
      </Section>
      <Section title="Artifacts">
        <Row k="Files">{st ? `${st.artifacts.count} (${st.artifacts.uploads} uploaded)` : '—'}</Row>
        <Row k="Size">{st ? fmtBytes(st.artifacts.bytes) : '—'}</Row>
        <Row k="Location">data/workspace/artifacts</Row>
        <Row k="Sync">
          {!sync?.enabled ? 'Off' : sync.running ? 'Syncing…' : sync.lastRunAt ? `Last ${ago(sync.lastRunAt)}` : 'Waiting for a finished turn'}
        </Row>
        {sync?.lastError && <Row k="Last sync error">{sync.lastError}</Row>}
        {!!sync?.skipped?.length && <Row k="Skipped files">{sync.skipped.at(-1)}</Row>}
        <p className="mt-1 text-[10px] text-stone-500">
          Files are served only to this office’s own page, by id, with their type checked. Only allowlisted types are
          kept (images, PDF, Office, text, code, data, ZIP; up to 25 MB each).
        </p>
      </Section>
      <Section title="Legacy data">
        {st?.legacyBackups.length ? (
          <p className="text-xs">
            Backed up before cleanup: {st.legacyBackups.map((b) => <code key={b} className="mr-1">data/backups/{b}</code>)}
          </p>
        ) : (
          <p className="text-xs text-stone-500">No legacy backup.</p>
        )}
      </Section>
    </>
  );
}
