import { editEmployee, useEmployeeDirectory } from '../systems/employeeProfiles';
import { Suspense } from 'react';
import { Canvas } from '@react-three/fiber';
import { achievementDefs, cosmeticUnlocks, levelFor } from '../../../shared/progression';
import { botById, defaultAppearance, roster } from '../../../shared/roster';
import type { Appearance } from '../../../shared/types';
import { useStore } from '../store';
import { PreviewCharacter } from '../scene/Character';
import { fmtDateTime, Modal, Section, SourceBadge } from './common';
export { SettingsModal } from './Settings';

// ---------------------------------------------------------------- achievements
export function AchievementsModal() {
  const p = useStore((s) => s.progression);
  const level = levelFor(p.officeXp);
  return (
    <Modal title="Office goals & achievements">
      <p className="mb-2 text-xs text-stone-600">
        Office level {level} · {p.officeXp} XP · {p.coins} coins. A cosmetic game layer: it counts
        source-verified REAL completions, never UNKNOWN events, and is not a measure of AI performance.
      </p>
      <ul className="mb-3 grid grid-cols-1 gap-1 sm:grid-cols-2">
        {achievementDefs.map((a) => {
          const got = p.achievements[a.id];
          return (
            <li
              key={a.id}
              className={`rounded border-2 p-2 text-xs ${got ? 'border-amber-500 bg-amber-50' : 'border-ink/15 bg-white opacity-70'}`}
            >
              <div className="font-bold">
                {got ? '🏆' : '🔒'} {a.name}
              </div>
              <div className="text-[10px] text-stone-600">{a.description}</div>
              {got && <div className="text-[10px] text-stone-500">Unlocked {fmtDateTime(got)}</div>}
            </li>
          );
        })}
      </ul>
      <Section title="Counters">
        <p className="text-xs">
          Tasks observed {p.counters.tasksObserved} · meetings {p.counters.meetings} · chats{' '}
          {p.counters.chats} · style changes {p.counters.customizations}
        </p>
      </Section>
      <Section title="Cosmetic unlocks">
        <p className="text-xs">
          {Object.entries(cosmeticUnlocks)
            .map(([k, lv]) => `${k} (Lv ${lv}) ${level >= lv ? '✓' : '🔒'}`)
            .join(' · ')}
        </p>
      </Section>
    </Modal>
  );
}

// ---------------------------------------------------------------- customisation
const swatches = {
  hair: ['#1F1A17', '#3B2A20', '#5B3A29', '#A0522D', '#E8C170', '#C2410C', '#7C3AED', '#E5E7EB'],
  skin: ['#F6D2B5', '#F1C9A5', '#E8B894', '#D7A27C', '#C98E66', '#9A6546', '#6F4630'],
  cloth: [
    '#60A5FA',
    '#FB923C',
    '#FBBF24',
    '#F472B6',
    '#2DD4BF',
    '#A3C96A',
    '#EF4444',
    '#8B5CF6',
    '#F3EEE4',
    '#374151',
  ],
  bottom: ['#3D4A66', '#2B2118', '#6B7280', '#1E3A8A', '#7C2D12', '#E5E7EB'],
};
const options: { key: keyof Appearance; label: string; values: string[] }[] = [
  { key: 'hairStyle', label: 'Hair', values: ['short', 'bob', 'spiky', 'long', 'bun', 'bald'] },
  { key: 'top', label: 'Outfit', values: ['shirt', 'hoodie', 'suit', 'dress'] },
  { key: 'glasses', label: 'Glasses', values: ['none', 'round', 'square', 'shades'] },
  { key: 'hat', label: 'Hat', values: ['none', 'cap', 'beanie', 'crown', 'headphones'] },
  { key: 'accessory', label: 'Accessory', values: ['none', 'tie', 'scarf', 'badge', 'backpack'] },
  {
    key: 'expression',
    label: 'Expression',
    values: ['happy', 'neutral', 'focused', 'sleepy', 'wink'],
  },
  { key: 'idle', label: 'Idle animation', values: ['sway', 'stretch', 'look', 'bounce'] },
];

export function Customizer() {
  const selection = useStore((s) => s.selection);
  const appearances = useStore((s) => s.appearances);
  const level = useStore((s) => levelFor(s.progression.officeXp));
  const directory = useEmployeeDirectory(s => s.entries);
  const botId = selection?.kind === 'bot' ? selection.id : roster[0]?.id;
  const original = botId && botById(botId);
  if (!original) return null;
  const bot = { ...original, ...directory[botId] };
  const draft = appearances[botId] ?? defaultAppearance(bot);
  const setDraft = (next: Appearance) => editEmployee(botId, { appearance: next });
  const set = <K extends keyof Appearance>(k: K, v: Appearance[K]) =>
    setDraft({ ...draft, [k]: v });
  const locked = (v: string) => (cosmeticUnlocks[v] ?? 0) > level;
  const Swatch = ({
    k,
    list,
  }: {
    k: 'hairColor' | 'skin' | 'topColor' | 'bottomColor' | 'shoes';
    list: string[];
  }) => (
    <div className="flex flex-wrap gap-1">
      {list.map((c) => (
        <button
          key={c}
          className={`h-5 w-5 rounded border-2 ${draft[k] === c ? 'border-amber-500 ring-2 ring-amber-300' : 'border-ink/50'}`}
          style={{ background: c }}
          onClick={() => set(k, c)}
          aria-label={`${k} ${c}`}
        />
      ))}
    </div>
  );
  return (
    <Modal title={`Style · ${bot.name}`} wide>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[14rem_1fr]">
        <div>
          <select
            className="field mb-2 w-full"
            value={botId}
            onChange={(e) => useStore.getState().select({ kind: 'bot', id: e.target.value })}
            aria-label="Bot"
          >
            {roster.map((b) => (
              <option key={b.id} value={b.id}>
                {directory[b.id]?.name || b.name}
              </option>
            ))}
          </select>
          <div
            className="h-56 rounded-md border-2 border-ink bg-[#F3E3C3]"
            style={{ imageRendering: 'pixelated' }}
          >
            <Canvas orthographic camera={{ position: [3, 2.2, 3], zoom: 110 }} dpr={0.6} flat>
              <ambientLight intensity={1.1} />
              <directionalLight position={[3, 5, 2]} intensity={1.4} />
              <Suspense fallback={null}>
                <PreviewCharacter bot={bot} appearance={draft} />
              </Suspense>
            </Canvas>
          </div>
          <p className="mt-1 text-[10px] text-stone-500">
            Appearance is cosmetic. It never changes the Bot’s identity, ID, role or task data.
          </p>
        </div>
        <div className="space-y-2 text-xs">
          {options.map((o) => (
            <div key={o.key}>
              <div className="mb-0.5 font-bold">{o.label}</div>
              <div className="flex flex-wrap gap-1">
                {o.values.map((v) => (
                  <button
                    key={v}
                    disabled={locked(v)}
                    className={`btn !py-0.5 capitalize ${draft[o.key] === v ? 'btn-active' : ''}`}
                    onClick={() => set(o.key, v as never)}
                    title={locked(v) ? `Unlocks at office level ${cosmeticUnlocks[v]}` : undefined}
                  >
                    {v}
                    {locked(v) && ' 🔒'}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <div className="font-bold">Hair colour</div>
              <Swatch k="hairColor" list={swatches.hair} />
            </div>
            <div>
              <div className="font-bold">Skin tone</div>
              <Swatch k="skin" list={swatches.skin} />
            </div>
            <div>
              <div className="font-bold">Outfit colour</div>
              <Swatch k="topColor" list={swatches.cloth} />
            </div>
            <div>
              <div className="font-bold">Trousers</div>
              <Swatch k="bottomColor" list={swatches.bottom} />
            </div>
            <div>
              <div className="font-bold">Shoes</div>
              <Swatch k="shoes" list={['#2B2118', '#F3EEE4', '#B91C1C', '#1D4ED8', '#6B7280']} />
            </div>
          </div>
          <div className="flex gap-1 pt-1">
            <button
              className="btn btn-active"
              onClick={() => useStore.getState().openModal(null)}
              data-testid="save-style"
            >
              Done
            </button>
            <button className="btn" onClick={() => setDraft(defaultAppearance(bot))}>
              Reset to default
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

export function HelpModal() {
  return (
    <Modal title="How this office works">
      <div className="space-y-2 text-xs">
        <p>
          <b>What is real?</b> Each character is one of your OpenMausBot bots. Chat, files, task status and
          Results come from OpenMausBot through its official CLI. Events from a local event folder you
          authorised carry their own label: <SourceBadge source="real" />, <SourceBadge source="simulated" />{' '}
          (as the file says) or <SourceBadge source="unknown" />.
        </p>
        <p>
          Bots’ walking, coffee breaks and idle animations are <b>decoration</b>. A bot sits at its desk
          when OpenMausBot reports it working; a result appears when its turn has really finished.
        </p>
        <p>
          <b>Files</b>: paste (Cmd/Ctrl+V), drop or attach images and documents in a bot’s chat. Files a
          bot sends appear in the chat and in Results, where you can view, copy, download or reuse them.
        </p>
        <p>
          <b>Touch</b>: drag to pan · pinch to zoom · twist with two fingers to rotate · tap a Bot
          to select it · in Build mode, tap a catalog item and then tap the floor to place it.
        </p>
        <p>
          <b>Mouse &amp; keyboard</b>: left-drag pan · wheel zoom · right/middle-drag or Q/E rotate
          · double-click a Bot to follow · WASD pan · 0 reset · B build mode · R rotate furniture ·
          Esc cancel · Ctrl+Z / Ctrl+Shift+Z undo / redo.
        </p>
      </div>
    </Modal>
  );
}
