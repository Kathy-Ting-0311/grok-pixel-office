import { memo } from 'react';
import { botById, defaultAppearance } from '../../../shared/roster';
import type { LiveGroup } from '../../../shared/liveControl';
import type { Appearance, Bot } from '../../../shared/types';
import { useStore } from '../store';
import { useEmployeeDirectory } from '../systems/employeeProfiles';
import { useWorkspace } from '../live/workspace';

/**
 * A bot's avatar everywhere a conversation shows: a small pixel portrait drawn from the SAME appearance the
 * office's 3D character uses (`appearances[botId]`, edited in Style), so the two always match.
 *
 * Resolved by the bot's stable id only (an OpenMausBot bot id; synced characters use it as their office id).
 * A missing or unknown id never borrows another bot's face: it shows a neutral "unknown sender" avatar.
 */

/** The bot and its look, by id; re-renders when the roster or that bot's appearance changes. */
export function useBotLook(id: string | undefined): { bot?: Bot; appearance?: Appearance; name?: string } {
  useStore((s) => s.rosterVersion);
  const stored = useStore((s) => (id ? s.appearances[id] : undefined));
  const name = useEmployeeDirectory((s) => (id ? s.entries[id]?.name : undefined));
  const bot = id ? botById(id) : undefined;
  if (!bot) return {};
  return { bot, appearance: stored ?? defaultAppearance(bot), name: name || bot.name };
}

const PX = { shapeRendering: 'crispEdges' as const };

function Hair({ a }: { a: Appearance }) {
  const c = a.hairColor;
  switch (a.hairStyle) {
    case 'bald':
      return null;
    case 'bob':
      return (
        <g fill={c}>
          <rect x={2} y={2} width={8} height={2} />
          <rect x={2} y={4} width={1} height={5} />
          <rect x={9} y={4} width={1} height={5} />
        </g>
      );
    case 'long':
      return (
        <g fill={c}>
          <rect x={3} y={2} width={6} height={2} />
          <rect x={2} y={3} width={1} height={8} />
          <rect x={9} y={3} width={1} height={8} />
        </g>
      );
    case 'spiky':
      return (
        <g fill={c}>
          <rect x={3} y={2} width={6} height={2} />
          <rect x={3} y={1} width={1} height={1} />
          <rect x={5} y={1} width={1} height={1} />
          <rect x={7} y={1} width={1} height={1} />
        </g>
      );
    case 'bun':
      return (
        <g fill={c}>
          <rect x={5} y={0} width={2} height={2} />
          <rect x={3} y={2} width={6} height={2} />
        </g>
      );
    default:
      return (
        <g fill={c}>
          <rect x={3} y={2} width={6} height={2} />
          <rect x={3} y={4} width={1} height={1} />
        </g>
      );
  }
}

function Eyes({ a }: { a: Appearance }) {
  const dark = '#1f1a17';
  if (a.glasses === 'shades')
    return (
      <g fill={dark}>
        <rect x={3} y={5} width={6} height={1} />
        <rect x={3} y={6} width={2} height={1} />
        <rect x={7} y={6} width={2} height={1} />
      </g>
    );
  return (
    <g>
      {a.expression === 'wink' ? <rect x={4} y={6} width={1} height={1} fill={dark} opacity={0.5} /> : <rect x={4} y={6} width={1} height={1} fill={dark} />}
      {a.expression === 'sleepy' ? <rect x={7} y={6} width={1} height={1} fill={dark} opacity={0.5} /> : <rect x={7} y={6} width={1} height={1} fill={dark} />}
      {(a.glasses === 'round' || a.glasses === 'square') && (
        <g fill="none" stroke={dark} strokeWidth={0.4}>
          <rect x={3.3} y={5.3} width={2.4} height={2.2} rx={a.glasses === 'round' ? 1 : 0} />
          <rect x={6.3} y={5.3} width={2.4} height={2.2} rx={a.glasses === 'round' ? 1 : 0} />
        </g>
      )}
    </g>
  );
}

function Hat({ a }: { a: Appearance }) {
  switch (a.hat) {
    case 'cap':
      return (
        <g fill={a.topColor}>
          <rect x={3} y={1} width={6} height={2} />
          <rect x={8} y={3} width={3} height={1} />
        </g>
      );
    case 'beanie':
      return <rect x={3} y={1} width={6} height={3} fill={a.topColor} />;
    case 'crown':
      return (
        <g fill="#f5c542">
          <rect x={3} y={1} width={6} height={2} />
          <rect x={3} y={0} width={1} height={1} />
          <rect x={5} y={0} width={2} height={1} />
          <rect x={8} y={0} width={1} height={1} />
        </g>
      );
    case 'headphones':
      return (
        <g fill="#3a3a3a">
          <rect x={3} y={1} width={6} height={1} />
          <rect x={2} y={5} width={1} height={3} />
          <rect x={9} y={5} width={1} height={3} />
        </g>
      );
    default:
      return null;
  }
}

/** The portrait itself (pure; for tests and previews). */
export const Portrait = memo(function Portrait({ a, bg, size }: { a: Appearance; bg: string; size: number }) {
  return (
    <svg viewBox="0 0 12 12" width={size} height={size} aria-hidden style={PX}>
      <rect width={12} height={12} fill={bg} opacity={0.35} />
      <rect x={2} y={10} width={8} height={2} fill={a.topColor} />
      <rect x={5} y={9} width={2} height={1} fill={a.skin} />
      <rect x={3} y={3} width={6} height={6} fill={a.skin} />
      <Hair a={a} />
      <Eyes a={a} />
      {a.expression !== 'focused' && <rect x={5} y={8} width={2} height={0.6} fill="#8a4b3c" />}
      <Hat a={a} />
    </svg>
  );
});

/**
 * One bot's avatar. `id` is the sender's stable bot id; without one (or for an id the office does not know)
 * the avatar says so instead of guessing.
 */
export function BotAvatar({ id, size = 20, className = '' }: { id?: string; size?: number; className?: string }) {
  const { bot, appearance, name } = useBotLook(id);
  const box = `inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md border-2 border-ink bg-white ${className}`;
  if (!bot || !appearance)
    return (
      <span className={`${box} bg-stone-200 font-bold text-stone-500`} style={{ width: size, height: size, fontSize: size * 0.5 }} title="Unknown sender" aria-label="Unknown sender" data-testid="avatar-unknown">
        ?
      </span>
    );
  return (
    <span className={box} style={{ width: size, height: size }} title={name} role="img" aria-label={`${name}'s avatar`} data-testid={`avatar-${bot.id}`}>
      <Portrait a={appearance} bg={bot.color} size={size - 4} />
    </span>
  );
}

/** A group chat's avatar: the office's own pick (emoji and colour; OpenMausBot rooms have none), or a # tile. */
export function GroupAvatar({ group, size = 20 }: { group: Pick<LiveGroup, 'id' | 'name'>; size?: number }) {
  const meta = useWorkspace((s) => s.groupMeta[group.id]);
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-md border-2 border-ink font-extrabold"
      style={{ width: size, height: size, background: meta?.color ?? '#e7e0cf', fontSize: size * (meta?.emoji ? 0.55 : 0.5) }}
      role="img"
      aria-label={`${group.name} avatar`}
      data-testid={`group-avatar-${group.id}`}
    >
      {meta?.emoji || '#'}
    </span>
  );
}
