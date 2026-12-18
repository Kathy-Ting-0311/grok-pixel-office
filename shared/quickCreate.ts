import { z } from 'zod';
import { EFFORT_LEVELS } from './mausbotModels';

/**
 * Quick Create ("+" menu): departments, bot templates and imports.
 *
 * In OpenMausBot a department is a *team* (a bot's `section`), a group chat is a *room* (`channel`), and a
 * bot's system prompt is its *soul*. Bots, teams and rooms live in OpenMausBot; the office only keeps what
 * OpenMausBot has no place for: which office room a department sits in, and reusable bot templates.
 */

/** OpenMausBot's own limits (BOT_PROFILE_LIMITS in openmausbot 0.1.195). */
export const LIMITS = {
  name: 100,
  title: 200,
  description: 4000,
  soul: 24000,
  team: 60,
  room: 100,
  skillBytes: 64 * 1024,
  skills: 10,
  templates: 200,
  importBytes: 512 * 1024,
} as const;

/** Where a bot works. OpenMausBot's `computer` setting; unset means OpenMausBot's default. */
export const COMPUTERS = ['auto', 'local', 'browser', 'vm', 'cloud', 'off'] as const;
export type Computer = (typeof COMPUTERS)[number];

const oneLine = (max: number, what: string) =>
  z
    .string()
    .trim()
    .max(max, `${what} must be at most ${max} characters.`)
    // eslint-disable-next-line no-control-regex -- refusing control characters is the point
    .refine((v) => !/[\r\n\u0000-\u001f\u007f]/.test(v), `${what} must fit on one line.`);

export const deptName = oneLine(LIMITS.team, 'A department name').pipe(z.string().min(1, 'Give the department a name.'));
export const botName = oneLine(LIMITS.name, 'A bot name').pipe(z.string().min(1, 'Give the bot a name.'));

/** A skill as OpenMausBot reads it: a Markdown file (optionally with `name`/`description` front matter). */
export const skillSchema = z.strictObject({
  name: oneLine(60, 'A skill name').pipe(z.string().min(1, 'Name each skill.')),
  content: z
    .string()
    .min(1, 'A skill needs some text.')
    .refine((v) => new TextEncoder().encode(v).length <= LIMITS.skillBytes, `A skill must be at most ${LIMITS.skillBytes / 1024} KB.`),
});
export type TemplateSkill = z.infer<typeof skillSchema>;

/** The configurable part of a bot, shared by New Bot and templates. */
export const botConfigSchema = z.strictObject({
  title: oneLine(LIMITS.title, 'A role').optional(),
  description: z.string().max(LIMITS.description).optional(),
  soul: z.string().max(LIMITS.soul, `A system prompt must be at most ${LIMITS.soul} characters.`).optional(),
  model: z.string().regex(/^[\w.-]+\/\S.*$/, 'A model must look like ENGINE/MODEL.').max(300).optional(),
  effort: z.enum(EFFORT_LEVELS).optional(),
  computer: z.enum(COMPUTERS).optional(),
  department: deptName.optional(),
  skills: z.array(skillSchema).max(LIMITS.skills, `At most ${LIMITS.skills} skills.`).optional(),
});
export type BotConfig = z.infer<typeof botConfigSchema>;

export const templateInputSchema = botConfigSchema.extend({
  name: oneLine(80, 'A template name').pipe(z.string().min(1, 'Give the template a name.')),
});
export type TemplateInput = z.infer<typeof templateInputSchema>;
export type BotTemplate = TemplateInput & { id: string; createdAt: string; updatedAt: string };

/** The office's template export format (what Import also reads). */
export const TEMPLATE_FILE_KIND = 'pixel-office-bot-templates';
export const templateFileSchema = z.strictObject({
  kind: z.literal(TEMPLATE_FILE_KIND),
  version: z.literal(1),
  templates: z.array(templateInputSchema).min(1).max(LIMITS.templates),
});

/** A bot's settings as OpenMausBot holds them (read with `bots get`). */
export type BotProfile = {
  id: string;
  name: string;
  title: string;
  description: string;
  soul: string;
  department: string;
  model?: string;
  effort?: string;
  computer?: string;
};

/** Office-only facts about a department: the office room it is linked to, and when the office made it. */
export type DepartmentMeta = {
  /** Stable office id: OpenMausBot names teams but gives them no id. */
  id: string;
  /** The OpenMausBot team name it stands for now (renames keep the id). */
  name: string;
  roomId?: string;
  createdAt: string;
  /** Its bots at the last reconciliation: a team that reappears under a new name with exactly these is a rename. */
  botIds?: string[];
};
/** A department as the office shows it: OpenMausBot's team + its bots + the office's link. */
export type Department = {
  id: string;
  name: string;
  botIds: string[];
  roomId?: string;
  /** False for a department made in the office that OpenMausBot does not list yet (it has no bots). */
  inOpenMausBot: boolean;
};

/** Same bot name twice in OpenMausBot: team files address bots by name, so those bots cannot be changed by file. */
export function duplicateNames(bots: { name: string }[]): Set<string> {
  const seen = new Map<string, number>();
  for (const b of bots) seen.set(b.name.trim().toLowerCase(), (seen.get(b.name.trim().toLowerCase()) ?? 0) + 1);
  return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k));
}

/** File-system name for a skill file inside the office's temporary team-file folder. */
export const skillSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'skill';

/** Adds `name`/`description` front matter when a skill has none, so OpenMausBot can name it. */
export function skillMarkdown(s: TemplateSkill): string {
  if (/^---\r?\n/.test(s.content)) return s.content;
  const first = s.content.split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '').trim() ?? s.name;
  return `---\nname: ${skillSlug(s.name)}\ndescription: ${JSON.stringify(first.slice(0, 200))}\n---\n${s.content}`;
}

export type ImportPreview = {
  kind: 'team-file' | 'templates';
  /** Entries that already exist (by name); `skip` leaves them out, `update` changes them. */
  duplicates: string[];
  /** For team files: OpenMausBot's own plan from `team apply --dry-run`. */
  plan: string[];
  warnings: string[];
  /** Things the office will not import (e.g. engine keys, file references). Non-empty means refused. */
  refused: string[];
  counts: { bots: number; teams: number; rooms: number; templates: number };
};
