import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createTemplateStore } from '../../backend/src/mausbot/quickCreate';
import { TEMPLATE_FILE_KIND } from '../../shared/quickCreate';
import { setup } from './helpers/quickCreateFake';

describe('quick create: departments', () => {
  it('lists OpenMausBot teams plus departments made here, and creates one with an anchor bot', async () => {
    const { qc, live, root } = setup();
    expect(qc.departments()).toEqual([{ id: expect.any(String), name: 'Research', botIds: ['a1'], inOpenMausBot: true }]);
    const r = await qc.createDepartment({ name: 'Ops', roomId: 'room-a' });
    expect(r.ok).toBe(true);
    // Dry run first, then the apply; the anchor bot is named without a team, so it is not moved.
    expect(live.applied.map((a) => a.dryRun)).toEqual([true, false]);
    expect(live.applied[0].file).toMatchObject({ teams: [{ name: 'Ops' }], bots: [{ name: 'Ada' }] });
    expect((live.applied[0].file.bots as object[])[0]).not.toHaveProperty('team');
    expect(qc.departments().find((d) => d.name === 'Ops')).toMatchObject({ roomId: 'room-a', inOpenMausBot: false });
    // The private team-file folder is gone afterwards.
    expect(readdirSync(root)).toEqual([]);
    expect((await qc.createDepartment({ name: 'ops' })).ok).toBe(false);
    expect((await qc.createDepartment({ name: 'Lab2', roomId: 'nope' })).ok).toBe(false);
  });

  it('renames by moving the bots (and notes the old team stays), links rooms, and deletes only empty ones', async () => {
    const { qc, live } = setup();
    const r = await qc.updateDepartment('Research', { name: 'Science' });
    expect(r).toMatchObject({ ok: true, notes: [expect.stringMatching(/stays in its sidebar/)] });
    expect(live.applied.at(-1)?.file).toMatchObject({ teams: [{ name: 'Science' }], bots: [{ name: 'Ada', team: 'Science' }] });
    expect(qc.departments().map((d) => d.name)).toEqual(['Science']);
    expect((await qc.updateDepartment('Science', { roomId: 'room-a' })).ok).toBe(true);
    expect(qc.departments()[0].roomId).toBe('room-a');
    expect((await qc.updateDepartment('Science', { addBotIds: ['b2'] })).ok).toBe(true);
    expect(qc.departments()[0].botIds.sort()).toEqual(['a1', 'b2']);
    expect(qc.deleteDepartment('Science').ok).toBe(false);
    await qc.createDepartment({ name: 'Empty' });
    expect(qc.deleteDepartment('Empty').ok).toBe(true);
    expect(qc.departments().map((d) => d.name)).toEqual(['Science']);
  });

  it('with MAUSBOT_UNIQUE_NAMES=false, refuses team changes that would name an ambiguous bot', async () => {
    const { qc, live } = setup({ autoRename: false });
    live.bots.push({ id: 'b3', name: 'bo' });
    const r = await qc.updateDepartment('Research', { addBotIds: ['b2'] });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/Two bots are named/) });
    expect(live.applied).toHaveLength(0);
  });
});

describe('quick create: bots', () => {
  it('uses new-bot for a plain bot and refuses an existing name or a bad model', async () => {
    const { qc, live } = setup();
    expect(await qc.createBot({ name: 'Cy', title: 'Analyst', department: 'Research' })).toMatchObject({ ok: true, bot: { id: 'new-Cy' } });
    expect(live.created).toEqual([{ name: 'Cy', title: 'Analyst', team: 'Research' }]);
    expect((await qc.createBot({ name: 'ada' })).ok).toBe(false);
    live.modelError = 'not set up';
    expect(await qc.createBot({ name: 'Di', model: 'kimi/k3' })).toMatchObject({ ok: false, error: 'not set up' });
    expect(live.created).toHaveLength(1);
  });

  it('creates a bot with a soul and skills through a checked team file', async () => {
    const { qc, live } = setup();
    live.plan = (f) => (f.bots as { name: string }[]).map((b) => `bot "${b.name}": create (team Ops)`);
    const r = await qc.createBot({ name: 'Mia', soul: 'Be brief.', department: 'Ops', computer: 'off', skills: [{ name: 'Tag lines', content: 'Give three.' }] });
    expect(r).toMatchObject({ ok: true, bot: { id: 'id-Mia', name: 'Mia' } });
    const f = live.applied[0].file as { teams: unknown[]; bots: Record<string, unknown>[] };
    expect(f.teams).toEqual([{ name: 'Ops' }]);
    expect(f.bots[0]).toMatchObject({ name: 'Mia', team: 'Ops', soul: 'Be brief.', computer: 'off', skills: [{ file: 'skills/tag-lines.md' }] });
    expect(live.applied[0].skills[0]).toMatch(/^---\nname: /);
    expect(live.applied[0].skills[0]).toContain('Give three.');
  });

  it('does not apply when the dry run would update an existing bot instead of creating one', async () => {
    const { qc, live } = setup();
    live.plan = () => ['bot "Zed": update title'];
    const r = await qc.createBot({ name: 'Zed', soul: 'x' });
    expect(r.ok).toBe(false);
    expect(live.applied.map((a) => a.dryRun)).toEqual([true]);
  });
});

describe('quick create: import', () => {
  it('refuses YAML, engine keys, file references and working folders', async () => {
    const { qc, live } = setup();
    expect(await qc.importFile('version: 1\nbots: []', 'skip', false)).toMatchObject({ ok: false, error: expect.stringMatching(/YAML/) });
    const bad = JSON.stringify({ version: 1, engines: { x: {} }, bots: [{ name: 'Q', soul: { file: '/etc/passwd' }, cwd: '/' }] });
    const r = await qc.importFile(bad, 'skip', true);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.preview?.refused).toHaveLength(3);
    expect(live.applied).toHaveLength(0);
    expect((await qc.importFile(JSON.stringify({ version: 1, bots: [{ name: 'Q' }, { name: 'q' }] }), 'skip', false)).ok).toBe(false);
  });

  it('flags duplicates, skips existing bots and rooms, and previews before applying', async () => {
    const { qc, live } = setup();
    live.plan = (f) => (f.bots as { name: string }[]).map((b) => `bot "${b.name}": create`);
    const file = JSON.stringify({
      version: 1,
      teams: [{ name: 'Research' }],
      bots: [{ name: 'Ada' }, { name: 'Sam', team: 'Research' }],
      rooms: [{ name: 'Launch room', members: ['Ada', 'Sam'] }],
    });
    const p = await qc.importFile(file, 'skip', false);
    expect(p).toMatchObject({ ok: true, applied: false, preview: { duplicates: ['bot “Ada”', 'department “Research”', 'group chat “Launch room”'], plan: ['bot "Sam": create'] } });
    expect(live.applied).toHaveLength(1);
    expect(live.applied[0].file).toMatchObject({ bots: [{ name: 'Sam' }], rooms: [] });
    expect(await qc.importFile(file, 'skip', true)).toMatchObject({ ok: true, applied: true });
    expect(live.bots.some((b) => b.name === 'Sam')).toBe(true);
  });

  it('imports templates, skipping or replacing ones with the same name', async () => {
    const { qc, kv } = setup();
    const file = (soul: string) => JSON.stringify({ kind: TEMPLATE_FILE_KIND, version: 1, templates: [{ name: 'Analyst', soul }] });
    expect(await qc.importFile(file('one'), 'skip', true)).toMatchObject({ ok: true, applied: true });
    expect(await qc.importFile(file('two'), 'skip', true)).toMatchObject({ ok: true, preview: { duplicates: ['Analyst'] } });
    expect(createTemplateStore(kv).list()[0].soul).toBe('one');
    await qc.importFile(file('two'), 'update', true);
    expect(createTemplateStore(kv).list()).toHaveLength(1);
    expect(createTemplateStore(kv).list()[0].soul).toBe('two');
  });
});

describe('templates store', () => {
  it('saves, renames, refuses duplicate names and removes', () => {
    const { kv } = setup();
    const t = createTemplateStore(kv);
    const a = t.save({ name: 'Writer', title: 'Copywriter' });
    expect(a.ok).toBe(true);
    expect(t.save({ name: 'writer' })).toMatchObject({ ok: false, status: 409 });
    if (!a.ok) return;
    expect(t.save({ name: 'Editor', title: 'Editor' }, a.template.id)).toMatchObject({ ok: true, template: { name: 'Editor', createdAt: a.template.createdAt } });
    expect(t.save({ name: 'X' }, 'missing')).toMatchObject({ ok: false, status: 404 });
    expect(t.remove(a.template.id)).toBe(true);
    expect(t.list()).toEqual([]);
  });
});

describe('chat transcript after New Chat', () => {
  it('shows only the newest conversation', async () => {
    const { chatTranscript } = await import('../../frontend/src/live/chatTranscript');
    const msg = (id: string, taskId: string, owner: boolean, at: number) => ({
      key: `t:${id}`, threadId: 't', isGroup: false, entryId: id, timestamp: new Date(at).toISOString(), text: id, taskId,
      attribution: owner ? ('owner' as const) : ('thread-target' as const), basis: '', raw: { kind: 'text' },
    });
    const all = [msg('old-q', 'task-1', true, 1), msg('old-a', 'task-1', false, 2), msg('new-q', 'task-2', true, 3), msg('new-a', 'task-2', false, 4)];
    expect(chatTranscript(all as never, Infinity).map((i) => i.message.text)).toEqual(['new-q', 'new-a']);
    expect(chatTranscript(all.slice(0, 2) as never, Infinity).map((i) => i.message.text)).toEqual(['old-q', 'old-a']);
  });
});

describe('sync: edits, deletes and stable department ids', () => {
  it('edits a bot by id (rename keeps the id) and reads it back', async () => {
    const { qc, live } = setup();
    live.plan = (f) => (f.bots as { name: string }[]).map((b) => `bot "${b.name}": update renamed`);
    const r = await qc.updateBot('a1', { name: 'Ada L', title: 'Lead' }, { name: 'Ada', title: '' });
    expect(r).toMatchObject({ ok: true, profile: { id: 'a1', name: 'Ada L', title: 'Lead' } });
    expect(live.applied.at(-1)?.file).toMatchObject({ bots: [{ name: 'Ada L', was: 'Ada', title: 'Lead' }] });
  });

  it('writes nothing when OpenMausBot changed the field meanwhile, or the plan touches another bot', async () => {
    const { qc, live } = setup();
    live.profiles.a1 = { title: 'Set in OpenMausBot' };
    const stale = await qc.updateBot('a1', { title: 'Mine' }, { title: 'Old' });
    expect(stale).toMatchObject({ ok: false, status: 409, profile: { title: 'Set in OpenMausBot' } });
    expect(live.applied).toHaveLength(0);
    live.plan = () => ['bot "Bo": update title'];
    const wide = await qc.updateBot('a1', { title: 'Mine' }, { title: 'Set in OpenMausBot' });
    expect(wide).toMatchObject({ ok: false, error: expect.stringMatching(/more than this bot/) });
    expect(live.applied.map((a) => a.dryRun)).toEqual([true]);
    expect((await qc.updateBot('a1', { department: '' }, { department: 'Research' })).ok).toBe(false);
  });

  it('keeps a department id and room link when OpenMausBot renames the team (same bots)', async () => {
    const { qc, live } = setup();
    const before = qc.departments()[0];
    await qc.updateDepartment(before.id, { roomId: 'room-a' });
    live.bots[0].department = 'Science';
    const after = qc.departments();
    expect(after).toEqual([{ id: before.id, name: 'Science', botIds: ['a1'], inOpenMausBot: true, roomId: 'room-a' }]);
  });

  it('deletes a room only when the prune plan is exactly that room', async () => {
    const { qc, live } = setup();
    live.groups = [{ id: 'g2', name: 'Lab chat', memberIds: ['a1', 'b2'], department: 'Research' } as never];
    live.plan = () => ['room "Lab chat": delete (not in file)', 'bot "Cy": delete (not in file)'];
    const r = await qc.deleteGroup('g2');
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/also change: bot "Cy"/) });
    expect(live.applied.every((a) => a.dryRun)).toBe(true);
    expect((await qc.deleteGroup('g1')).ok).toBe(false); // no department: refused, nothing applied
  });
});

describe('duplicate bot names are made unique before any team change', () => {
  it('renames the extra bot "Name 2" (plan checked, read back), then the edit goes ahead', async () => {
    const { qc, live } = setup();
    live.bots.push({ id: 'a2', name: 'ada' } as never);
    live.plan = (f) => (f.bots as { name: string; was?: string }[]).map((b) => (b.was ? `bot "${b.name}": update renamed from "${b.was}"` : `bot "${b.name}": update title`));
    const r = await qc.updateBot('a1', { title: 'Lead' }, { title: '' });
    expect(r.ok).toBe(true);
    expect(live.applied.find((a) => !a.dryRun)?.file).toEqual({ version: 1, bots: [{ name: 'Ada 2', was: 'Ada' }] });
    expect(live.bots.map((b) => b.name)).toEqual(['Ada 2', 'Bo', 'ada']);
  });

  it('writes nothing when OpenMausBot plans anything but that one rename', async () => {
    const { qc, live } = setup();
    live.bots.push({ id: 'a2', name: 'Ada' } as never);
    live.plan = () => ['bot "Ada 2": create'];
    const r = await qc.updateBot('a1', { title: 'Lead' }, { title: '' });
    expect(r).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/could not be renamed automatically/) });
    expect(live.applied.every((a) => a.dryRun)).toBe(true);
  });
});
