import { useLiveFlag } from '../live/liveFlag';
import { OfficeWorld } from '../../../shared/behavior';
import { activeTaskFor } from '../../../shared/events';
import { allocateSeats, meetingSeats } from '../../../shared/meetings';
import { botById, roster } from '../../../shared/roster';
import type { BotEvent } from '../../../shared/types';
import { useStore } from '../store';

/**
 * Bridges verified task/meeting state (store) to visual behaviour (OfficeWorld).
 * Directives come ONLY from task/meeting state; idle wandering never changes task data.
 */
export const world = new OfficeWorld(useStore.getState().layout, Date.now() & 0xffff);
for (const b of roster) world.addBot(b.id, b.trait, b.isChief);

const seatPlans = new Map<string, Record<string, string>>();
function syncDirectives() {
  const s = useStore.getState();
  const state = s.live;
  const active = Object.values(state.meetings).filter((m) => m.state === 'in_progress');
  const inMeeting = new Map<string, string>();
  for (const m of active) {
    if (!seatPlans.has(m.id)) {
      const reserved = Object.fromEntries(
        [...world.reservations].filter(([pid]) => world.pointById.get(pid)?.kind !== 'desk'),
      );
      const from = Object.fromEntries(
        m.participants.map((p) => [p, world.brains.get(p)?.tile ?? { x: 0, z: 0 }]),
      );
      seatPlans.set(
        m.id,
        allocateSeats(m.participants, meetingSeats(s.layout), reserved, from).seats,
      );
    }
    for (const p of m.participants) if (world.brains.has(p)) inMeeting.set(p, m.id);
  }
  for (const id of seatPlans.keys()) if (!active.some((m) => m.id === id)) seatPlans.delete(id);
  for (const b of roster) {
    const meetingId = inMeeting.get(b.id);
    if (meetingId) {
      world.setDirective(b.id, {
        mode: 'meeting',
        meetingId,
        seatId: seatPlans.get(meetingId)?.[b.id],
      });
      continue;
    }
    const live = useLiveFlag.getState();
    if (live.enabled && s.mode === 'live' && live.activity?.bots[b.id] === 'working') {
      world.setDirective(b.id, { mode: 'work', taskId: 'mausbot:' + b.id });
      continue;
    }
    const task = activeTaskFor(state, b.id);
    if (task) world.setDirective(b.id, { mode: 'work', taskId: task.id });
    else if (state.botStatus[b.id]?.status === 'offline')
      world.setDirective(b.id, { mode: 'offline' });
    else world.setDirective(b.id, { mode: 'idle' });
  }
}

useLiveFlag.subscribe(syncDirectives);

/** Fire completion/failure flourishes for newly applied events. */
function react(events: BotEvent[]) {
  for (const e of events) {
    const brain = world.brains.get(e.botId);
    if (!brain) continue;
    if (e.type === 'task_completed') brain.notify('completed');
    if (e.type === 'task_failed') brain.notify('failed');
    // A placed task's model turn: show the existing THINKING pose at the desk for a moment.
    if (
      e.type === 'status_changed' &&
      e.payload.status === 'thinking' &&
      brain.state === 'WORKING'
    ) {
      brain.state = 'THINKING';
      brain.thinkTimer = 3;
    }
  }
}

let lastEventId: string | undefined;
useStore.subscribe((s, prev) => {
  if (s.layout !== prev.layout) {
    world.setLayout(s.layout);
    seatPlans.clear();
  }
  world.paused = s.mode === 'build';
  if (s.events !== prev.events) {
    const from = lastEventId ? s.events.findIndex((e) => e.id === lastEventId) + 1 : 0;
    if (s.mode === 'live')
      react(s.events.slice(from).filter((e) => Date.now() - Date.parse(e.timestamp) < 15000));
    lastEventId = s.events.at(-1)?.id;
  }
  if (s.live !== prev.live || s.mode !== prev.mode || s.layout !== prev.layout) syncDirectives();
});
syncDirectives();

export const botName = (id: string) => botById(id)?.name ?? id;
