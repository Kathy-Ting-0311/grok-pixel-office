import { describe, expect, it } from 'vitest';
import { MausbotAdapter } from '../../backend/src/mausbot/adapter';
import { createHttpApi } from '../../backend/src/mausbot/http';
import { bridgeToOffice, officeEligible, toOfficeEvent } from '../../backend/src/mausbot/bridge';
import { buildArgs, childEnv, type CliClient, type CliCommand, type SendOutcome } from '../../backend/src/mausbot/cli';
import type { MausbotConfig } from '../../backend/src/mausbot/config';
import { mapAgents, withSyncedStaff } from '../../backend/src/mausbot/mapping';
import { createRosterSync, ROSTER_KEY } from '../../backend/src/mausbot/rosterSync';
import { ThreadSync, toLiveMessage } from '../../backend/src/mausbot/transcript';
import { baseRoster, hireBot, retireBot, syncedBot } from '../../shared/roster';
import type { RosterSnapshot } from '../../shared/staffRoster';
import { groupThreadId } from '../../shared/liveControl';

const cfg = (over: Partial<MausbotConfig> = {}): MausbotConfig => ({
  enabled: true,
  cliPath: '/fake/openmausbot.js',
  port: 8799,
  agentMap: '',
  pollActiveMs: 10000,
  pollIdleMs: 15000,
  discoveryMs: 300000,
  modelsMs: 60000,
  timeoutMs: 15000,
  maxFailures: 3,
  backoffBaseMs: 2000,
  backoffMaxMs: 120000,
  initialLimit: 50,
  startPaused: false,
  sendEnabled: true,
  artifactSync: false,
  ...over,
});

const noTimers = { setTimeout: () => 0, clearTimeout: () => undefined };
const runJob = (a: MausbotAdapter, j: { kind: 'discovery' } | { kind: 'thread'; id: string }) =>
  (a as unknown as { runJob: (x: typeof j) => Promise<void> }).runJob(j);

const COZ = 'coz-agent';

// ------------------------------------------------------------------ CLI

describe('mausbot cli', () => {
  it('builds fixed argv for each command', () => {
    expect(buildArgs({ cmd: 'version' })).toEqual(['--version']);
    expect(buildArgs({ cmd: 'bots' })).toEqual(['bots', '--json']);
    expect(buildArgs({ cmd: 'models' })).toEqual(['models', '--json']);
    expect(buildArgs({ cmd: 'messages', target: 'MausBot', limit: 50 })).toEqual([
      'messages',
      'MausBot',
      '--json',
      '--limit',
      '50',
    ]);
    const id = 'a'.repeat(16);
    expect(buildArgs({ cmd: 'send', target: 'MausBot', text: 'hi', sendId: id })).toEqual([
      'send',
      'MausBot',
      'hi',
      '--json',
      '--send-id',
      id,
    ]);
    expect(buildArgs({ cmd: 'interrupt', target: 'MausBot' })).toEqual(['interrupt', 'MausBot']);
    expect(
      buildArgs({ cmd: 'newBot', name: 'Researcher', title: 'R', model: 'claude/claude-sonnet-5' }),
    ).toEqual(['new-bot', 'Researcher', '--title', 'R', '--model', 'claude/claude-sonnet-5', '--json']);
    expect(buildArgs({ cmd: 'newBot', name: 'Researcher' })).toEqual([
      'new-bot',
      'Researcher',
      '--json',
    ]);
  });

  it('refuses unsafe arguments', () => {
    expect(() => buildArgs({ cmd: 'send', target: 'MausBot', text: '  ', sendId: 'a'.repeat(16) })).toThrow();
    expect(() => buildArgs({ cmd: 'send', target: 'MausBot', text: 'hi', sendId: 'x' })).toThrow();
    expect(() => buildArgs({ cmd: 'messages', target: 'a\nb', limit: 10 })).toThrow();
    expect(() => buildArgs({ cmd: 'messages', target: 'MausBot', limit: 0 })).toThrow();
    expect(() => buildArgs({ cmd: 'newBot', name: '  ' })).toThrow();
    expect(() => buildArgs({ cmd: 'newBot', name: 'X', model: 'not-a-model' })).toThrow();
  });

  it('child env carries OMB_PORT but never API keys', () => {
    const env = childEnv(cfg(), { XAI_API_KEY: 'secret', OPENAI_API_KEY: 'secret', HOME: '/home/x' });
    expect(env.OMB_PORT).toBe('8799');
    expect(env.HOME).toBe('/home/x');
    expect(env.XAI_API_KEY).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
  });
});

// ------------------------------------------------------------------ transcript

describe('mausbot transcript', () => {
  const threadId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  it('attributes owner, bot text, activity and digest', () => {
    const owner = toLiveMessage({ id: 'm1', at: 1000, role: 'user', kind: 'text', text: 'hi' }, threadId, threadId, 0);
    expect(owner.attribution).toBe('owner');
    expect(owner.senderId).toBeUndefined();

    const bot = toLiveMessage({ id: 'm2', at: 2000, role: 'bot', kind: 'text', text: 'hello' }, threadId, threadId, 0);
    expect(bot.attribution).toBe('thread-target');
    expect(bot.senderId).toBe(threadId);
    expect(bot.placeholder).toBeUndefined();

    const act = toLiveMessage({ id: 'm3', at: 3000, role: 'bot', kind: 'activity', tool: { name: 'bash' } }, threadId, threadId, 0);
    expect(act.attribution).toBe('unknown');
    expect(act.placeholder).toEqual({ type: 'activity' });

    const digest = toLiveMessage({ id: 'm4', at: 4000, role: 'bot', kind: 'digest', text: '[digest] failed' }, threadId, threadId, 0);
    expect(digest.placeholder).toEqual({ type: 'digest' });
  });

  it('dedupes by message id in ThreadSync', () => {
    const s = new ThreadSync(threadId, 'MausBot', threadId);
    const r1 = s.apply([{ id: 'm1', role: 'bot', kind: 'text', text: 'a' }], 0);
    expect(r1.fresh).toHaveLength(1);
    const r2 = s.apply([{ id: 'm1', role: 'bot', kind: 'text', text: 'a' }, { id: 'm2', role: 'user', kind: 'text', text: 'b' }], 0);
    expect(r2.duplicates).toBe(1);
    expect(r2.fresh).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ mapping

describe('mausbot mapping', () => {
  const agents = [
    { id: 'owner-agent', name: 'Me', owner: true },
    { id: 'coz-agent', name: 'Coz', owner: false },
    { id: 'nova-agent', name: 'Nova', owner: false },
  ];

  it('with no built-in characters, only the owner is special; others stay unmapped', () => {
    const m = mapAgents(agents, baseRoster);
    expect(m.find((x) => x.agentId === 'owner-agent')?.reason).toMatch(/owner/);
    expect(m.find((x) => x.agentId === 'coz-agent')?.rosterId).toBeUndefined();
    expect(m.find((x) => x.agentId === 'nova-agent')?.rosterId).toBeUndefined();
  });

  it('maps synced staff onto themselves', () => {
    const m = withSyncedStaff(
      mapAgents(agents, baseRoster),
      agents,
      (id) => id === 'nova-agent',
    );
    expect(m.find((x) => x.agentId === 'nova-agent')).toMatchObject({
      rosterId: 'nova-agent',
      reason: 'synced from OpenMausBot',
    });
    expect(m.find((x) => x.agentId === 'owner-agent')?.rosterId).toBeUndefined();
  });
});

// ------------------------------------------------------------------ adapter

class FakeCli implements CliClient {
  botsDoc: { bots: unknown[] } = { bots: [] };
  messagesDoc: Record<string, { messages: unknown[] }> = {};
  sendResult: SendOutcome = {
    ok: true,
    exitCode: 0,
    timedOut: false,
    stdout: '{}',
    stderr: '',
    doc: { messageId: 'send-1' },
  };
  async verify() {
    return { path: '/fake/openmausbot.js', version: '0.1.192' };
  }
  async json(c: CliCommand) {
    if (c.cmd === 'bots') return this.botsDoc;
    if (c.cmd === 'messages') return this.messagesDoc[c.target] ?? { messages: [] };
    if (c.cmd === 'channels') return this.channelsDoc;
    if (c.cmd === 'models')
      return {
        instances: [
          {
            instanceId: 'claude',
            displayName: 'Claude',
            snapshot: { state: 'available' },
            models: { default: 'claude-sonnet-5', options: [{ id: 'claude-sonnet-5', label: 'Claude Sonnet 5' }] },
          },
        ],
      };
    throw new Error('unexpected ' + c.cmd);
  }
  async send(...args: unknown[]) {
    this.sends.push(args);
    return this.sendResult;
  }
  async interrupt() {
    return { ok: true };
  }
  async newBot() {
    return { success: true, bot: { id: 'new-agent', name: 'New Agent' } };
  }
  async setModel() {
    return { success: true };
  }
  channelsDoc: { channels: unknown[] } = { channels: [] };
  commands: CliCommand[] = [];
  sends: unknown[][] = [];
  applyDoc: unknown = { ok: true, plan: [], created: 0, changed: 0, applied: true, warnings: [] };
  async command(c: CliCommand): Promise<unknown> {
    this.commands.push(c);
    if (c.cmd === 'newChannel') {
      const channel = { id: 'room-1', name: c.name, memberIds: c.members, section: c.team ?? null };
      this.channelsDoc.channels.push(channel);
      return { success: true, channel };
    }
    if (c.cmd === 'teamApply') return this.applyDoc;
    throw new Error('unexpected ' + c.cmd);
  }
  exports: { target: string; task: string; out: string }[] = [];
  /** Writes what `openmausbot export` writes: a transcript, the files, and the JSON document. */
  exportFixture?: (out: string) => unknown;
  async exportTask(target: string, task: string, out: string) {
    this.exports.push({ target, task, out });
    if (!this.exportFixture) throw new Error('no export');
    return this.exportFixture(out);
  }
}

describe('mausbot adapter', () => {
  it('discovers bots and syncs their conversations', async () => {
    const cli = new FakeCli();
    cli.botsDoc = { bots: [{ id: 'coz-agent', name: 'Coz' }] };
    cli.messagesDoc['coz-agent'] = {
      messages: [
        { id: 'm1', at: 1000, role: 'user', kind: 'text', text: 'hi' },
        { id: 'm2', at: 2000, role: 'bot', kind: 'text', text: 'hello' },
      ],
    };
    const live = new MausbotAdapter(cfg(), cli, noTimers);
    const fresh: unknown[][] = [];
    live.onMessages((m) => fresh.push(m));
    await live.start();
    expect(live.status().agents.map((a) => a.name)).toEqual(['Coz']);
    await runJob(live, { kind: 'thread', id: 'coz-agent' });
    expect(fresh).toHaveLength(1);
    expect(fresh[0].map((m) => (m as { attribution: string }).attribution)).toEqual([
      'owner',
      'thread-target',
    ]);
    expect(live.thread('coz-agent')).toHaveLength(2);
    live.stop();
  });

  it('accepts a send with a messageId receipt, and refuses unknown targets', async () => {
    const cli = new FakeCli();
    cli.botsDoc = { bots: [{ id: 'coz-agent', name: 'Coz' }] };
    const live = new MausbotAdapter(cfg(), cli, noTimers);
    await live.start();
    expect(await live.send('coz-agent', 'do it')).toMatchObject({ ok: true, delivery: 'accepted' });
    expect((await live.send('missing', 'x')).delivery).toBe('refused');
    live.stop();
  });

  it('turns send into queued when the receipt says so, and refused when disabled', async () => {
    const cli = new FakeCli();
    cli.botsDoc = { bots: [{ id: 'coz-agent', name: 'Coz' }] };
    cli.sendResult = { ok: true, exitCode: 0, timedOut: false, stdout: '{}', stderr: '', doc: { queued: true } };
    const live = new MausbotAdapter(cfg(), cli, noTimers);
    await live.start();
    expect(await live.send('coz-agent', 'do it')).toMatchObject({ ok: true, delivery: 'queued' });

    const off = new MausbotAdapter(cfg({ sendEnabled: false }), cli, noTimers);
    await off.start();
    expect((await off.send('coz-agent', 'x')).delivery).toBe('refused');
    off.stop();
    live.stop();
  });

  it('creates a bot and re-discovers so it syncs', async () => {
    const cli = new FakeCli();
    cli.botsDoc = { bots: [{ id: 'coz-agent', name: 'Coz' }] };
    const live = new MausbotAdapter(cfg(), cli, noTimers);
    await live.start();
    const discovered: unknown[] = [];
    live.onDiscovery((b) => discovered.push(b));
    const r = await live.createBot({ name: 'Researcher', title: 'R', model: 'claude/claude-sonnet-5' });
    expect(r.ok).toBe(true);
    expect(r.bot?.name).toBe('New Agent');
    // createBot triggered a fresh discovery.
    expect(discovered.length).toBe(1);
    live.stop();
  });
});

// ------------------------------------------------------------------ bridge + roster sync

const memKv = () => {
  const m = new Map<string, unknown>();
  return {
    m,
    getState: <T,>(k: string) => m.get(k) as T | undefined,
    setState: (k: string, v: unknown) => void m.set(k, structuredClone(v)),
  };
};

describe('mausbot bridge', () => {
  it('only forwards bot text replies as mausbot-live office events', () => {
    const botText = toLiveMessage({ id: 'm2', role: 'bot', kind: 'text', text: 'hello' }, 't', 't', 0);
    const ownerText = toLiveMessage({ id: 'm1', role: 'user', kind: 'text', text: 'hi' }, 't', 't', 0);
    expect(officeEligible(botText)).toBe(true);
    expect(officeEligible(ownerText)).toBe(false);
    const e = toOfficeEvent(botText, COZ);
    expect(e.id).toBe('mausbot-live:t:m2');
    expect(e.botId).toBe(COZ);
    expect(e.payload.kind).toBe('mausbot-live');
    expect(e.source).toBe('real');
  });
});

describe('mausbot roster sync', () => {
  it('baselines, joins and persists', async () => {
    const cli = new FakeCli();
    cli.botsDoc = { bots: [{ id: 'a', name: 'Nova', title: 'Analyst' }] };
    const live = new MausbotAdapter(cfg(), cli, noTimers);
    const kv = memKv();
    const pushed: RosterSnapshot[] = [];
    const sync = createRosterSync(live, kv, () => mapAgents(live.status().agents, baseRoster), (s) => pushed.push(s));
    await live.start();
    expect(sync.snapshot()!.bots.map((b) => b.id)).toEqual(['a']);
    expect(sync.snapshot()!.bots[0]).toMatchObject({ name: 'Nova', role: 'Analyst' });
    expect(kv.m.get(ROSTER_KEY)).toEqual(sync.snapshot());

    cli.botsDoc = { bots: [{ id: 'a', name: 'Nova', title: 'Analyst' }, { id: 'b', name: 'Orion' }] };
    await runJob(live, { kind: 'discovery' });
    expect(sync.snapshot()!.changes.map((c) => c.kind)).toEqual(['joined']);
    expect(sync.snapshot()!.bots.map((b) => b.id)).toEqual(['a', 'b']);
    live.stop();
    sync.stop();
  });

  it('syncs every non-owner bot as staff (no built-in characters to exclude)', async () => {
    const cli = new FakeCli();
    cli.botsDoc = { bots: [{ id: 'coz-agent', name: 'Coz' }] };
    const live = new MausbotAdapter(cfg(), cli, noTimers);
    const kv = memKv();
    const sync = createRosterSync(live, kv, () => mapAgents(live.status().agents, baseRoster), () => {});
    await live.start();
    expect(sync.snapshot()!.bots.map((b) => b.id)).toEqual(['coz-agent']);
    live.stop();
    sync.stop();
  });

  it('broadcasts mapped bot replies through the bridge', async () => {
    hireBot(syncedBot({ id: 'coz-agent', name: 'Coz' }));
    try {
      const cli = new FakeCli();
      cli.botsDoc = { bots: [{ id: 'coz-agent', name: 'Coz' }] };
      cli.messagesDoc['coz-agent'] = { messages: [{ id: 'm2', at: 2000, role: 'bot', kind: 'text', text: 'hello' }] };
      const live = new MausbotAdapter(cfg(), cli, noTimers);
      const events: unknown[] = [];
      const bridge = bridgeToOffice(live, (e) => events.push(e), new Map());
      await live.start();
      await runJob(live, { kind: 'thread', id: 'coz-agent' });
      expect(events).toHaveLength(1);
      expect((events[0] as { botId: string }).botId).toBe('coz-agent');
      expect(bridge.mapping().find((x) => x.agentId === 'coz-agent')?.rosterId).toBe('coz-agent');
      live.stop();
      bridge.stop();
    } finally {
      retireBot('coz-agent');
    }
  });
});

describe('quick create: cli argv and adapter', () => {
  it('builds argv for rooms, new conversations and team files, and refuses bad ones', () => {
    const id = 'b'.repeat(16);
    expect(buildArgs({ cmd: 'channels' })).toEqual(['channels', '--json']);
    expect(buildArgs({ cmd: 'messages', target: 'room-1', channel: true, limit: 50 })).toEqual(['messages', '--channel', 'room-1', '--json', '--limit', '50']);
    expect(buildArgs({ cmd: 'send', target: 'room-1', text: 'hi', sendId: id, channel: true })).toEqual([
      'send', '--channel', 'room-1', 'hi', '--json', '--send-id', id,
    ]);
    expect(buildArgs({ cmd: 'send', target: 'Ada', text: 'hi', sendId: id, newTask: true, title: 'Q' })).toEqual([
      'send', 'Ada', 'hi', '--task', 'new', '--title', 'Q', '--json', '--send-id', id,
    ]);
    // Rooms take a new conversation too (/task in a group chat), and Stop on a room stops its teammates.
    expect(buildArgs({ cmd: 'send', target: 'room-1', text: 'hi', sendId: id, channel: true, newTask: true, title: 'Plan' })).toEqual(
      ['send', '--channel', 'room-1', 'hi', '--task', 'new', '--title', 'Plan', '--json', '--send-id', id],
    );
    expect(buildArgs({ cmd: 'interrupt', target: 'room-1', channel: true })).toEqual(['interrupt', '--channel', 'room-1', '--tree']);
    expect(buildArgs({ cmd: 'newChannel', name: 'Crew', members: ['a', 'b'], team: 'Ops' })).toEqual([
      'new-channel', 'Crew', '--members', 'a,b', '--team', 'Ops', '--json',
    ]);
    expect(() => buildArgs({ cmd: 'newChannel', name: 'Crew', members: ['a'] })).toThrow();
    expect(() => buildArgs({ cmd: 'newChannel', name: 'Crew', members: ['a,b', 'c'] })).toThrow();
    expect(buildArgs({ cmd: 'teamApply', file: '/tmp/x/team.json', dryRun: true })).toEqual([
      'team', 'apply', '/tmp/x/team.json', '--dry-run', '--json',
    ]);
    expect(() => buildArgs({ cmd: 'teamApply', file: 'team.json', dryRun: false })).toThrow();
    expect(() => buildArgs({ cmd: 'teamApply', file: '/tmp/team.yaml', dryRun: false })).toThrow();
    expect(buildArgs({ cmd: 'newBot', name: 'Ada', team: 'Research' })).toContain('--team');
  });

  it('discovers rooms as group threads, attributes room replies by sender, and creates rooms', async () => {
    const cli = new FakeCli();
    cli.botsDoc = { bots: [{ id: 'a1', name: 'Ada', section: 'Research' }, { id: 'b2', name: 'Bo' }] };
    cli.channelsDoc = { channels: [{ id: 'dm-1', name: 'dm', memberIds: ['a1'], directMessage: true }] };
    const live = new MausbotAdapter(cfg(), cli, noTimers);
    await live.start();
    expect(live.groupList()).toEqual([]);
    expect(live.discovered().find((b) => b.id === 'a1')?.department).toBe('Research');
    const r = await live.createGroup({ name: 'Crew', memberIds: ['a1', 'b2'], department: 'Research' });
    expect(r).toMatchObject({ ok: true, group: { id: 'room-1', name: 'Crew', memberIds: ['a1', 'b2'] } });
    expect(live.groupList().map((g) => g.id)).toEqual(['room-1']);
    expect((await live.createGroup({ name: 'Solo', memberIds: ['a1'] })).ok).toBe(false);
    expect((await live.createGroup({ name: 'Ghost', memberIds: ['a1', 'zz'] })).ok).toBe(false);

    cli.messagesDoc['room-1'] = {
      messages: [
        { id: 'r1', at: 1, role: 'user', kind: 'text', text: 'hello room' },
        { id: 'r2', at: 2, role: 'bot', kind: 'text', text: 'hi', from: { botId: 'b2', name: 'Bo' } },
      ],
    };
    await runJob(live, { kind: 'thread', id: groupThreadId('room-1') });
    const msgs = live.thread(groupThreadId('room-1'));
    expect((msgs ?? []).map((m) => [m.attribution, m.senderId, m.isGroup])).toEqual([
      ['owner', undefined, true],
      ['verified', 'b2', true],
    ]);
    expect(await live.send('room-1', 'all hands', undefined, { channel: true })).toMatchObject({ ok: true, delivery: 'accepted' });
    expect(cli.sends.at(-1)?.[4]).toMatchObject({ channel: true });
    live.stop();
  });

  it('starts a new conversation once and follows it', async () => {
    const cli = new FakeCli();
    cli.botsDoc = { bots: [{ id: 'a1', name: 'Ada' }] };
    const live = new MausbotAdapter(cfg(), cli, noTimers);
    await live.start();
    expect(await live.newChat('a1', 'question', 'Q')).toMatchObject({ ok: true });
    expect(cli.sends).toHaveLength(1);
    expect(cli.sends[0][4]).toMatchObject({ newTask: true, title: 'Q' });
    cli.sendResult = { ok: false, exitCode: null, timedOut: true, stdout: '', stderr: '' };
    expect((await live.newChat('a1', 'again')).delivery).toBe('unknown');
    expect(cli.sends).toHaveLength(2);
    live.stop();
  });

  it('reports team-apply plans and refusals, and stays off when sending is disabled', async () => {
    const cli = new FakeCli();
    cli.botsDoc = { bots: [{ id: 'a1', name: 'Ada' }] };
    cli.applyDoc = { ok: true, plan: ['team "X": create'], created: 1, changed: 0, applied: false, warnings: [] };
    const live = new MausbotAdapter(cfg(), cli, noTimers);
    await live.start();
    expect(await live.applyTeam('/tmp/t/team.json', true)).toMatchObject({ ok: true, plan: ['team "X": create'], created: 1 });
    cli.applyDoc = { ok: false, error: 'bad file' };
    expect(await live.applyTeam('/tmp/t/team.json', false)).toMatchObject({ ok: false, error: 'bad file' });
    live.stop();
    const off = new MausbotAdapter(cfg({ sendEnabled: false }), new FakeCli(), noTimers);
    await off.start();
    expect((await off.createGroup({ name: 'x', memberIds: ['a', 'b'] })).ok).toBe(false);
    off.stop();
  });
});

describe('live events and reconciliation', () => {
  it('re-reads on bot and message events, and a deleted bot is reconciled, not counted as a failure', async () => {
    const cli = new FakeCli();
    cli.botsDoc = { bots: [{ id: 'a1', name: 'Ada', tasks: [{ taskId: 'task-a' }] }] };
    let push: ((l: string) => void) | undefined;
    (cli as CliClient).streamEvents = (onLine) => {
      push = onLine;
      return { stop: () => undefined };
    };
    const timers: (() => void)[] = [];
    const t = { setTimeout: (fn: () => void) => (timers.push(fn), timers.length), clearTimeout: () => undefined, now: () => Date.now() };
    const live = new MausbotAdapter(cfg(), cli, t);
    await live.start();
    push!('{"kind":"hello","cursor":"c:1"}');
    expect(live.status().events?.state).toBe('live');
    cli.botsDoc = { bots: [{ id: 'a1', name: 'Ada' }, { id: 'b2', name: 'Bo' }] };
    push!('{"kind":"bot","bot":{"id":"b2"}}');
    while (timers.length) timers.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    while (timers.length) timers.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    expect(live.status().agents.map((a) => a.name)).toEqual(['Ada', 'Bo']);
    // Bo deleted in OpenMausBot: reading its conversation fails with "no bot or room named".
    cli.botsDoc = { bots: [{ id: 'a1', name: 'Ada' }] };
    const json = cli.json.bind(cli);
    cli.json = async (c) => {
      if (c.cmd === 'messages' && c.target === 'b2') throw new Error('The openmausbot CLI failed (exit 2): no bot or room named "b2"');
      return json(c);
    };
    live.setActiveThread('b2');
    await runJob(live, { kind: 'thread', id: 'b2' });
    while (timers.length) timers.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    expect(live.status().consecutiveFailures).toBe(0);
    expect(live.status().state).toBe('ok');
    live.stop();
  });
});

describe('message sync: patches, order, gaps, event payloads', () => {
  const msg = (id: string, at: number, text: string, role = 'bot') => ({ id, at, role, kind: 'text', text });

  it('updates a patched message in place, keeps time order, and reports overlap', () => {
    const s = new ThreadSync('a1', 'Ada', 'a1');
    const r1 = s.apply([msg('m2', 2000, 'Hel'), msg('m1', 1000, 'hi', 'user')]);
    expect(r1.fresh.map((m) => m.entryId)).toEqual(['m2', 'm1']);
    expect(s.messages.map((m) => m.entryId)).toEqual(['m1', 'm2']);
    expect(r1.overlap).toBe(false);
    const r2 = s.apply([msg('m2', 2000, 'Hello there')]);
    expect(r2.fresh).toEqual([]);
    expect(r2.updated.map((m) => m.text)).toEqual(['Hello there']);
    expect(r2.overlap).toBe(true);
    expect(s.messages.find((m) => m.entryId === 'm2')?.text).toBe('Hello there');
    // Same content again is a duplicate, not an update.
    expect(s.apply([msg('m2', 2000, 'Hello there')]).duplicates).toBe(1);
    expect(s.knows([{ id: 'm1' }])).toBe(true);
    expect(s.knows([{ id: 'zz' }])).toBe(false);
  });

  it('applies event payloads without a CLI read, follows patches, reads unmapped conversations after discovery, and recovers gaps', async () => {
    const cli = new FakeCli();
    cli.botsDoc = { bots: [{ id: 'a1', name: 'Ada', activeTaskId: 'task-a', tasks: [{ taskId: 'task-a' }] }] };
    cli.messagesDoc.a1 = { taskId: 'task-a', messages: [msg('m1', Date.now() - 1000, 'hi', 'user')] } as never;
    const limits: number[] = [];
    const json = cli.json.bind(cli);
    cli.json = async (c) => {
      if (c.cmd === 'messages') limits.push(c.limit);
      return json(c);
    };
    let push: ((l: string) => void) | undefined;
    (cli as CliClient).streamEvents = (onLine) => ((push = onLine), { stop: () => undefined });
    const timers: (() => void)[] = [];
    const t = { setTimeout: (fn: () => void) => (timers.push(fn), timers.length), clearTimeout: () => undefined, now: () => Date.now() };
    const live = new MausbotAdapter(cfg(), cli, t);
    const fresh: string[] = [];
    const updated: string[] = [];
    const changed: string[] = [];
    live.onMessages((ms) => fresh.push(...ms.map((m) => m.text)));
    live.onUpdated((ms) => updated.push(...ms.map((m) => m.text)));
    live.onThreadChange((id) => changed.push(id));
    await live.start();
    await runJob(live, { kind: 'thread', id: 'a1' });
    push!('{"kind":"hello","cursor":"c:1"}');
    const reads = limits.length;

    // The frame carries the message: applied at once, no `messages` read.
    push!(JSON.stringify({ kind: 'message', threadId: 'task-a', message: msg('m2', Date.now(), '') }));
    push!(JSON.stringify({ kind: 'message.patch', threadId: 'task-a', message: msg('m2', Date.now(), 'Done: **ok**') }));
    expect(limits.length).toBe(reads);
    expect(live.thread('a1')!.map((m) => m.text)).toEqual(['hi', 'Done: **ok**']);
    expect(updated).toEqual(['Done: **ok**']);
    expect(changed).toContain('a1');
    expect(live.status().sync?.eventApplied).toBe(2);
    expect(live.status().sync?.latencyMs.event?.samples).toBeGreaterThan(0);

    // A conversation discovery did not know yet: discovered, then read (not left for the slow poll).
    cli.botsDoc = { bots: [{ id: 'a1', name: 'Ada', activeTaskId: 'task-b', tasks: [{ taskId: 'task-a' }, { taskId: 'task-b' }] }] };
    cli.messagesDoc.a1 = { taskId: 'task-b', messages: [msg('n1', Date.now(), 'new chat', 'user')] } as never;
    push!(JSON.stringify({ kind: 'message', threadId: 'task-zz' }));
    cli.botsDoc = { bots: [{ id: 'a1', name: 'Ada', activeTaskId: 'task-b', tasks: [{ taskId: 'task-a' }, { taskId: 'task-b' }, { taskId: 'task-zz' }] }] };
    // Fire only the timers pending at each round (a not-yet-due job re-schedules itself at once).
    for (let k = 0; k < 6; k++) {
      for (const fn of timers.splice(0)) fn();
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(live.thread('a1')!.some((m) => m.text === 'new chat')).toBe(true);

    // A full page with nothing known = a gap: one larger read recovers it.
    const page = Array.from({ length: 50 }, (_, k) => msg(`g${k}`, Date.now() + k, `x${k}`));
    cli.messagesDoc.a1 = { taskId: 'task-b', messages: page } as never;
    limits.length = 0;
    await runJob(live, { kind: 'thread', id: 'a1' });
    expect(limits).toEqual([50, 500]);
    expect(live.status().sync?.gapRecoveries).toBe(1);
    live.stop();
  });
});

describe('mausbot auto-reconnect after off-error', () => {
  class FlakyCli extends FakeCli {
    down = true;
    async json(c: CliCommand) {
      if (this.down && c.cmd === 'bots') throw new Error('cannot reach OpenMausBot at http://127.0.0.1:8799');
      return super.json(c);
    }
  }
  const RECOVER = 7777;
  const setup = (over: Partial<MausbotConfig> = {}) => {
    const probes: (() => void)[] = [];
    const timers = {
      setTimeout: (fn: () => void, ms: number) => (ms === RECOVER ? probes.push(fn) : 0),
      clearTimeout: () => undefined,
    };
    const cli = new FlakyCli();
    cli.botsDoc = { bots: [{ id: 'coz-agent', name: 'Coz' }] };
    let up = false;
    const live = new MausbotAdapter(cfg({ maxFailures: 1, recoverMs: RECOVER, ...over }), cli, timers);
    // The real client, MAUSBOT_HTTP off (so start() makes no room calls); ping() still reads /api/health.
    const fakeFetch = (async () => {
      if (!up) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ app: 'openmausbot', version: '0.1.210' }), { status: 200 });
    }) as typeof fetch;
    live.setHttp(createHttpApi({ port: 8799, enabled: false, fetch: fakeFetch }));
    const tick = async () => {
      const fn = probes.shift();
      fn?.();
      await new Promise((r) => setTimeout(r, 0));
      return !!fn;
    };
    return { live, cli, probes, tick, setUp: (v: boolean) => (up = v) };
  };

  it('waits while OpenMausBot is down, then reconnects once it answers', async () => {
    const { live, cli, tick, setUp } = setup();
    await live.start();
    expect(live.status().state).toBe('off-error');
    expect(await tick()).toBe(true); // ping false → stays off, probes again
    expect(live.status().state).toBe('off-error');
    cli.down = false;
    setUp(true);
    expect(await tick()).toBe(true);
    expect(live.status().state).toBe('ok');
    expect(live.status().agents.map((a) => a.name)).toEqual(['Coz']);
    expect(live.status().counters.autoReconnects).toBe(1);
    live.stop();
  });

  it('can be switched off, and stop() cancels a pending probe', async () => {
    const off = setup({ autoReconnect: false });
    await off.live.start();
    expect(off.live.status().state).toBe('off-error');
    expect(off.probes).toHaveLength(0);

    const on = setup();
    await on.live.start();
    on.live.stop();
    on.cli.down = false;
    on.setUp(true);
    await on.tick();
    expect(on.live.status().state).toBe('off-error');
  });
});
