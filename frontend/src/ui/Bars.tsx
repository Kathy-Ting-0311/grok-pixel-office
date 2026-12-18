import { useLiveFlag } from '../live/liveFlag';
import { useEffect, useState } from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Hammer,
  RotateCcw,
  RotateCw,
  Settings,
  Shirt,
  Trophy,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
  CircleHelp,
  Inbox,
} from 'lucide-react';
import { taskStats } from '../../../shared/events';
import { levelFor, xpForLevel } from '../../../shared/progression';
import { roster } from '../../../shared/roster';
import { isNarrow, useStore } from '../store';
import { audio } from '../systems/audio';
import { cameraApi } from '../scene/CameraRig';
import { resolveSeason, dayPhase } from '../scene/Environment';
import { ago } from './common';
import { QuickCreateButton } from './QuickCreate';
import { TeamList } from './TeamList';
import { useResults } from './results';

const seasonIcon = { spring: '🌸', summer: '☀️', autumn: '🍂', winter: '❄️' };

/** Tracks the phone breakpoint so labels can switch to short forms. */
function useNarrow() {
  const [narrow, setNarrow] = useState(isNarrow);
  useEffect(() => {
    const m = window.matchMedia('(max-width: 639px)');
    const update = () => setNarrow(m.matches);
    m.addEventListener('change', update);
    return () => m.removeEventListener('change', update);
  }, []);
  return narrow;
}

export function TopBar() {
  const live = useLiveFlag(s => s.enabled);
  const activity = useLiveFlag(s => s.activity);
  const liveState = activity?.state;
  const reported = Object.values(activity?.bots ?? {});
  const narrow = useNarrow();
  const settings = useStore((s) => s.settings);
  const mode = useStore((s) => s.mode);
  const connection = useStore((s) => s.connection);
  const sources = useStore((s) => s.sources);
  const state = useStore((s) => s.live);
  const progression = useStore((s) => s.progression);
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);
  const stats = taskStats(Object.values(state.tasks));
  const season = resolveSeason(settings.season);
  const phase = dayPhase(settings.dayNight);
  const clock =
    settings.dayNight === 'off'
      ? new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : `${String(Math.floor(phase * 24)).padStart(2, '0')}:${String(Math.floor((phase * 1440) % 60)).padStart(2, '0')}`;
  const realCache = sources?.localCache.state === 'watching';
  const feed =
    connection === 'fallback'
      ? {
          text: 'OFFLINE',
          short: 'OFFLINE',
          cls: 'bg-rose-600 text-white',
          title: 'The local office server is not reachable. Retrying…',
        }
      : connection === 'connecting'
        ? { text: 'CONNECTING…', short: 'CONNECTING…', cls: 'bg-stone-500 text-white', title: '' }
        : live
          ? {
              text: liveState === 'ok' ? 'LIVE' : 'LIVE · ' + (liveState ?? 'connecting').toUpperCase(),
              short: liveState === 'ok' ? 'LIVE' : 'LIVE · ' + (liveState ?? 'connecting').toUpperCase(),
              cls: liveState === 'ok' ? 'bg-emerald-600 text-white' : 'bg-stone-500 text-white',
              title: 'OpenMausBot Live Control',
            }
          : realCache
            ? {
                text: 'LOCAL EVENTS',
                short: 'EVENTS',
                cls: 'bg-emerald-600 text-white',
                title: `Watching ${sources?.localCache.dir}`,
              }
            : {
                text: 'NO SOURCE',
                short: 'NO SOURCE',
                cls: 'bg-stone-500 text-white',
                title: 'OpenMausBot Live Control is off (ENABLE_MAUSBOT_LIVE_CONTROL) and no event folder is connected.',
              };
  const level = levelFor(progression.officeXp);
  return (
    <header
      className="panel absolute left-2 right-2 top-2 z-20 flex h-11 items-center gap-2 px-2 sm:gap-3 sm:px-3"
      data-testid="topbar"
    >
      <div className="flex min-w-0 items-center gap-1.5 overflow-hidden sm:gap-2">
        <span className="text-lg max-sm:hidden" aria-hidden>
          🏢
        </span>
        <input
          className="w-24 min-w-0 bg-transparent text-sm font-extrabold outline-none focus:underline sm:w-36"
          value={settings.officeName}
          onChange={(e) =>
            useStore.getState().patchSettings({ officeName: e.target.value.slice(0, 32) })
          }
          aria-label="Office name"
        />
        <span className={`chip bg-ink text-cream ${mode === 'live' ? 'max-sm:!hidden' : ''}`}>
          {mode === 'build' ? 'BUILD MODE' : 'LIVE VIEW'}
        </span>
        <span className={`chip ${feed.cls}`} title={feed.title} data-testid="feed-label">
          {narrow ? feed.short : feed.text}
        </span>
        {realCache && sources?.localCache.lastEventAt && (
          <span className="hidden text-[10px] text-stone-600 lg:inline">
            last real/cache event {ago(sources.localCache.lastEventAt)}
          </span>
        )}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-bold sm:gap-3">
        {live && mode === 'live' ? (
          reported.length > 0 && (
            <span className="hidden lg:inline" title="Current OpenMausBot status">
              {reported.filter(v => v === 'working').length} working · {reported.filter(v => v.startsWith('waiting')).length} waiting
            </span>
          )
        ) : (
          <>
            <span className="hidden lg:inline" title="Active tasks on display">⚙️ {stats.active} active</span>
            <span className="hidden lg:inline" title="Completed tasks on display">✅ {stats.completed} done</span>
          </>
        )}
        <span
          className="hidden items-center gap-1 xl:flex"
          title={`Office level ${level} — cosmetic only`}
        >
          ⭐ Lv {level}
          <span className="relative h-1.5 w-14 overflow-hidden rounded bg-stone-300">
            <span
              className="absolute inset-y-0 left-0 bg-amber-500"
              style={{
                width: `${Math.min(100, ((progression.officeXp - xpForLevel(level)) / (xpForLevel(level + 1) - xpForLevel(level))) * 100)}%`,
              }}
            />
          </span>
        </span>
        <span className="hidden lg:inline" title="Cosmetic coins">
          🪙 {progression.coins}
        </span>
        <span title="Office clock" className="hidden font-pixel lg:inline">
          🕒 {clock}
        </span>
        <select
          className="field hidden !py-0 md:block"
          value={settings.season}
          onChange={(e) =>
            useStore.getState().patchSettings({ season: e.target.value as typeof settings.season })
          }
          aria-label="Season"
        >
          <option value="auto">
            {seasonIcon[season]} Auto ({season})
          </option>
          <option value="spring">🌸 Spring</option>
          <option value="summer">☀️ Summer</option>
          <option value="autumn">🍂 Autumn</option>
          <option value="winter">❄️ Winter</option>
        </select>
        <button
          className="btn !px-1.5"
          onClick={() => useStore.getState().openModal('help')}
          aria-label="Help"
        >
          <CircleHelp size={14} />
        </button>
        <button
          className="btn !px-1.5"
          onClick={() => useStore.getState().openModal('settings')}
          aria-label="Settings"
          data-testid="open-settings"
        >
          <Settings size={14} />
        </button>
      </div>
    </header>
  );
}

export function LeftSidebar() {
  useStore((s) => s.rosterVersion);
  const open = useStore((s) => s.leftOpen);
  const layout = useStore((s) => s.layout);
  const selection = useStore((s) => s.selection);
  const progression = useStore((s) => s.progression);
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(id);
  }, []);
  if (!open)
    return (
      <button
        className="btn absolute left-2 top-16 z-20 !px-1"
        onClick={() => useStore.getState().toggleLeft()}
        aria-label="Open sidebar"
      >
        <ChevronRight size={14} />
      </button>
    );
  return (
    <aside
      className="panel scroll-thin absolute bottom-16 left-2 top-16 z-20 w-[min(15rem,calc(100%-1rem))] overflow-y-auto p-3"
      data-testid="left-sidebar"
    >
      <div className="mb-2 flex items-center justify-between">
        <h2 className="panel-title">Office overview</h2>
        <span className="flex items-center gap-1">
          <QuickCreateButton />
          <button
            className="btn !px-1"
            onClick={() => useStore.getState().toggleLeft()}
            aria-label="Collapse sidebar"
          >
            <ChevronLeft size={14} />
          </button>
        </span>
      </div>
      <div className="mb-3 grid grid-cols-3 gap-1 text-center text-[10px]">
        <div className="rounded border border-ink/30 bg-white p-1">
          <div className="text-base font-extrabold">
            {layout.width}×{layout.depth}
          </div>
          tiles
        </div>
        <div className="rounded border border-ink/30 bg-white p-1">
          <div className="text-base font-extrabold">{layout.rooms.length}</div>rooms
        </div>
        <div className="rounded border border-ink/30 bg-white p-1">
          <div className="text-base font-extrabold">{layout.furniture.length}</div>items
        </div>
      </div>
      <TeamList />
      <h3 className="panel-title mb-1">Rooms</h3>
      <ul className="space-y-0.5">
        {layout.rooms.map((r) => (
          <li key={r.id}>
            <button
              className={`w-full rounded px-2 py-0.5 text-left text-xs hover:bg-paper ${selection?.kind === 'room' && selection.id === r.id ? 'bg-amber-50 font-bold' : ''}`}
              onClick={() => {
                const s = useStore.getState();
                s.select({ kind: 'room', id: r.id });
                s.focus({ kind: 'room', id: r.id });
              }}
            >
              📍 {r.name} <span className="text-[10px] text-stone-500">({r.type})</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-[10px] text-stone-500">
        Achievements: {Object.keys(progression.achievements).length}. XP and coins are cosmetic and
        never measure AI performance.
      </p>
    </aside>
  );
}

function ResultsButton() {
  const unread = useResults((r) => r.entries.filter((e) => !e.read).length);
  return (
    <button
      className="btn relative"
      onClick={() => useResults.getState().openBoard()}
      data-testid="open-results"
      title="Results: finished OpenMausBot tasks and their files"
    >
      <Inbox size={14} /> <span className="max-sm:sr-only">Results</span>
      {unread > 0 && (
        <span
          className="absolute -right-1 -top-1 min-w-4 rounded-full bg-sky-500 px-1 text-[9px] font-bold leading-4 text-white"
          data-testid="results-unread"
        >
          {unread}
        </span>
      )}
    </button>
  );
}

export function BottomToolbar() {
  const mode = useStore((s) => s.mode);
  const audioSettings = useStore((s) => s.settings.audio);
  const selection = useStore((s) => s.selection);
  const follow = useStore((s) => s.follow);
  const s = useStore.getState;
  const toggleSound = async () => {
    if (!audioSettings.enabled) {
      await audio.enable();
      s().patchAudio({ enabled: true, muted: false });
    } else s().patchAudio({ muted: !audioSettings.muted });
  };
  const soundOn = audioSettings.enabled && !audioSettings.muted;
  return (
    <nav
      className="panel scroll-thin absolute bottom-2 left-2 right-2 z-20 flex items-center gap-1 overflow-x-auto px-1.5 py-1.5 sm:left-1/2 sm:right-auto sm:max-w-[calc(100%-1rem)] sm:-translate-x-1/2 sm:px-2"
      data-testid="toolbar"
    >
      <button
        className={`btn ${mode === 'build' ? 'btn-active' : ''}`}
        onClick={() => s().setMode(mode === 'build' ? 'live' : 'build')}
        data-testid="build-toggle"
        title="Build mode (B)"
      >
        <Hammer size={14} /> <span className="max-sm:sr-only">Build</span>
      </button>
      <button
        className="btn"
        onClick={() => {
          if (selection?.kind !== 'bot') s().select({ kind: 'bot', id: roster[0].id });
          s().openModal('customize');
        }}
        title="Character customisation"
      >
        <Shirt size={14} /> <span className="max-sm:sr-only">Style</span>
      </button>
      <ResultsButton />
      <button className="btn" onClick={() => s().openModal('achievements')}>
        <Trophy size={14} /> <span className="max-sm:sr-only">Goals</span>
      </button>
      <span className="mx-1 h-6 w-px shrink-0 bg-ink/30 max-sm:hidden" />
      <button
        className="btn !px-1.5 max-sm:!hidden"
        onClick={() => cameraApi.rotate?.(-1)}
        title="Rotate left (Q)"
        aria-label="Rotate camera left"
      >
        <RotateCcw size={14} />
      </button>
      <button
        className="btn !px-1.5 max-sm:!hidden"
        onClick={() => cameraApi.rotate?.(1)}
        title="Rotate right (E)"
        aria-label="Rotate camera right"
      >
        <RotateCw size={14} />
      </button>
      <button
        className="btn !px-1.5 max-sm:!hidden"
        onClick={() => cameraApi.zoom?.(1.25)}
        title="Zoom in (+)"
        aria-label="Zoom in"
      >
        <ZoomIn size={14} />
      </button>
      <button
        className="btn !px-1.5 max-sm:!hidden"
        onClick={() => cameraApi.zoom?.(0.8)}
        title="Zoom out (-)"
        aria-label="Zoom out"
      >
        <ZoomOut size={14} />
      </button>
      <button
        className="btn !px-1.5"
        onClick={() => s().focus({ kind: 'reset' })}
        title="Reset camera (0)"
        aria-label="Reset camera"
      >
        <Camera size={14} />
      </button>
      <button
        className={`btn !px-1.5 ${follow ? 'btn-active' : ''}`}
        disabled={selection?.kind !== 'bot' && !follow}
        onClick={() => {
          if (follow) s().setFollow(undefined);
          else if (selection?.kind === 'bot') {
            s().setFollow(selection.id);
            s().focus({ kind: 'bot', id: selection.id });
          }
        }}
        title="Follow selected Bot (F)"
        aria-label="Follow selected Bot"
      >
        <Crosshair size={14} />
      </button>
      <span className="mx-1 h-6 w-px shrink-0 bg-ink/30 max-sm:hidden" />
      <button
        className={`btn !px-1.5 ${soundOn ? 'btn-active' : ''}`}
        onClick={toggleSound}
        title={audioSettings.enabled ? 'Mute / unmute' : 'Enable sound'}
        aria-label="Toggle sound"
        data-testid="sound-toggle"
      >
        {soundOn ? <Volume2 size={14} /> : <VolumeX size={14} />}
        <span className="hidden text-[10px] sm:inline">
          {audioSettings.enabled ? (audioSettings.muted ? 'Muted' : 'Sound') : 'Enable sound'}
        </span>
      </button>
    </nav>
  );
}
