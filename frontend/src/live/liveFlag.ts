import { useEffect } from 'react';
import { create } from 'zustand';
import type { OfficeActivity } from '../../../shared/liveControl';

export const useLiveFlag = create<{ enabled: boolean; activity?: OfficeActivity }>(() => ({ enabled: false }));
export const setLiveControlEnabled = (enabled: boolean) => {
  if (useLiveFlag.getState().enabled !== enabled) useLiveFlag.setState({ enabled, activity: undefined });
};

/** One poll per office page serves both the team list and the selected conversation. */
export function useActivitySync() {
  const enabled = useLiveFlag(s => s.enabled);
  useEffect(() => {
    if (!enabled) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      let activity: OfficeActivity | undefined;
      try {
        const r = await fetch('/api/live-control/activity', { signal: AbortSignal.timeout(10000) });
        if (r.ok) activity = await r.json();
      } catch { /* Show an unavailable status until a fresh read succeeds. */ }
      if (closed) return;
      useLiveFlag.setState({ activity });
      timer = setTimeout(poll, 3000);
    };
    void poll();
    return () => { closed = true; clearTimeout(timer); };
  }, [enabled]);
}
