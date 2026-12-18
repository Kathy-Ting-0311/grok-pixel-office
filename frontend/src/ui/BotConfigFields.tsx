import { Plus, Trash2 } from 'lucide-react';
import { COMPUTERS, LIMITS, type BotConfig, type TemplateSkill } from '../../../shared/quickCreate';
import { modelRef, parseModelRef, type ModelSelection } from '../../../shared/mausbotModels';
import { ModelPicker } from '../live/ModelPicker';
import { useModelCatalog } from '../live/models';
import { useWorkspace } from '../live/workspace';

const COMPUTER_HINT: Record<(typeof COMPUTERS)[number], string> = {
  auto: 'OpenMausBot chooses (may ask)',
  local: 'This computer (the OpenMausBot app must be open here)',
  browser: 'Its own browser',
  vm: 'A virtual machine',
  cloud: 'A cloud desktop',
  off: 'No computer: chat only',
};

/** ModelSelection ⇄ the `ENGINE/MODEL` + effort a template or team file stores. */
export const selectionOfConfig = (c: BotConfig): ModelSelection | undefined => {
  const r = c.model ? parseModelRef(c.model) : undefined;
  return r ? { ...r, ...(c.effort ? { effort: c.effort } : {}) } : undefined;
};

/**
 * The fields a bot is made of (shared by New Bot and Templates): role, department, harness (engine) and
 * model, computer, system prompt (OpenMausBot "soul"), description and skills.
 */
export function BotConfigFields({
  value,
  onChange,
  disabled,
  testId = 'bot',
}: {
  value: BotConfig;
  onChange: (v: BotConfig) => void;
  disabled?: boolean;
  testId?: string;
}) {
  const models = useModelCatalog();
  const departments = useWorkspace((s) => s.departments);
  const set = (p: Partial<BotConfig>) => onChange({ ...value, ...p });
  const skills = value.skills ?? [];
  const setSkill = (i: number, p: Partial<TemplateSkill>) => set({ skills: skills.map((s, j) => (j === i ? { ...s, ...p } : s)) });
  const sel = selectionOfConfig(value);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="font-bold">Role</span>
          <input
            className="field mt-0.5 w-full"
            value={value.title ?? ''}
            onChange={(e) => set({ title: e.target.value.slice(0, LIMITS.title) || undefined })}
            placeholder="e.g. Research specialist"
            disabled={disabled}
            data-testid={`${testId}-role`}
          />
        </label>
        <label className="block">
          <span className="font-bold">Department</span>
          <input
            className="field mt-0.5 w-full"
            list={`${testId}-departments`}
            value={value.department ?? ''}
            onChange={(e) => set({ department: e.target.value.slice(0, LIMITS.team) || undefined })}
            placeholder="None"
            disabled={disabled}
            data-testid={`${testId}-department`}
          />
          <datalist id={`${testId}-departments`}>
            {departments.map((d) => (
              <option key={d.name} value={d.name} />
            ))}
          </datalist>
        </label>
      </div>
      <div className="block">
        <span className="font-bold">Harness &amp; model</span>{' '}
        <span className="text-stone-500">(the OpenMausBot engine that runs the bot)</span>
        <div className="mt-0.5">
          <ModelPicker
            catalog={models.catalog}
            value={sel}
            onChange={(m) => set(m ? { model: modelRef(m), effort: m.effort as BotConfig['effort'] } : { model: undefined, effort: undefined })}
            disabled={disabled}
            allowDefault
            refreshing={models.refreshing}
            onRefresh={() => void models.refresh()}
            loadError={models.error}
            testId={`${testId}-model`}
            label="Bot model"
          />
        </div>
      </div>
      <label className="block">
        <span className="font-bold">Computer</span>
        <select
          className="field mt-0.5 w-full"
          value={value.computer ?? ''}
          onChange={(e) => set({ computer: (e.target.value || undefined) as BotConfig['computer'] })}
          disabled={disabled}
          data-testid={`${testId}-computer`}
        >
          <option value="">OpenMausBot default</option>
          {COMPUTERS.map((c) => (
            <option key={c} value={c}>
              {c} — {COMPUTER_HINT[c]}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="font-bold">System prompt</span> <span className="text-stone-500">(OpenMausBot “soul”: standing instructions)</span>
        <textarea
          className="field mt-0.5 h-20 w-full font-mono text-[11px]"
          value={value.soul ?? ''}
          onChange={(e) => set({ soul: e.target.value.slice(0, LIMITS.soul) || undefined })}
          placeholder="You are … Keep answers short."
          disabled={disabled}
          data-testid={`${testId}-soul`}
        />
      </label>
      <label className="block">
        <span className="font-bold">Description</span>
        <input
          className="field mt-0.5 w-full"
          value={value.description ?? ''}
          onChange={(e) => set({ description: e.target.value.slice(0, LIMITS.description) || undefined })}
          placeholder="What this bot is for"
          disabled={disabled}
        />
      </label>
      <div>
        <div className="flex items-center justify-between">
          <span className="font-bold">Skills</span>
          <button
            type="button"
            className="btn !min-h-0 !px-1.5 !py-0.5 !text-[10px]"
            disabled={disabled || skills.length >= LIMITS.skills}
            onClick={() => set({ skills: [...skills, { name: '', content: '' }] })}
            data-testid={`${testId}-add-skill`}
          >
            <Plus size={10} /> Skill
          </button>
        </div>
        {!skills.length && <p className="text-[10px] text-stone-500">Skills are Markdown instructions the bot can use.</p>}
        {skills.map((s, i) => (
          <div key={i} className="mt-1 rounded border border-ink/20 bg-white p-1.5">
            <div className="flex gap-1">
              <input
                className="field !min-h-0 flex-1 !py-0.5 text-xs"
                value={s.name}
                onChange={(e) => setSkill(i, { name: e.target.value.slice(0, 60) })}
                placeholder="Skill name"
                aria-label="Skill name"
                disabled={disabled}
              />
              <button
                type="button"
                className="btn !min-h-0 !px-1 !py-0.5"
                onClick={() => set({ skills: skills.filter((_, j) => j !== i) })}
                aria-label="Remove skill"
                disabled={disabled}
              >
                <Trash2 size={10} />
              </button>
            </div>
            <textarea
              className="field mt-1 h-14 w-full font-mono text-[11px]"
              value={s.content}
              onChange={(e) => setSkill(i, { content: e.target.value })}
              placeholder="# When to use this skill…"
              aria-label="Skill instructions"
              disabled={disabled}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Drops empty optional fields and unnamed skills before sending. */
export function cleanConfig<T extends BotConfig>(c: T): T {
  const out = { ...c };
  for (const k of ['title', 'description', 'soul', 'department'] as const) if (!out[k]?.trim()) delete out[k];
  const skills = (out.skills ?? []).filter((s) => s.name.trim() && s.content.trim());
  if (skills.length) out.skills = skills;
  else delete out.skills;
  if (!out.model) {
    delete out.model;
    delete out.effort;
  }
  if (!out.effort) delete out.effort;
  if (!out.computer) delete out.computer;
  return out;
}

/** A template's bot fields, without its name and bookkeeping. */
export function configOf(t: BotConfig & { name?: string; id?: string; createdAt?: string; updatedAt?: string }): BotConfig {
  const out: Record<string, unknown> = { ...t };
  for (const k of ['name', 'id', 'createdAt', 'updatedAt']) delete out[k];
  return out as BotConfig;
}
