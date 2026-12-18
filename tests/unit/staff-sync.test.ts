import { describe, expect, it } from 'vitest';
import { OfficeWorld, type SocialEvent } from '../../shared/behavior';
import { checkEssentialRoutes, createDefaultLayout, itemCells, validatePlacement } from '../../shared/layout';
import { botById, hireBot, retireBot, roster, syncedBot } from '../../shared/roster';
import { AUTO_DESK_PREFIX, assignDesk, expandOffice, releaseDesk, vacantDesks } from '../../shared/staffing';
import { reconcileRoster, unseenChanges, type RosterBot } from '../../shared/staffRoster';
import type { OfficeLayout } from '../../shared/types';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const rb = (id: string, name = id.slice(0, 4)): RosterBot => ({ id, name });

describe('reconcileRoster', () => {
  it('treats the first roster as a baseline, not as new employees', () => {
    const r = reconcileRoster(undefined, [rb(A), rb(B)]);
    expect(r.changes).toEqual([]);
    expect(r.next.bots.map((b) => b.id)).toEqual([A, B]);
    expect(unseenChanges(r.next, undefined)).toEqual([]);
  });

  it('confirms a join once and a deletion only after two complete discoveries without it', () => {
    let s = reconcileRoster(undefined, [rb(A)]).next;
    const j = reconcileRoster(s, [rb(A), rb(B)]);
    expect(j.changes.map((c) => [c.kind, c.bot.id])).toEqual([['joined', B]]);
    s = j.next;
    expect(reconcileRoster(s, [rb(A), rb(B)]).changes).toEqual([]); // repeat: no duplicate join
    const miss1 = reconcileRoster(s, [rb(A)]);
    expect(miss1.changes).toEqual([]);
    expect(miss1.next.bots.map((b) => b.id)).toContain(B);
    const miss2 = reconcileRoster(miss1.next, [rb(A)]);
    expect(miss2.changes.map((c) => [c.kind, c.bot.id])).toEqual([['left', B]]);
    expect(miss2.next.bots.map((b) => b.id)).toEqual([A]);
  });

  it('resets the miss count when the Bot comes back, and renames silently', () => {
    const s0 = reconcileRoster(undefined, [rb(A, 'Old')]).next;
    const s1 = reconcileRoster(s0, []).next;
    const s2 = reconcileRoster(s1, [rb(A, 'New')]);
    expect(s2.changes).toEqual([]);
    expect(s2.next.missing).toEqual({});
    expect(s2.next.bots[0].name).toBe('New');
  });

  it('handles several joins and deletions in one update, with increasing seq', () => {
    let s = reconcileRoster(undefined, [rb(A), rb(B)]).next;
    s = reconcileRoster(s, [rb(C)]).next;
    const r = reconcileRoster(s, [rb(C), rb('d'), rb('e')]);
    expect(r.changes.map((c) => `${c.kind}:${c.bot.id}:${c.seq}`)).toEqual([
      `left:${A}:2`,
      `left:${B}:3`,
      'joined:d:4',
      'joined:e:5',
    ]);
    expect(unseenChanges(r.next, 3).map((c) => c.seq)).toEqual([4, 5]);
  });

  it('identifies Bots by id, not name', () => {
    const s = reconcileRoster(undefined, [rb(A, 'Same')]).next;
    const r = reconcileRoster(s, [rb(A, 'Same'), rb(B, 'Same')]);
    expect(r.changes.map((c) => c.bot.id)).toEqual([B]);
  });
});

// ------------------------------------------------------------------ workstations & expansion

const furnitureKey = (l: OfficeLayout) =>
  l.furniture.filter((f) => !f.uid.startsWith(AUTO_DESK_PREFIX)).map((f) => `${f.uid}@${f.x},${f.z},${f.rot}`);

describe('workstation allocation', () => {
  it('reuses a vacant desk before adding one', () => {
    const l = createDefaultLayout();
    // No built-in assignments remain, so every desk is vacant.
    expect(vacantDesks(l).length).toBe(6);
    const r = assignDesk(l, A);
    if ('error' in r) throw new Error(r.error);
    expect(r).toMatchObject({ outcome: 'reused' });
    expect(l.furniture.some((f) => f.uid === r.uid)).toBe(true);
  });

  it('keeps an existing assignment', () => {
    const l = createDefaultLayout();
    const r = assignDesk(l, A);
    if ('error' in r) throw new Error(r.error);
    expect(assignDesk(r.layout, A)).toMatchObject({ outcome: 'kept', uid: r.uid });
  });

  it('adds collision-free, reachable workstations and expands the office when full', () => {
    let l = createDefaultLayout();
    const before = furnitureKey(l);
    const outcomes: string[] = [];
    for (let i = 0; i < 24; i++) {
      const r = assignDesk(l, `bot-${i}`);
      if ('error' in r) throw new Error(r.error);
      outcomes.push(r.outcome);
      const added = r.layout.furniture.find((f) => f.uid === r.uid)!;
      expect(validatePlacement(r.layout, added).ok).toBe(true);
      l = r.layout;
    }
    expect(outcomes).toContain('reused');
    expect(outcomes).toContain('created');
    expect(outcomes).toContain('expanded');
    expect(l.width).toBeGreaterThan(16);
    const routes = checkEssentialRoutes(l);
    expect(routes.ok).toBe(true);
    // One desk per Bot, and existing furniture and the entrance are untouched.
    const uids = Object.values(l.deskAssignments);
    expect(new Set(uids).size).toBe(uids.length);
    expect(furnitureKey(l)).toEqual(before);
    expect(l.entrance).toEqual({ x: 7, z: 11 });
    // No two items share a blocking cell.
    const cells = l.furniture.flatMap((f) => itemCells(f).filter((c) => c.kind !== 'F').map((c) => `${c.x},${c.z}`));
    expect(new Set(cells).size).toBe(cells.length);
  });

  it('release removes only automatically added workstations', () => {
    let l = createDefaultLayout();
    const reused = assignDesk(l, 'bot-reuse');
    if ('error' in reused) throw new Error(reused.error);
    l = reused.layout;
    let autoUid: string | undefined;
    let autoBot = '';
    for (let i = 0; i < 20 && !autoUid; i++) {
      const r = assignDesk(l, `bot-${i}`);
      if ('error' in r) throw new Error(r.error);
      l = r.layout;
      if (r.uid.startsWith(AUTO_DESK_PREFIX)) {
        autoUid = r.uid;
        autoBot = `bot-${i}`;
      }
    }
    expect(autoUid).toBeDefined();
    // Releasing an auto workstation removes the furniture too.
    const released = releaseDesk(l, autoBot);
    expect(released.deskAssignments[autoBot]).toBeUndefined();
    expect(released.furniture.some((f) => f.uid === autoUid)).toBe(false);
    // Releasing a reused manual desk keeps the furniture.
    const manual = releaseDesk(l, 'bot-reuse');
    expect(manual.deskAssignments['bot-reuse']).toBeUndefined();
    expect(manual.furniture.some((f) => f.uid === reused.uid)).toBe(true);
  });
});

describe('office expansion', () => {
  it('grows east, keeps content and coordinates, and stays routable', () => {
    const l = createDefaultLayout();
    const e = expandOffice(l);
    if (typeof e === 'string') throw new Error(e);
    expect(e.width).toBe(20);
    expect(e.depth).toBe(12);
    expect(furnitureKey(e)).toEqual(furnitureKey(l));
    expect(e.entrance).toEqual(l.entrance);
    expect(e.rooms.some((r) => r.id === 'room-wing')).toBe(true);
    expect(checkEssentialRoutes(e).ok).toBe(true);
    // Old tiles unchanged.
    for (let z = 0; z < l.depth; z++)
      for (let x = 0; x < l.width; x++) expect(e.tiles[z * e.width + x]).toEqual(l.tiles[z * l.width + x]);
    // The meeting room keeps a wall on its old east side.
    expect(e.walls.some((w) => w.side === 'w' && w.x === 16 && w.z === 1)).toBe(true);
  });

  it('refuses to grow past the maximum size', () => {
    let l: OfficeLayout = createDefaultLayout();
    for (let i = 0; i < 10; i++) {
      const e = expandOffice(l);
      if (typeof e === 'string') {
        expect(l.width).toBe(40);
        return;
      }
      l = e;
    }
    throw new Error('never stopped growing');
  });
});

// ------------------------------------------------------------------ characters

describe('onboarding and departure movement', () => {
  const run = (w: OfficeWorld, seconds: number, until?: () => boolean) => {
    for (let t = 0; t < seconds * 20; t++) {
      w.update(0.05);
      if (until?.()) return true;
    }
    return false;
  };

  it('a new hire spawns at the entrance and walks to its desk; a leaver walks out and departs', () => {
    const r = assignDesk(createDefaultLayout(), A);
    if ('error' in r) throw new Error(r.error);
    const w = new OfficeWorld(r.layout, 3);
    const events: SocialEvent[] = [];
    w.on((e) => events.push(e));
    const b = w.addBot(A, 'focused', false, { atEntrance: true });
    expect(Math.abs(b.tile.x - r.layout.entrance.x) + Math.abs(b.tile.z - r.layout.entrance.z)).toBeLessThanOrEqual(1);
    expect(w.addBot(A, 'focused')).toBe(b); // no duplicate character
    const desk = w.deskOf(A)!;
    expect(run(w, 30, () => events.some((e) => e.kind === 'arrive' && e.botId === A))).toBe(true);
    expect(b.tile).toEqual({ x: desk.tx, z: desk.tz });

    w.leave(A);
    expect(run(w, 30, () => events.some((e) => e.kind === 'departed' && e.botId === A))).toBe(true);
    w.removeBot(A);
    expect(w.brains.has(A)).toBe(false);
    expect([...w.reservations.values()]).not.toContain(A);
  });

  it('retiring a synced Bot removes it but keeps its name for history', () => {
    const id = 'zzz-synced-bot';
    hireBot(syncedBot({ id, name: 'Zed' }));
    expect(botById(id)?.name).toBe('Zed');
    retireBot(id);
    expect(roster.some((b) => b.id === id)).toBe(false);
    expect(botById(id)?.name).toBe('Zed'); // the "former" record keeps the name
  });
});
