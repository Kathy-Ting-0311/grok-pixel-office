import { useStore } from '../store';

/** Pixel-style cards for Bots joining (新人入職) or leaving (離開本公司) the office. */
export function StaffNotices() {
  const notices = useStore((s) => s.notices);
  if (!notices.length) return null;
  return (
    <div
      className="pointer-events-none absolute left-1/2 top-28 z-50 flex -translate-x-1/2 flex-col items-center gap-2"
      aria-live="polite"
    >
      {notices.map((n) => (
        <div
          key={n.id}
          className="panel flex animate-bounce items-center gap-2 px-3 py-2 font-pixel [animation-iteration-count:2]"
          data-testid={`staff-notice-${n.kind}`}
        >
          <span
            className="grid h-9 w-9 place-items-center border-2 border-ink text-sm font-extrabold text-white [image-rendering:pixelated]"
            style={{ background: n.color }}
            aria-hidden
          >
            {n.name.slice(0, 1).toUpperCase()}
          </span>
          <span className="leading-tight">
            {n.kind === 'joined' ? (
              <>
                <span className="block text-[11px] font-extrabold text-emerald-700">新人入職</span>
                <span className="block text-xs font-bold">{n.name}</span>
                {n.role && <span className="block text-[10px] opacity-70">{n.role}</span>}
                <span className="block text-[10px] text-sky-700" data-testid="staff-notice-live">
                  已加入辦公室・可用 OpenMausBot Live 聊天
                </span>
              </>
            ) : (
              <span className="block text-xs font-bold">{n.name} 離開本公司</span>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}
