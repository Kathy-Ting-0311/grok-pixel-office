import { useState } from 'react';
import { Modal } from './common';
import { useStore } from '../store';
import { botName, LIMITS, type BotConfig } from '../../../shared/quickCreate';
import type { Appearance } from '../../../shared/types';
import { qcCall, useWorkspace } from '../live/workspace';
import { BotConfigFields, cleanConfig, configOf } from './BotConfigFields';

/** Office avatars to start from (cosmetic; editable later in Style). */
const AVATARS: { id: string; label: string; a: Partial<Appearance> }[] = [
  { id: 'classic', label: 'Classic', a: { hairStyle: 'short', top: 'shirt' } },
  { id: 'hoodie', label: 'Hoodie', a: { hairStyle: 'spiky', top: 'hoodie', hat: 'headphones' } },
  { id: 'suit', label: 'Suit', a: { hairStyle: 'short', top: 'suit', accessory: 'tie', glasses: 'square' } },
  { id: 'artist', label: 'Artist', a: { hairStyle: 'bun', top: 'dress', hat: 'beanie' } },
  { id: 'scholar', label: 'Scholar', a: { hairStyle: 'long', top: 'shirt', glasses: 'round', accessory: 'scarf' } },
  { id: 'cap', label: 'Cap', a: { hairStyle: 'bob', top: 'hoodie', hat: 'cap', accessory: 'backpack' } },
];
const COLORS = ['#E4572E', '#F3A712', '#29BF12', '#00A5CF', '#7B2CBF', '#EF476F', '#3D405B', '#8D6E63'];
const BASE: Appearance = {
  hairStyle: 'short',
  hairColor: '#3B2A20',
  skin: '#F1C27D',
  top: 'shirt',
  topColor: '#00A5CF',
  bottomColor: '#3D4A66',
  shoes: '#2B2118',
  glasses: 'none',
  hat: 'none',
  accessory: 'none',
  expression: 'happy',
  idle: 'sway',
};

/**
 * New Bot: creates a real bot in OpenMausBot (name, role, department, harness and model, computer, system
 * prompt, skills), then the office gives it a character and a workstation when it syncs in. The avatar is
 * the office's own (cosmetic). Can start from a template, or save the setup as one.
 */
export function NewBotModal() {
  const prefill = useStore((s) => s.newBotPrefill);
  const templates = useWorkspace((s) => s.templates);
  const [name, setName] = useState('');
  const [config, setConfig] = useState<BotConfig>(() => (prefill ? configOf(prefill) : {}));
  const [avatar, setAvatar] = useState(AVATARS[0].id);
  const [color, setColor] = useState(COLORS[3]);
  const [saveTemplate, setSaveTemplate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit = async () => {
    const n = botName.safeParse(name);
    if (!n.success) return setError(n.error.issues[0].message);
    if (busy) return;
    setBusy(true);
    setError(undefined);
    const body = cleanConfig({ ...config, name: n.data });
    const r = await qcCall<{ bot?: { id: string; name: string }; warnings?: string[] }>('/api/live-control/bots/full', 'POST', body);
    if (!r.ok || !r.bot) {
      setBusy(false);
      return setError(r.error ?? 'OpenMausBot did not create the bot.');
    }
    const s = useStore.getState();
    const preset = AVATARS.find((x) => x.id === avatar)!.a;
    s.setAppearance(r.bot.id, { ...BASE, ...preset, topColor: color });
    if (saveTemplate) {
      const t = await qcCall('/api/templates', 'POST', { ...configOf(body), name: `${n.data} template` });
      if (!t.ok) s.toast(`Bot created; the template was not saved: ${t.error}`, 'warn');
    }
    await useWorkspace.getState().refresh();
    s.toast(`Created ${r.bot.name} in OpenMausBot.`, 'good');
    s.openModal(null);
    s.select({ kind: 'bot', id: r.bot.id });
  };

  return (
    <Modal title="New Bot">
      <form
        className="space-y-2 text-xs"
        data-testid="new-bot-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="text-stone-600">Creates a bot in OpenMausBot; it joins this office with a desk of its own.</p>
        {templates.length > 0 && (
          <label className="block">
            <span className="font-bold">Start from template</span>
            <select
              className="field mt-0.5 w-full"
              value=""
              onChange={(e) => {
                const t = templates.find((x) => x.id === e.target.value);
                if (t) setConfig(configOf(t));
              }}
              disabled={busy}
              data-testid="new-bot-template"
            >
              <option value="">Choose…</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="block">
          <span className="font-bold">Name</span>
          <input
            className="field mt-0.5 w-full"
            value={name}
            onChange={(e) => setName(e.target.value.slice(0, LIMITS.name))}
            placeholder="e.g. Ada"
            aria-label="Bot name"
            data-testid="new-bot-name"
            disabled={busy}
            autoFocus
          />
        </label>
        <div>
          <span className="font-bold">Avatar</span> <span className="text-stone-500">(office character)</span>
          <div className="mt-0.5 flex flex-wrap gap-1" role="radiogroup" aria-label="Avatar">
            {AVATARS.map((a) => (
              <button
                key={a.id}
                type="button"
                role="radio"
                aria-checked={avatar === a.id}
                className={`btn !min-h-0 !px-1.5 !py-0.5 !text-[10px] ${avatar === a.id ? 'btn-active' : ''}`}
                onClick={() => setAvatar(a.id)}
                disabled={busy}
              >
                {a.label}
              </button>
            ))}
          </div>
          <div className="mt-1 flex gap-1" role="radiogroup" aria-label="Avatar colour">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={color === c}
                aria-label={`Colour ${c}`}
                className={`h-5 w-5 rounded border-2 ${color === c ? 'border-ink ring-2 ring-amber-400' : 'border-ink/40'}`}
                style={{ background: c }}
                onClick={() => setColor(c)}
                disabled={busy}
              />
            ))}
          </div>
        </div>
        <BotConfigFields value={config} onChange={setConfig} disabled={busy} testId="new-bot" />
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={saveTemplate} onChange={(e) => setSaveTemplate(e.target.checked)} disabled={busy} />
          Also save this setup as a template
        </label>
        {error && (
          <p className="font-bold text-rose-700" role="alert" data-testid="new-bot-error">
            {error}
          </p>
        )}
        <button className="btn w-full justify-center" disabled={!name.trim() || busy} data-testid="new-bot-submit">
          {busy ? 'Creating in OpenMausBot…' : 'Create Bot'}
        </button>
      </form>
    </Modal>
  );
}
