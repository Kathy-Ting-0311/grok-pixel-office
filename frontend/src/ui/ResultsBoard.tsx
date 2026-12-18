import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Download, FileArchive, FileDown, LayoutGrid, List, Paperclip, RefreshCw, Star, Trash2, X } from 'lucide-react';
import type { ResultStatus, ResultType } from '../../../shared/results';
import { botById } from '../../../shared/roster';
import { artifactsApi, resultsApi, type ResultEntry } from '../api';
import { useStore } from '../store';
import { ThinkingDots } from '../live/ThinkingDots';
import { ArtifactGallery } from './Artifacts';
import { fmtTime } from './common';
import { CopyButton, Markdown } from './Markdown';
import { useResults } from './results';
import { BotAvatar } from './BotAvatar';

/**
 * Results workspace: one entry per real OpenMausBot turn (request → reply + files), synced by the server
 * from the conversation itself. Search, filters, list or grid, preview, copy, download, pin and delete.
 */

const statusCls: Record<ResultStatus, string> = {
  running: 'bg-amber-200 text-amber-900',
  done: 'bg-emerald-200 text-emerald-900',
  failed: 'bg-rose-200 text-rose-900',
  cancelled: 'bg-stone-200 text-stone-700',
};
const ROW = 52;
const dateOf = (iso: string) => new Date(iso).toLocaleDateString('sv');
const fmtWhen = (iso: string) =>
  dateOf(iso) === dateOf(new Date().toISOString())
    ? fmtTime(iso)
    : new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const colorOf = (r: ResultEntry) => (r.agent ? botById(r.agent)?.color : undefined) ?? '#a8a29e';

function StatusChip({ s }: { s: ResultStatus }) {
  return <span className={`chip !px-1 !py-0 !text-[9px] ${statusCls[s]}`}>{s}</span>;
}

/** A virtualized list: only the rows in view (plus a few) are rendered. */
function ResultList({ items, selected, onPick }: { items: ResultEntry[]; selected?: number; onPick: (id: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(400);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const first = Math.max(0, Math.floor(top / ROW) - 4);
  const last = Math.min(items.length, Math.ceil((top + height) / ROW) + 4);
  return (
    <div
      ref={ref}
      className="scroll-thin h-full overflow-y-auto"
      onScroll={(e) => setTop(e.currentTarget.scrollTop)}
      role="listbox"
      aria-label="Results"
      data-testid="results-list"
    >
      <div style={{ height: items.length * ROW, position: 'relative' }}>
        {items.slice(first, last).map((r, i) => (
          <button
            key={r.id}
            role="option"
            aria-selected={selected === r.id}
            onClick={() => onPick(r.id)}
            className={`absolute left-0 right-0 flex flex-col justify-center gap-0.5 border-b border-ink/10 px-2 text-left text-xs ${selected === r.id ? 'bg-amber-100' : 'hover:bg-paper'}`}
            style={{ top: (first + i) * ROW, height: ROW }}
            data-testid={`result-row-${r.id}`}
          >
            <span className="flex min-w-0 items-center gap-1">
              {!r.read && <span className="h-2 w-2 shrink-0 rounded-full bg-sky-500" aria-label="Unread" data-testid="unread-dot" />}
              {r.pinned && <Star size={10} className="shrink-0 fill-amber-400 text-amber-500" aria-label="Pinned" />}
              <span className="truncate font-bold">{r.title}</span>
            </span>
            <span className="flex items-center gap-1 text-[10px] text-stone-500">
              <span className="flex items-center gap-0.5 rounded-full bg-paper pr-1">
                <BotAvatar id={r.botId} size={14} className="!border" />
                {r.botName}
              </span>
              {r.roomId && <span title="Posted in a group chat">in #{r.roomName ?? 'group chat'}</span>}
              <StatusChip s={r.status} />
              <span>{r.type}</span>
              {r.artifacts > 0 && (
                <span className="flex items-center">
                  <Paperclip size={9} />
                  {r.artifacts}
                </span>
              )}
              <span className="ml-auto">{fmtWhen(r.time)}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function ResultGrid({ items, selected, onPick }: { items: ResultEntry[]; selected?: number; onPick: (id: number) => void }) {
  return (
    <div className="scroll-thin grid h-full auto-rows-min grid-cols-2 gap-2 overflow-y-auto p-2 md:grid-cols-3" role="listbox" aria-label="Results" data-testid="results-grid">
      {items.map((r) => (
        <button
          key={r.id}
          role="option"
          aria-selected={selected === r.id}
          onClick={() => onPick(r.id)}
          className={`flex flex-col overflow-hidden rounded-lg border-2 text-left text-[11px] ${selected === r.id ? 'border-amber-500' : 'border-ink/15 hover:border-ink/40'}`}
          data-testid={`result-card-${r.id}`}
        >
          <span className="grid h-24 place-items-center bg-paper">
            {r.thumb ? (
              <img src={artifactsApi.fileUrl(r.thumb)} alt="" loading="lazy" className="h-full w-full object-cover" />
            ) : r.status === 'running' ? (
              <ThinkingDots compact />
            ) : (
              <span className="px-2 text-center text-[10px] text-stone-500">{r.artifacts ? `${r.artifacts} file${r.artifacts > 1 ? 's' : ''}` : r.type}</span>
            )}
          </span>
          <span className="flex items-center gap-1 px-1.5 pt-1">
            {!r.read && <span className="h-2 w-2 shrink-0 rounded-full bg-sky-500" aria-label="Unread" />}
            {r.pinned && <Star size={10} className="shrink-0 fill-amber-400 text-amber-500" aria-label="Pinned" />}
            <span className="truncate font-bold">{r.title}</span>
          </span>
          <span className="flex items-center gap-1 px-1.5 pb-1 text-[10px] text-stone-500">
            <span className="truncate">{r.botName}{r.roomId ? ` · #${r.roomName ?? 'group chat'}` : ''}</span>
            <StatusChip s={r.status} />
            <span className="ml-auto">{fmtWhen(r.time)}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

function ResultDetail({ id, onBack }: { id: number; onBack: () => void }) {
  const rec = useResults((s) => s.records[id]);
  const entry = useResults((s) => s.entries.find((e) => e.id === id));
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = entry?.status;
  useEffect(() => {
    setConfirm(false);
    setError(null);
    void useResults.getState().load(id);
    useResults.getState().markRead(id);
  }, [id, status, entry?.artifacts]);
  if (!entry) return <p className="p-3 text-xs text-stone-500">This result was deleted.</p>;
  const act = async (fn: () => Promise<unknown>, after?: () => void) => {
    setError(null);
    try {
      await fn();
      after?.();
      await useResults.getState().refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const small = 'btn !min-h-0 !px-1.5 !py-0.5 !text-[10px]';
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="result-detail">
      <div className="flex flex-wrap items-center gap-1 border-b-2 border-ink/15 px-3 py-2">
        <button className="btn !px-1 sm:!hidden" onClick={onBack} aria-label="Back to list">
          <ArrowLeft size={12} />
        </button>
        <span className="h-5 w-5 shrink-0 rounded border-2 border-ink" style={{ background: colorOf(entry) }} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-extrabold">{entry.title}</div>
          <div className="flex flex-wrap items-center gap-1 text-[10px] text-stone-600">
            <StatusChip s={entry.status} />
            <span className="truncate">
              {entry.botName}{entry.roomId ? ` in #${entry.roomName ?? 'group chat'}` : ''} · {new Date(rec?.created_at ?? entry.time).toLocaleString()}
              {rec?.finished_at && ` → ${new Date(rec.finished_at).toLocaleTimeString()}`}
            </span>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1 border-b border-ink/10 px-3 py-1.5">
        {rec?.output && <CopyButton text={rec.output} label="Copy reply" />}
        <a className={small} href={resultsApi.downloadUrl(id)} data-testid="result-download">
          <Download size={11} /> Download .md
        </a>
        <button
          className={`${small} ${entry.pinned ? 'btn-active' : ''}`}
          onClick={() => act(() => resultsApi.patch(id, { pinned: !entry.pinned }))}
          aria-pressed={entry.pinned}
          data-testid="result-pin"
        >
          <Star size={11} /> {entry.pinned ? 'Pinned' : 'Pin'}
        </button>
        {confirm ? (
          <span className="flex items-center gap-1 text-[10px] font-bold text-rose-800">
            Delete this result and its unpinned files?
            <button className={small} onClick={() => act(() => resultsApi.remove(id), onBack)} data-testid="result-delete-yes">
              Delete
            </button>
            <button className={small} onClick={() => setConfirm(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button className={small} onClick={() => setConfirm(true)} data-testid="result-delete">
            <Trash2 size={11} /> Delete
          </button>
        )}
      </div>
      {error && (
        <p className="px-3 pt-1 text-[11px] font-bold text-rose-700" role="alert">
          {error}
        </p>
      )}
      <div className="scroll-thin min-h-0 flex-1 overflow-auto px-3 py-2">
        {rec ? (
          <>
            {rec.request && (
              <p className="mb-2 whitespace-pre-wrap rounded bg-amber-50 px-2 py-1 text-[11px] text-stone-700" data-testid="result-request">
                <b>Request:</b> {rec.request}
              </p>
            )}
            {rec.status === 'running' && !rec.output ? (
              <div className="flex items-center gap-2 text-xs text-stone-600">
                <ThinkingDots compact /> Working in OpenMausBot…
              </div>
            ) : rec.output ? (
              <div className="text-xs" data-testid="result-output">
                {rec.output_type === 'markdown' ? <Markdown text={rec.output} /> : <p className="whitespace-pre-wrap break-words">{rec.output}</p>}
              </div>
            ) : (
              rec.error && <p className="text-xs text-rose-800">{rec.error}</p>
            )}
            {rec.status === 'failed' && rec.output && rec.error && <p className="mt-1 text-[11px] text-rose-800">{rec.error}</p>}
            {rec.artifacts.length > 0 && (
              <div className="mt-2">
                <h4 className="panel-title mb-1">Files</h4>
                <ArtifactGallery items={rec.artifacts} />
              </div>
            )}
            {rec.artifactIds.length > rec.artifacts.length && (
              <p className="mt-1 text-[10px] text-stone-500">{rec.artifactIds.length - rec.artifacts.length} file(s) were deleted.</p>
            )}
            <p className="mt-3 text-[9px] text-stone-400">
              OpenMausBot task {rec.taskId} · message {rec.requestId}
            </p>
          </>
        ) : (
          <p className="text-xs text-stone-500">Loading…</p>
        )}
      </div>
    </div>
  );
}

export function ResultsBoard() {
  const entries = useResults((s) => s.entries);
  const loadError = useResults((s) => s.error);
  const selected = useResults((s) => s.selected);
  const [q, setQ] = useState('');
  const [bot, setBot] = useState('');
  const [status, setStatus] = useState<'' | ResultStatus>('');
  const [type, setType] = useState<'' | ResultType>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [view, setView] = useState<'list' | 'grid'>(() => (localStorage.getItem('pixel-office:results-view') === 'grid' ? 'grid' : 'list'));
  const [syncing, setSyncing] = useState(false);
  const [mobileDetail, setMobileDetail] = useState(selected !== undefined);
  const close = () => useStore.getState().openModal(null);
  useEffect(() => void useResults.getState().refresh(), []);
  useEffect(() => localStorage.setItem('pixel-office:results-view', view), [view]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[data-viewer-open]')) {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  const bots = useMemo(
    () => [...new Map(entries.map((e) => [e.botId, e.botName])).entries()].sort((a, b) => a[1].localeCompare(b[1])),
    [entries],
  );
  const items = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return entries
      .filter(
        (r) =>
          (!needle || r.title.toLowerCase().includes(needle) || r.botName.toLowerCase().includes(needle)) &&
          (!bot || r.botId === bot) &&
          (!status || r.status === status) &&
          (!type || r.type === type) &&
          (!from || dateOf(r.time) >= from) &&
          (!to || dateOf(r.time) <= to),
      )
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || Date.parse(b.time) - Date.parse(a.time) || b.id - a.id);
  }, [entries, q, bot, status, type, from, to]);
  useEffect(() => {
    if (selected === undefined && items.length && !window.matchMedia('(max-width: 639px)').matches)
      useResults.setState({ selected: items[0].id });
  }, [selected, items]);
  const pick = (id: number) => {
    useResults.setState({ selected: id });
    setMobileDetail(true);
  };
  const unread = entries.filter((e) => !e.read).length;
  const syncNow = async () => {
    const targets = bot ? [bot] : bots.map(([id]) => id);
    if (!targets.length) return useStore.getState().toast('Open a bot’s chat first: its conversation is synced from there.', 'warn');
    setSyncing(true);
    try {
      for (const id of targets) await resultsApi.sync(id).catch(() => undefined);
      await useResults.getState().refresh();
    } finally {
      setSyncing(false);
    }
  };
  const small = 'btn !min-h-0 !px-1.5 !py-0.5 !text-[10px]';

  return (
    <div
      className="absolute inset-0 z-40 flex items-center justify-center bg-ink/40 p-1 sm:p-3"
      onPointerDown={(e) => e.target === e.currentTarget && close()}
      role="dialog"
      aria-label="Results"
      data-testid="results-board"
    >
      <div className="panel flex h-full max-h-[94%] w-full max-w-6xl flex-col overflow-hidden sm:max-h-[90vh]">
        <div className="flex flex-wrap items-center gap-1 border-b-2 border-ink/80 bg-paper px-3 py-1.5">
          <h2 className="mr-1 text-sm font-extrabold">Results</h2>
          <span className="text-[10px] text-stone-600">
            {entries.length} task{entries.length === 1 ? '' : 's'}
            {unread ? ` · ${unread} unread` : ''}
          </span>
          <span className="ml-auto flex items-center gap-1">
            <button className={small} disabled={syncing} onClick={() => void syncNow()} title="Read the latest from OpenMausBot now" data-testid="results-sync">
              <RefreshCw size={11} className={syncing ? 'animate-spin' : ''} /> Sync
            </button>
            <span className="flex overflow-hidden rounded border-2 border-ink" role="group" aria-label="View">
              <button className={`px-1.5 py-0.5 ${view === 'list' ? 'bg-ink text-cream' : 'bg-white'}`} onClick={() => setView('list')} aria-pressed={view === 'list'} aria-label="List view" data-testid="results-view-list">
                <List size={12} />
              </button>
              <button className={`px-1.5 py-0.5 ${view === 'grid' ? 'bg-ink text-cream' : 'bg-white'}`} onClick={() => setView('grid')} aria-pressed={view === 'grid'} aria-label="Grid view" data-testid="results-view-grid">
                <LayoutGrid size={12} />
              </button>
            </span>
            <a className={small} href={resultsApi.exportUrl('md')}>
              <FileDown size={11} /> .md
            </a>
            <a className={small} href={resultsApi.exportUrl('zip')} data-testid="export-zip">
              <FileArchive size={11} /> .zip
            </a>
            <button className="btn !px-1.5" onClick={close} aria-label="Close" data-testid="results-close">
              <X size={14} />
            </button>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1 border-b border-ink/15 px-2 py-1" data-testid="results-filters">
          <input
            className="field !min-h-0 min-w-0 flex-1 basis-32 !py-0.5 text-xs"
            placeholder="Search tasks or bots"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search results"
            data-testid="results-search"
          />
          <select className="field !min-h-0 !py-0.5 text-xs" value={bot} onChange={(e) => setBot(e.target.value)} aria-label="Bot filter" data-testid="results-bot">
            <option value="">All bots</option>
            {bots.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <select className="field !min-h-0 !py-0.5 text-xs" value={status} onChange={(e) => setStatus(e.target.value as ResultStatus | '')} aria-label="Status filter" data-testid="results-status">
            <option value="">Any status</option>
            <option value="running">Running</option>
            <option value="done">Done</option>
            <option value="failed">Failed</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <select className="field !min-h-0 !py-0.5 text-xs" value={type} onChange={(e) => setType(e.target.value as ResultType | '')} aria-label="Type filter" data-testid="results-type">
            <option value="">Any type</option>
            <option value="image">With images</option>
            <option value="file">With files</option>
            <option value="markdown">Markdown</option>
            <option value="text">Text</option>
          </select>
          <input type="date" className="field !min-h-0 !py-0.5 text-xs" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
          <input type="date" className="field !min-h-0 !py-0.5 text-xs" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
        </div>
        {loadError && (
          <p className="px-3 py-1 text-[11px] font-bold text-rose-700" role="alert">
            {loadError}
          </p>
        )}
        <div className={`grid min-h-0 flex-1 grid-cols-1 ${view === 'grid' ? 'sm:grid-cols-[minmax(320px,1.2fr)_1fr]' : 'sm:grid-cols-[minmax(240px,320px)_1fr]'}`}>
          <div className={`min-h-0 overflow-y-auto border-ink/15 sm:border-r-2 ${mobileDetail ? 'max-sm:hidden' : ''}`}>
            {items.length === 0 ? (
              <p className="p-3 text-xs text-stone-500" data-testid="results-empty">
                {entries.length ? 'No results match.' : 'Finished OpenMausBot tasks appear here automatically, with the files bots send.'}
              </p>
            ) : view === 'grid' ? (
              <ResultGrid items={items} selected={selected} onPick={pick} />
            ) : (
              <ResultList items={items} selected={selected} onPick={pick} />
            )}
          </div>
          <div className={`min-h-0 ${mobileDetail ? '' : 'max-sm:hidden'}`}>
            {selected !== undefined ? (
              <ResultDetail id={selected} onBack={() => setMobileDetail(false)} />
            ) : (
              <p className="p-3 text-xs text-stone-500">Pick a result.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
