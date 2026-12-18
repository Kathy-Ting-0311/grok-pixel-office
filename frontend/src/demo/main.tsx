import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { botById } from '../../../shared/roster';
import { cameraApi } from '../scene/CameraRig';
import { Scene } from '../scene/Scene';
import { useStore } from '../store';
import { loadSampleOffice, sampleTeam } from './sample';
import '../index.css';

const statusLabels = {
  active: 'In progress',
  completed: 'Complete',
  failed: 'Failed',
  pending: 'Queued',
};

function Demo() {
  const selection = useStore((s) => s.selection);
  const tasks = useStore((s) => s.live.tasks);
  const selected =
    selection?.kind === 'bot' ? sampleTeam.find((bot) => bot.id === selection.id) : undefined;
  const task = selected && Object.values(tasks).find((item) => item.botId === selected.id);

  return (
    <main className="relative h-full overflow-hidden">
      <Scene readOnly />
      <header className="panel absolute inset-x-2 top-2 z-20 flex items-center justify-between gap-2 px-3 py-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <h1 className="text-base font-extrabold">Pixel Office</h1>
          <span className="chip bg-ink text-cream">Public demo</span>
        </div>
        <nav className="flex shrink-0 gap-1.5" aria-label="Camera controls">
          <button
            className="btn !px-1.5"
            aria-label="Zoom out"
            onClick={() => cameraApi.zoom?.(0.8)}
          >
            <ZoomOut size={15} />
          </button>
          <button
            className="btn !px-1.5"
            aria-label="Zoom in"
            onClick={() => cameraApi.zoom?.(1.25)}
          >
            <ZoomIn size={15} />
          </button>
          <button
            className="btn !px-1.5"
            aria-label="Reset camera"
            onClick={() => {
              const store = useStore.getState();
              store.setFollow(undefined);
              store.focus({ kind: 'reset' });
            }}
          >
            <RotateCcw size={15} />
          </button>
        </nav>
      </header>
      <aside className="panel absolute inset-x-2 bottom-2 z-20 p-3 sm:right-auto sm:w-64">
        <h2 className="panel-title mb-2">Sample team</h2>
        <ul className="grid grid-cols-2 gap-1.5">
          {sampleTeam.map((bot) => (
            <li key={bot.id} className="min-w-0">
              <button
                className="btn w-full !justify-start"
                aria-pressed={selected?.id === bot.id}
                onClick={() => {
                  const store = useStore.getState();
                  store.setFollow(undefined);
                  store.select({ kind: 'bot', id: bot.id });
                  store.focus({ kind: 'bot', id: bot.id });
                }}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: botById(bot.id)?.color }}
                />
                {bot.name}
              </button>
            </li>
          ))}
        </ul>
        {selected && task ? (
          <div className="mt-3 border-t border-ink/20 pt-2 text-xs" aria-live="polite">
            <p className="font-bold">
              {selected.name} · {selected.role}
            </p>
            <p className="mt-0.5">{selected.bio}</p>
            <p className="mt-2">
              <strong>{statusLabels[task.status]}</strong> · {task.title}
            </p>
            {task.summary && <p className="mt-0.5">{task.summary}</p>}
          </div>
        ) : (
          <p className="mt-2 text-xs">
            Pick a bot to see its sample task. Drag to move around the office.
          </p>
        )}
      </aside>
    </main>
  );
}

loadSampleOffice();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Demo />
  </StrictMode>,
);
