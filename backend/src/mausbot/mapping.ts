import type { LiveAgent, LiveMapping } from '../../../shared/liveControl';
import type { Bot } from '../../../shared/types';
import { UUID } from './cli';

/** MAUSBOT_AGENT_MAP="<realBotId>:<rosterId>,…" → Map. Malformed pairs are ignored. */
export function parseAgentMap(v?: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const pair of (v ?? '').split(',')) {
    const [real, rosterId] = pair.split(':').map((x) => x?.trim());
    if (real && rosterId && UUID.test(real)) out.set(real, rosterId);
  }
  return out;
}

/**
 * Maps real OpenMausBot bots onto the EXISTING office characters. Character definitions are never
 * changed: a bot either points at a roster id or is listed as unmapped. Default rule: exact name match;
 * MAUSBOT_AGENT_MAP overrides it. Ambiguous matches are refused.
 */
export function mapAgents(
  agents: LiveAgent[],
  roster: readonly Bot[],
  overrides = new Map<string, string>(),
): LiveMapping[] {
  const rosterIds = new Set(roster.map((b) => b.id));
  const proposal = new Map<string, { rosterId: string; reason: string }>();
  const out = new Map<string, LiveMapping>();
  for (const a of agents) {
    if (a.owner) {
      out.set(a.id, { agentId: a.id, name: a.name, reason: 'owner (you): never a character' });
      continue;
    }
    const o = overrides.get(a.id);
    if (o) {
      if (rosterIds.has(o)) proposal.set(a.id, { rosterId: o, reason: 'MAUSBOT_AGENT_MAP' });
      else
        out.set(a.id, {
          agentId: a.id,
          name: a.name,
          reason: `MAUSBOT_AGENT_MAP names unknown character ${o}`,
        });
      continue;
    }
    const hit = roster.find((b) => b.name === a.name);
    if (hit) proposal.set(a.id, { rosterId: hit.id, reason: `name match "${hit.name}"` });
    else
      out.set(a.id, {
        agentId: a.id,
        name: a.name,
        reason: `no office character named "${a.name}"`,
      });
  }
  // One character per real bot: if two bots claim the same character, neither is mapped.
  const claims = new Map<string, string[]>();
  for (const [id, p] of proposal) claims.set(p.rosterId, [...(claims.get(p.rosterId) ?? []), id]);
  for (const [id, p] of proposal) {
    const a = agents.find((x) => x.id === id)!;
    const n = claims.get(p.rosterId)!.length;
    out.set(
      id,
      n === 1
        ? { agentId: id, name: a.name, rosterId: p.rosterId, reason: p.reason }
        : { agentId: id, name: a.name, reason: `ambiguous: ${n} bots match ${p.rosterId}` },
    );
  }
  return agents.map((a) => out.get(a.id)!);
}

/**
 * Bots synced from OpenMausBot are office characters under their own bot id, so they chat through Live
 * Control like the built-in six. Fills only entries that are still unmapped and only for ids `isStaff`
 * confirms; built-in mappings are untouched.
 */
export function withSyncedStaff(
  mapping: LiveMapping[],
  agents: LiveAgent[],
  isStaff: (id: string) => boolean,
): LiveMapping[] {
  const owners = new Set(agents.filter((a) => a.owner).map((a) => a.id));
  return mapping.map((m) =>
    m.rosterId || owners.has(m.agentId) || !isStaff(m.agentId)
      ? m
      : { ...m, rosterId: m.agentId, reason: 'synced from OpenMausBot' },
  );
}
