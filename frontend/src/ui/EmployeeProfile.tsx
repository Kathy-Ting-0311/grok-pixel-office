import { useEffect, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { Check, Pencil, Shirt } from 'lucide-react';
import type { Bot } from '../../../shared/types';
import { defaultAppearance } from '../../../shared/roster';
import { activityLabels } from '../../../shared/liveControl';
import { PreviewCharacter } from '../scene/Character';
import { useLiveFlag } from '../live/liveFlag';
import { useStore } from '../store';
import { editEmployee } from '../systems/employeeProfiles';
import { BotSettings } from './BotSettings';
import type { VisualState } from '../../../shared/behavior';
import { stateLabel } from '../scene/Overlay';

// Office-only notes. Name, role and department are OpenMausBot's: edited in OpenMausBot settings below.
const fields = [
  ['team', 'Department', 100],
  ['specialty', 'Specialty', 160],
  ['personalityText', 'Bio', 1000],
] as const;

export function EmployeeProfile({
  bot,
  visual,
  live,
}: {
  bot: Bot;
  visual?: VisualState;
  live: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [created, setCreated] = useState<string | null>();
  const appearance = useStore((s) => s.appearances[bot.id]) ?? defaultAppearance(bot);
  const activity = useLiveFlag((s) => s.activity?.bots[bot.id]);
  const connected = useLiveFlag((s) => s.activity?.state === 'ok');
  useEffect(() => {
    if (!live) return;
    let active = true;
    fetch('/api/live-control/bots/' + encodeURIComponent(bot.id) + '/created', {
      signal: AbortSignal.timeout(15000),
    })
      .then(async (r) => (r.ok ? (await r.json()).createdAt : null))
      .then((date) => {
        if (active) setCreated(date ?? null);
      })
      .catch(() => {
        if (active) setCreated(null);
      });
    return () => {
      active = false;
    };
  }, [bot.id, live, connected]);
  let status = stateLabel[visual ?? 'IDLE'];
  if (live) {
    status = activity ? activityLabels[activity] : 'Status unavailable';
    if (activity === 'working') status = visual === 'THINKING' ? 'Thinking' : 'Working';
    if (activity === 'idle' && visual === 'BREAK') status = 'On break · office';
  }
  return (
    <section className="employee-card" aria-label="Employee profile">
      <header>
        <h2>Employee profile</h2>
        <button
          type="button"
          aria-label={editing ? 'Done editing profile' : 'Edit profile'}
          onClick={() => setEditing(!editing)}
        >
          {editing ? <Check size={12} /> : <Pencil size={11} />}
          {editing ? 'Done' : 'Edit'}
        </button>
      </header>
      <div className="employee-intro">
        <button
          className="employee-portrait"
          aria-label="Customize avatar"
          onClick={() => useStore.getState().openModal('customize')}
        >
          <Canvas
            orthographic
            camera={{ position: [1.5, 0.9, 4], zoom: 68 }}
            frameloop="demand"
            flat
            dpr={0.8}
          >
            <ambientLight intensity={1.2} />
            <directionalLight position={[3, 5, 2]} intensity={1.4} />
            <PreviewCharacter bot={bot} appearance={appearance} rotate={false} />
          </Canvas>
          <span>
            <Shirt size={11} /> Style
          </span>
        </button>
        <div className="min-w-0">
          <h3>{bot.name || 'Unnamed employee'}</h3>
          <p>{bot.role}</p>
          <span className="employee-status">
            <i
              style={{
                background:
                  activity === 'working' ? '#e4a93d' : activity === 'idle' ? '#59896a' : '#978c74',
              }}
            />
            {status}
          </span>
        </div>
      </div>
      <div className="employee-fields">
        {fields.map(([key, label, max]) => {
          const change = (value: string) => editEmployee(bot.id, { [key]: value });
          if (key === 'team')
            return (
              <div className="employee-row" key={key}>
                <span className="employee-label">{label}</span>
                <span>{bot.team || '—'}</span>
              </div>
            );
          return (
            <div className="employee-row" key={key}>
              <label htmlFor={'employee-' + key}>{label}</label>
              {editing ? (
                key === 'personalityText' ? (
                  <textarea
                    id={'employee-' + key}
                    value={bot[key]}
                    rows={3}
                    maxLength={max}
                    onChange={(e) => change(e.target.value)}
                  />
                ) : (
                  <input
                    id={'employee-' + key}
                    value={bot[key]}
                    maxLength={max}
                    onChange={(e) => change(e.target.value)}
                  />
                )
              ) : (
                <span>{bot[key] || '—'}</span>
              )}
            </div>
          );
        })}
      </div>
      {live && <BotSettings botId={bot.id} />}
      <dl className="employee-identity">
        <dt>Created</dt>
        <dd>
          {created ? (
            <time dateTime={created} title={created}>
              {new Date(created).toLocaleDateString(undefined, {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
              })}
            </time>
          ) : created === undefined && live ? (
            'Loading…'
          ) : (
            'Unavailable'
          )}
        </dd>
        <dt>Bot ID</dt>
        <dd className="select-all font-mono">{bot.id}</dd>
      </dl>
    </section>
  );
}
