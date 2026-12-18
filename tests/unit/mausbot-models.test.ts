import { describe, expect, it } from 'vitest';
import { MausbotAdapter } from '../../backend/src/mausbot/adapter';
import { buildArgs, type CliClient, type CliCommand } from '../../backend/src/mausbot/cli';
import type { MausbotConfig } from '../../backend/src/mausbot/config';
import { buildServer } from '../../backend/src/index';
import {
  catalogKey,
  effortsFor,
  fmtContext,
  normalizeModels,
  parseModelRef,
  selectionError,
  selectionLabel,
  sortedEngines,
} from '../../shared/mausbotModels';
import { MODELS_DOC, withXaiConnected } from '../fixtures/mausbot/models';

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

// ------------------------------------------------------------------ shared catalog logic

describe('model catalog (shared)', () => {
  const { engines, skipped } = normalizeModels(MODELS_DOC);
  const cat = { engines };

  it('reads every engine with its models, access rail and readiness', () => {
    expect(skipped).toBe(0);
    expect(engines.map((e) => [e.id, e.access, e.ready])).toEqual([
      ['kimi', 'cloud', false],
      ['claude', 'cloud', true],
      ['codex', 'cloud', true],
      ['hermes', 'local', true],
      ['xaiApi', 'api', false],
    ]);
    expect(engines.find((e) => e.id === 'claude')?.defaultModel).toBe('claude-sonnet-5-5');
    expect(engines.find((e) => e.id === 'hermes')?.models[0].custom).toBe(true);
  });

  it('keeps bracketed context-window options selectable through the CLI', () => {
    const model = 'claude-opus-5-5[1m]';
    const instance = { ...MODELS_DOC.instances[1], models: { options: [{ id: model }] } };
    const catalog = normalizeModels({ instances: [instance] });
    const ref = 'claude/' + model;
    expect(catalog.skipped).toBe(0);
    expect(selectionError(catalog, { engine: 'claude', model })).toBeUndefined();
    expect(buildArgs({ cmd: 'newBot', name: 'Reviewer', model: ref })).toContain(ref);
    expect(buildArgs({ cmd: 'setModel', target: 'Reviewer', model: ref })).toContain(ref);
  });

  it('lists ready engines first', () => {
    expect(sortedEngines(engines).map((e) => e.id)).toEqual(['claude', 'codex', 'hermes', 'kimi', 'xaiApi']);
  });

  it('skips malformed engines and models without failing the rest', () => {
    const r = normalizeModels({
      instances: [
        null,
        { instanceId: '-bad id' },
        { instanceId: 'ok', snapshot: { state: 'available' }, models: { options: [{ id: '' }, { id: 'm', label: 'M' }, { id: 'has space' }] } },
      ],
    });
    expect(r.engines.map((e) => e.id)).toEqual(['ok']);
    expect(r.engines[0].models.map((m) => m.id)).toEqual(['m']);
    expect(r.skipped).toBe(4);
    expect(() => normalizeModels({ nope: 1 })).toThrow();
  });

  it('splits INSTANCE/MODEL at the first slash, like the CLI', () => {
    expect(parseModelRef('kimi/kimi-code/k3')).toEqual({ engine: 'kimi', model: 'kimi-code/k3' });
    expect(parseModelRef('hermes/auto:anthropic/claude-opus-4.6')).toEqual({
      engine: 'hermes',
      model: 'auto:anthropic/claude-opus-4.6',
    });
    expect(parseModelRef('codex/gpt-6.2-sol+priority')?.model).toBe('gpt-6.2-sol+priority');
    for (const bad of ['nomodel', '/x', 'x/', 'a b/c', 'x/-flag', 'x/a b'])
      expect(parseModelRef(bad)).toBeUndefined();
  });

  it('validates a choice against the catalog', () => {
    expect(selectionError(cat, { engine: 'codex', model: 'gpt-6.2-sol', effort: 'xhigh' })).toBeUndefined();
    expect(selectionError(cat, { engine: 'claude', model: 'claude-opus-5-5' })).toBeUndefined();
    expect(selectionError(cat, { engine: 'kimi', model: 'kimi-code/k3' })).toMatch(/not set up/);
    expect(selectionError(cat, { engine: 'nope', model: 'x' })).toMatch(/no engine/);
    expect(selectionError(cat, { engine: 'claude', model: 'gpt-1' })).toMatch(/does not offer/);
    expect(selectionError(cat, { engine: 'claude', model: 'claude-opus-5-5', effort: 'high' })).toMatch(/effort/);
    expect(selectionError(cat, { engine: 'codex', model: 'gpt-6.2-sol+priority', effort: 'max' })).toMatch(/effort/);
  });

  it('labels a choice and lists its effort levels', () => {
    expect(selectionLabel(cat, { engine: 'codex', model: 'gpt-6.2-sol', effort: 'xhigh' })).toBe(
      'Codex · GPT-6.2-Sol · Extra high',
    );
    expect(selectionLabel(cat, { engine: 'gone', model: 'm1' })).toBe('gone · m1');
    expect(effortsFor(cat, 'codex', 'gpt-6.2-sol+priority')).toEqual(['low', 'medium', 'high']);
    expect(effortsFor(cat, 'claude', 'claude-opus-5-5')).toEqual([]);
    expect(fmtContext(1000000)).toBe('1M');
    expect(fmtContext(200000)).toBe('200K');
  });

  it('change detection ignores engine order but sees a state change', () => {
    const reversed = normalizeModels({ instances: [...MODELS_DOC.instances].reverse() }).engines;
    expect(catalogKey(reversed)).toBe(catalogKey(engines));
    expect(catalogKey(normalizeModels(withXaiConnected()).engines)).not.toBe(catalogKey(engines));
  });
});

// ------------------------------------------------------------------ CLI argv

describe('set-model argv', () => {
  it('builds set-model with model ids holding / : +', () => {
    expect(buildArgs({ cmd: 'setModel', target: 'MausBot', model: 'kimi/kimi-code/k3' })).toEqual([
      'set-model', 'MausBot', '--model', 'kimi/kimi-code/k3', '--json',
    ]);
    expect(buildArgs({ cmd: 'setModel', target: 'MausBot', model: 'codex/gpt-6.2-sol+priority', effort: 'high' })).toEqual([
      'set-model', 'MausBot', '--model', 'codex/gpt-6.2-sol+priority', '--effort', 'high', '--json',
    ]);
    expect(buildArgs({ cmd: 'newBot', name: 'R', model: 'hermes/auto:anthropic/claude-opus-4.6', effort: 'low' })).toEqual([
      'new-bot', 'R', '--model', 'hermes/auto:anthropic/claude-opus-4.6', '--effort', 'low', '--json',
    ]);
  });

  it('refuses a malformed model, effort or target', () => {
    expect(() => buildArgs({ cmd: 'setModel', target: 'MausBot', model: 'nomodel' })).toThrow();
    expect(() => buildArgs({ cmd: 'setModel', target: 'MausBot', model: 'x/--json' })).toThrow();
    expect(() => buildArgs({ cmd: 'setModel', target: 'MausBot', model: 'codex/m', effort: 'turbo' })).toThrow();
    expect(() => buildArgs({ cmd: 'setModel', target: '-x', model: 'codex/m' })).toThrow();
  });
});

// ------------------------------------------------------------------ adapter

class ModelCli implements CliClient {
  modelsDoc: unknown = MODELS_DOC;
  modelsFail = false;
  modelCalls = 0;
  setCalls: [string, string, string | undefined][] = [];
  setResult: unknown;
  botsDoc = {
    bots: [{ id: 'coz-agent', name: 'Coz', modelSelection: { instanceId: 'claude', model: 'claude-sonnet-5-5' } }],
  };
  async verify() {
    return { path: '/fake/openmausbot.js', version: '0.1.194' };
  }
  async json(c: CliCommand) {
    if (c.cmd === 'bots') return this.botsDoc;
    if (c.cmd === 'messages') return { messages: [] };
    if (c.cmd === 'models') {
      this.modelCalls++;
      if (this.modelsFail) throw new Error('harness down');
      return this.modelsDoc;
    }
    throw new Error('unexpected ' + c.cmd);
  }
  async send() {
    return { ok: true, exitCode: 0, timedOut: false, stdout: '', stderr: '', doc: {} };
  }
  async interrupt() {
    return { ok: true };
  }
  async newBot() {
    return { success: true, bot: { id: 'new-agent', name: 'New Agent' } };
  }
  async setModel(target: string, model: string, effort?: string) {
    this.setCalls.push([target, model, effort]);
    if (this.setResult) return this.setResult;
    const [instanceId, ...rest] = model.split('/');
    return {
      success: true,
      bot: { id: 'coz-agent', name: target, modelSelection: { instanceId, model: rest.join('/'), ...(effort ? { effort } : {}) } },
    };
  }
  async exportTask(): Promise<unknown> {
    throw new Error('not used');
  }
  async command(): Promise<unknown> {
    throw new Error('not used');
  }
}

async function started(cli = new ModelCli()) {
  const live = new MausbotAdapter(cfg(), cli, noTimers);
  await live.start();
  await live.refreshModels();
  return { live, cli };
}

describe('adapter model catalog', () => {
  it('reads the catalog at start and reports each bot\'s current model', async () => {
    const { live } = await started();
    const c = await live.modelCatalog();
    expect(c.rev).toBe(1);
    expect(c.engines).toHaveLength(5);
    expect(live.status().models.rev).toBe(1);
    expect(live.status().agents[0].model).toEqual({ engine: 'claude', model: 'claude-sonnet-5-5' });
  });

  it('also reads it while paused, so pickers work before Resume', async () => {
    const cli = new ModelCli();
    const live = new MausbotAdapter(cfg(), cli, noTimers);
    await live.start({ paused: true });
    await live.refreshModels();
    expect((await live.modelCatalog()).engines.length).toBe(5);
  });

  it('bumps rev only when OpenMausBot\'s model list changes', async () => {
    const { live, cli } = await started();
    const seen: number[] = [];
    live.onModels((c) => seen.push(c.rev));
    expect((await live.modelCatalog({ refresh: true })).rev).toBe(1);
    cli.modelsDoc = withXaiConnected();
    const c = await live.modelCatalog({ refresh: true });
    expect(c.rev).toBe(2);
    expect(c.engines.find((e) => e.id === 'xaiApi')?.ready).toBe(true);
    expect(seen).toEqual([2]);
  });

  it('a failed read keeps the last good list, reports the error, and never turns Live Control off', async () => {
    const { live, cli } = await started();
    cli.modelsFail = true;
    for (let i = 0; i < 5; i++) await live.modelCatalog({ refresh: true });
    const c = await live.modelCatalog();
    expect(c.engines).toHaveLength(5);
    expect(c.error).toMatch(/harness down/);
    expect(live.status().state).toBe('ok');
    cli.modelsFail = false;
    expect((await live.modelCatalog({ refresh: true })).error).toBeUndefined();
  });

  it('shares one CLI call between concurrent refreshes', async () => {
    const { live, cli } = await started();
    const before = cli.modelCalls;
    await Promise.all([live.refreshModels(), live.refreshModels(), live.modelCatalog({ refresh: true })]);
    expect(cli.modelCalls).toBe(before + 1);
  });
});

describe('adapter setModel', () => {
  it('changes a bot\'s model through set-model and updates its status', async () => {
    const { live, cli } = await started();
    const r = await live.setModel('coz-agent', { engine: 'codex', model: 'gpt-6.2-sol', effort: 'high' });
    expect(r).toEqual({ ok: true, model: { engine: 'codex', model: 'gpt-6.2-sol', effort: 'high' } });
    expect(cli.setCalls).toEqual([['coz-agent', 'codex/gpt-6.2-sol', 'high']]);
    expect(live.status().agents[0].model?.engine).toBe('codex');
  });

  it('refuses before calling the CLI when the choice is not in the current catalog', async () => {
    const { live, cli } = await started();
    expect((await live.setModel('coz-agent', { engine: 'kimi', model: 'kimi-code/k3' })).error).toMatch(/not set up/);
    expect((await live.setModel('coz-agent', { engine: 'claude', model: 'nope' })).error).toMatch(/does not offer/);
    expect((await live.setModel('ghost', { engine: 'claude', model: 'claude-opus-5-5' })).error).toMatch(/not a discovered bot/);
    expect(cli.setCalls).toEqual([]);
  });

  it('checks against a fresh catalog: an engine connected in OpenMausBot just now is accepted', async () => {
    const { live, cli } = await started();
    cli.modelsDoc = withXaiConnected();
    const r = await live.setModel('coz-agent', { engine: 'xaiApi', model: 'grok-4.7' });
    expect(r.ok).toBe(true);
  });

  it('reports OpenMausBot\'s own refusal word for word', async () => {
    const { live, cli } = await started();
    cli.setResult = { ok: false, error: 'bot is busy', exitCode: 2 };
    const r = await live.setModel('coz-agent', { engine: 'claude', model: 'claude-opus-5-5' });
    expect(r).toEqual({ ok: false, error: 'bot is busy' });
  });

  it('is refused while Live Control is off', async () => {
    const live = new MausbotAdapter(cfg(), new ModelCli(), noTimers);
    expect((await live.setModel('coz-agent', { engine: 'claude', model: 'claude-opus-5-5' })).ok).toBe(false);
  });

  it('createBot validates its model and passes the effort', async () => {
    const { live } = await started();
    expect((await live.createBot({ name: 'R', model: 'kimi/kimi-code/k3' })).error).toMatch(/not set up/);
    expect((await live.createBot({ name: 'R', model: 'codex/gpt-6.2-sol', effort: 'max' })).ok).toBe(true);
  });
});

// ------------------------------------------------------------------ routes

describe('model routes', () => {
  it('GET models returns the catalog; POST bots/:id/model applies a choice', async () => {
    const cli = new ModelCli();
    const { app, live } = await buildServer({
      dbPath: ':memory:',
      resultsDir: ':memory:',
      liveControl: { config: cfg({ startPaused: false }), client: cli },
    });
    try {
      // Let start() finish discovery and the first catalog read.
      for (let i = 0; i < 100 && (cli.modelCalls === 0 || live?.status().state !== 'ok'); i++)
        await new Promise((r) => setTimeout(r, 10));
      const m = await app.inject({ method: 'GET', url: '/api/live-control/models?refresh=1' });
      expect(m.statusCode).toBe(200);
      expect(m.json().catalog.engines.map((e: { id: string }) => e.id)).toContain('codex');
      const ok = await app.inject({
        method: 'POST',
        url: '/api/live-control/bots/coz-agent/model',
        payload: { engine: 'claude', model: 'claude-opus-5-5' },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().model).toEqual({ engine: 'claude', model: 'claude-opus-5-5' });
      const bad = await app.inject({
        method: 'POST',
        url: '/api/live-control/bots/coz-agent/model',
        payload: { engine: 'claude', model: 'claude-opus-5-5', effort: 'turbo' },
      });
      expect(bad.statusCode).toBe(400);
      const refused = await app.inject({
        method: 'POST',
        url: '/api/live-control/bots/coz-agent/model',
        payload: { engine: 'kimi', model: 'kimi-code/k3' },
      });
      expect(refused.statusCode).toBe(409);
    } finally {
      await app.close();
    }
  });
});
