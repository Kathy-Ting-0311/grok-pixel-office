import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  botConfigSchema,
  COMPUTERS,
  botName,
  deptName,
  duplicateNames,
  LIMITS,
  skillMarkdown,
  skillSlug,
  TEMPLATE_FILE_KIND,
  templateFileSchema,
  templateInputSchema,
  type BotConfig,
  type BotProfile,
  type BotTemplate,
  type Department,
  type DepartmentMeta,
  type ImportPreview,
  type TemplateInput,
} from '../../../shared/quickCreate';
import type { OfficeLayout } from '../../../shared/types';
import type { MausbotAdapter } from './adapter';
import { parseMentions } from '../../../shared/chatCommands';
import type { Prepared } from './attachments';

/**
 * Quick Create on the server: departments (OpenMausBot teams), bots with a soul and skills, group chats
 * (rooms), new conversations, bot templates and imports.
 *
 * Every change to bots, teams and rooms goes through the official CLI (`new-bot`, `new-channel`,
 * `send --task new`, `team apply`) and is read back from OpenMausBot before the office shows it; nothing is
 * marked done on the office side alone. Team files are written by the office into its own private temp
 * folder, dry-run first where a plan decides what happens, then applied once.
 */

type Kv = { getState<T>(key: string): T | undefined; setState(key: string, value: unknown): void };
type TempDir = (prefix: string) => string;

/** kv keys. The `source:` prefix makes them read-only through PUT /api/state. */
export const DEPARTMENTS_KEY = 'source:office-departments';
export const TEMPLATES_KEY = 'source:office-templates';
export const GROUP_META_KEY = 'source:office-group-meta';

/** The office's look for a group chat (OpenMausBot rooms have no avatar). */
export type GroupMeta = { emoji?: string; color?: string };

type DeptStore = { version: 2; items: Record<string, DepartmentMeta> };
type TemplateStore = { version: 1; items: BotTemplate[] };

/** A team file as OpenMausBot reads it (only the parts the office writes). */
type TeamFile = {
  version: 1;
  teams?: { name: string; brief?: string }[];
  bots: Record<string, unknown>[];
  rooms?: Record<string, unknown>[];
};

const lower = (s: string) => s.trim().toLowerCase();

/** Bot templates: office data in SQLite kv (OpenMausBot has no templates). Usable without Live Control. */
export function createTemplateStore(kv: Kv) {
  const list = (): BotTemplate[] => {
    const v = kv.getState<TemplateStore>(TEMPLATES_KEY);
    return v?.version === 1 && Array.isArray(v.items) ? v.items : [];
  };
  const write = (items: BotTemplate[]) => kv.setState(TEMPLATES_KEY, { version: 1, items } satisfies TemplateStore);
  function save(input: TemplateInput, id?: string) {
    const items = list();
    const clash = items.find((t) => lower(t.name) === lower(input.name) && t.id !== id);
    if (clash) return { ok: false as const, status: 409, error: `A template named “${input.name}” already exists.` };
    const now = new Date().toISOString();
    if (id) {
      const i = items.findIndex((t) => t.id === id);
      if (i < 0) return { ok: false as const, status: 404, error: 'No such template.' };
      items[i] = { ...input, id, createdAt: items[i].createdAt, updatedAt: now };
      write(items);
      return { ok: true as const, template: items[i] };
    }
    if (items.length >= LIMITS.templates) return { ok: false as const, status: 409, error: `At most ${LIMITS.templates} templates.` };
    const t: BotTemplate = { ...input, id: randomUUID(), createdAt: now, updatedAt: now };
    write([...items, t]);
    return { ok: true as const, template: t };
  }
  function remove(id: string) {
    const items = list();
    if (!items.some((t) => t.id === id)) return false;
    write(items.filter((t) => t.id !== id));
    return true;
  }
  return { list, save, remove };
}

export function createQuickCreate(opts: {
  live: MausbotAdapter;
  kv: Kv;
  tempDir: TempDir;
  /** Told about every bot renamed to make names unique (the office shows a notice). */
  onRenamed?: (r: { id: string; from: string; to: string }[]) => void;
  /** MAUSBOT_UNIQUE_NAMES: false leaves duplicate names alone (changes to those bots are then refused). */
  autoRename?: boolean;
}) {
  const { live, kv, tempDir, onRenamed } = opts;

  const deptStore = (): DeptStore => {
    const v = kv.getState<{ version?: number; items?: Record<string, Partial<DepartmentMeta>> }>(DEPARTMENTS_KEY);
    if (v?.version === 2 && v.items && typeof v.items === 'object') return v as DeptStore;
    // Version 1 was keyed by name: give each one an id.
    const items: Record<string, DepartmentMeta> = {};
    if (v?.version === 1 && v.items)
      for (const [name, m] of Object.entries(v.items)) {
        const id = randomUUID();
        items[id] = { id, name, createdAt: m.createdAt ?? new Date().toISOString(), ...(m.roomId ? { roomId: m.roomId } : {}) };
      }
    return { version: 2, items };
  };
  const saveDepts = (d: DeptStore) => kv.setState(DEPARTMENTS_KEY, d);
  const tpl = createTemplateStore(kv);
  const templates = tpl.list;
  const saveTemplate = tpl.save;
  const roomIds = () => new Set((kv.getState<OfficeLayout>('layout')?.rooms ?? []).map((r) => r.id));

  /**
   * Departments: OpenMausBot's teams (from its bots, the source of truth) under stable office ids, plus
   * departments made here that have no bots yet. Reconciles on every read: a new team gets an id; a team
   * that vanished while a new one appeared with exactly the same bots is a rename (made in OpenMausBot), so
   * it keeps its id and room link. Writes only when something changed.
   */
  function departments(): Department[] {
    const store = deptStore();
    const teams = new Map<string, { name: string; botIds: string[] }>();
    for (const b of live.discovered()) {
      if (!b.department) continue;
      const t = teams.get(lower(b.department)) ?? { name: b.department, botIds: [] };
      t.botIds.push(b.id);
      teams.set(lower(b.department), t);
    }
    const before = JSON.stringify(store);
    const byName = new Map(Object.values(store.items).map((m) => [lower(m.name), m]));
    const sameSet = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((x) => b.includes(x));
    for (const [key, t] of teams) {
      let m = byName.get(key);
      if (!m) {
        const renamed = Object.values(store.items).filter(
          (x) => !teams.has(lower(x.name)) && x.botIds?.length && sameSet(x.botIds, t.botIds),
        );
        if (renamed.length === 1) {
          m = renamed[0];
          byName.delete(lower(m.name));
          m.name = t.name;
        } else {
          const id = randomUUID();
          m = { id, name: t.name, createdAt: new Date().toISOString() };
          store.items[id] = m;
        }
        byName.set(key, m);
      }
      m.name = t.name;
      m.botIds = [...t.botIds].sort();
    }
    // A team with no bots left keeps its entry (OpenMausBot keeps empty teams too) with no bots.
    for (const m of Object.values(store.items)) if (!teams.has(lower(m.name))) delete m.botIds;
    if (JSON.stringify(store) !== before) saveDepts(store);
    return Object.values(store.items)
      .map((m) => {
        const t = teams.get(lower(m.name));
        return {
          id: m.id,
          name: m.name,
          botIds: t ? live.discovered().filter((b) => t.botIds.includes(b.id)).map((b) => b.id) : [],
          inOpenMausBot: !!t,
          ...(m.roomId ? { roomId: m.roomId } : {}),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** A department by stable id, or (older clients) by name. */
  const findDept = (key: string) => departments().find((d) => d.id === key) ?? departments().find((d) => lower(d.name) === lower(key));

  /**
   * Makes every bot name unique in OpenMausBot. Team files can only address a bot by its name, and with two
   * bots of the same name OpenMausBot picks one of them on its own (it ignores an id in `was`), so an edit
   * could land on the wrong bot. Each extra bot of a name is renamed "Name 2", "Name 3"…: dry run first
   * (the plan must be exactly that one rename), applied once, then read back by id to report which bot it
   * was. Ids, conversations, desks and results are untouched. Stops at the first refusal.
   */
  async function makeNamesUnique(): Promise<{ ok: boolean; renamed: { id: string; from: string; to: string }[]; error?: string }> {
    const renamed: { id: string; from: string; to: string }[] = [];
    for (let guard = 0; guard < 50; guard++) {
      const bots = live.discovered();
      const dup = duplicateNames(bots);
      if (!dup.size) return { ok: true, renamed };
      const taken = new Set(bots.map((b) => lower(b.name)));
      const victim = bots.find((b) => dup.has(lower(b.name)))!;
      let to = '';
      for (let k = 2; k < 1000 && !to; k++) {
        const suffix = ` ${k}`;
        const name = victim.name.slice(0, LIMITS.name - suffix.length).trimEnd() + suffix;
        if (!taken.has(lower(name))) to = name;
      }
      const expected = `bot "${to}": update renamed from "${victim.name}"`;
      const before = new Set(bots.filter((b) => b.name === victim.name).map((b) => b.id));
      const r = await apply({ version: 1, bots: [{ name: to, was: victim.name }] }, undefined, (plan) =>
        plan.length === 1 && plan[0] === expected ? undefined : `OpenMausBot planned something else (${plan.join('; ')}). Nothing was renamed.`,
      );
      if (!r.ok) return { ok: false, renamed, error: r.error ?? 'OpenMausBot refused the rename.' };
      await live.rediscover();
      const now = live.discovered().find((b) => before.has(b.id) && b.name === to);
      if (!now) return { ok: false, renamed, error: `Renamed “${victim.name}”, but no bot named “${to}” was read back.` };
      renamed.push({ id: now.id, from: victim.name, to });
    }
    return { ok: false, renamed, error: 'Too many duplicate names to fix at once.' };
  }

  /** Run before any team-file change: duplicate names would make OpenMausBot pick a bot by itself. */
  async function ensureUnique() {
    if (opts.autoRename === false || !duplicateNames(live.discovered()).size) return undefined;
    const r = await makeNamesUnique();
    if (r.renamed.length) onRenamed?.(r.renamed);
    return r.ok ? undefined : `Two bots share a name and could not be renamed automatically: ${r.error}`;
  }

  /** Bot names for a team file; refused when a name is ambiguous (team files address bots by name). */
  function namesOf(ids: string[]): { names: string[] } | { error: string } {
    const bots = live.discovered();
    const dup = duplicateNames(bots);
    const names: string[] = [];
    for (const id of ids) {
      const b = bots.find((x) => x.id === id);
      if (!b) return { error: 'A chosen bot is no longer in OpenMausBot. Refresh and try again.' };
      if (dup.has(lower(b.name)))
        return { error: `Two bots are named “${b.name}”. Team changes address bots by name; rename one in OpenMausBot (or turn MAUSBOT_UNIQUE_NAMES back on).` };
      names.push(b.name);
    }
    return { names };
  }

  /** A bot that a team file can name without changing it (team files need at least one bot). */
  function anchorBot(): string | undefined {
    const bots = live.discovered();
    const dup = duplicateNames(bots);
    return bots.find((b) => !dup.has(lower(b.name)))?.name;
  }

  /** Writes a team file (and its skill files) into a private temp folder, runs the CLI, removes the folder. */
  async function withTeamFile<T>(file: TeamFile, skills: Map<string, string>, fn: (path: string) => Promise<T>): Promise<T> {
    const dir = tempDir('team');
    try {
      if (skills.size) mkdirSync(join(dir, 'skills'), { recursive: true, mode: 0o700 });
      for (const [rel, text] of skills) writeFileSync(join(dir, rel), text, { mode: 0o600 });
      const path = join(dir, 'team.json');
      writeFileSync(path, JSON.stringify(file, null, 1), { mode: 0o600 });
      return await fn(path);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async function apply(file: TeamFile, skills = new Map<string, string>(), check?: (plan: string[]) => string | undefined) {
    return withTeamFile(file, skills, async (path) => {
      const dry = await live.applyTeam(path, true);
      if (!dry.ok) return dry;
      const bad = check?.(dry.plan);
      if (bad) return { ...dry, ok: false, error: bad };
      if (!dry.created && !dry.changed) return { ...dry, ok: true, applied: false };
      return live.applyTeam(path, false);
    });
  }

  // ------------------------------------------------------------------ departments

  async function createDepartment(input: { name: string; roomId?: string; botIds?: string[] }) {
    const dupErr = await ensureUnique();
    if (dupErr) return { ok: false as const, status: 409, error: dupErr };
    if (departments().some((d) => lower(d.name) === lower(input.name)))
      return { ok: false as const, status: 409, error: `A department named “${input.name}” already exists.` };
    if (input.roomId && !roomIds().has(input.roomId)) return { ok: false as const, status: 400, error: 'That office room does not exist.' };
    const ids = input.botIds ?? [];
    const n = namesOf(ids);
    if ('error' in n) return { ok: false as const, status: 409, error: n.error };
    const anchor = n.names.length ? undefined : anchorBot();
    if (!n.names.length && !anchor) return { ok: false as const, status: 409, error: 'OpenMausBot has no bot to anchor the team file to.' };
    const r = await apply({
      version: 1,
      teams: [{ name: input.name }],
      bots: n.names.length ? n.names.map((name) => ({ name, team: input.name })) : [{ name: anchor! }],
    });
    if (!r.ok) return { ok: false as const, status: 409, error: r.error ?? 'OpenMausBot refused the department.' };
    // Reconcile first (the team may already be listed through its bots), then record the office facts.
    let dept = departments().find((x) => lower(x.name) === lower(input.name));
    const d = deptStore();
    const id = dept?.id ?? randomUUID();
    d.items[id] = { ...(d.items[id] ?? { createdAt: new Date().toISOString() }), id, name: input.name, ...(input.roomId ? { roomId: input.roomId } : {}) };
    saveDepts(d);
    dept = departments().find((x) => x.id === id);
    return { ok: true as const, plan: r.plan, department: dept };
  }

  async function updateDepartment(name: string, input: { name?: string; roomId?: string | null; addBotIds?: string[]; brief?: string }) {
    const dupErr = await ensureUnique();
    if (dupErr) return { ok: false as const, status: 409, error: dupErr };
    const all = departments();
    const cur = findDept(name);
    if (!cur) return { ok: false as const, status: 404, error: 'No such department.' };
    if (input.roomId && !roomIds().has(input.roomId)) return { ok: false as const, status: 400, error: 'That office room does not exist.' };
    const target = input.name?.trim() || cur.name;
    const renaming = target !== cur.name;
    if (renaming && all.some((d) => d.id !== cur.id && lower(d.name) === lower(target)))
      return { ok: false as const, status: 409, error: `A department named “${target}” already exists.` };
    const notes: string[] = [];
    let plan: string[] = [];
    const moving = [...new Set([...(renaming ? cur.botIds : []), ...(input.addBotIds ?? [])])];
    if (input.brief !== undefined && !cur.inOpenMausBot && !moving.length)
      return { ok: false as const, status: 409, error: 'Add a bot to this department first: OpenMausBot lists a team only once it has bots.' };
    if (moving.length || renaming || input.brief !== undefined) {
      const n = namesOf(moving);
      if ('error' in n) return { ok: false as const, status: 409, error: n.error };
      const anchor = n.names.length ? undefined : anchorBot();
      if (!n.names.length && !anchor) return { ok: false as const, status: 409, error: 'OpenMausBot has no bot to anchor the team file to.' };
      const r = await apply({
        version: 1,
        teams: [{ name: target, ...(input.brief !== undefined ? { brief: input.brief } : {}) }],
        bots: n.names.length ? n.names.map((b) => ({ name: b, team: target })) : [{ name: anchor! }],
      });
      if (!r.ok) return { ok: false as const, status: 409, error: r.error ?? 'OpenMausBot refused the change.' };
      plan = r.plan;
      if (input.brief !== undefined) {
        // Read the brief back: the change counts only once OpenMausBot has it.
        await live.rediscover();
        const back = await departmentBrief(cur.id);
        if (!back.ok) return { ok: false as const, status: 502, error: `Saved, but the description could not be read back: ${back.error}` };
        if (back.brief.trimEnd() !== input.brief.trimEnd()) return { ok: false as const, status: 502, error: 'OpenMausBot did not take the new description.' };
      }
      if (renaming && cur.inOpenMausBot)
        notes.push(`OpenMausBot has no way to rename or delete a team, so the empty team “${cur.name}” stays in its sidebar.`);
    }
    // Same id after a rename: the room link and everything keyed by the id stay.
    const d = deptStore();
    const meta = d.items[cur.id];
    const roomId = input.roomId === null ? undefined : (input.roomId ?? meta.roomId);
    const { roomId: _old, ...rest } = meta;
    void _old;
    d.items[cur.id] = { ...rest, name: target, ...(renaming ? { botIds: [...cur.botIds].sort() } : {}), ...(roomId ? { roomId } : {}) };
    saveDepts(d);
    return { ok: true as const, plan, notes, department: departments().find((x) => x.id === cur.id) };
  }

  function deleteDepartment(name: string) {
    const cur = findDept(name);
    if (!cur) return { ok: false as const, status: 404, error: 'No such department.' };
    if (cur.botIds.length)
      return {
        ok: false as const,
        status: 409,
        error: 'Move its bots to another department first: OpenMausBot cannot take a bot out of a team.',
      };
    const d = deptStore();
    delete d.items[cur.id];
    saveDepts(d);
    // The team itself may still be listed (empty) in OpenMausBot: the CLI cannot delete a team.
    return { ok: true as const, notes: ['If OpenMausBot still lists this empty team, remove it there: the CLI cannot delete a team.'] };
  }

  // ------------------------------------------------------------------ bots

  /**
   * New Bot. Never creates a second bot with a name OpenMausBot already has (team files would update that
   * bot instead, and two same-name bots cannot be managed by file). Without a soul, description, skills or
   * computer it uses `new-bot`; otherwise a one-bot team file whose dry-run plan must say "create".
   */
  async function createBot(input: { name: string } & BotConfig) {
    const bots = live.discovered();
    if (bots.some((b) => lower(b.name) === lower(input.name)))
      return { ok: false as const, status: 409, error: `A bot named “${input.name}” already exists in OpenMausBot.` };
    if (input.model) {
      const bad = await live.checkModel(input.model, input.effort);
      if (bad) return { ok: false as const, status: 409, error: bad };
    }
    const rich = !!(input.soul?.trim() || input.description?.trim() || input.skills?.length || input.computer);
    if (!rich) {
      const r = await live.createBot({
        name: input.name,
        ...(input.title ? { title: input.title } : {}),
        ...(input.department ? { team: input.department } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.model && input.effort ? { effort: input.effort } : {}),
      });
      return r.ok && r.bot ? { ok: true as const, bot: r.bot, plan: [] as string[] } : { ok: false as const, status: 409, error: r.error ?? 'Could not create the bot.' };
    }
    const skills = new Map<string, string>();
    const used = new Set<string>();
    for (const s of input.skills ?? []) {
      let slug = skillSlug(s.name);
      for (let i = 2; used.has(slug); i++) slug = `${skillSlug(s.name)}-${i}`;
      used.add(slug);
      skills.set(join('skills', `${slug}.md`), skillMarkdown(s));
    }
    const entry: Record<string, unknown> = { name: input.name };
    if (input.department) entry.team = input.department;
    if (input.title) entry.title = input.title;
    if (input.description?.trim()) entry.description = input.description;
    if (input.soul?.trim()) entry.soul = input.soul;
    if (input.model) entry.model = input.model;
    if (input.model && input.effort) entry.effort = input.effort;
    if (input.computer) entry.computer = input.computer;
    if (skills.size) entry.skills = [...skills.keys()].map((file) => ({ file }));
    const r = await apply(
      { version: 1, ...(input.department ? { teams: [{ name: input.department }] } : {}), bots: [entry] },
      skills,
      (plan) => (plan.some((l) => l.startsWith(`bot "${input.name}": create`)) ? undefined : 'OpenMausBot would not create a new bot from this (it matched an existing one).'),
    );
    if (!r.ok) return { ok: false as const, status: 409, error: r.error ?? 'OpenMausBot refused the bot.' };
    const made = live.discovered().filter((b) => lower(b.name) === lower(input.name));
    if (made.length !== 1)
      return { ok: false as const, status: 502, error: 'OpenMausBot applied the change, but the new bot was not found when the office read the bots back.' };
    return { ok: true as const, bot: { id: made[0].id, name: made[0].name }, plan: r.plan, warnings: r.warnings };
  }

  // ------------------------------------------------------------------ sync: edit and delete

  /** The fields a profile edit may change, and how OpenMausBot's team file names them. */
  const PROFILE_KEYS = ['name', 'title', 'description', 'soul', 'department', 'model', 'effort', 'computer'] as const;
  type ProfileKey = (typeof PROFILE_KEYS)[number];
  type ProfilePatch = Partial<Pick<BotProfile, ProfileKey>> & { skills?: BotConfig['skills'] };
  const norm = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

  /** A team-file bot entry that sets `fields` on the bot now named `current` (renaming when the name changes). */
  function profileEntry(current: string, fields: Partial<Pick<BotProfile, ProfileKey>>) {
    const name = fields.name?.trim() || current;
    const e: Record<string, unknown> = { name };
    if (name !== current) e.was = current;
    if (fields.title !== undefined) e.title = fields.title;
    if (fields.description !== undefined) e.description = fields.description;
    if (fields.soul !== undefined) e.soul = fields.soul;
    if (fields.department) e.team = fields.department;
    if (fields.model) e.model = fields.model;
    if (fields.model && fields.effort) e.effort = fields.effort;
    if (fields.computer) e.computer = fields.computer;
    return e;
  }

  /**
   * Edit a bot in OpenMausBot. `base` is the profile the editor started from: when OpenMausBot changed any
   * field being edited since then, nothing is written (409, with the current profile). The dry-run plan
   * must touch only this bot. After the apply the profile is read back; fields that did not take are
   * reported, and on a failed apply the previous values are written back once (rollback).
   */
  async function updateBot(id: string, patch: ProfilePatch, base: Partial<BotProfile>) {
    const dupErr = await ensureUnique();
    if (dupErr) return { ok: false as const, status: 409, error: dupErr };
    const cur = await live.botProfile(id);
    if (!cur.ok) return { ok: false as const, status: 409, error: cur.error };
    const p = cur.profile;
    const keys = PROFILE_KEYS.filter((k) => patch[k] !== undefined && norm(patch[k]) !== norm(p[k]));
    const stale = keys.filter((k) => base[k] !== undefined && norm(base[k]) !== norm(p[k]));
    if (stale.length)
      return { ok: false as const, status: 409, error: `Changed in OpenMausBot while you were editing (${stale.join(', ')}). The form now shows its current values.`, profile: p };
    if (!keys.length && !patch.skills?.length) return { ok: true as const, profile: p, plan: [] as string[] };
    const bots = live.discovered();
    if (duplicateNames(bots).has(lower(p.name)))
      return { ok: false as const, status: 409, error: `Two bots are named “${p.name}”. Edits address bots by name; rename one in OpenMausBot (or turn MAUSBOT_UNIQUE_NAMES back on).` };
    const target = keys.includes('name') ? patch.name!.trim() : p.name;
    if (keys.includes('name')) {
      const n = botName.safeParse(target);
      if (!n.success) return { ok: false as const, status: 400, error: n.error.issues[0].message };
      if (bots.some((b) => b.id !== id && lower(b.name) === lower(target)))
        return { ok: false as const, status: 409, error: `A bot named “${target}” already exists in OpenMausBot.` };
    }
    if (keys.includes('department') && !norm(patch.department))
      return { ok: false as const, status: 400, error: 'OpenMausBot cannot take a bot out of a team. Move it to another department instead.' };
    if (keys.includes('model') || keys.includes('effort')) {
      const bad = patch.model ? await live.checkModel(patch.model, patch.effort) : 'Choose a model.';
      if (bad) return { ok: false as const, status: 409, error: bad };
    }
    const fields: Partial<Pick<BotProfile, ProfileKey>> = {};
    for (const k of keys) fields[k] = patch[k] as never;
    if (keys.includes('effort') && !fields.model) fields.model = p.model;
    const skills = new Map<string, string>();
    for (const sk of patch.skills ?? []) skills.set(join('skills', `${skillSlug(sk.name)}.md`), skillMarkdown(sk));
    const entry = profileEntry(p.name, fields);
    if (skills.size) entry.skills = [...skills.keys()].map((file) => ({ file }));
    // "not in file (kept)": another bot of the named team, left as it is.
    const mine = (l: string) => / not in file \(kept\)$/.test(l) || l.startsWith(`bot "${target}":`) || /^team "[^"]*": create/.test(l) || (l.startsWith('skill "') && l.includes(`for "${target}"`));
    const r = await apply(
      { version: 1, ...(fields.department ? { teams: [{ name: fields.department }] } : {}), bots: [entry] },
      skills,
      (plan) => (plan.every(mine) ? undefined : `OpenMausBot would change more than this bot (${plan.filter((l) => !mine(l)).join('; ')}). Nothing was written.`),
    );
    const after = await live.botProfile(id);
    if (!r.ok) {
      // Roll back whatever part of a failed apply took.
      if (after.ok && keys.some((k) => norm(after.profile[k]) !== norm(p[k]))) {
        const undo: Partial<Pick<BotProfile, ProfileKey>> = {};
        for (const k of keys) if (norm(after.profile[k]) !== norm(p[k])) undo[k] = p[k] as never;
        await apply({ version: 1, bots: [profileEntry(after.profile.name, undo)] });
        const back = await live.botProfile(id);
        return { ok: false as const, status: 409, error: `${r.error ?? 'OpenMausBot refused the change.'} The previous values were restored.`, ...(back.ok ? { profile: back.profile } : {}) };
      }
      return { ok: false as const, status: 409, error: r.error ?? 'OpenMausBot refused the change.', profile: after.ok ? after.profile : p };
    }
    if (!after.ok) return { ok: false as const, status: 502, error: `Applied, but the bot could not be read back: ${after.error}` };
    const missed = keys.filter((k) => k !== 'effort' && norm(after.profile[k]) !== norm(fields[k]));
    if (missed.length)
      return { ok: false as const, status: 502, error: `OpenMausBot did not take: ${missed.join(', ')}.`, profile: after.profile };
    await live.rediscover();
    return { ok: true as const, profile: after.profile, plan: r.plan, warnings: r.warnings };
  }

  /**
   * Changes a room's settings that OpenMausBot's team file can set: members, brief (description), default
   * responder and department (`rooms[]`, matched by the room's name). Fields left out stay as they are. The
   * dry-run plan may touch only this room; the result is read back from `channels` and compared field by field.
   * Not possible through the CLI: renaming a room, and setting the responder back to automatic. Those (and
   * everything else) go to OpenMausBot's own room update (`PATCH /api/groups/:id`, by id) when its HTTP API
   * was detected and accepts the office's requests; see `viaHttp`.
   */
  async function updateGroup(
    id: string,
    input: { name?: string; memberIds?: string[]; brief?: string; responder?: { kind: 'auto' | 'everyone' | 'mentions' | 'member'; botId?: string }; department?: string },
  ) {
    const http = live.http();
    if (http?.roomWritesUsable()) {
      const r = await viaHttp(id, input);
      // Refused (401/403) or not supported here: fall through to the team file for what it can do.
      if (r.ok || !('fallback' in r)) return r;
    }
    if (input.name !== undefined) {
      const g = live.groupList().find((x) => x.id === id);
      if (!g || input.name.trim() !== g.name)
        return { ok: false as const, status: 409, error: `Renaming needs OpenMausBot's room API, which is not available here (${http?.capability().reason ?? 'not detected'}). OpenMausBot's team file cannot rename a room.` };
    }
    const dupErr = await ensureUnique();
    if (dupErr) return { ok: false as const, status: 409, error: dupErr };
    await live.rediscover();
    const g = live.groupList().find((x) => x.id === id);
    if (!g) return { ok: false as const, status: 404, error: 'That group chat is no longer in OpenMausBot.' };
    const want = [...new Set(input.memberIds ?? g.memberIds)];
    if (want.length < 2) return { ok: false as const, status: 400, error: 'A group chat needs at least two bots.' };
    if (live.groupList().filter((x) => lower(x.name) === lower(g.name)).length > 1)
      return { ok: false as const, status: 409, error: `Two group chats are named “${g.name}”: team files address rooms by name.` };
    const n = namesOf(want);
    if ('error' in n) return { ok: false as const, status: 409, error: n.error };
    const room: Record<string, unknown> = { name: g.name, members: n.names };
    const team = input.department !== undefined ? input.department.trim() : g.department;
    if (input.department !== undefined && !team && g.department)
      return { ok: false as const, status: 409, error: 'OpenMausBot cannot take a group chat out of its department; choose another department.' };
    if (team) {
      if (!departments().some((d) => lower(d.name) === lower(team) && d.inOpenMausBot))
        return { ok: false as const, status: 409, error: `OpenMausBot has no department named “${team}” with bots in it.` };
      room.team = team;
    }
    if (input.brief !== undefined) room.brief = input.brief;
    const r0 = input.responder;
    if (r0 && r0.kind === 'auto') {
      if (g.responder && g.responder.kind !== 'auto')
        return { ok: false as const, status: 409, error: `Setting a group chat back to automatic answering needs OpenMausBot's room API, which is not available here (${live.http()?.capability().reason ?? 'not detected'}).` };
    } else if (r0?.kind === 'member') {
      if (!r0.botId || !want.includes(r0.botId)) return { ok: false as const, status: 400, error: 'The default responder must be a member of the group chat.' };
      const rn = namesOf([r0.botId]);
      if ('error' in rn) return { ok: false as const, status: 409, error: rn.error };
      room.responder = rn.names[0];
    } else if (r0) room.responder = r0.kind;
    const anchor = anchorBot();
    const r = await apply(
      { version: 1, bots: [{ name: n.names[0] ?? anchor! }], rooms: [room] },
      undefined,
      (plan) => (plan.every((l) => !l.trim() || l.startsWith(`room "${g.name}": update`) || l.startsWith(`room "${g.name}": unchanged`) || / not in file \(kept\)$/.test(l) || /: unchanged$/.test(l)) ? undefined : `OpenMausBot would change more than this group chat (${plan.join('; ')}). Nothing was written.`),
    );
    if (!r.ok) return { ok: false as const, status: 409, error: r.error ?? 'OpenMausBot refused the change.' };
    await live.rediscover();
    const now = live.groupList().find((x) => x.id === id);
    const missed: string[] = [];
    if (!now) missed.push('the group chat');
    else {
      if (now.memberIds.length !== want.length || !want.every((m) => now.memberIds.includes(m))) missed.push('members');
      if (input.brief !== undefined && (now.brief ?? '').trimEnd() !== input.brief.trimEnd()) missed.push('description');
      if (team && lower(now.department ?? '') !== lower(team)) missed.push('department');
      if (r0 && r0.kind !== 'auto' && (now.responder?.kind !== r0.kind || (r0.kind === 'member' && now.responder?.botId !== r0.botId))) missed.push('default responder');
    }
    if (missed.length) return { ok: false as const, status: 502, error: `OpenMausBot did not take: ${missed.join(', ')}.`, group: now };
    return { ok: true as const, group: now, plan: r.plan };
  }

  /** What the office expects to read back after a room change. */
  function missedFields(
    now: { name: string; memberIds: string[]; brief?: string; department?: string; responder?: { kind: string; botId?: string } } | undefined,
    want: { name?: string; memberIds?: string[]; brief?: string; department?: string; responder?: { kind: string; botId?: string } },
  ) {
    if (!now) return ['the group chat'];
    const missed: string[] = [];
    if (want.name !== undefined && now.name !== want.name.trim()) missed.push('name');
    if (want.memberIds && (now.memberIds.length !== want.memberIds.length || !want.memberIds.every((m) => now.memberIds.includes(m)))) missed.push('members');
    if (want.brief !== undefined && (now.brief ?? '').trimEnd() !== want.brief.trimEnd()) missed.push('description');
    if (want.department && lower(now.department ?? '') !== lower(want.department)) missed.push('department');
    const r = want.responder;
    if (r && (now.responder?.kind !== r.kind || (r.kind === 'member' && now.responder?.botId !== r.botId))) missed.push('default responder');
    return missed;
  }

  /**
   * One `PATCH /api/groups/:id` with every requested field: OpenMausBot validates it (members, responder must
   * be a member, name on one line, room not working) and applies it as one change. The office then reads the
   * room back and reports only what OpenMausBot shows. A timeout is not retried: the read-back decides.
   */
  async function viaHttp(
    id: string,
    input: { name?: string; memberIds?: string[]; brief?: string; responder?: { kind: 'auto' | 'everyone' | 'mentions' | 'member'; botId?: string }; department?: string },
  ): Promise<{ ok: true; group: ReturnType<typeof live.groupList>[number] | undefined; via: 'http' } | { ok: false; status: number; error: string; fallback?: true; group?: unknown }> {
    const http = live.http()!;
    await live.rediscover();
    const g = live.groupList().find((x) => x.id === id);
    if (!g) return { ok: false, status: 404, error: 'That group chat is no longer in OpenMausBot.' };
    const want = [...new Set(input.memberIds ?? g.memberIds)];
    if (want.length < 2) return { ok: false, status: 400, error: 'A group chat needs at least two bots.' };
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined && input.name.trim() !== g.name) patch.name = input.name.trim();
    if (input.memberIds) patch.memberIds = want;
    if (input.brief !== undefined) patch.bulletin = input.brief;
    const team = input.department?.trim();
    if (input.department !== undefined && team !== (g.department ?? '')) {
      if (team && !departments().some((d) => lower(d.name) === lower(team) && d.inOpenMausBot))
        return { ok: false, status: 409, error: `OpenMausBot has no department named “${team}” with bots in it.` };
      // The department is OpenMausBot's room section: null takes the room out of its department.
      patch.section = team ? departments().find((d) => lower(d.name) === lower(team))!.name : null;
    }
    const r0 = input.responder;
    if (r0) {
      if (r0.kind === 'member' && (!r0.botId || !want.includes(r0.botId))) return { ok: false, status: 400, error: 'The default responder must be a member of the group chat.' };
      patch.defaultResponder = r0.kind === 'member' ? { kind: 'member', botId: r0.botId } : { kind: r0.kind };
    }
    if (!Object.keys(patch).length) return { ok: true, group: g, via: 'http' };
    const res = await http.patchGroup(id, patch);
    if (!res.ok && (res.status === 401 || res.status === 403 || http.capability().roomWrites === 'unsupported'))
      return { ok: false, status: res.status, error: res.error, fallback: true };
    await live.rediscover();
    live.refreshNow();
    const now = live.groupList().find((x) => x.id === id);
    if (!res.ok && !res.unknown) return { ok: false, status: res.status >= 400 && res.status < 500 ? res.status : 502, error: `OpenMausBot refused the change: ${res.error}`, group: now };
    const missed = missedFields(now, {
      ...(patch.name !== undefined ? { name: patch.name as string } : {}),
      ...(input.memberIds ? { memberIds: want } : {}),
      ...(input.brief !== undefined ? { brief: input.brief } : {}),
      ...(team ? { department: team } : {}),
      ...(r0 ? { responder: r0 } : {}),
    });
    if (missed.length) return { ok: false, status: 502, error: `${res.ok ? 'OpenMausBot accepted the change, but' : 'OpenMausBot did not answer in time and'} the read-back does not show: ${missed.join(', ')}.`, group: now };
    return { ok: true, group: now, via: 'http' };
  }

  // ------------------------------------------------------------------ office-only group chat look

  /** Group chat avatars: OpenMausBot rooms have none, so the office keeps them (kv, by room id). */
  const groupMeta = (): Record<string, GroupMeta> => kv.getState<{ version: 1; items: Record<string, GroupMeta> }>(GROUP_META_KEY)?.items ?? {};
  function setGroupMeta(id: string, meta: GroupMeta | null) {
    if (!live.groupList().some((g) => g.id === id)) return { ok: false as const, status: 404, error: 'That group chat is no longer in OpenMausBot.' };
    const items = { ...groupMeta() };
    if (meta) items[id] = meta;
    else delete items[id];
    kv.setState(GROUP_META_KEY, { version: 1, items });
    return { ok: true as const, meta: items[id] ?? null };
  }

  // ------------------------------------------------------------------ department briefs

  /** A team's brief as OpenMausBot has it now (`team export --team T`; no list command shows briefs). */
  async function departmentBrief(key: string): Promise<{ ok: true; brief: string } | { ok: false; status: number; error: string }> {
    const cur = findDept(key);
    if (!cur) return { ok: false, status: 404, error: 'No such department.' };
    if (!cur.inOpenMausBot) return { ok: true, brief: '' };
    const dir = tempDir('team-export');
    try {
      const r = await live.exportTeam(join(dir, 'team.json'), cur.name);
      if (!r.ok) return { ok: false, status: 409, error: r.error };
      const teams = (r.doc as { teams?: { name?: unknown; brief?: unknown }[] })?.teams ?? [];
      const t = teams.find((x) => typeof x?.name === 'string' && lower(x.name) === lower(cur.name));
      return { ok: true, brief: typeof t?.brief === 'string' ? t.brief : '' };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /**
   * Deletes a room. OpenMausBot deletes rooms only by pruning a team (`team apply --prune` with the team
   * marked `prune: true`), which also deletes bots the file leaves out. So the file lists every bot and every
   * other room of that team as it is now, and the dry-run plan must be exactly this one room's delete;
   * anything else and nothing is written. Rooms without a team cannot be deleted this way.
   */
  async function deleteGroup(id: string) {
    const http = live.http();
    if (http?.roomWritesUsable()) {
      // OpenMausBot's own delete, by id (refuses while the room is working or saving a credential).
      if (!live.groupList().some((x) => x.id === id)) return { ok: false as const, status: 404, error: 'That group chat is no longer in OpenMausBot.' };
      const res = await http.deleteGroup(id);
      if (res.ok || res.unknown || (res.status !== 401 && res.status !== 403 && http.capability().roomWrites !== 'unsupported')) {
        await live.rediscover();
        live.refreshNow();
        const still = live.groupList().some((x) => x.id === id);
        if (!still) return { ok: true as const, plan: [`room ${id}: deleted (OpenMausBot API)`] };
        return { ok: false as const, status: res.ok ? 502 : res.status || 504, error: res.ok ? 'OpenMausBot reported the delete, but the group chat is still listed.' : `OpenMausBot refused the delete: ${res.error}` };
      }
    }
    const dupErr = await ensureUnique();
    if (dupErr) return { ok: false as const, status: 409, error: dupErr };
    const g = live.groupList().find((x) => x.id === id);
    if (!g) return { ok: false as const, status: 404, error: 'That group chat is no longer in OpenMausBot.' };
    if (!g.department)
      return { ok: false as const, status: 409, error: 'OpenMausBot can delete a group chat from here only when it belongs to a department. Delete it in OpenMausBot.' };
    await live.rediscover();
    const teamBots = live.discovered().filter((b) => lower(b.department ?? '') === lower(g.department!)).map((b) => b.id);
    const others = live.groupList().filter((x) => x.id !== id && lower(x.department ?? '') === lower(g.department!));
    const bn = namesOf(teamBots);
    if ('error' in bn) return { ok: false as const, status: 409, error: bn.error };
    const rooms: Record<string, unknown>[] = [];
    for (const o of others) {
      const m = namesOf(o.memberIds);
      if ('error' in m) return { ok: false as const, status: 409, error: m.error };
      rooms.push({ name: o.name, team: o.department, members: m.names });
    }
    if (!bn.names.length) return { ok: false as const, status: 409, error: 'Its department has no bots to keep: delete the group chat in OpenMausBot.' };
    const file: TeamFile = { version: 1, teams: [{ name: g.department, prune: true } as { name: string }], bots: bn.names.map((name) => ({ name })), rooms };
    const want = (l: string) => l.startsWith(`room "${g.name}": delete`);
    const r = await withTeamFile(file, new Map(), async (path) => {
      const dry = await live.applyTeam(path, true, true);
      if (!dry.ok) return dry;
      if (dry.plan.length !== 1 || !want(dry.plan[0]))
        return { ...dry, ok: false, error: `Deleting would also change: ${dry.plan.filter((l) => !want(l)).join('; ') || 'nothing matched this room'}. Nothing was deleted.` };
      return live.applyTeam(path, false, true);
    });
    if (!r.ok) return { ok: false as const, status: 409, error: r.error ?? 'OpenMausBot refused the delete.' };
    await live.rediscover();
    if (live.groupList().some((x) => x.id === id)) return { ok: false as const, status: 502, error: 'OpenMausBot reported the delete, but the group chat is still listed.' };
    return { ok: true as const, plan: r.plan };
  }

  // ------------------------------------------------------------------ import

  type Parsed =
    | { kind: 'templates'; templates: TemplateInput[] }
    | { kind: 'team-file'; file: TeamFile; refused: string[] };

  /** Finds every `{ file: … }` reference: an imported file may not pull other files from this computer. */
  function fileRefs(v: unknown, path = ''): string[] {
    if (Array.isArray(v)) return v.flatMap((x, i) => fileRefs(x, `${path}[${i}]`));
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o.file === 'string') return [path || 'file'];
      return Object.entries(o).flatMap(([k, x]) => fileRefs(x, path ? `${path}.${k}` : k));
    }
    return [];
  }

  function parseImport(content: string): Parsed | { error: string } {
    if (new TextEncoder().encode(content).length > LIMITS.importBytes) return { error: 'The file is larger than 512 KB.' };
    let data: unknown;
    try {
      data = JSON.parse(content);
    } catch {
      return { error: 'Import reads JSON: an OpenMausBot team file (openmausbot team export --out team.json) or Pixel Office templates. YAML team files are not read here.' };
    }
    const o = data as Record<string, unknown> | null;
    if (o && o.kind === TEMPLATE_FILE_KIND) {
      const t = templateFileSchema.safeParse(data);
      return t.success ? { kind: 'templates', templates: t.data.templates } : { error: `Templates file: ${t.error.issues[0].message}` };
    }
    if (o && typeof o === 'object' && o.version === 1 && Array.isArray(o.bots)) {
      const refused: string[] = [];
      if (o.engines !== undefined) refused.push('engine keys (“engines”): set engines up in OpenMausBot');
      const refs = fileRefs({ teams: o.teams, bots: o.bots, rooms: o.rooms, defaults: o.defaults });
      if (refs.length) refused.push(`file references (${refs.slice(0, 4).join(', ')}${refs.length > 4 ? ', …' : ''}): a single imported file cannot bring souls, briefs or skills from other files`);
      const cwd = (o.bots as Record<string, unknown>[]).filter((b) => b && typeof b === 'object' && 'cwd' in b);
      if (cwd.length || (o.defaults && typeof o.defaults === 'object' && 'cwd' in o.defaults)) refused.push('working folders (“cwd”) on this computer');
      const names = (o.bots as { name?: unknown }[]).map((b) => (typeof b?.name === 'string' ? b.name : ''));
      if (names.some((n) => !botName.safeParse(n).success)) return { error: 'Every bot in the team file needs a one-line name.' };
      const inFile = duplicateNames(names.map((name) => ({ name })));
      if (inFile.size) return { error: `The team file lists the same bot twice: ${[...inFile].join(', ')}.` };
      return { kind: 'team-file', file: data as TeamFile, refused };
    }
    const one = templateInputSchema.safeParse(data);
    if (one.success) return { kind: 'templates', templates: [one.data] };
    return { error: 'This is not an OpenMausBot team file or a Pixel Office templates file.' };
  }

  async function importFile(content: string, mode: 'skip' | 'update', applyIt: boolean): Promise<
    { ok: true; preview: ImportPreview; applied: boolean; notes: string[] } | { ok: false; status: number; error: string; preview?: ImportPreview }
  > {
    const dupErr = await ensureUnique();
    if (dupErr) return { ok: false, status: 409, error: dupErr };
    const p = parseImport(content);
    if ('error' in p) return { ok: false, status: 400, error: p.error };
    if (p.kind === 'templates') {
      const have = new Set(templates().map((t) => lower(t.name)));
      const dupInFile = duplicateNames(p.templates);
      if (dupInFile.size) return { ok: false, status: 400, error: `The file lists the same template twice: ${[...dupInFile].join(', ')}.` };
      const duplicates = p.templates.filter((t) => have.has(lower(t.name))).map((t) => t.name);
      const preview: ImportPreview = {
        kind: 'templates',
        duplicates,
        plan: p.templates.map((t) => `template “${t.name}”: ${have.has(lower(t.name)) ? (mode === 'skip' ? 'skip (exists)' : 'replace') : 'add'}`),
        warnings: [],
        refused: [],
        counts: { bots: 0, teams: 0, rooms: 0, templates: p.templates.length },
      };
      if (!applyIt) return { ok: true, preview, applied: false, notes: [] };
      for (const t of p.templates) {
        const existing = templates().find((x) => lower(x.name) === lower(t.name));
        if (existing && mode === 'skip') continue;
        const r = saveTemplate(t, existing?.id);
        if (!r.ok) return { ok: false, status: r.status, error: r.error, preview };
      }
      return { ok: true, preview, applied: true, notes: [] };
    }
    const file = structuredClone(p.file);
    const bots = live.discovered();
    const known = new Set(bots.map((b) => lower(b.name)));
    const ambiguous = duplicateNames(bots);
    const groups = new Set(live.groupList().map((g) => lower(g.name)));
    const teams = new Set(departments().map((d) => lower(d.name)));
    const fileBots = file.bots.map((b) => String(b.name));
    const clash = fileBots.filter((n) => ambiguous.has(lower(n)));
    const refused = [...p.refused];
    if (clash.length) refused.push(`bots whose name OpenMausBot has twice: ${clash.join(', ')}`);
    const duplicates = [
      ...fileBots.filter((n) => known.has(lower(n))).map((n) => `bot “${n}”`),
      ...(file.teams ?? []).filter((t) => teams.has(lower(String(t.name)))).map((t) => `department “${t.name}”`),
      ...(file.rooms ?? []).filter((r) => groups.has(lower(String(r.name)))).map((r) => `group chat “${r.name}”`),
    ];
    if (mode === 'skip') {
      file.bots = file.bots.filter((b) => !known.has(lower(String(b.name))));
      if (file.rooms) file.rooms = file.rooms.filter((r) => !groups.has(lower(String(r.name))));
      if (!file.bots.length) {
        const anchor = anchorBot();
        if (anchor && ((file.teams?.length ?? 0) > 0 || (file.rooms?.length ?? 0) > 0)) file.bots = [{ name: anchor }];
      }
    }
    const preview: ImportPreview = {
      kind: 'team-file',
      duplicates,
      plan: [],
      warnings: [],
      refused,
      counts: { bots: p.file.bots.length, teams: p.file.teams?.length ?? 0, rooms: p.file.rooms?.length ?? 0, templates: 0 },
    };
    if (refused.length) return { ok: false, status: 422, error: 'This file has parts the office will not import.', preview };
    if (!file.bots.length) {
      preview.plan = ['Nothing new: everything in the file already exists.'];
      return { ok: true, preview, applied: false, notes: [] };
    }
    const r = await withTeamFile(file, new Map(), async (path) => {
      const dry = await live.applyTeam(path, true);
      preview.plan = dry.plan;
      preview.warnings = dry.warnings;
      if (!dry.ok || !applyIt || (!dry.created && !dry.changed)) return { ...dry, applied: false };
      return live.applyTeam(path, false);
    });
    if (!r.ok) return { ok: false, status: 409, error: r.error ?? 'OpenMausBot refused the team file.', preview };
    return { ok: true, preview, applied: r.applied, notes: [] };
  }

  // Changes to OpenMausBot run one at a time, so two edits never interleave their dry runs and applies.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => (...a: A): Promise<R> => {
    const run = chain.then(() => fn(...a), () => fn(...a));
    chain = run.catch(() => undefined);
    return run;
  };
  return {
    departments,
    createDepartment: serial(createDepartment),
    updateDepartment: serial(updateDepartment),
    deleteDepartment,
    createBot: serial(createBot),
    updateBot: serial(updateBot),
    /** Fixes duplicate names now (also runs before every team-file change). */
    ensureUnique: serial(ensureUnique),
    updateGroup: serial(updateGroup),
    deleteGroup: serial(deleteGroup),
    departmentBrief: serial(departmentBrief),
    groupMeta,
    setGroupMeta,
    templates,
    saveTemplate,
    importFile: serial(importFile),
    parseImport,
  };
}

export type QuickCreate = ReturnType<typeof createQuickCreate>;

const fail = (reply: FastifyReply, status: number, error: string, extra: object = {}) => reply.code(status).send({ ok: false, error, ...extra });
const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? 'Invalid request.';

/** Templates are office data: listed, saved, exported and deleted with or without Live Control. */
export function registerTemplateRoutes(app: FastifyInstance, kv: Kv) {
  const store = createTemplateStore(kv);
  app.get('/api/templates', async () => ({ templates: store.list() }));
  app.post('/api/templates', async (req, reply) => {
    const b = templateInputSchema.safeParse(req.body ?? {});
    if (!b.success) return fail(reply, 400, firstIssue(b.error));
    const r = store.save(b.data);
    return r.ok ? reply.code(201).send(r) : fail(reply, r.status, r.error);
  });
  app.put('/api/templates/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const b = templateInputSchema.safeParse(req.body ?? {});
    if (!b.success) return fail(reply, 400, firstIssue(b.error));
    const r = store.save(b.data, id);
    return r.ok ? r : fail(reply, r.status, r.error);
  });
  app.delete('/api/templates/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    return store.remove(id) ? { ok: true } : fail(reply, 404, 'No such template.');
  });
  app.get('/api/templates/export', async (_req, reply) =>
    reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('content-disposition', 'attachment; filename="pixel-office-templates.json"')
      .send(
        JSON.stringify(
          { kind: TEMPLATE_FILE_KIND, version: 1, templates: store.list().map(({ name, id, createdAt, updatedAt, ...t }) => (void [id, createdAt, updatedAt], { name, ...t })) },
          null,
          1,
        ),
      ),
  );
}

export function registerQuickCreateRoutes(
  app: FastifyInstance,
  live: MausbotAdapter,
  qc: QuickCreate,
  /** Uploads → one OpenMausBot message file (the same path the one-to-one chat uses). */
  prepare?: (targetId: string, text: string, ids: unknown) => Promise<{ ok: true; prepared: Prepared } | { ok: false; error: string }>,
) {
  // ---------------- departments
  app.get('/api/live-control/departments', async () => ({ departments: qc.departments() }));
  app.post('/api/live-control/departments', async (req, reply) => {
    const b = z
      .strictObject({ name: deptName, roomId: z.string().max(80).optional(), botIds: z.array(z.string().max(100)).max(100).optional() })
      .safeParse(req.body ?? {});
    if (!b.success) return fail(reply, 400, firstIssue(b.error));
    const r = await qc.createDepartment(b.data);
    return r.ok ? reply.code(201).send(r) : fail(reply, r.status, r.error);
  });
  app.patch('/api/live-control/departments/:name', async (req, reply) => {
    const { name } = req.params as { name: string };
    const b = z
      .strictObject({
        name: deptName.optional(),
        roomId: z.string().max(80).nullable().optional(),
        addBotIds: z.array(z.string().max(100)).max(100).optional(),
        brief: z.string().max(20000, 'The description is at most 20,000 characters.').optional(),
      })
      .safeParse(req.body ?? {});
    if (!b.success) return fail(reply, 400, firstIssue(b.error));
    const r = await qc.updateDepartment(name, b.data);
    return r.ok ? r : fail(reply, r.status, r.error);
  });
  /** The department's description: its OpenMausBot team brief, read now. */
  app.get('/api/live-control/departments/:name/brief', async (req, reply) => {
    const r = await qc.departmentBrief((req.params as { name: string }).name);
    return r.ok ? r : fail(reply, r.status, r.error);
  });
  app.delete('/api/live-control/departments/:name', async (req, reply) => {
    const { name } = req.params as { name: string };
    const r = qc.deleteDepartment(name);
    return r.ok ? r : fail(reply, r.status, r.error);
  });

  // ---------------- bots (full New Bot: soul, skills, department, computer)
  app.post('/api/live-control/bots/full', async (req, reply) => {
    const b = botConfigSchema.extend({ name: botName }).safeParse(req.body ?? {});
    if (!b.success) return fail(reply, 400, firstIssue(b.error));
    const r = await qc.createBot(b.data);
    return r.ok ? reply.code(201).send(r) : fail(reply, r.status, r.error);
  });

  // ---------------- sync: bot settings, delete
  app.get('/api/live-control/bots/:id/profile', async (req, reply) => {
    const r = await live.botProfile((req.params as { id: string }).id);
    return r.ok ? r : fail(reply, 409, r.error);
  });
  const profileFields = z.strictObject({
    name: z.string().max(LIMITS.name).optional(),
    title: z.string().max(LIMITS.title).optional(),
    description: z.string().max(LIMITS.description).optional(),
    soul: z.string().max(LIMITS.soul).optional(),
    department: z.string().max(LIMITS.team).optional(),
    model: z.string().max(200).optional(),
    effort: z.string().max(20).optional(),
    computer: z.enum(COMPUTERS).optional(),
  });
  app.patch('/api/live-control/bots/:id', async (req, reply) => {
    const b = z
      .strictObject({ patch: profileFields.extend({ skills: botConfigSchema.shape.skills }), base: profileFields.passthrough() })
      .safeParse(req.body ?? {});
    if (!b.success) return fail(reply, 400, firstIssue(b.error));
    const r = await qc.updateBot((req.params as { id: string }).id, b.data.patch, b.data.base);
    return r.ok ? r : reply.code(r.status).send(r);
  });
  app.delete('/api/live-control/bots/:id', async (req, reply) => {
    const b = z.object({ confirm: z.literal(true) }).safeParse(req.body ?? {});
    if (!b.success) return fail(reply, 400, 'Deleting a bot needs confirm: true.');
    const r = await live.deleteBot((req.params as { id: string }).id);
    return r.ok ? r : fail(reply, 409, r.error ?? 'Not deleted.');
  });

  // ---------------- new chat
  app.post('/api/live-control/chats', async (req, reply) => {
    const b = z
      .object({
        botId: z.string().min(1).max(100),
        text: z.string().trim().min(1, 'Write the first message.').max(4000),
        title: z.string().trim().max(100).optional(),
        confirm: z.literal(true),
      })
      .safeParse(req.body ?? {});
    if (!b.success) return fail(reply, 400, firstIssue(b.error), { delivery: 'refused' });
    const r = await live.newChat(b.data.botId, b.data.text, b.data.title || undefined);
    return reply.code(r.ok ? 200 : r.delivery === 'refused' ? 400 : 502).send(r);
  });

  // ---------------- group chats (OpenMausBot rooms)
  app.get('/api/live-control/groups', async () => ({ groups: live.groupList() }));
  app.post('/api/live-control/groups', async (req, reply) => {
    const b = z
      .strictObject({
        name: z.string().trim().min(1, 'Name the group chat.').max(100),
        memberIds: z.array(z.string().min(1).max(100)).min(2, 'Choose at least two bots.').max(50),
        department: deptName.optional(),
      })
      .safeParse(req.body ?? {});
    if (!b.success) return fail(reply, 400, firstIssue(b.error));
    const r = await live.createGroup(b.data);
    return reply.code(r.ok ? 201 : 409).send(r);
  });
  app.patch('/api/live-control/groups/:id', async (req, reply) => {
    const b = z
      .strictObject({
        name: z.string().trim().min(1, 'Name the group chat.').max(100).refine((v) => !/[\r\n]/.test(v), 'The name must fit on one line.').optional(),
        memberIds: z.array(z.string().min(1).max(100)).min(2, 'Choose at least two bots.').max(50).optional(),
        brief: z.string().max(12000, 'The description is at most 12,000 characters.').optional(),
        responder: z.strictObject({ kind: z.enum(['auto', 'everyone', 'mentions', 'member']), botId: z.string().max(100).optional() }).optional(),
        department: z.string().max(60).optional(),
      })
      .safeParse(req.body ?? {});
    if (!b.success) return fail(reply, 400, firstIssue(b.error));
    const r = await qc.updateGroup((req.params as { id: string }).id, b.data);
    return r.ok ? r : reply.code(r.status).send(r);
  });
  /** Office-only look of the group chats (avatar emoji and colour). */
  app.get('/api/live-control/group-meta', async () => ({ items: qc.groupMeta() }));
  app.put('/api/live-control/groups/:id/meta', async (req, reply) => {
    const b = z
      .strictObject({
        // eslint-disable-next-line no-control-regex
        emoji: z.string().max(16).refine((v) => !/[\u0000-\u001f<>]/.test(v), 'Not a valid avatar.').optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Colour must look like #RRGGBB.').optional(),
      })
      .nullable()
      .safeParse(req.body ?? null);
    if (!b.success) return fail(reply, 400, firstIssue(b.error));
    const r = qc.setGroupMeta((req.params as { id: string }).id, b.data && (b.data.emoji || b.data.color) ? b.data : null);
    return r.ok ? r : fail(reply, r.status, r.error);
  });
  app.delete('/api/live-control/groups/:id', async (req, reply) => {
    const b = z.object({ confirm: z.literal(true) }).safeParse(req.body ?? {});
    if (!b.success) return fail(reply, 400, 'Deleting a group chat needs confirm: true.');
    const r = await qc.deleteGroup((req.params as { id: string }).id);
    return r.ok ? r : fail(reply, r.status, r.error);
  });
  /**
   * A room message. OpenMausBot decides who answers by reading "@Name" / "@all" in the text, so the office
   * re-checks the mentions against the room's members *now* before sending: every mention must name exactly
   * one member, and must be the bots the person picked (`mentionIds`, by id). A rename or a member leaving
   * in the meantime refuses the send instead of reaching the wrong bot or the default responder.
   */
  app.post('/api/live-control/groups/:id/send', async (req, reply) => {
    const { id } = req.params as { id: string };
    const b = z
      .object({
        text: z.string().trim().min(1).max(4000),
        confirm: z.literal(true),
        mentionIds: z.array(z.string().min(1).max(100)).max(50).optional(),
        task: z.literal('new').optional(),
        title: z.string().trim().max(100).optional(),
        attachments: z.array(z.string()).max(20).optional(),
      })
      .safeParse(req.body ?? {});
    if (!b.success) return fail(reply, 400, 'Send needs text and confirm: true.', { delivery: 'refused' });
    const group = live.groupList().find((g) => g.id === id);
    if (!group) return fail(reply, 404, 'This group chat is not in OpenMausBot any more.', { delivery: 'refused' });
    const bots = live.discovered();
    const members = group.memberIds.flatMap((m) => {
      const bot = bots.find((x) => x.id === m);
      return bot ? [{ id: bot.id, name: bot.name, ...(bot.department ? { department: bot.department } : {}) }] : [];
    });
    const m = parseMentions(b.data.text, members);
    if (m.ambiguous.length)
      return fail(reply, 409, `More than one member is named ${m.ambiguous.map((n) => `“${n}”`).join(', ')}; OpenMausBot could not tell who you mean.`, { delivery: 'refused' });
    if (m.unknown.length)
      return fail(reply, 400, `${m.unknown.map((n) => `@${n}`).join(', ')} is not a member of this group chat. Add the bot to the group, or remove the @.`, { delivery: 'refused' });
    const picked = [...new Set(b.data.mentionIds ?? [])].sort();
    const found = [...m.ids].sort();
    if (b.data.mentionIds && !m.all && JSON.stringify(picked) !== JSON.stringify(found))
      return fail(reply, 409, 'The mentions no longer match the members (a bot was renamed or left). Check the message and send again.', { delivery: 'refused' });
    const where = { channel: true, ...(b.data.task === 'new' ? { newTask: true, ...(b.data.title ? { title: b.data.title } : {}) } : {}) };
    const responders = m.all ? members.map((x) => x.id) : m.ids;
    let file: Prepared | undefined;
    if (b.data.attachments?.length) {
      if (!prepare) return fail(reply, 400, 'Attachments are not available.', { delivery: 'refused' });
      const p = await prepare(id, b.data.text, b.data.attachments);
      if (!p.ok) return fail(reply, 400, p.error, { delivery: 'refused' });
      file = p.prepared;
    }
    try {
      const r = await live.send(id, b.data.text, file?.file, where);
      // responders empty: nobody was mentioned, so the room's default responder answers (OpenMausBot's rule).
      return reply.code(r.ok ? 200 : r.delivery === 'refused' ? 400 : 502).send({ ...r, responders, everyone: m.all });
    } finally {
      file?.cleanup();
    }
  });
  app.post('/api/live-control/groups/:id/interrupt', async (req, reply) => {
    const r = await live.interruptGroup((req.params as { id: string }).id);
    return r.ok ? r : fail(reply, 409, r.error ?? 'OpenMausBot did not stop the turn.');
  });

  // ---------------- import
  const importBody = z.strictObject({ content: z.string().min(1).max(LIMITS.importBytes * 2), mode: z.enum(['skip', 'update']).default('skip') });
  for (const [path, applyIt] of [['/api/live-control/import/preview', false], ['/api/live-control/import/apply', true]] as const)
    app.post(path, async (req, reply) => {
      const b = importBody.safeParse(req.body ?? {});
      if (!b.success) return fail(reply, 400, firstIssue(b.error));
      const r = await qc.importFile(b.data.content, b.data.mode, applyIt);
      return r.ok ? r : fail(reply, r.status, r.error, r.preview ? { preview: r.preview } : {});
    });
}
