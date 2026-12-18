// Bot roster synced from Grok Bot Desktop: snapshot + confirmed changes. Pure, shared by backend and tests.

/** One Bot as Grok Bot Desktop lists it. `id` is the identity; the name may change. */
export type RosterBot = { id: string; name: string; role?: string; department?: string; bio?: string; avatar?: string };

export type RosterChange = { seq: number; kind: 'joined' | 'left'; bot: RosterBot; at: string };

export type RosterSnapshot = {
  version: 1;
  /** Seq of the last change (0 = baseline only). */
  seq: number;
  baselineAt: string;
  updatedAt: string;
  bots: RosterBot[];
  /** Consecutive successful discoveries a known Bot was absent from (deletion not yet confirmed). */
  missing: Record<string, number>;
  /** Recent confirmed changes, oldest first. */
  changes: RosterChange[];
};

/** A Bot must be absent from this many consecutive complete discoveries before it counts as deleted. */
export const CONFIRM_MISSES = 2;
export const CHANGES_KEPT = 200;

/**
 * Fold one SUCCESSFUL, COMPLETE discovery into the snapshot. Call it only after the Bot list parsed
 * in full; failures, timeouts and offline periods must never reach here (they are not deletions).
 * - No previous snapshot: the list becomes the baseline. No "joined" changes.
 * - New id: joined at once. Renamed id: updated silently.
 * - Absent id: counted; "left" only after `confirmMisses` consecutive absences.
 */
export function reconcileRoster(
  prev: RosterSnapshot | undefined,
  seen: RosterBot[],
  now = new Date().toISOString(),
  confirmMisses = CONFIRM_MISSES,
): { next: RosterSnapshot; changes: RosterChange[]; changed: boolean } {
  const unique = [...new Map(seen.map((b) => [b.id, b])).values()];
  if (!prev)
    return {
      next: { version: 1, seq: 0, baselineAt: now, updatedAt: now, bots: unique, missing: {}, changes: [] },
      changes: [],
      changed: true,
    };
  const seenIds = new Map(unique.map((b) => [b.id, b]));
  let seq = prev.seq;
  const changes: RosterChange[] = [];
  const missing: Record<string, number> = {};
  const bots: RosterBot[] = [];
  let changed = false;
  for (const b of prev.bots) {
    const now2 = seenIds.get(b.id);
    if (now2) {
      if (now2.name !== b.name || now2.role !== b.role || now2.avatar !== b.avatar || now2.department !== b.department || now2.bio !== b.bio) changed = true;
      bots.push(now2);
      if (prev.missing[b.id]) changed = true;
      continue;
    }
    const n = (prev.missing[b.id] ?? 0) + 1;
    changed = true;
    if (n >= confirmMisses) changes.push({ seq: ++seq, kind: 'left', bot: b, at: now });
    else {
      missing[b.id] = n;
      bots.push(b);
    }
  }
  const known = new Set(prev.bots.map((b) => b.id));
  for (const b of unique)
    if (!known.has(b.id)) {
      bots.push(b);
      changes.push({ seq: ++seq, kind: 'joined', bot: b, at: now });
    }
  changed ||= changes.length > 0;
  return {
    next: {
      ...prev,
      seq,
      updatedAt: now,
      bots,
      missing,
      changes: [...prev.changes, ...changes].slice(-CHANGES_KEPT),
    },
    changes,
    changed,
  };
}

/** Changes a client has not acknowledged yet. A client with no ack treats the snapshot as baseline. */
export const unseenChanges = (snap: RosterSnapshot, ack: number | undefined) =>
  ack === undefined ? [] : snap.changes.filter((c) => c.seq > ack);
