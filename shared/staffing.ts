import {
  buildNavGrid,
  cellAt,
  checkEssentialRoutes,
  inBounds,
  itemPoints,
  newUid,
  reachable,
  resizeLayout,
  roomAt,
  tileIndex,
  validatePlacement,
} from './layout';
import type { FurnitureItem, OfficeLayout, RoomType, Wall } from './types';

/** Workstations the office adds by itself carry this uid prefix; only these are ever auto-removed. */
export const AUTO_DESK_PREFIX = 'auto-ws';
export const WING_ROOM_ID = 'room-wing';
/** Tiles added per automatic expansion (east side, so existing content keeps its coordinates). */
export const EXPANSION_STEP = 4;

const isAutoDesk = (uid: string) => uid.startsWith(AUTO_DESK_PREFIX);

/** Unassigned furniture with a reachable desk point. Plain workstations first, executive desks last. */
export function vacantDesks(layout: OfficeLayout): FurnitureItem[] {
  const taken = new Set(Object.values(layout.deskAssignments));
  const seen = reachable(buildNavGrid(layout), layout.entrance);
  const rank = (f: FurnitureItem) => (f.catalogId === 'workstation' ? 0 : f.catalogId === 'exec_desk' ? 2 : 1);
  return layout.furniture
    .filter(
      (f) =>
        !taken.has(f.uid) &&
        itemPoints(f).some(
          (p) => p.kind === 'desk' && inBounds(layout, p.tx, p.tz) && seen[tileIndex(layout, p.tx, p.tz)] === 1,
        ),
    )
    .sort((a, b) => rank(a) - rank(b));
}

const deskRooms: RoomType[][] = [['work'], ['common', 'lounge', 'custom', 'reception']];

/**
 * A free spot for a new 1×2 workstation (desk north, chair south) for `botId`. Keeps a free column on
 * both sides and a free tile behind the chair so aisles stay open, and refuses any spot that would make
 * an assigned desk, a room or a previously reachable interaction point unreachable.
 */
export function findDeskSpot(layout: OfficeLayout, botId: string, roomId?: string): FurnitureItem | undefined {
  const base = checkEssentialRoutes(layout);
  const baseWarnings = base.ok ? base.warnings.length : Infinity;
  const grid = buildNavGrid(layout);
  const free = (x: number, z: number) => cellAt(grid, x, z) === 0;
  // In a department's linked room any room type is fine; otherwise work rooms first, then shared rooms.
  for (const types of roomId ? [[]] : deskRooms) {
    const inRoom = (x: number, z: number) => {
      const r = roomAt(layout, x, z);
      return !!r && (roomId ? r.id === roomId : types.includes(r.type));
    };
    for (let z = 1; z < layout.depth - 2; z++)
      for (let x = 0; x < layout.width; x++) {
        if (!inRoom(x, z) || !inRoom(x, z + 1)) continue;
        if (![z, z + 1].every((zz) => free(x, zz) && free(x - 1, zz) && free(x + 1, zz))) continue;
        if (!free(x, z + 2) || !free(x, z - 1)) continue;
        if ((x === layout.entrance.x && Math.abs(z - layout.entrance.z) < 3)) continue;
        const f: FurnitureItem = { uid: newUid(AUTO_DESK_PREFIX), catalogId: 'workstation', x, z, rot: 0 };
        if (!validatePlacement(layout, f).ok) continue;
        const check = checkEssentialRoutes({
          ...layout,
          furniture: [...layout.furniture, f],
          deskAssignments: { ...layout.deskAssignments, [botId]: f.uid },
        });
        if (check.ok && check.warnings.length <= baseWarnings) return f;
      }
  }
  return undefined;
}

/**
 * Grow the office east by `step` tiles. Existing tiles, rooms, furniture, walls and the entrance keep
 * their coordinates; the new strip becomes the work room "Expansion Wing". Non-work rooms on the old
 * east edge keep a wall there; if that would cut the wing off, a door is opened in it.
 */
export function expandOffice(layout: OfficeLayout, step = EXPANSION_STEP): OfficeLayout | string {
  let next = layout;
  for (let i = 0; i < step; i++) {
    const r = resizeLayout(next, 'east', 1);
    if (typeof r === 'string') {
      if (i === 0) return r;
      break;
    }
    next = r;
  }
  const oldW = layout.width;
  const rooms = next.rooms.some((r) => r.id === WING_ROOM_ID)
    ? next.rooms
    : [...next.rooms, { id: WING_ROOM_ID, name: 'Expansion Wing', type: 'work' as const }];
  const tiles = next.tiles.map((t, i) => (i % next.width >= oldW ? { floor: 'tile' as const, roomId: WING_ROOM_ID } : t));
  const oldEdge = new Map(layout.walls.filter((w) => w.side === 'w' && w.x === oldW).map((w) => [w.z, w.kind]));
  const seams: Wall[] = [];
  for (let z = 0; z < layout.depth; z++) {
    const room = roomAt(layout, oldW - 1, z);
    if (!room || room.type === 'work') continue;
    const kind = oldEdge.get(z) ?? 'wall';
    seams.push({ x: oldW, z, side: 'w', kind: kind === 'window' ? 'glass' : kind });
  }
  let out: OfficeLayout = { ...next, rooms, tiles, walls: [...next.walls, ...seams] };
  let check = checkEssentialRoutes(out);
  if (!check.ok && seams.length) {
    const order = [...seams].sort((a, b) => Math.abs(a.z - layout.depth / 2) - Math.abs(b.z - layout.depth / 2));
    for (const s of order) {
      const walls = out.walls.map((w) => (w === s ? { ...w, kind: 'door' as const } : w));
      const tryOut = { ...out, walls };
      check = checkEssentialRoutes(tryOut);
      if (check.ok) {
        out = tryOut;
        break;
      }
    }
  }
  return check.ok ? out : check.reason;
}

export type DeskResult =
  | { layout: OfficeLayout; uid: string; outcome: 'kept' | 'reused' | 'created' | 'expanded' | 'moved' }
  | { error: string };

/** True when one of the item's desk points lies in the room. */
export function deskInRoom(layout: OfficeLayout, f: FurnitureItem, roomId: string) {
  return itemPoints(f).some((p) => p.kind === 'desk' && roomAt(layout, p.tx, p.tz)?.id === roomId);
}

/**
 * One workstation per Bot: keep, reuse a vacant one, add one, or expand the office and add one. With
 * `roomId` (the office room the Bot's department is linked to) the Bot moves to a vacant desk in that room,
 * or a new workstation there; when the room is full it keeps the desk it has.
 */
export function assignDesk(layout: OfficeLayout, botId: string, autoExpand = true, roomId?: string): DeskResult {
  const cur = layout.deskAssignments[botId];
  if (roomId && layout.rooms.some((r) => r.id === roomId)) {
    const curItem = cur ? layout.furniture.find((f) => f.uid === cur) : undefined;
    if (curItem && deskInRoom(layout, curItem, roomId)) return { layout, uid: curItem.uid, outcome: 'kept' };
    const v = vacantDesks(layout).find((f) => deskInRoom(layout, f, roomId));
    if (v) {
      const base = releaseDesk(layout, botId);
      return { layout: { ...base, deskAssignments: { ...base.deskAssignments, [botId]: v.uid } }, uid: v.uid, outcome: 'moved' };
    }
    const base = releaseDesk(layout, botId);
    const f = findDeskSpot(base, botId, roomId);
    if (f)
      return {
        layout: { ...base, furniture: [...base.furniture, f], deskAssignments: { ...base.deskAssignments, [botId]: f.uid } },
        uid: f.uid,
        outcome: 'moved',
      };
  }
  if (cur && layout.furniture.some((f) => f.uid === cur)) return { layout, uid: cur, outcome: 'kept' };
  const vacant = vacantDesks(layout)[0];
  if (vacant)
    return {
      layout: { ...layout, deskAssignments: { ...layout.deskAssignments, [botId]: vacant.uid } },
      uid: vacant.uid,
      outcome: 'reused',
    };
  let l = layout;
  let expanded = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const f = findDeskSpot(l, botId);
    if (f)
      return {
        layout: { ...l, furniture: [...l.furniture, f], deskAssignments: { ...l.deskAssignments, [botId]: f.uid } },
        uid: f.uid,
        outcome: expanded ? 'expanded' : 'created',
      };
    if (!autoExpand) break;
    const e = expandOffice(l);
    if (typeof e === 'string') return { error: e };
    l = e;
    expanded = true;
  }
  return { error: 'No room for another workstation.' };
}

/** Free a Bot's desk. An automatically added workstation nobody else uses is removed; nothing else is. */
export function releaseDesk(layout: OfficeLayout, botId: string): OfficeLayout {
  const uid = layout.deskAssignments[botId];
  if (!uid) return layout;
  const rest = { ...layout.deskAssignments };
  delete rest[botId];
  const keep = !isAutoDesk(uid) || Object.values(rest).includes(uid);
  return {
    ...layout,
    deskAssignments: rest,
    furniture: keep ? layout.furniture : layout.furniture.filter((f) => f.uid !== uid),
  };
}
