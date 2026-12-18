import { useCallback, useEffect, useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import { botName, LIMITS, type BotConfig, type BotProfile } from '../../../shared/quickCreate';
import { qcCall, useWorkspace } from '../live/workspace';
import { useStore } from '../store';
import { BotConfigFields, cleanConfig } from './BotConfigFields';

type Draft = { name: string; config: BotConfig };

/** Order-independent fingerprint of a config (empty fields dropped). */
const sig = (c: BotConfig) => {
  const clean = cleanConfig(c) as Record<string, unknown>;
  return JSON.stringify(Object.keys(clean).sort().map((k) => [k, clean[k]]));
};

const draftOf = (p: BotProfile): Draft => ({
  name: p.name,
  config: {
    ...(p.title ? { title: p.title } : {}),
    ...(p.description ? { description: p.description } : {}),
    ...(p.soul ? { soul: p.soul } : {}),
    ...(p.department ? { department: p.department } : {}),
    ...(p.model ? { model: p.model } : {}),
    ...(p.effort ? { effort: p.effort as BotConfig['effort'] } : {}),
    ...(p.computer ? { computer: p.computer as BotConfig['computer'] } : {}),
  },
});

/**
 * A bot's settings as OpenMausBot holds them (it is the source of truth): name, role, department, harness
 * and model, computer, system prompt, description, and skills to add. Save sends only what changed, with
 * the values the form started from; when OpenMausBot changed them meanwhile, or refuses, the form goes back
 * to what OpenMausBot really has and says why. Nothing is shown as saved until it was read back.
 */
export function BotSettings({ botId }: { botId: string }) {
  const rosterVersion = useStore((s) => s.rosterVersion);
  const [base, setBase] = useState<BotProfile>();
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/live-control/bots/${encodeURIComponent(botId)}/profile`, { signal: AbortSignal.timeout(15000) });
      const d = (await r.json()) as { profile?: BotProfile; error?: string };
      if (!r.ok || !d.profile) return setError(d.error ?? `Could not read the bot (HTTP ${r.status}).`);
      setBase(d.profile);
      setDraft(draftOf(d.profile));
      setError(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [botId]);

  const dirty = !!base && !!draft && (draft.name !== base.name || sig(draft.config) !== sig(draftOf(base).config));
  // Reload when the bot changes elsewhere (OpenMausBot or another window), unless you are mid-edit.
  useEffect(() => {
    if (!dirty && !busy) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botId, rosterVersion]);

  const save = async () => {
    if (!base || !draft || busy) return;
    const n = botName.safeParse(draft.name);
    if (!n.success) return setError(n.error.issues[0].message);
    const c = cleanConfig(draft.config);
    const next: Partial<BotProfile> = {
      name: n.data,
      title: c.title ?? '',
      description: c.description ?? '',
      soul: c.soul ?? '',
      department: c.department ?? '',
      ...(c.model ? { model: c.model } : {}),
      ...(c.effort ? { effort: c.effort } : {}),
      ...(c.computer ? { computer: c.computer } : {}),
    };
    const patch: Record<string, unknown> = {};
    const from: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(next)) {
      const was = (base as Record<string, unknown>)[k] ?? '';
      if (v !== was) {
        patch[k] = v;
        from[k] = was;
      }
    }
    if (c.skills?.length) patch.skills = c.skills;
    if (!Object.keys(patch).length) return setNote('Nothing to save.');
    setBusy(true);
    setError(undefined);
    setNote(undefined);
    const r = await qcCall<{ profile?: BotProfile; plan?: string[] }>(`/api/live-control/bots/${encodeURIComponent(botId)}`, 'PATCH', { patch, base: from });
    setBusy(false);
    if (r.profile) {
      // Whatever happened, show what OpenMausBot has now (this is the rollback on the office side).
      setBase(r.profile);
      setDraft(draftOf(r.profile));
    }
    if (!r.ok) return setError(r.error ?? 'OpenMausBot refused the change.');
    setNote(r.plan?.length ? 'Saved in OpenMausBot.' : 'No changes.');
    await useWorkspace.getState().refresh();
  };

  const remove = async () => {
    setBusy(true);
    setError(undefined);
    const r = await qcCall(`/api/live-control/bots/${encodeURIComponent(botId)}`, 'DELETE', { confirm: true });
    setBusy(false);
    setConfirmDelete(false);
    if (!r.ok) return setError(r.error ?? 'OpenMausBot did not delete the bot.');
    useStore.getState().toast(`Deleted ${base?.name ?? 'the bot'} in OpenMausBot.`, 'good');
    useStore.getState().select(null);
    await useWorkspace.getState().refresh();
  };

  if (!draft)
    return (
      <section className="employee-card text-xs" aria-label="OpenMausBot settings" data-testid="bot-settings">
        <h2 className="panel-title">OpenMausBot settings</h2>
        <p className={error ? 'text-rose-700' : 'text-stone-500'} role={error ? 'alert' : undefined}>
          {error ?? 'Loading…'}
        </p>
      </section>
    );
  return (
    <section className="employee-card space-y-2 text-xs" aria-label="OpenMausBot settings" data-testid="bot-settings">
      <h2 className="panel-title">OpenMausBot settings</h2>
      <p className="text-[10px] text-stone-500">Saved in OpenMausBot and read back; changes made there show here.</p>
      <label className="block">
        <span className="font-bold">Name</span>
        <input
          className="field mt-0.5 w-full"
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value.slice(0, LIMITS.name) })}
          disabled={busy}
          data-testid="bot-settings-name"
        />
      </label>
      <BotConfigFields value={draft.config} onChange={(config) => setDraft({ ...draft, config })} disabled={busy} testId="bot-settings" />
      <p className="text-[10px] text-stone-500">Skills listed above are added; OpenMausBot cannot remove a skill from a file.</p>
      {error && (
        <p className="font-bold text-rose-700" role="alert" data-testid="bot-settings-error">
          {error}
        </p>
      )}
      {note && !error && (
        <p className="text-emerald-700" data-testid="bot-settings-note">
          {note}
        </p>
      )}
      <div className="flex gap-1">
        <button className="btn flex-1 justify-center" onClick={() => void save()} disabled={busy || !dirty} data-testid="bot-settings-save">
          {busy ? 'Saving in OpenMausBot…' : 'Save'}
        </button>
        <button className="btn" onClick={() => base && (setDraft(draftOf(base)), setError(undefined))} disabled={busy || !dirty} aria-label="Undo changes">
          <RotateCcw size={12} />
        </button>
      </div>
      <div className="border-t border-ink/10 pt-2">
        {confirmDelete ? (
          <div className="flex items-center gap-1">
            <span className="flex-1 text-rose-800">Delete {base?.name} in OpenMausBot, with its conversations?</span>
            <button className="btn !bg-rose-100" onClick={() => void remove()} disabled={busy} data-testid="bot-delete-yes">
              Delete
            </button>
            <button className="btn" onClick={() => setConfirmDelete(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <button className="btn !text-rose-800" onClick={() => setConfirmDelete(true)} disabled={busy} data-testid="bot-delete">
            <Trash2 size={12} /> Delete bot
          </button>
        )}
      </div>
    </section>
  );
}
