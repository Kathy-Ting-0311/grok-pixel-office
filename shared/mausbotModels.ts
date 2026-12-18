// OpenMausBot model catalog: the engines connected to the local OpenMausBot and the models each offers,
// as read from `openmausbot models --json`. Pure functions, shared by the backend, the UI and the tests.

/** Where an engine runs, mirroring OpenMausBot's own picker rails (Cloud / API keys / Local). */
export type ModelAccess = 'cloud' | 'api' | 'local';

export type ModelOption = {
  id: string;
  label: string;
  contextWindow?: number;
  /** Reasoning effort levels this model accepts (e.g. low…max). */
  effortLevels?: string[];
  /** A model the engine reports from its own config rather than a built-in list. */
  custom?: boolean;
};

export type ModelEngine = {
  /** OpenMausBot instance id, the INSTANCE in INSTANCE/MODEL. */
  id: string;
  name: string;
  access: ModelAccess;
  /** `snapshot.state === "available"`: connected and usable now. */
  ready: boolean;
  defaultModel?: string;
  /** Engine-wide effort levels, used when a model lists none of its own. */
  effortLevels?: string[];
  /** `capabilities.images`: the engine accepts image input. Absent means OpenMausBot did not say. */
  images?: boolean;
  models: ModelOption[];
};

export type ModelCatalog = {
  engines: ModelEngine[];
  /** Bumped every time the catalog read from OpenMausBot differs from the previous one. */
  rev: number;
  fetchedAt?: string;
  /** Set when the last refresh failed; `engines` then still holds the last good list. */
  error?: string;
};

/** A bot's model, as OpenMausBot stores it (`modelSelection`). */
export type ModelSelection = { engine: string; model: string; effort?: string };

/** Every effort level OpenMausBot accepts, low to high. */
export const EFFORT_LEVELS = ['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export const EFFORT_LABEL: Record<string, string> = {
  none: 'None',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
};

export const ACCESS_LABEL: Record<ModelAccess, string> = {
  cloud: 'Cloud',
  api: 'API keys',
  local: 'Local',
};

const ENGINE_ID = /^[A-Za-z0-9_.-]{1,64}$/;
// Model ids may carry "/", ":", "+" or "@" (e.g. "kimi-code/k3", "auto:anthropic/x", "gpt-6.2-sol+priority").
const MODEL_ID = /^[A-Za-z0-9_.][A-Za-z0-9_.:+@/[\]-]{0,199}$/;

/** True when the pair is safe to pass to the CLI as one `--model INSTANCE/MODEL` argument. */
export function wellFormed(engine: string, model: string): boolean {
  return ENGINE_ID.test(engine) && MODEL_ID.test(model);
}

/** "INSTANCE/MODEL" for the CLI. */
export const modelRef = (s: { engine: string; model: string }) => `${s.engine}/${s.model}`;

/** Splits "INSTANCE/MODEL" at the FIRST slash, as the CLI does (the model id may hold more slashes). */
export function parseModelRef(ref: string): { engine: string; model: string } | undefined {
  const i = ref.indexOf('/');
  if (i <= 0 || i === ref.length - 1) return undefined;
  const out = { engine: ref.slice(0, i), model: ref.slice(i + 1) };
  return wellFormed(out.engine, out.model) ? out : undefined;
}

const str = (v: unknown, max = 200) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
const levels = (v: unknown) =>
  Array.isArray(v)
    ? v.filter((x): x is string => typeof x === 'string' && (EFFORT_LEVELS as readonly string[]).includes(x))
    : undefined;

const accessOf = (v: unknown): ModelAccess =>
  v === 'api' ? 'api' : v === 'custom' ? 'local' : 'cloud';

/**
 * Turns `openmausbot models --json` into engines. Loose on purpose: unknown fields are ignored, a
 * malformed engine or model is skipped (and counted), never fatal.
 */
export function normalizeModels(doc: unknown): { engines: ModelEngine[]; skipped: number } {
  const instances = (doc as { instances?: unknown } | undefined)?.instances;
  if (!Array.isArray(instances)) throw new Error('The models list from OpenMausBot is not readable.');
  const engines: ModelEngine[] = [];
  let skipped = 0;
  const seen = new Set<string>();
  for (const raw of instances) {
    const i = raw as Record<string, unknown>;
    const id = str(i?.instanceId, 64);
    if (!id || !ENGINE_ID.test(id) || seen.has(id)) {
      skipped++;
      continue;
    }
    seen.add(id);
    const m = (i.models ?? {}) as { default?: unknown; options?: unknown };
    const models: ModelOption[] = [];
    const ids = new Set<string>();
    for (const o of Array.isArray(m.options) ? m.options : []) {
      const r = o as Record<string, unknown>;
      const mid = str(r?.id);
      if (!mid || !MODEL_ID.test(mid) || ids.has(mid)) {
        skipped++;
        continue;
      }
      ids.add(mid);
      const eff = levels(r.effortLevels);
      models.push({
        id: mid,
        label: str(r.label) ?? mid,
        ...(typeof r.contextWindow === 'number' && r.contextWindow > 0
          ? { contextWindow: r.contextWindow }
          : {}),
        ...(eff?.length ? { effortLevels: eff } : {}),
        ...(r.custom === true ? { custom: true } : {}),
      });
    }
    const caps = (i.capabilities ?? {}) as { effortLevels?: unknown; images?: unknown };
    const engineEff = levels(caps.effortLevels);
    const def = str(m.default);
    engines.push({
      id,
      name: str(i.displayName, 80) ?? id,
      access: accessOf(i.access),
      ready: (i.snapshot as { state?: unknown } | undefined)?.state === 'available',
      ...(def && ids.has(def) ? { defaultModel: def } : {}),
      ...(engineEff?.length ? { effortLevels: engineEff } : {}),
      ...(typeof caps.images === 'boolean' ? { images: caps.images } : {}),
      models,
    });
  }
  return { engines, skipped };
}

/** A stable key for change detection (order-insensitive between engines). */
export function catalogKey(engines: ModelEngine[]): string {
  return JSON.stringify([...engines].sort((a, b) => a.id.localeCompare(b.id)));
}

export function findEngine(c: Pick<ModelCatalog, 'engines'>, engine: string) {
  return c.engines.find((e) => e.id === engine);
}
export function findModel(c: Pick<ModelCatalog, 'engines'>, engine: string, model: string) {
  return findEngine(c, engine)?.models.find((m) => m.id === model);
}

/** The effort levels a model accepts (its own list, else its engine's). Empty: no effort choice. */
export function effortsFor(c: Pick<ModelCatalog, 'engines'>, engine: string, model: string) {
  const e = findEngine(c, engine);
  return findModel(c, engine, model)?.effortLevels ?? e?.effortLevels ?? [];
}

/** Why a selection can't be applied, or undefined when it can. Checked against the current catalog. */
export function selectionError(
  c: Pick<ModelCatalog, 'engines'>,
  s: ModelSelection,
): string | undefined {
  if (!wellFormed(s.engine, s.model)) return 'That is not a valid model.';
  const e = findEngine(c, s.engine);
  if (!e) return `OpenMausBot has no engine "${s.engine}".`;
  if (!e.ready) return `${e.name} is not set up in OpenMausBot yet.`;
  if (!e.models.some((m) => m.id === s.model))
    return `${e.name} does not offer "${s.model}". Refresh the model list.`;
  if (s.effort !== undefined && !effortsFor(c, s.engine, s.model).includes(s.effort))
    return `${s.effort} effort is not available for this model.`;
  return undefined;
}

/** "Codex · GPT-6.2-Sol · High". Falls back to raw ids when the catalog does not know the model. */
export function selectionLabel(c: Pick<ModelCatalog, 'engines'>, s: ModelSelection): string {
  const e = findEngine(c, s.engine);
  const m = findModel(c, s.engine, s.model);
  const parts = [e?.name ?? s.engine, m?.label ?? s.model];
  if (s.effort) parts.push(EFFORT_LABEL[s.effort] ?? s.effort);
  return parts.join(' · ');
}

/** "200K" / "1M" for a context window. */
export function fmtContext(n?: number): string | undefined {
  if (!n) return undefined;
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  return `${Math.round(n / 1000)}K`;
}

/** Ready engines first (catalog order kept within each group). */
export function sortedEngines(engines: ModelEngine[]): ModelEngine[] {
  return [...engines.filter((e) => e.ready), ...engines.filter((e) => !e.ready)];
}
