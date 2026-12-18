import type { LiveMapping } from '../../../shared/liveControl';
import { hireBot, isBaseBot, retireBot, syncedBot } from '../../../shared/roster';
import { reconcileRoster, type RosterBot, type RosterSnapshot } from '../../../shared/staffRoster';
import type { DiscoveredBot, MausbotAdapter } from './adapter';

/** kv key. The `source:` prefix makes it read-only through PUT /api/state. */
export const ROSTER_KEY = 'source:mausbot-roster';

type Kv = { getState<T>(key: string): T | undefined; setState(key: string, value: unknown): void };

const valid = (v: unknown): v is RosterSnapshot => {
  const s = v as RosterSnapshot | undefined;
  return !!s && s.version === 1 && Array.isArray(s.bots) && Array.isArray(s.changes) && typeof s.seq === 'number';
};

/**
 * Office staff synced from OpenMausBot. Every complete discovery (the adapter's `onDiscovery`) is folded
 * into a persisted snapshot; failures never reach here, so they can never delete a Bot. Bots already
 * mapped to a built-in character are not staff. The snapshot survives restarts (SQLite kv).
 */
export function createRosterSync(
  live: Pick<MausbotAdapter, 'onDiscovery'>,
  kv: Kv,
  mapping: () => LiveMapping[],
  onChange: (snap: RosterSnapshot) => void,
  now = () => new Date().toISOString(),
) {
  const stored = kv.getState<unknown>(ROSTER_KEY);
  let snap: RosterSnapshot | undefined = valid(stored) ? stored : undefined;
  for (const b of snap?.bots ?? []) hireBot(syncedBot(b));

  const off = live.onDiscovery((bots: DiscoveredBot[]) => {
    const mapped = new Set(mapping().flatMap((m) => (m.rosterId && isBaseBot(m.rosterId) ? [m.agentId] : [])));
    const seen: RosterBot[] = bots
      .filter((b) => !b.owner && !mapped.has(b.id))
      .map(({ id, name, role, department, bio }) => ({ id, name, role, department, bio }));
    const r = reconcileRoster(snap, seen, now());
    if (!r.changed) return;
    snap = r.next;
    kv.setState(ROSTER_KEY, snap);
    for (const c of r.changes) if (c.kind === 'left') retireBot(c.bot.id);
    for (const b of snap.bots) hireBot(syncedBot(b));
    onChange(snap);
  });
  return { snapshot: () => snap, stop: off };
}
