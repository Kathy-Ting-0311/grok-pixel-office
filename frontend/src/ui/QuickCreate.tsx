import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import {
  Bot,
  Building2,
  FileDown,
  LayoutTemplate,
  MessageSquarePlus,
  Plus,
  Users,
} from 'lucide-react';
import { useStore, type Modal } from '../store';
import { useLiveFlag } from '../live/liveFlag';

/**
 * The "+" Quick Create menu (after OpenMausBot's own "+" menu): New Chat, New Bot, New Group Chat,
 * New Department, Templates, Import. Cmd/Ctrl+N toggles it (N alone too, outside text fields, because some
 * browsers keep Cmd+N for a new window); arrow keys, Home/End and Enter navigate; Esc, Tab or a click
 * outside close it.
 */
export const useQuickMenu = create<{ open: boolean; set: (open: boolean) => void }>((set) => ({
  open: false,
  set: (open) => set({ open }),
}));

type Item = {
  id: string;
  label: string;
  hint: string;
  icon: typeof Plus;
  live: boolean;
  run: () => void;
};

const ITEMS: Item[] = [
  {
    id: 'new-chat',
    label: 'New Chat',
    hint: 'Start a conversation with a bot',
    icon: MessageSquarePlus,
    live: true,
    run: () => open('new-chat'),
  },
  {
    id: 'new-bot',
    label: 'New Bot',
    hint: 'Create a bot in OpenMausBot',
    icon: Bot,
    live: true,
    run: () => useStore.getState().openNewBot(),
  },
  {
    id: 'new-group',
    label: 'New Group Chat',
    hint: 'A room with several bots',
    icon: Users,
    live: true,
    run: () => open('new-group'),
  },
  {
    id: 'departments',
    label: 'New Department',
    hint: 'Create and manage departments',
    icon: Building2,
    live: true,
    run: () => open('departments'),
  },
  {
    id: 'templates',
    label: 'Templates',
    hint: 'Reusable bot setups',
    icon: LayoutTemplate,
    live: false,
    run: () => open('templates'),
  },
  {
    id: 'import',
    label: 'Import',
    hint: 'Team files and templates',
    icon: FileDown,
    live: true,
    run: () => open('import'),
  },
];

function open(m: Modal) {
  useStore.getState().openModal(m);
}

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
};

/** Global shortcut: Cmd/Ctrl+N anywhere, or N when not typing and nothing else is open. */
export function useQuickCreateShortcut() {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'n' || e.altKey || e.shiftKey || e.repeat) return;
      const mod = e.metaKey || e.ctrlKey;
      if (
        !mod &&
        (typing(e.target) || useStore.getState().modal || useStore.getState().mode === 'build')
      )
        return;
      if (mod && useStore.getState().modal) return;
      e.preventDefault();
      const s = useStore.getState();
      if (!s.leftOpen) s.toggleLeft();
      const m = useQuickMenu.getState();
      m.set(!m.open);
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
}

export function QuickCreateButton() {
  const isOpen = useQuickMenu((s) => s.open);
  const setOpen = useQuickMenu((s) => s.set);
  const live = useLiveFlag((s) => s.enabled);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

  // The sidebar scrolls (and clips), so the menu is drawn on <body>, placed under the button.
  const [pos, setPos] = useState<{ top: number; left: number }>();
  useLayoutEffect(() => {
    if (!isOpen) return;
    const place = () => {
      const r = button.current?.getBoundingClientRect();
      if (!r) return;
      const w = 240;
      setPos({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [isOpen]);
  const items = () => [
    ...(menu.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not([disabled])') ?? []),
  ];
  useEffect(() => {
    if (!isOpen || !pos) return;
    // The menu is in the DOM once this effect runs: focus its first item at once, so keys land there.
    items()[0]?.focus();
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
  }, [isOpen, setOpen, pos]);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  const onKey = (e: React.KeyboardEvent) => {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    const go = (n: number) => {
      e.preventDefault();
      list[(n + list.length) % list.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(list.length - 1);
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') close(false);
  };

  return (
    <div className="relative">
      <button
        ref={button}
        className={`btn !px-1 ${isOpen ? 'btn-active' : ''}`}
        onClick={() => setOpen(!isOpen)}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls="quick-create-menu"
        aria-label="Create"
        title={`Create (${mac ? '⌘' : 'Ctrl+'}N)`}
        data-testid="quick-create"
      >
        <Plus size={14} />
      </button>
      {isOpen &&
        pos &&
        createPortal(
          <div
            ref={menu}
            style={{ top: pos.top, left: pos.left }}
            id="quick-create-menu"
            role="menu"
            aria-label="Create"
            onKeyDown={onKey}
            className="fixed z-50 w-60 overflow-hidden rounded-lg border-2 border-ink bg-cream shadow-[3px_3px_0_0_rgba(0,0,0,0.85)]"
            data-testid="quick-create-menu"
          >
            <div className="border-b-2 border-ink/80 bg-ink px-2 py-1 font-mono text-[10px] text-cream">
              $ create <span className="opacity-60">— {mac ? '⌘' : 'Ctrl+'}N</span>
            </div>
            {ITEMS.map((it) => {
              const off = it.live && !live;
              const Icon = it.icon;
              return (
                <button
                  key={it.id}
                  role="menuitem"
                  disabled={off}
                  tabIndex={-1}
                  onClick={() => {
                    close(false);
                    it.run();
                  }}
                  className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs outline-none hover:bg-amber-100 focus:bg-amber-200 disabled:opacity-40"
                  title={
                    off
                      ? 'Needs OpenMausBot Live Control (ENABLE_MAUSBOT_LIVE_CONTROL=true).'
                      : it.hint
                  }
                  data-testid={`qc-${it.id}`}
                >
                  <Icon size={14} className="shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-bold">{it.label}</span>
                    <span className="block truncate text-[10px] text-stone-600">
                      {off ? 'Live Control is off' : it.hint}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </div>
  );
}
