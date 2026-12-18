import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Cpu, RefreshCw, Search } from 'lucide-react';
import {
  ACCESS_LABEL,
  EFFORT_LABEL,
  effortsFor,
  findEngine,
  fmtContext,
  selectionLabel,
  sortedEngines,
  type ModelAccess,
  type ModelCatalog,
  type ModelEngine,
  type ModelSelection,
} from '../../../shared/mausbotModels';

/**
 * Model picker in the layout of OpenMausBot's own: search, Cloud / API keys / Local rails, the models
 * grouped by engine (ready engines first, "Setup required" ones folded away), and a Reasoning effort
 * row for models that take one. Every option comes from the local OpenMausBot's `models --json`.
 */

type Rail = 'all' | ModelAccess;

export type ModelPickerProps = {
  catalog?: ModelCatalog;
  /** Undefined = the engine's default ("Agent default"), only offered when `allowDefault`. */
  value?: ModelSelection;
  onChange: (next: ModelSelection | undefined) => void;
  allowDefault?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  loadError?: string;
  disabled?: boolean;
  /** Prefix for data-testid attributes. */
  testId?: string;
  /** Accessible name for the trigger button. */
  label?: string;
};

const RAILS: Rail[] = ['all', 'cloud', 'api', 'local'];

function ago(iso?: string) {
  if (!iso) return undefined;
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

export function ModelPicker({
  catalog,
  value,
  onChange,
  allowDefault,
  refreshing,
  onRefresh,
  loadError,
  disabled,
  testId = 'model-picker',
  label = 'Choose model',
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [rail, setRail] = useState<Rail>('all');
  const [showSetup, setShowSetup] = useState(false);
  const root = useRef<HTMLFieldSetElement>(null);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    // Long lists (OpenMausBot can offer 150+ models): start at the current choice.
    root.current
      ?.querySelector('[role="option"][aria-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest' });
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const engines = useMemo(() => sortedEngines(catalog?.engines ?? []), [catalog]);
  const q = query.trim().toLowerCase();
  const visible = useMemo(
    () =>
      engines
        .filter((e) => rail === 'all' || e.access === rail)
        .map((e) => ({
          engine: e,
          models: q
            ? e.models.filter(
                (m) =>
                  m.label.toLowerCase().includes(q) ||
                  m.id.toLowerCase().includes(q) ||
                  e.name.toLowerCase().includes(q),
              )
            : e.models,
        }))
        .filter((g) => g.models.length > 0),
    [engines, rail, q],
  );
  const ready = visible.filter((g) => g.engine.ready);
  const setup = visible.filter((g) => !g.engine.ready);
  const readyCount = (r: Rail) =>
    engines
      .filter((e) => e.ready && (r === 'all' || e.access === r))
      .reduce((n, e) => n + e.models.length, 0);

  const efforts = value ? effortsFor(catalog ?? { engines: [] }, value.engine, value.model) : [];
  const current = value
    ? selectionLabel(catalog ?? { engines: [] }, value)
    : allowDefault
      ? 'Agent default'
      : 'Choose a model';
  const currentEngine = value ? findEngine(catalog ?? { engines: [] }, value.engine) : undefined;
  const stale = value && catalog && currentEngine && !currentEngine.ready;

  const pick = (engine: ModelEngine, model: string) => {
    // Keep the effort when the new model accepts it; otherwise fall back to the provider's default.
    const allowed = effortsFor(catalog ?? { engines: [] }, engine.id, model);
    const effort = value?.effort && allowed.includes(value.effort) ? value.effort : undefined;
    onChange({ engine: engine.id, model, ...(effort ? { effort } : {}) });
    setOpen(false);
  };

  const group = (g: { engine: ModelEngine; models: ModelEngine['models'] }) => (
    <div key={g.engine.id} role="group" aria-label={g.engine.name} data-testid={`${testId}-engine`}>
      <div className="sticky top-0 z-[1] flex items-center gap-1.5 bg-cream px-2 pb-0.5 pt-1.5 text-[10px]">
        <Cpu size={11} className="shrink-0 text-wood-dark" aria-hidden />
        <span className="font-bold">{g.engine.name}</span>
        <span className="text-stone-500">{ACCESS_LABEL[g.engine.access]}</span>
        <span
          className={`chip ml-auto ${g.engine.ready ? 'bg-emerald-200 text-emerald-900' : 'bg-stone-200 text-stone-600'}`}
        >
          {g.engine.ready ? 'Ready' : 'Setup required'}
        </span>
      </div>
      {g.models.map((m) => {
        const selected = value?.engine === g.engine.id && value.model === m.id;
        const ctx = fmtContext(m.contextWindow);
        return (
          <button
            key={m.id}
            type="button"
            role="option"
            aria-selected={selected}
            disabled={!g.engine.ready}
            onClick={() => pick(g.engine, m.id)}
            title={`${g.engine.id}/${m.id}`}
            className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs enabled:hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50 ${selected ? 'bg-amber-100 font-bold' : ''}`}
            data-testid={`${testId}-option`}
            data-model={`${g.engine.id}/${m.id}`}
          >
            <span className="min-w-0 flex-1 truncate">{m.label}</span>
            {g.engine.defaultModel === m.id && (
              <span className="chip bg-sky-100 text-sky-900">Default</span>
            )}
            {m.custom && <span className="chip bg-violet-100 text-violet-900">Own</span>}
            {ctx && <span className="text-[10px] text-stone-500">{ctx}</span>}
            <Check
              size={12}
              className={selected ? 'shrink-0 text-emerald-700' : 'invisible shrink-0'}
              aria-hidden
            />
          </button>
        );
      })}
    </div>
  );

  return (
    <fieldset disabled={disabled} ref={root} className="relative min-w-0" data-testid={testId} data-picker-open={open || undefined}>
      <button
        type="button"
        className="field flex w-full items-center gap-1.5 text-left !text-xs"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${current}`}
        onClick={() => setOpen((o) => !o)}
        data-testid={`${testId}-trigger`}
      >
        <Cpu size={12} className="shrink-0 text-wood-dark" aria-hidden />
        <span className="min-w-0 flex-1 truncate" data-testid={`${testId}-current`}>
          {current}
        </span>
        {stale && <span className="chip bg-amber-200 text-amber-900">Not connected</span>}
        <ChevronDown size={12} className="shrink-0" aria-hidden />
      </button>

      {open && (
        <div
          className="panel mt-1 flex max-h-[min(380px,55dvh)] flex-col overflow-hidden !p-0 text-xs"
          data-testid={`${testId}-panel`}
        >
          <div className="flex items-center gap-1.5 border-b-2 border-ink/10 px-2 py-1.5">
            <span className="font-bold">Choose model</span>
            <span className="text-[10px] text-stone-500">
              {readyCount('all')} available
            </span>
            {onRefresh && (
              <button
                type="button"
                className="ml-auto flex h-6 w-6 items-center justify-center rounded-full hover:bg-amber-100 disabled:cursor-wait"
                onClick={onRefresh}
                disabled={refreshing}
                title="Refresh models from OpenMausBot"
                aria-label="Refresh models from OpenMausBot"
                data-testid={`${testId}-refresh`}
              >
                <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
              </button>
            )}
          </div>
          <label className="mx-2 mt-1.5 flex items-center gap-1 rounded-md bg-white px-2 py-1 ring-1 ring-ink/15 focus-within:ring-2 focus-within:ring-amber-400">
            <Search size={12} className="text-stone-500" aria-hidden />
            <input
              ref={search}
              className="w-full bg-transparent text-xs outline-none"
              placeholder="Search models"
              aria-label="Search models"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              data-testid={`${testId}-search`}
            />
          </label>
          <div className="flex gap-1 px-2 py-1.5" role="tablist" aria-label="Model source">
            {RAILS.map((r) => (
              <button
                key={r}
                type="button"
                role="tab"
                aria-selected={rail === r}
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${rail === r ? 'bg-ink text-cream' : 'bg-stone-200 text-stone-700 hover:bg-stone-300'}`}
                onClick={() => setRail(r)}
                data-testid={`${testId}-rail-${r}`}
              >
                {r === 'all' ? 'All' : ACCESS_LABEL[r]} · {readyCount(r)}
              </button>
            ))}
          </div>

          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-1 pb-1" role="listbox" aria-label="Models">
            {allowDefault && !q && (
              <button
                type="button"
                role="option"
                aria-selected={!value}
                onClick={() => {
                  onChange(undefined);
                  setOpen(false);
                }}
                className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs hover:bg-amber-100 ${!value ? 'bg-amber-100 font-bold' : ''}`}
                data-testid={`${testId}-default`}
              >
                <span className="flex-1">
                  Agent default
                  <span className="block text-[10px] font-normal text-stone-500">
                    OpenMausBot uses its default model for new bots.
                  </span>
                </span>
                <Check size={12} className={!value ? 'text-emerald-700' : 'invisible'} aria-hidden />
              </button>
            )}
            {!catalog && !loadError && (
              <p className="px-2 py-4 text-center text-stone-500">Loading models from OpenMausBot…</p>
            )}
            {catalog && engines.length === 0 && (
              <p className="px-2 py-4 text-center text-stone-500" data-testid={`${testId}-empty`}>
                No model providers are available.
              </p>
            )}
            {catalog && engines.length > 0 && visible.length === 0 && (
              <p className="px-2 py-4 text-center text-stone-500">
                {q ? `Nothing matches “${query.trim()}”` : 'No models in this group.'}
              </p>
            )}
            {ready.map(group)}
            {setup.length > 0 && (
              <>
                <button
                  type="button"
                  className="mt-1 flex w-full items-center gap-1 px-2 py-1 text-left text-[10px] font-bold text-stone-600 hover:text-ink"
                  aria-expanded={showSetup || !!q}
                  onClick={() => setShowSetup((s) => !s)}
                  data-testid={`${testId}-setup-toggle`}
                >
                  {showSetup || q ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  Setup required · {setup.length} engine{setup.length === 1 ? '' : 's'}
                </button>
                {(showSetup || !!q) && (
                  <>
                    <p className="px-2 pb-1 text-[10px] text-stone-500">
                      Connect these in OpenMausBot (Settings → Engines); they appear here once ready.
                    </p>
                    {setup.map(group)}
                  </>
                )}
              </>
            )}
          </div>

          {value && efforts.length > 0 && (
            <div className="border-t-2 border-ink/10 px-2 py-1.5" data-testid={`${testId}-effort`}>
              <div className="mb-1 text-[10px] font-bold">Reasoning effort</div>
              <div className="flex flex-wrap gap-1">
                {[undefined, ...efforts].map((e) => (
                  <button
                    key={e ?? 'default'}
                    type="button"
                    aria-pressed={value.effort === e}
                    title={e ? undefined : 'Send no effort level and let the provider decide'}
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${value.effort === e ? 'bg-amber-400 text-ink' : 'bg-stone-200 text-stone-700 hover:bg-stone-300'}`}
                    onClick={() => {
                      const { effort: _drop, ...rest } = value;
                      void _drop;
                      onChange(e ? { ...rest, effort: e } : rest);
                    }}
                    data-testid={`${testId}-effort-${e ?? 'default'}`}
                  >
                    {e ? (EFFORT_LABEL[e] ?? e) : 'Default'}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="border-t-2 border-ink/10 px-2 py-1 text-[10px] text-stone-500">
            From your local OpenMausBot
            {catalog?.fetchedAt && ` · updated ${ago(catalog.fetchedAt)}`}
            {(catalog?.error || loadError) && (
              <span className="block font-bold text-rose-700" role="alert">
                {catalog?.error ?? loadError}
              </span>
            )}
          </div>
        </div>
      )}
    </fieldset>
  );
}
