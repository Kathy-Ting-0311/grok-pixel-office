import { defaultAppearance, hireBot, isBaseBot, retireBot, roster, syncedBot } from '../../../shared/roster';
import { assignDesk, releaseDesk } from '../../../shared/staffing';
import { itemPoints } from '../../../shared/layout';
import { unseenChanges, type RosterSnapshot } from '../../../shared/staffRoster';
import type { OfficeLayout } from '../../../shared/types';
import { useStore } from '../store';
import { roomOfDepartment, useWorkspace } from '../live/workspace';
import { audio } from './audio';
import { world } from './world';

/**
 * Applies the OpenMausBot staff snapshot (SSE `roster`) to the office: characters, desks, office
 * size and the join / leave notices. Idempotent: the same snapshot twice changes nothing, and notices
 * fire only for changes newer than the persisted `staff.ackSeq` (none for a first-seen baseline).
 */
const welcoming = new Set<string>();
const departing = new Set<string>();
const SPAWN_GAP_MS = 1200;

world.on((e) => {
  if (e.kind === 'departed') finishDeparture(e.botId);
  if (e.kind === 'arrive' && welcoming.has(e.botId) && (e.purpose === 'deskIdle' || e.purpose === 'desk')) {
    welcoming.delete(e.botId);
    world.brains.get(e.botId)?.notify('completed');
    useStore.getState().say({ botId: e.botId, text: '👋 大家好！', source: 'real', kind: 'status', duration: 3500 });
    audio.notify('done');
  }
});

function bump(p: Partial<ReturnType<typeof useStore.getState>> = {}) {
  useStore.setState((s) => ({ ...p, rosterVersion: s.rosterVersion + 1 }));
}

function finishDeparture(botId: string) {
  if (!departing.has(botId) && !world.brains.has(botId)) return;
  departing.delete(botId);
  welcoming.delete(botId);
  world.removeBot(botId);
  retireBot(botId);
  const s = useStore.getState();
  bump({
    layout: releaseDesk(s.layout, botId),
    selection: s.selection?.kind === 'bot' && s.selection.id === botId ? null : s.selection,
    follow: s.follow === botId ? undefined : s.follow,
  });
}

let lastSnap: RosterSnapshot | null = null;
let roomSig = '';
/** A department linked to (or unlinked from) an office room: seat its Bots again. Only on a real change. */
useWorkspace.subscribe((w) => {
  const sig = w.departments.map((d) => `${d.name.toLowerCase()}=${d.roomId ?? ''}`).sort().join('|');
  if (sig === roomSig) return;
  roomSig = sig;
  if (lastSnap) applyRoster(lastSnap);
});

/**
 * A desk added or removed (Build mode) while a department is linked to a room: seat again, so bots
 * waiting for space in their room move in. Keyed on the set of desks, which re-seating changes at
 * most once, so this settles.
 */
let deskSig = '';
useStore.subscribe((s) => {
  const sig = s.layout.furniture
    .filter((f) => itemPoints(f).some((p) => p.kind === 'desk'))
    .map((f) => f.uid)
    .sort()
    .join(',');
  if (sig === deskSig) return;
  const first = !deskSig;
  deskSig = sig;
  if (!first && lastSnap && roomOfDepartment().size) queueMicrotask(() => lastSnap && applyRoster(lastSnap));
});

export function applyRoster(snap: RosterSnapshot | null) {
  if (!snap) return;
  lastSnap = snap;
  const rooms = roomOfDepartment();
  const s = useStore.getState();
  // A server whose history restarted (seq below our ack) is a new baseline, not a batch of hires.
  const ack = s.staff.ackSeq !== undefined && s.staff.ackSeq > snap.seq ? undefined : s.staff.ackSeq;
  const fresh = unseenChanges(snap, ack);
  const wanted = new Map(snap.bots.map((b) => [b.id, b]));
  const joinedNow = new Set(fresh.filter((c) => c.kind === 'joined' && wanted.has(c.bot.id)).map((c) => c.bot.id));
  const leftNow = new Set(fresh.filter((c) => c.kind === 'left').map((c) => c.bot.id));

  let layout: OfficeLayout = s.layout;
  let expanded = false;
  const appearances = { ...s.appearances };
  const spawns: { id: string; animate: boolean }[] = [];
  for (const rb of snap.bots) {
    const bot = syncedBot(rb);
    const present = roster.some((b) => b.id === bot.id);
    hireBot(bot);
    appearances[bot.id] ??= defaultAppearance(bot);
    // A Bot whose department is linked to an office room sits there (when the room has space).
    const r = assignDesk(layout, bot.id, true, rb.department ? rooms.get(rb.department.toLowerCase()) : undefined);
    if ('error' in r) s.toast(`${bot.name}: ${r.error}`, 'warn');
    else {
      layout = r.layout;
      expanded ||= r.outcome === 'expanded';
    }
    if (!present || !world.brains.has(bot.id)) spawns.push({ id: bot.id, animate: joinedNow.has(bot.id) });
    if (joinedNow.has(bot.id))
      s.notice({ kind: 'joined', botId: bot.id, name: bot.name, role: rb.role, color: bot.color });
  }
  // Desks still held by synced Bots that are gone (e.g. removed while this page was closed).
  for (const id of Object.keys(layout.deskAssignments))
    if (!isBaseBot(id) && !wanted.has(id) && !world.brains.has(id)) layout = releaseDesk(layout, id);

  useStore.setState({ layout, appearances, staff: { ackSeq: snap.seq } });
  // world.setLayout ran in the store subscription above, so desks exist before anyone sits down.
  spawns.forEach(({ id, animate }, i) => {
    const bot = roster.find((b) => b.id === id)!;
    if (!animate) return void world.addBot(bot.id, bot.trait, bot.isChief);
    welcoming.add(id);
    setTimeout(() => {
      if (!roster.some((b) => b.id === id)) return;
      world.addBot(bot.id, bot.trait, bot.isChief, { atEntrance: true });
      useStore.getState().focus({ kind: 'bot', id });
    }, i * SPAWN_GAP_MS);
  });
  if (spawns.some((x) => x.animate)) audio.notify('info');

  for (const b of roster.filter((x) => !isBaseBot(x.id) && !wanted.has(x.id))) {
    if (departing.has(b.id)) continue;
    if (leftNow.has(b.id)) {
      s.notice({ kind: 'left', botId: b.id, name: b.name, color: b.color });
      audio.notify('info');
    }
    departing.add(b.id);
    // Walk out through the entrance when the scene is running; otherwise leave at once.
    if (!(leftNow.has(b.id) && !world.paused && world.leave(b.id))) finishDeparture(b.id);
  }
  bump();
  if (expanded) {
    s.toast('Office expanded: new Expansion Wing.', 'good');
    useStore.getState().focus({ kind: 'reset' });
  }
}
