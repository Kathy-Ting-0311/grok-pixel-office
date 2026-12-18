import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import type { MausbotAdapter } from '../../../backend/src/mausbot/adapter';
import { createQuickCreate } from '../../../backend/src/mausbot/quickCreate';

type Bot = { id: string; name: string; department?: string };

/** The adapter surface Quick Create uses, with a team-apply that records the files it was given. */
export class FakeLive {
  bots: Bot[] = [
    { id: 'a1', name: 'Ada', department: 'Research' },
    { id: 'b2', name: 'Bo' },
  ];
  groups = [{ id: 'g1', name: 'Launch room', memberIds: ['a1', 'b2'] }];
  applied: { file: Record<string, unknown>; skills: string[]; dryRun: boolean }[] = [];
  plan: (file: Record<string, unknown>) => string[] = () => ['team "X": create'];
  created: { name: string; team?: string }[] = [];
  modelError?: string;
  discovered = () => this.bots.map((b) => ({ ...b }));
  profiles: Record<string, Record<string, string>> = {};
  rediscover = async () => undefined;
  botProfile = async (id: string) => {
    const b = this.bots.find((x) => x.id === id);
    if (!b) return { ok: false as const, error: 'gone' };
    return { ok: true as const, profile: { id, name: b.name, title: '', description: '', soul: '', department: b.department ?? '', ...this.profiles[id] } };
  };
  groupList = () => this.groups;
  http = (): unknown => undefined;
  refreshNow = () => false;
  checkModel = async () => this.modelError;
  createBot = async (o: { name: string; team?: string }) => {
    this.created.push(o);
    const bot = { id: `new-${o.name}`, name: o.name, department: o.team };
    this.bots.push(bot);
    return { ok: true, bot: { id: bot.id, name: bot.name } };
  };
  applyTeam = async (path: string, dryRun: boolean) => {
    const file = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    const dir = join(path, '..', 'skills');
    const skills = existsSync(dir) ? readdirSync(dir).map((f) => readFileSync(join(dir, f), 'utf8')) : [];
    this.applied.push({ file, skills, dryRun });
    const plan = this.plan(file);
    if (!dryRun)
      for (const b of (file.bots as { name: string; team?: string }[]) ?? []) {
        const cur = this.bots.find((x) => x.name === (b as { was?: string }).was || x.name === b.name);
        if (cur) {
          cur.department = b.team ?? cur.department;
          cur.name = b.name;
          const e = b as Record<string, string>;
          this.profiles[cur.id] = { ...this.profiles[cur.id], ...(e.title !== undefined ? { title: e.title } : {}), ...(e.soul !== undefined ? { soul: e.soul } : {}) };
        }
        else this.bots.push({ id: `id-${b.name}`, name: b.name, department: b.team });
      }
    return { ok: true, plan, created: plan.length, changed: 0, applied: !dryRun, warnings: [] };
  };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

export function setup(extra: { autoRename?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'qc-test-'));
  dirs.push(root);
  const data = new Map<string, unknown>([['layout', { rooms: [{ id: 'room-a', name: 'Lab' }] }]]);
  const kv = {
    getState: <T,>(k: string) => data.get(k) as T | undefined,
    setState: (k: string, v: unknown) => void data.set(k, structuredClone(v)),
  };
  let n = 0;
  const tempDir = (p: string) => mkdtempSync(join(root, `${p}-${n++}-`));
  const live = new FakeLive();
  const qc = createQuickCreate({ live: live as unknown as MausbotAdapter, kv, tempDir, ...extra });
  return { qc, live, kv, root };
}
