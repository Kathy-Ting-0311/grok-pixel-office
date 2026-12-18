import type { Appearance, Bot, Trait } from './types';

/**
 * No built-in characters: the office starts empty and shows only Bots synced from OpenMausBot.
 * `syncedBot` gives each one a stable, id-derived appearance. `trait` is a cosmetic personality
 * for idle animation only; it never touches real Bot behaviour.
 */
export const baseRoster: readonly Bot[] = [];

/**
 * The office's current staff: Bots synced from OpenMausBot. Mutated in place by `hireBot` /
 * `retireBot` so every existing `roster` reader sees the same list.
 */
export const roster: Bot[] = [...baseRoster];
/** Bots that left. Kept so historical tasks and conversations still show their names. */
const former = new Map<string, Bot>();
export const isBaseBot = (id: string) => baseRoster.some((b) => b.id === id);

export const botById = (id: string) => roster.find((b) => b.id === id) ?? former.get(id);

export function hireBot(bot: Bot) {
  former.delete(bot.id);
  const i = roster.findIndex((b) => b.id === bot.id);
  if (i >= 0) roster[i] = bot;
  else roster.push(bot);
}

export function retireBot(id: string) {
  const i = roster.findIndex((b) => b.id === id);
  if (i < 0 || isBaseBot(id)) return;
  former.set(id, roster[i]);
  roster.splice(i, 1);
}

const palette = ['#818CF8', '#34D399', '#F87171', '#FACC15', '#38BDF8', '#C084FC', '#FB7185', '#4ADE80'];
const traits: Trait[] = ['energetic', 'calm', 'curious', 'sociable', 'focused'];
export const hashId = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/** A character for a Bot synced from OpenMausBot. Cosmetics are derived from the id (stable). */
export function syncedBot(b: { id: string; name: string; role?: string; department?: string; bio?: string }): Bot {
  const h = hashId(b.id);
  return {
    id: b.id,
    name: b.name || 'New Bot',
    role: b.role || 'OpenMausBot',
    specialty: 'OpenMausBot',
    color: palette[h % palette.length],
    personalityText: b.bio || 'Joined from OpenMausBot.',
    trait: traits[(h >>> 3) % traits.length],
    isChief: false,
    team: b.department || 'OpenMausBot',
  };
}

const skins = ['#F6D2B5', '#E8B894', '#C98E66', '#9A6546', '#F1C9A5', '#D7A27C'];

export function defaultAppearance(bot: Bot, index = hashId(bot.id)): Appearance {
  return {
    hairStyle: 'short',
    hairColor: '#3B2A20',
    skin: skins[Math.max(0, index) % skins.length],
    top: 'shirt',
    topColor: bot.color,
    bottomColor: '#3D4A66',
    shoes: '#2B2118',
    glasses: 'none',
    hat: 'none',
    accessory: 'none',
    expression: 'happy',
    idle: 'sway',
  };
}
