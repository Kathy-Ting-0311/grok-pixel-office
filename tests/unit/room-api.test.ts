import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ArtifactStore } from '../../backend/src/artifacts';
import type { MausbotAdapter } from '../../backend/src/mausbot/adapter';
import { EVENT_KINDS } from '../../backend/src/mausbot/cli';
import { createHttpApi } from '../../backend/src/mausbot/http';
import { createResultSync } from '../../backend/src/mausbot/resultSync';
import { ResultStore } from '../../backend/src/results';
import { setup } from './helpers/quickCreateFake';

type Call = { method: string; url: string; body?: unknown };
/** A fake OpenMausBot HTTP server: answers by route, records every call. */
function fakeServer(routes: Record<string, (c: Call) => { status: number; body: unknown }>) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    const c: Call = { method: init.method ?? 'GET', url: String(url).replace('http://127.0.0.1:8899', ''), ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) };
    calls.push(c);
    const h = routes[`${c.method} ${c.url}`];
    const r = h ? h(c) : { status: 404, body: { error: 'not found' } };
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
  return { calls, fetch: f };
}
const health = (version = '0.1.200') => () => ({ status: 200, body: { app: 'openmausbot', version } });

describe('OpenMausBot HTTP room API: capability detection', () => {
  it('is usable only for OpenMausBot >= 0.1.200 and stops after a refusal', async () => {
    const old = createHttpApi({ port: 8899, enabled: true, fetch: fakeServer({ 'GET /api/health': health('0.1.150') }).fetch });
    expect((await old.detect()).state).toBe('unavailable');
    expect(old.roomWritesUsable()).toBe(false);

    const srv = fakeServer({ 'GET /api/health': health(), 'PATCH /api/groups/g1': () => ({ status: 403, body: { error: 'pairing required' } }) });
    const api = createHttpApi({ port: 8899, enabled: true, fetch: srv.fetch });
    expect((await api.detect()).state).toBe('ok');
    expect(api.roomWritesUsable()).toBe(true);
    const r = await api.patchGroup('g1', { name: 'x' });
    expect(r.ok).toBe(false);
    expect(api.capability().roomWrites).toBe('refused');
    expect(api.roomWritesUsable()).toBe(false);
    expect(await api.patchGroup('../etc', {})).toMatchObject({ ok: false, status: 400 });

    const off = createHttpApi({ port: 8899, enabled: false, fetch: srv.fetch });
    expect((await off.detect()).state).toBe('off');
  });

  it('follows deletion events, not only the CLI defaults', () => {
    expect(EVENT_KINDS).toEqual(expect.arrayContaining(['bot.deleted', 'group.deleted', 'thread.deleted']));
  });
});

describe('group settings through the room API', () => {
  async function withApi(routes: Record<string, (c: Call) => { status: number; body: unknown }>) {
    const s = setup();
    const srv = fakeServer({ 'GET /api/health': health(), ...routes });
    const api = createHttpApi({ port: 8899, enabled: true, fetch: srv.fetch });
    await api.detect();
    s.live.http = () => api;
    return { ...s, srv };
  }

  it('renames by id and resets the responder to automatic, then reads it back', async () => {
    const { qc, live, srv } = await withApi({
      'PATCH /api/groups/g1': (c) => {
        const b = c.body as { name: string };
        Object.assign(live.groups[0], { name: b.name, responder: { kind: 'auto' } });
        return { status: 200, body: { group: {} } };
      },
    });
    Object.assign(live.groups[0], { responder: { kind: 'member', botId: 'a1' } });
    const r = await qc.updateGroup('g1', { name: 'Launch HQ', responder: { kind: 'auto' } });
    expect(r).toMatchObject({ ok: true, via: 'http' });
    expect(srv.calls.at(-1)).toEqual({ method: 'PATCH', url: '/api/groups/g1', body: { name: 'Launch HQ', defaultResponder: { kind: 'auto' } } });
    // Same room id: renamed in place, never recreated; no team file written.
    expect(live.groups.map((g) => g.id)).toEqual(['g1']);
    expect(live.applied).toEqual([]);
  });

  it('never reports success the read-back does not show', async () => {
    const { qc } = await withApi({ 'PATCH /api/groups/g1': () => ({ status: 200, body: { group: {} } }) });
    const r = await qc.updateGroup('g1', { name: 'Launch HQ' });
    expect(r).toMatchObject({ ok: false, status: 502 });
    expect((r as { error: string }).error).toMatch(/name/);
  });

  it('falls back to the team file when OpenMausBot refuses, and then refuses a rename', async () => {
    const { qc, live } = await withApi({ 'PATCH /api/groups/g1': () => ({ status: 403, body: { error: 'pairing required' } }) });
    const r = await qc.updateGroup('g1', { name: 'Launch HQ' });
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect((r as { error: string }).error).toMatch(/Renaming needs OpenMausBot's room API/);
    expect(live.groups[0].name).toBe('Launch room');
  });

  it('deletes a room by id, also outside a department, and confirms it is gone', async () => {
    const { qc, live, srv } = await withApi({
      'DELETE /api/groups/g1': () => {
        live.groups.splice(0, 1);
        return { status: 200, body: { ok: true } };
      },
    });
    expect(await qc.deleteGroup('g1')).toMatchObject({ ok: true });
    expect(srv.calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/groups/g1' });
    expect(live.applied).toEqual([]);
  });
});

describe('group chat files in Results', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('attributes each room file to the bot that sent it, once per sender, without duplicates', async () => {
    const root = mkdtempSync(join(tmpdir(), 'room-results-'));
    dirs.push(root);
    const artifacts = new ArtifactStore(root);
    const results = new ResultStore(':memory:');
    const msgs = [
      { id: 'u1', role: 'user', kind: 'text', text: 'Write the plan', at: 1 },
      { id: 'm1', role: 'bot', kind: 'text', text: 'Plan attached', from: { botId: 'a1' }, attachments: [{ path: '/x/plan.md', name: 'plan.md' }], at: 2 },
      { id: 'm2', role: 'bot', kind: 'text', text: 'Notes', from: { botId: 'b2' }, attachments: [{ path: '/x/notes.txt', name: 'notes.txt' }], at: 3 },
      { id: 'm3', role: 'bot', kind: 'text', text: 'Stray', attachments: [{ path: '/x/who.txt', name: 'who.txt' }], at: 4 },
      { id: 'd1', role: 'bot', kind: 'digest', from: { botId: 'a1' }, at: 5 },
    ];
    let exports = 0;
    const live = {
      status: () => ({ agents: [{ id: 'a1', name: 'Ada' }, { id: 'b2', name: 'Bo' }], groups: [{ id: 'g1', name: 'Launch room' }] }),
      onTurnSettled: () => () => undefined,
      exportRoomTask: async (roomId: string, taskId: string, out: string) => {
        exports++;
        expect([roomId, taskId]).toEqual(['g1', 't1']);
        mkdirSync(join(out, 'files'), { recursive: true });
        writeFileSync(join(out, 't.json'), JSON.stringify({ messages: msgs }));
        writeFileSync(join(out, 'files', 'plan.md'), '# Plan');
        writeFileSync(join(out, 'files', 'notes.txt'), 'notes');
        writeFileSync(join(out, 'files', 'who.txt'), 'who');
        return {
          transcripts: [{ threadId: 't1', file: 't.json' }],
          files: [
            { threadId: 't1', messageId: 'm1', link: '/x/plan.md', file: 'files/plan.md' },
            { threadId: 't1', messageId: 'm2', link: '/x/notes.txt', file: 'files/notes.txt' },
            { threadId: 't1', messageId: 'm3', link: '/x/who.txt', file: 'files/who.txt' },
          ],
        };
      },
    };
    const sync = createResultSync({ live: live as unknown as MausbotAdapter, artifacts, results, mapping: () => [], onChange: () => undefined, enabled: true });
    await sync.syncTask({ roomId: 'g1', taskId: 't1' });
    await sync.syncTask({ roomId: 'g1', taskId: 't1' });
    expect(exports).toBe(2);
    const list = results.list().results;
    expect(list.map((r) => [r.botId, r.roomId, r.roomName, r.taskId, r.artifacts]).sort()).toEqual([
      ['a1', 'g1', 'Launch room', 't1', 1],
      ['b2', 'g1', 'Launch room', 't1', 1],
    ]);
    // The file without a known sender is not guessed into anyone's results.
    expect(artifacts.list({}).map((a) => [a.name, a.botId, a.roomId, a.messageId]).sort()).toEqual([
      ['notes.txt', 'b2', 'g1', 'm2'],
      ['plan.md', 'a1', 'g1', 'm1'],
    ]);
  });
});
