import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../../backend/src/index';
import { buildArgs, type CliClient, type CliCommand, type SendOutcome } from '../../backend/src/mausbot/cli';
import type { MausbotConfig } from '../../backend/src/mausbot/config';
import { writeExport } from '../fixtures/mausbot/exportSample';

const png = readFileSync(join(import.meta.dirname, '../fixtures/mausbot/red-circle.png'));
const BOT = '34363888-671c-4b69-aa60-29e94a8fb473';
const TASK = '49b273d1-1ba2-4b9d-b36f-9881a55af55c';

const cfg = (over: Partial<MausbotConfig> = {}): MausbotConfig => ({
  enabled: true,
  cliPath: '/fake/openmausbot.js',
  port: 8799,
  agentMap: '',
  pollActiveMs: 600000,
  pollIdleMs: 600000,
  discoveryMs: 600000,
  modelsMs: 600000,
  timeoutMs: 15000,
  maxFailures: 3,
  backoffBaseMs: 10,
  backoffMaxMs: 20,
  initialLimit: 50,
  startPaused: false,
  sendEnabled: true,
  artifactSync: true,
  ...over,
});

/** A fake openmausbot CLI: one bot whose open conversation is the captured real export. */
class Cli implements CliClient {
  images = true;
  sends: { text: string; file?: string; body?: string }[] = [];
  exports = 0;
  messages: unknown[] = [];
  async verify() {
    return { path: '/fake/openmausbot.js', version: '0.1.195' };
  }
  async json(c: CliCommand) {
    if (c.cmd === 'bots')
      return { bots: [{ id: BOT, name: 'MausBot', modelSelection: { instanceId: 'claude', model: 'claude-sonnet-5-5' } }] };
    if (c.cmd === 'messages') return { taskId: TASK, messages: this.messages };
    if (c.cmd === 'models')
      return {
        instances: [
          {
            instanceId: 'claude',
            displayName: 'Claude',
            snapshot: { state: 'available' },
            capabilities: { images: this.images },
            models: { default: 'claude-sonnet-5-5', options: [{ id: 'claude-sonnet-5-5', label: 'Sonnet' }] },
          },
        ],
      };
    if (c.cmd === 'status') return { bots: [] };
    throw new Error('unexpected ' + c.cmd);
  }
  async send(target: string, text: string, sendId?: string, messageFile?: string): Promise<SendOutcome> {
    // The real argv the CLI would get (validated by buildArgs).
    buildArgs(messageFile ? { cmd: 'sendFile', target, file: messageFile, sendId: 'x'.repeat(20) } : { cmd: 'send', target, text, sendId: 'x'.repeat(20) });
    this.sends.push({ text, file: messageFile, body: messageFile ? readFileSync(messageFile, 'utf8') : undefined });
    return { ok: true, exitCode: 0, timedOut: false, stdout: '', stderr: '', doc: { messageId: 'm-sent' } };
  }
  async interrupt() {
    return { ok: true };
  }
  async newBot() {
    return {};
  }
  async setModel() {
    return {};
  }
  async command(): Promise<unknown> {
    throw new Error('not used');
  }
  async exportTask(target: string, task: string, out: string) {
    this.exports++;
    expect(target).toBe(BOT);
    expect(task).toBe(TASK);
    return writeExport(out);
  }
}

const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

async function server(cli = new Cli()) {
  const workspaceDir = mkdtempSync(join(tmpdir(), 'po-ws-'));
  made.push(workspaceDir);
  const s = await buildServer({
    dbPath: ':memory:',
    resultsDir: ':memory:',
    workspaceDir,
    sessionSecret: 'test-secret',
    liveControl: { config: cfg(), client: cli },
  });
  for (let i = 0; i < 200 && s.live?.status().state !== 'ok'; i++) await new Promise((r) => setTimeout(r, 5));
  const cookie = s.session.cookie;
  const get = (url: string) => s.app.inject({ url, headers: { cookie } });
  return { ...s, cli, cookie, get, workspaceDir };
}

describe('session-guarded artifact and result routes', () => {
  it('require the office session cookie, set HttpOnly and SameSite=Strict', async () => {
    const { app, get } = await server();
    try {
      expect((await app.inject({ url: '/api/results' })).statusCode).toBe(401);
      expect((await app.inject({ url: '/api/artifacts' })).statusCode).toBe(401);
      const ses = await app.inject({ url: '/api/session' });
      expect(ses.headers['set-cookie']).toMatch(/po_session=test-secret; Path=\/api; HttpOnly; SameSite=Strict/);
      expect((await app.inject({ url: '/api/session', headers: { 'sec-fetch-site': 'cross-site' } })).statusCode).toBe(403);
      expect((await app.inject({ url: '/api/results', headers: { cookie: 'po_session=wrong' } })).statusCode).toBe(401);
      expect((await get('/api/results')).statusCode).toBe(200);
      expect((await app.inject({ url: '/api/artifacts', headers: { host: 'evil.example:80', cookie: 'po_session=test-secret' } })).statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('accept only valid uploads and serve them with safe headers', async () => {
    const { app, cookie, get } = await server();
    try {
      const up = (name: string, body: Buffer) =>
        app.inject({
          method: 'POST',
          url: '/api/artifacts',
          headers: { cookie, 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) },
          payload: body,
        });
      expect((await up('evil.png', Buffer.from('<script>'))).statusCode).toBe(415);
      expect((await up('run.sh.exe', Buffer.from('MZ'))).statusCode).toBe(415);
      const ok = await up('紅圈.png', png);
      expect(ok.statusCode).toBe(201);
      const a = ok.json().artifact;
      const inline = await get(`/api/artifacts/${a.id}/file`);
      expect(inline.statusCode).toBe(200);
      expect(inline.headers['content-type']).toBe('image/png');
      expect(inline.headers['x-content-type-options']).toBe('nosniff');
      expect(inline.headers['content-security-policy']).toContain('sandbox');
      expect(inline.headers['content-disposition']).toContain("inline; filename=\"__.png\"; filename*=UTF-8''%E7%B4%85%E5%9C%88.png");
      expect(inline.rawPayload.equals(png)).toBe(true);
      expect((await get(`/api/artifacts/${a.id}/file?download=1`)).headers['content-disposition']).toMatch(/^attachment/);
      for (const bad of ['..%2F..%2Fetc%2Fpasswd', 'not-an-id', `${a.id}%00`]) expect((await get(`/api/artifacts/${bad}/file`)).statusCode).toBe(404);
      const md = await up('notes.md', Buffer.from('# <img src=x onerror=alert(1)>'));
      const mdFile = await get(`/api/artifacts/${md.json().artifact.id}/file`);
      expect(mdFile.headers['content-type']).toBe('application/octet-stream');
      expect(mdFile.headers['content-disposition']).toMatch(/^attachment/);
    } finally {
      await app.close();
    }
  });
});

describe('result and artifact sync from OpenMausBot', () => {
  it('turns a settled turn into one result with its real file, once', async () => {
    const { app, cli, cookie, get, resultSync, results, artifacts, workspaceDir } = await server();
    try {
      await resultSync!.syncTask(BOT, TASK);
      await resultSync!.syncTask(BOT, TASK);
      expect(cli.exports).toBe(2);
      const list = (await get('/api/results')).json().results;
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ botId: BOT, taskId: TASK, status: 'done', type: 'file', artifacts: 1 });
      const rec = (await get(`/api/results/${list[0].id}`)).json();
      expect(rec.artifacts[0]).toMatchObject({ name: 'summary.docx', kind: 'docx', origin: 'bot', botId: BOT, taskId: TASK, messageId: 'a73b9482-d4fc-465a-a0e1-7f64db0bcd96' });
      expect((await get(`/api/artifacts/${rec.artifacts[0].id}/preview`)).json().text).toContain('HELIOTROPE-42');
      expect(artifacts.list()).toHaveLength(1);
      // Delete: the result and its file go, and the next sync does not bring them back.
      expect((await app.inject({ method: 'DELETE', url: `/api/results/${list[0].id}`, headers: { cookie } })).statusCode).toBe(200);
      expect(artifacts.list()).toHaveLength(0);
      await resultSync!.syncTask(BOT, TASK);
      expect(results.list().results).toHaveLength(0);
      expect(artifacts.list()).toHaveLength(0);
      // Temp export folders are removed.
      expect(readdirSync(join(workspaceDir, 'tmp'))).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('a digest in a read triggers the export; a request alone is not a result', async () => {
    const { app, cli, live, results } = await server();
    try {
      cli.messages = [{ id: 'u-now', at: Date.now(), role: 'user', kind: 'text', text: 'make a chart' }];
      live!.setActiveThread(BOT);
      await (live as unknown as { syncThread: (id: string) => Promise<void> }).syncThread(BOT);
      // No file yet: nothing in Results (and nothing counted as unread).
      expect(results.list().results).toHaveLength(0);
      cli.messages = [...cli.messages, { id: 'dg', at: Date.now(), role: 'bot', kind: 'digest', text: '[digest]' }];
      await (live as unknown as { syncThread: (id: string) => Promise<void> }).syncThread(BOT);
      for (let i = 0; i < 100 && cli.exports === 0; i++) await new Promise((r) => setTimeout(r, 5));
      expect(cli.exports).toBe(1);
    } finally {
      await app.close();
    }
  });
});

describe('sending files to a bot', () => {
  it('sends text plus attachment tags through --message-file and removes the temp file', async () => {
    const { app, cli, cookie } = await server();
    try {
      const a = (
        await app.inject({
          method: 'POST',
          url: '/api/artifacts',
          headers: { cookie, 'content-type': 'application/octet-stream', 'x-file-name': 'shape.png' },
          payload: png,
        })
      ).json().artifact;
      const r = await app.inject({
        method: 'POST',
        url: '/api/live-control/send',
        payload: { id: BOT, text: 'What is this?', confirm: true, attachments: [a.id] },
      });
      expect(r.statusCode).toBe(200);
      const sent = cli.sends.at(-1)!;
      expect(sent.body).toMatch(/^What is this\?\n\n<attached-image path="\/.+\/artifacts\/[a-f0-9]{24}\/shape\.png" name="shape\.png" \/>$/);
      expect(() => readFileSync(sent.file!)).toThrow();
      // Unknown attachment ids are refused before anything is sent.
      const n = cli.sends.length;
      const bad = await app.inject({ method: 'POST', url: '/api/live-control/send', payload: { id: BOT, text: 'x', confirm: true, attachments: ['f'.repeat(24)] } });
      expect(bad.statusCode).toBe(400);
      expect(cli.sends.length).toBe(n);
    } finally {
      await app.close();
    }
  });

  it('refuses images for an engine that reports no image support', async () => {
    const cli = new Cli();
    cli.images = false;
    const { app, cookie } = await server(cli);
    try {
      const a = (
        await app.inject({
          method: 'POST',
          url: '/api/artifacts',
          headers: { cookie, 'content-type': 'application/octet-stream', 'x-file-name': 'shape.png' },
          payload: png,
        })
      ).json().artifact;
      const r = await app.inject({ method: 'POST', url: '/api/live-control/send', payload: { id: BOT, text: '', confirm: true, attachments: [a.id] } });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/Claude does not accept images/);
      expect(cli.sends).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
