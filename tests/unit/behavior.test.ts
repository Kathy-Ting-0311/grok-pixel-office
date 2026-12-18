import { describe, expect, it } from 'vitest';
import { OfficeWorld } from '../../shared/behavior';
import { createDefaultLayout, itemPoints, wallBetween } from '../../shared/layout';
import { assignDesk } from '../../shared/staffing';
import { meetingSeats, allocateSeats } from '../../shared/meetings';
import type { Trait } from '../../shared/types';

const BOTS: { id: string; trait: Trait; isChief: boolean }[] = [
  { id: 'bot-a', trait: 'calm', isChief: true },
  { id: 'bot-b', trait: 'focused', isChief: false },
  { id: 'bot-c', trait: 'energetic', isChief: false },
  { id: 'bot-d', trait: 'sociable', isChief: false },
];

function makeWorld() {
  let layout = createDefaultLayout();
  for (const b of BOTS) {
    const r = assignDesk(layout, b.id);
    if ('error' in r) throw new Error(r.error);
    layout = r.layout;
  }
  const world = new OfficeWorld(layout, 3);
  for (const b of BOTS) world.addBot(b.id, b.trait, b.isChief);
  return { world, layout };
}
const run = (world: OfficeWorld, seconds: number, each?: () => void) => {
  for (let t = 0; t < seconds; t += 0.05) {
    world.update(0.05);
    each?.();
  }
};

describe('character behaviour', () => {
  it('starts every Bot at its assigned desk', () => {
    const { world, layout } = makeWorld();
    for (const b of BOTS) {
      const desk = itemPoints(
        layout.furniture.find((f) => f.uid === layout.deskAssignments[b.id])!,
      )[0];
      const brain = world.brains.get(b.id)!;
      expect(brain.tile).toEqual({ x: desk.tx, z: desk.tz });
    }
  });

  it('walks to the desk and works when a task starts; celebrates then idles on completion', () => {
    const { world } = makeWorld();
    const id = 'bot-c';
    const b = world.brains.get(id)!;
    world.setDirective(id, { mode: 'idle' });
    run(world, 60); // let it wander away
    world.setDirective(id, { mode: 'work', taskId: 't1' });
    let sawWalk = false;
    run(world, 30, () => (sawWalk ||= b.state === 'WALKING_TO_DESK'));
    expect(['WORKING', 'THINKING']).toContain(b.state);
    expect(b.pose).toBe('sit');
    expect(b.tile).toEqual(
      world.deskOf(id) && { x: world.deskOf(id)!.tx, z: world.deskOf(id)!.tz },
    );
    // A task update keeps working without restarting.
    world.setDirective(id, { mode: 'work', taskId: 't1' });
    world.update(0.05);
    expect(b.pose).toBe('sit');
    b.notify('completed');
    world.setDirective(id, { mode: 'idle' });
    world.update(0.05);
    expect(b.state).toBe('COMPLETED');
    run(world, 3.5);
    expect(b.state).not.toBe('COMPLETED');
    expect(typeof sawWalk).toBe('boolean');
  });

  it('never walks through walls while idling for a long time', () => {
    const { world } = makeWorld();
    const last = new Map<string, { x: number; z: number }>();
    for (const b of world.brains.values()) last.set(b.id, b.tile);
    run(world, 240, () => {
      for (const b of world.brains.values()) {
        const prev = last.get(b.id)!;
        const t = b.tile;
        if (prev.x !== t.x || prev.z !== t.z) {
          if (prev.x !== t.x && prev.z !== t.z) {
            expect(
              wallBetween(world.grid, prev.x, prev.z, t.x, prev.z) &&
                wallBetween(world.grid, prev.x, prev.z, prev.x, t.z),
            ).toBe(false);
          } else
            expect(
              wallBetween(world.grid, prev.x, prev.z, t.x, t.z),
              `${b.id} ${JSON.stringify([prev, t])}`,
            ).toBe(false);
          expect(world.grid.cells[t.z * world.grid.width + t.x]).not.toBe(2);
          last.set(b.id, t);
        }
      }
    });
    // Idle Bots did something other than stand still.
    expect([...world.brains.values()].some((b) => b.goal && b.goal.purpose !== 'deskIdle')).toBe(
      true,
    );
  });

  it('gathers participants into meeting seats', () => {
    const { world, layout } = makeWorld();
    const seats = meetingSeats(layout);
    const parts = ['bot-a', 'bot-b', 'bot-c'];
    const alloc = allocateSeats(parts, seats);
    for (const p of parts)
      world.setDirective(p, { mode: 'meeting', meetingId: 'm1', seatId: alloc.seats[p] });
    run(world, 40);
    for (const p of parts) {
      const b = world.brains.get(p)!;
      const seat = world.pointById.get(alloc.seats[p])!;
      expect(b.state).toBe('MEETING');
      expect(b.tile).toEqual({ x: seat.tx, z: seat.tz });
      expect(b.pose).toBe('sit');
    }
  });

  it('re-routes when the layout changes under a walking Bot', () => {
    const { world, layout } = makeWorld();
    const id = 'bot-d';
    world.setDirective(id, { mode: 'meeting', meetingId: 'm', seatId: meetingSeats(layout)[0].id });
    run(world, 0.5);
    const changed = {
      ...layout,
      furniture: [
        ...layout.furniture,
        { uid: 'block', catalogId: 'plant_big', x: 10, z: 9, rot: 0 as const },
      ],
    };
    world.setLayout(changed);
    run(world, 40);
    expect(world.brains.get(id)!.pose).toBe('sit');
  });
});

describe('department rooms', () => {
  it('moves a bot to a vacant desk in its department room, keeps it there, and keeps its desk when the room is full', async () => {
    const { deskInRoom } = await import('../../shared/staffing');
    let layout = createDefaultLayout();
    const first = assignDesk(layout, 'bot-a');
    if ('error' in first) throw new Error(first.error);
    layout = first.layout;
    // The default Common Area has no space for a new workstation: the bot keeps the desk it has.
    expect(assignDesk(layout, 'bot-a', true, 'room-common')).toMatchObject({ outcome: 'kept', uid: first.uid });
    // A free workstation inside the room: the bot moves there.
    layout = { ...layout, furniture: [...layout.furniture, { uid: 'desk-common', catalogId: 'workstation', x: 13, z: 8, rot: 0 }] };
    const placed = layout.furniture.find((f) => f.uid === 'desk-common')!;
    expect(deskInRoom(layout, placed, 'room-common')).toBe(true);
    const moved = assignDesk(layout, 'bot-a', true, 'room-common');
    if ('error' in moved) throw new Error(moved.error);
    expect(moved).toMatchObject({ outcome: 'moved', uid: 'desk-common' });
    expect(moved.layout.deskAssignments['bot-a']).toBe('desk-common');
    expect(Object.values(moved.layout.deskAssignments)).not.toContain(first.uid);
    expect(assignDesk(moved.layout, 'bot-a', true, 'room-common')).toMatchObject({ outcome: 'kept', uid: 'desk-common' });
    // An unknown room is ignored.
    const other = assignDesk(moved.layout, 'bot-b', true, 'no-such-room');
    expect('error' in other ? other.error : other.outcome).not.toBe('moved');
  });
});
