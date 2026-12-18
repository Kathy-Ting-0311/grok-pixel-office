import { create } from 'zustand';
import { applyEvent, emptyTaskState, type TaskState } from '../../shared/events';
import { createDefaultLayout } from '../../shared/layout';
import {
  applyGameEvent,
  emptyProgression,
  recordChat,
  unlockAchievements,
  type Progression,
} from '../../shared/progression';
import { defaultAppearance, roster } from '../../shared/roster';
import type {
  Appearance,
  BotEvent,
  ConversationLine,
  EventSource,
  FloorType,
  OfficeLayout,
  Rotation,
  WallKind,
} from '../../shared/types';

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';
export type Mode = 'live' | 'build';
export type Selection =
  | { kind: 'bot'; id: string }
  | { kind: 'furniture'; uid: string }
  | { kind: 'room'; id: string }
  | null;
export type Modal =
  | null
  | 'settings'
  | 'achievements'
  | 'customize'
  | 'help'
  | 'results'
  | 'new-bot'
  | 'new-chat'
  | 'new-group'
  | 'departments'
  | 'templates'
  | 'import'
  | 'group-chat'
  | 'group-settings'
  | 'department-settings';
export type BuildTool = 'select' | 'place' | 'floor' | 'room' | 'wall' | 'erase';
export type Quality = 'low' | 'medium' | 'high';

export type Settings = {
  officeName: string;
  season: 'auto' | Season;
  dayNight: 'off' | 'clock' | 'fast';
  weather: 'auto' | 'clear' | 'rain' | 'snow' | 'clouds';
  quality: Quality;
  pixelArt: boolean;
  walls: 'cutaway' | 'full';
  maxBubbles: number;
  showStats: boolean;
  enableRotate: boolean;
  /** A toast when an OpenMausBot task finishes and its result is synced. */
  notifyResults: boolean;
  audio: {
    enabled: boolean;
    muted: boolean;
    master: number;
    ambient: number;
    character: number;
    notification: number;
  };
};

/** Phone-sized screen: side panels become sheets and only one is open at a time. */
export const isNarrow = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(max-width: 639px)').matches === true;
/** Touch-first device (phones, tablets): start on the cheaper graphics preset. */
export const isTouchDevice = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true;

export const defaultSettings = (): Settings => ({
  officeName: 'Pixel Office',
  season: 'auto',
  dayNight: 'off',
  weather: 'auto',
  quality: isTouchDevice() ? 'low' : 'medium',
  pixelArt: true,
  walls: 'cutaway',
  maxBubbles: 4,
  showStats: false,
  enableRotate: true,
  notifyResults: true,
  audio: {
    enabled: false,
    muted: false,
    master: 0.5,
    ambient: 0.4,
    character: 0.6,
    notification: 0.6,
  },
});

export type Connection = 'connecting' | 'backend' | 'fallback';

export type SourcesStatus = {
  localCache: {
    state: 'disabled' | 'watching' | 'error';
    dir?: string;
    authorizedAt?: string;
    files: number;
    accepted: number;
    rejected: number;
    unmatchedBots: number;
    duplicates: number;
    lastEventAt?: string;
    lastError?: string;
  };
  storedEvents: number;
};

export type Bubble = {
  botId: string;
  text: string;
  source: EventSource;
  kind: 'task' | 'meeting' | 'social' | 'status';
  until: number;
  id: string;
};

type CameraRequest = {
  kind: 'bot' | 'room' | 'reset' | 'tile';
  id?: string;
  x?: number;
  z?: number;
  nonce: number;
};

/** Pixel notification for a Bot joining or leaving (Grok Bot Desktop staff sync). */
export type StaffNotice = {
  id: number;
  kind: 'joined' | 'left';
  botId: string;
  name: string;
  role?: string;
  color: string;
};

export type Toast = {
  id: number;
  text: string;
  tone: 'info' | 'good' | 'warn';
  action?: { label: string; run: () => void };
};

type Store = {
  connection: Connection;
  sources?: SourcesStatus;
  events: BotEvent[];
  live: TaskState;
  conversations: ConversationLine[];
  bubbles: Record<string, Bubble>;

  layout: OfficeLayout;
  past: OfficeLayout[];
  future: OfficeLayout[];
  appearances: Record<string, Appearance>;
  progression: Progression;
  settings: Settings;

  mode: Mode;
  selection: Selection;
  modal: Modal;
  /** The OpenMausBot room open in the group chat window. */
  groupChatId?: string;
  /** The group chat or department (stable id) the open settings dialog edits. */
  editTarget?: string;
  openEditor: (m: 'group-settings' | 'department-settings', id: string) => void;
  /** Fields New Bot starts with (from a template). Cleared when New Bot closes. */
  newBotPrefill?: import('../../shared/quickCreate').TemplateInput;
  openGroupChat: (id: string) => void;
  openNewBot: (prefill?: import('../../shared/quickCreate').TemplateInput) => void;
  leftOpen: boolean;
  rightOpen: boolean;
  follow?: string;
  camera?: CameraRequest;
  build: {
    tool: BuildTool;
    catalogId?: string;
    rot: Rotation;
    floor: FloorType;
    roomId?: string;
    wallKind: WallKind;
    carrying?: string;
    warning?: string;
  };
  toasts: Toast[];
  /** Bumped whenever the roster (shared/roster.ts) gains or loses a Bot, so lists re-render. */
  rosterVersion: number;
  /** Last roster change this office has shown (persisted: no repeat notices after a reload). */
  staff: { ackSeq?: number };
  notices: StaffNotice[];
  notice: (n: Omit<StaffNotice, 'id'>) => void;

  ingest: (events: BotEvent[], opts?: { snapshot?: boolean }) => void;
  setConnection: (c: Connection) => void;
  setSources: (s: SourcesStatus) => void;
  say: (b: Omit<Bubble, 'until' | 'id'> & { duration?: number }) => void;
  chat: (a: string, b: string) => void;

  commitLayout: (next: OfficeLayout, label?: string) => void;
  undo: () => void;
  redo: () => void;
  setAppearance: (botId: string, a: Appearance) => void;
  setProgression: (p: Progression) => void;
  patchSettings: (p: Partial<Settings>) => void;
  patchAudio: (p: Partial<Settings['audio']>) => void;

  setMode: (m: Mode) => void;
  select: (s: Selection) => void;
  openModal: (m: Modal) => void;
  setBuild: (p: Partial<Store['build']>) => void;
  focus: (r: Omit<CameraRequest, 'nonce'>) => void;
  setFollow: (id?: string) => void;
  toggleLeft: () => void;
  toggleRight: () => void;
  toast: (text: string, tone?: Toast['tone'], action?: Toast['action']) => void;

};

const LS = 'pixel-office:v1:';
export const loadLocal = <T>(key: string): T | undefined => {
  try {
    const raw = localStorage.getItem(LS + key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
};
export const saveLocal = (key: string, value: unknown) => {
  try {
    localStorage.setItem(LS + key, JSON.stringify(value));
  } catch {
    /* storage unavailable: settings stay in memory */
  }
};

const initialAppearances = () =>
  Object.fromEntries(roster.map((b, i) => [b.id, defaultAppearance(b, i)]));

const shortText = (t: string, n = 72) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
let toastId = 0;
let bubbleSeq = 0;

export const useStore = create<Store>((set, get) => ({
  connection: 'connecting',
  events: [],
  live: emptyTaskState(),
  conversations: [],
  bubbles: {},
  layout: loadLocal<OfficeLayout>('layout') ?? createDefaultLayout(),
  past: [],
  future: [],
  appearances: {
    ...initialAppearances(),
    ...(loadLocal<Record<string, Appearance>>('appearances') ?? {}),
  },
  progression: loadLocal<Progression>('progression') ?? emptyProgression(),
  settings: {
    ...defaultSettings(),
    ...(loadLocal<Partial<Settings>>('settings') ?? {}),
    audio: {
      ...defaultSettings().audio,
      ...(loadLocal<Settings>('settings')?.audio ?? {}),
      enabled: false,
    },
  },
  mode: 'live',
  selection: null,
  modal: null,
  leftOpen: !isNarrow(),
  rightOpen: false,
  build: { tool: 'select', rot: 0, floor: 'wood', wallKind: 'wall' },
  toasts: [],
  rosterVersion: 0,
  staff: loadLocal<{ ackSeq?: number }>('staff') ?? {},
  notices: [],
  notice: (n) => {
    const id = ++toastId;
    set((s) => ({ notices: [...s.notices, { ...n, id }].slice(-4) }));
    setTimeout(() => set((s) => ({ notices: s.notices.filter((x) => x.id !== id) })), 6500);
  },

  ingest: (incoming, opts) => {
    if (!incoming.length) return;
    const s = get();
    const known = new Set(s.events.slice(-4000).map((e) => e.id));
    const fresh = incoming.filter((e) => !known.has(e.id));
    if (!fresh.length) return;
    let live = s.live;
    let progression = s.progression;
    const conversations = [...s.conversations];
    const bubbles = { ...s.bubbles };
    const now = Date.now();
    for (const e of fresh) {
      live = applyEvent(live, e);
      if (!opts?.snapshot) progression = applyGameEvent(progression, e);
      // Live replies are polled a few seconds after they are written; allow a longer window so a reply
      // that was read late (paused tab, slow poll) still gets a bubble.
      const liveMessage = e.type === 'message' && e.payload.kind === 'mausbot-live';
      const recent = now - Date.parse(e.timestamp) < (liveMessage ? 120000 : 20000);
      const text = typeof e.payload.text === 'string' ? e.payload.text : undefined;
      if (e.type === 'message' && text) {
        conversations.push({
          id: e.id,
          botId: e.botId,
          text,
          timestamp: e.timestamp,
          source: e.source,
          meetingId: e.payload.meetingId as string | undefined,
          taskId: e.taskId,
        });
        if (recent)
          bubbles[e.botId] = {
            id: `b${bubbleSeq++}`,
            botId: e.botId,
            text: shortText(text),
            source: e.source,
            kind: e.payload.meetingId ? 'meeting' : 'task',
            until: now + Math.min(9000, 2800 + text.length * 55),
          };
      }
      if (e.type === 'task_started' && recent) {
        const title = typeof e.payload.title === 'string' ? e.payload.title : 'New task';
        bubbles[e.botId] = {
          id: `b${bubbleSeq++}`,
          botId: e.botId,
          text: `📝 ${shortText(title, 48)}`,
          source: e.source,
          kind: 'task',
          until: now + 4500,
        };
      }
    }
    set({
      events: [...s.events, ...fresh].slice(-5000),
      live,
      progression,
      conversations: conversations.slice(-600),
      bubbles,
    });
  },
  setConnection: (connection) => set({ connection }),
  setSources: (sources) => set({ sources }),
  say: ({ duration, ...b }) =>
    set((s) => ({
      bubbles: {
        ...s.bubbles,
        [b.botId]: {
          ...b,
          id: `b${bubbleSeq++}`,
          until: Date.now() + (duration ?? Math.min(9000, 2800 + b.text.length * 55)),
        },
      },
    })),
  chat: (a, b) =>
    set((s) => ({ progression: recordChat(s.progression, a, b, new Date().toISOString()) })),

  commitLayout: (next, label) => {
    const s = get();
    set({
      layout: next,
      past: [...s.past, s.layout].slice(-100),
      future: [],
      progression: unlockAchievements(s.progression, new Date().toISOString(), next),
    });
    if (label) get().toast(label);
  },
  undo: () => {
    const s = get();
    const prev = s.past.at(-1);
    if (!prev) return;
    set({ layout: prev, past: s.past.slice(0, -1), future: [s.layout, ...s.future].slice(0, 100) });
  },
  redo: () => {
    const s = get();
    const next = s.future[0];
    if (!next) return;
    set({ layout: next, past: [...s.past, s.layout], future: s.future.slice(1) });
  },
  setAppearance: (botId, a) =>
    set((s) => {
      const progression = {
        ...s.progression,
        counters: {
          ...s.progression.counters,
          customizations: s.progression.counters.customizations + 1,
        },
      };
      return {
        appearances: { ...s.appearances, [botId]: a },
        progression: unlockAchievements(progression, new Date().toISOString()),
      };
    }),
  setProgression: (progression) => set({ progression }),
  patchSettings: (p) => set((s) => ({ settings: { ...s.settings, ...p } })),
  patchAudio: (p) =>
    set((s) => ({ settings: { ...s.settings, audio: { ...s.settings.audio, ...p } } })),

  setMode: (mode) =>
    set((s) => ({
      mode,
      selection: mode === 'build' && s.selection?.kind === 'bot' ? null : s.selection,
      rightOpen: mode === 'build' && isNarrow() ? false : s.rightOpen,
      build: { ...s.build, carrying: undefined, warning: undefined },
    })),
  select: (selection) =>
    set((s) => ({
      selection,
      rightOpen: selection ? true : s.rightOpen,
      leftOpen: selection && isNarrow() ? false : s.leftOpen,
    })),
  openModal: (modal) => set(modal === 'new-bot' ? { modal } : { modal, newBotPrefill: undefined }),
  openGroupChat: (id) => set({ modal: 'group-chat', groupChatId: id }),
  openEditor: (modal, id) => set({ modal, editTarget: id }),
  openNewBot: (prefill) => set({ modal: 'new-bot', newBotPrefill: prefill }),
  setBuild: (p) => set((s) => ({ build: { ...s.build, ...p } })),
  focus: (r) => set({ camera: { ...r, nonce: Math.random() } }),
  setFollow: (follow) => set({ follow }),
  toggleLeft: () =>
    set((s) => ({
      leftOpen: !s.leftOpen,
      rightOpen: !s.leftOpen && isNarrow() ? false : s.rightOpen,
    })),
  toggleRight: () =>
    set((s) => ({
      rightOpen: !s.rightOpen,
      leftOpen: !s.rightOpen && isNarrow() ? false : s.leftOpen,
    })),
  toast: (text, tone = 'info', action) => {
    const id = ++toastId;
    set((s) => ({ toasts: [...s.toasts, { id, text, tone, action }].slice(-4) }));
    setTimeout(
      () => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
      action ? 9000 : 3500,
    );
  },

}));

export const sourceLabel: Record<EventSource, string> = {
  real: 'REAL',
  simulated: 'SIMULATED',
  unknown: 'UNKNOWN',
};
