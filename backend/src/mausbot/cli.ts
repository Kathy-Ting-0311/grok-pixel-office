import { execFile as nodeExecFile, spawn } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute } from 'node:path';
import { HeadlessEngine } from './headless';
import { randomUUID } from 'node:crypto';
import type { MausbotConfig } from './config';
import { EFFORT_LEVELS, parseModelRef } from '../../../shared/mausbotModels';

/**
 * The only place Live Control starts a process. Commands are a closed union built into fixed argv
 * arrays; nothing from a request is ever used as a command or flag. No shell, absolute paths only,
 * a minimal environment (no API keys or tokens), a timeout and an output cap on every call.
 */

export type CliErrorKind =
  'missing' | 'unverified' | 'config' | 'timeout' | 'exit' | 'parse' | 'refused';

export class MausbotCliError extends Error {
  constructor(
    readonly kind: CliErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'MausbotCliError';
  }
}

/** Where a send goes: the bot's open conversation, a new one (`--task new --title T`), or a room. */
export type SendWhere = { channel?: boolean; newTask?: boolean; title?: string };

/** Read commands plus `send`, `interrupt`, `newBot`, `setModel`, `newChannel` and `teamApply`. */
export type CliCommand =
  | { cmd: 'version' }
  | { cmd: 'bots' }
  | { cmd: 'channels' }
  | { cmd: 'botDetails'; target: string }
  | { cmd: 'models' }
  | { cmd: 'status' }
  | { cmd: 'messages'; target: string; limit: number; channel?: boolean }
  | ({ cmd: 'send'; target: string; text: string; sendId: string } & SendWhere)
  | ({ cmd: 'sendFile'; target: string; file: string; sendId: string } & SendWhere)
  | { cmd: 'newChannel'; name: string; members: string[]; team?: string }
  | { cmd: 'teamApply'; file: string; dryRun: boolean; prune?: boolean }
  | { cmd: 'teamExport'; file: string; team?: string }
  | { cmd: 'deleteBot'; id: string }
  | { cmd: 'export'; target: string; task: string; out: string; channel?: boolean }
  | { cmd: 'interrupt'; target: string; channel?: boolean }
  | { cmd: 'newBot'; name: string; title?: string; team?: string; model?: string; effort?: string }
  | { cmd: 'setModel'; target: string; model: string; effort?: string };

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const TARGET = /^.{1,100}$/;
const SEND_ID = /^[A-Za-z0-9_-]{16,80}$/;
export const SEND_MAX_CHARS = 4000;
const TASK = /^[A-Za-z0-9_-]{1,128}$/;
/** An absolute path the office created itself (temp files and export folders). */
function checkOwnPath(p: string, what: string) {
  if (typeof p !== 'string' || !isAbsolute(p) || CONTROL.test(p) || p.length > 1024)
    throw new MausbotCliError('refused', `${what} must be an absolute path.`);
}
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `INSTANCE/MODEL` (split at the first slash, as the CLI does) and an optional known effort level. */
function modelArgs(model: string, effort?: string): string[] {
  if (typeof model !== 'string' || !parseModelRef(model.trim()))
    throw new MausbotCliError('refused', 'Model must look like INSTANCE/MODEL.');
  const out = ['--model', model.trim()];
  if (effort !== undefined) {
    if (!(EFFORT_LEVELS as readonly string[]).includes(effort))
      throw new MausbotCliError('refused', 'Effort level is not valid.');
    out.push('--effort', effort);
  }
  return out;
}

function checkTarget(t: string): void {
  if (typeof t !== 'string' || !TARGET.test(t) || CONTROL.test(t) || t.startsWith('-'))
    throw new MausbotCliError('refused', 'Target is not a valid bot name.');
}

/** A team (department) or room name: one line, 1-60 (team) / 1-100 (room) characters, no leading dash. */
function checkName(v: unknown, max: number, what: string): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max || CONTROL.test(v) || v.trim().startsWith('-'))
    throw new MausbotCliError('refused', `${what} must be 1-${max} characters on one line.`);
  return v.trim();
}

/** `[--channel] TARGET` plus `--task new --title T` for a new conversation. */
function whereArgs(target: string, w: SendWhere): { head: string[]; tail: string[] } {
  checkTarget(target);
  const head = w.channel ? ['--channel', target] : [target];
  const tail: string[] = [];
  if (w.newTask) {
    // Rooms take --task new too (tested on 0.1.195: a new room conversation, titled).
    tail.push('--task', 'new');
    if (w.title !== undefined && w.title.trim()) tail.push('--title', checkName(w.title, 100, 'A conversation title'));
  }
  return { head, tail };
}

/** Builds the argv for one allowlisted command, or throws `refused`. */
export function buildArgs(c: CliCommand): string[] {
  switch (c.cmd) {
    case 'version':
      return ['--version'];
    case 'botDetails':
      checkTarget(c.target);
      return ['bots', 'get', c.target, '--json'];
    case 'bots':
      return ['bots', '--json'];
    case 'channels':
      return ['channels', '--json'];
    case 'status':
      return ['status', '--json'];
    case 'models':
      return ['models', '--json'];
    case 'messages': {
      checkTarget(c.target);
      if (!Number.isInteger(c.limit) || c.limit < 1 || c.limit > 500)
        throw new MausbotCliError('refused', 'Message limit must be 1-500.');
      return ['messages', ...(c.channel ? ['--channel', c.target] : [c.target]), '--json', '--limit', String(c.limit)];
    }
    case 'send': {
      checkTarget(c.target);
      const t = c.text;
      if (typeof t !== 'string' || t.trim().length === 0 || t.length > SEND_MAX_CHARS)
        throw new MausbotCliError('refused', `Message must be 1-${SEND_MAX_CHARS} characters.`);
      if (CONTROL.test(t)) throw new MausbotCliError('refused', 'Message has control characters.');
      if (t.startsWith('-')) throw new MausbotCliError('refused', 'Message may not start with "-".');
      if (!SEND_ID.test(c.sendId))
        throw new MausbotCliError('refused', 'Send id is malformed.');
      const w = whereArgs(c.target, c);
      return ['send', ...w.head, t, ...w.tail, '--json', '--send-id', c.sendId];
    }
    case 'sendFile': {
      checkOwnPath(c.file, 'The message file');
      if (!SEND_ID.test(c.sendId)) throw new MausbotCliError('refused', 'Send id is malformed.');
      const w = whereArgs(c.target, c);
      return ['send', ...w.head, '--message-file', c.file, ...w.tail, '--json', '--send-id', c.sendId];
    }
    case 'newChannel': {
      const name = checkName(c.name, 100, 'A group chat name');
      if (!Array.isArray(c.members) || c.members.length < 2 || c.members.length > 50)
        throw new MausbotCliError('refused', 'A group chat needs 2-50 bots.');
      for (const m of c.members) {
        checkTarget(m);
        if (m.includes(',')) throw new MausbotCliError('refused', 'A member id is not valid.');
      }
      const args = ['new-channel', name, '--members', c.members.join(',')];
      if (c.team !== undefined) args.push('--team', checkName(c.team, 60, 'A department name'));
      args.push('--json');
      return args;
    }
    case 'teamApply': {
      checkOwnPath(c.file, 'The team file');
      if (!/\.json$/i.test(c.file)) throw new MausbotCliError('refused', 'The team file must be JSON.');
      return ['team', 'apply', c.file, ...(c.dryRun ? ['--dry-run'] : []), ...(c.prune ? ['--prune'] : []), '--json'];
    }
    case 'teamExport': {
      // Read-only: writes the workspace (or one team) as a team file into a folder the office made, to read
      // back team briefs. The office deletes the file right after.
      checkOwnPath(c.file, 'The export file');
      if (!/\.json$/i.test(c.file)) throw new MausbotCliError('refused', 'The export file must be JSON.');
      return ['team', 'export', ...(c.team !== undefined ? ['--team', checkName(c.team, 60, 'A department name')] : []), '--out', c.file, '--json'];
    }
    case 'deleteBot':
      // By id only: a name could match another bot. --yes because a script cannot answer the question.
      if (typeof c.id !== 'string' || !/^[A-Za-z0-9-]{8,80}$/.test(c.id)) throw new MausbotCliError('refused', 'Bot id is malformed.');
      return ['bots', 'delete', c.id, '--yes', '--json'];
    case 'export': {
      checkTarget(c.target);
      if (typeof c.task !== 'string' || !TASK.test(c.task))
        throw new MausbotCliError('refused', 'Task id is malformed.');
      checkOwnPath(c.out, 'The export folder');
      return [
        'export', ...(c.channel ? ['--channel', c.target] : [c.target]), '--task', c.task, '--out', c.out,
        '--max-files', '50', '--max-screens', '0', '--max-bytes', '200MB', '--json',
      ];
    }
    case 'interrupt': {
      checkTarget(c.target);
      // A room: Stop its conversation and every teammate still working on that job (--tree).
      return c.channel ? ['interrupt', '--channel', c.target, '--tree'] : ['interrupt', c.target];
    }
    case 'newBot': {
      const name = c.name;
      if (typeof name !== 'string' || name.trim().length === 0 || name.length > 100)
        throw new MausbotCliError('refused', 'Bot name must be 1-100 characters.');
      if (CONTROL.test(name) || name.startsWith('-'))
        throw new MausbotCliError('refused', 'Bot name is not valid.');
      const args = ['new-bot', name];
      if (c.title !== undefined && c.title.trim()) {
        if (c.title.length > 200 || CONTROL.test(c.title))
          throw new MausbotCliError('refused', 'Bot title is not valid.');
        args.push('--title', c.title.trim());
      }
      if (c.team !== undefined && c.team.trim()) args.push('--team', checkName(c.team, 60, 'A department name'));
      if (c.model !== undefined && c.model.trim()) args.push(...modelArgs(c.model, c.effort));
      args.push('--json');
      return args;
    }
    case 'setModel': {
      checkTarget(c.target);
      return ['set-model', c.target, ...modelArgs(c.model, c.effort), '--json'];
    }
    default:
      throw new MausbotCliError('refused', 'Command is not allowlisted.');
  }
}

/** Only what the CLI needs to reach the harness; never any secret. */
export function childEnv(cfg: MausbotConfig, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { OMB_PORT: String(cfg.port) };
  for (const k of ['HOME', 'PATH', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR'])
    if (env[k] !== undefined) out[k] = env[k];
  return out;
}

/** Removes anything token-shaped and caps length, for text that may reach a status or log. */
export function scrub(text: string, max = 300) {
  const t = text
    .replace(/xai-[A-Za-z0-9]{20,}/g, '[redacted]')
    .replace(/\b(Bearer|token|key|secret|cookie)\b[=: ]+\S+/gi, '$1 [redacted]')
    .replace(/[A-Za-z0-9+/_-]{48,}={0,2}/g, '[redacted]');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

type ExecResult = { stdout: string; stderr: string };
export type ExecFn = (
  file: string,
  args: string[],
  opts: { timeout: number; env: NodeJS.ProcessEnv; cwd: string },
) => Promise<ExecResult>;

const MAX_BUFFER = 8 * 1024 * 1024;

export const realExec: ExecFn = (file, args, opts) =>
  new Promise((resolve, reject) => {
    nodeExecFile(
      file,
      args,
      {
        shell: false,
        timeout: opts.timeout,
        killSignal: 'SIGKILL',
        maxBuffer: MAX_BUFFER,
        env: opts.env,
        cwd: opts.cwd,
        windowsHide: true,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => {
        if (err) reject(Object.assign(err, { stdout, stderr }));
        else resolve({ stdout, stderr });
      },
    );
  });

/** Maps a failed child process to a typed error. stdout may hold the CLI's JSON failure document. */
export function classifyExecError(err: unknown): MausbotCliError {
  const e = err as NodeJS.ErrnoException & {
    killed?: boolean;
    signal?: string | null;
    stdout?: string;
    code?: string | number;
  };
  if (e.code === 'ENOENT') return new MausbotCliError('missing', 'The openmausbot CLI was not found.');
  if (e.killed || e.signal === 'SIGKILL' || e.signal === 'SIGTERM')
    return new MausbotCliError('timeout', 'The openmausbot CLI did not answer in time.');
  if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
    return new MausbotCliError('exit', 'The openmausbot CLI returned too much output.');
  let detail = '';
  try {
    const doc = JSON.parse(e.stdout ?? '') as { error?: unknown };
    if (typeof doc.error === 'string') detail = doc.error;
  } catch {
    /* not JSON */
  }
  return new MausbotCliError(
    'exit',
    scrub(`The openmausbot CLI failed (exit ${String(e.code ?? '?')})${detail ? `: ${detail}` : '.'}`),
  );
}

export type CliInfo = { path: string; version: string };

export type SendOutcome = {
  ok: boolean;
  exitCode: number | string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  doc?: unknown;
};

/** Live event kinds the office follows (OpenMausBot 0.1.200 server frames). */
export const EVENT_KINDS = ['message', 'message.patch', 'thread', 'thread.deleted', 'bot', 'bot.deleted', 'group', 'group.deleted', 'sections', 'departmentMeta'];

/** A send can take longer than a read; a timeout means delivery is unknown. */
export const SEND_TIMEOUT_MS = 60_000;
/** An export copies files; it may take a while for a long conversation. */
export const EXPORT_TIMEOUT_MS = 120_000;

export interface CliClient {
  close?(): void;
  /** Checks the path and the version. Must succeed before `json`. */
  verify(): Promise<CliInfo>;
  /** Runs one allowlisted read command and parses its JSON output. */
  json(c: CliCommand): Promise<unknown>;
  /**
   * Runs `send` exactly once (with a fresh idempotent `--send-id`) and returns the raw outcome without
   * throwing on a CLI failure, so the caller can report it word for word. Never retried here.
   */
  send(target: string, text: string, sendId?: string, messageFile?: string, where?: SendWhere): Promise<SendOutcome>;
  /**
   * Runs `export TARGET --task TASK --out DIR --json` (the official way to get a conversation's files and
   * transcript) and returns its JSON document. Throws on failure.
   */
  exportTask(target: string, task: string, out: string, channel?: boolean): Promise<unknown>;
  /** Runs `interrupt` (Stop) once. */
  interrupt(target: string, channel?: boolean): Promise<{ ok: boolean; error?: string }>;
  /** Runs `new-bot` and returns its parsed JSON document (throws on CLI failure). */
  newBot(name: string, opts: { title?: string; team?: string; model?: string; effort?: string }): Promise<unknown>;
  /**
   * Runs one changing command (`new-channel`, `team apply`) once. The CLI prints a JSON document on success
   * and on refusal, so the document is returned either way; throws only when there is none. Never retried.
   */
  command(c: CliCommand, timeoutMs?: number): Promise<unknown>;
  /**
   * Runs `set-model` once. The CLI prints a JSON document on success AND on refusal (exit 2,
   * `{ok:false,error}`), so the document is returned either way; throws only when there is none.
   */
  setModel(target: string, model: string, effort?: string): Promise<unknown>;
  /**
   * Starts `openmausbot events --jsonl` (the server's live events, one JSON line each) and calls `onLine`
   * per line until it ends. Optional: a client without it means "no live events", and polling stays.
   */
  streamEvents?(onLine: (line: string) => void, onEnd: (code: number | null, stderr: string) => void): { stop(): void };
}

export function createCliClient(cfg: MausbotConfig, exec: ExecFn = realExec): CliClient {
  const engine = cfg.headless ? new HeadlessEngine() : undefined;
  let verified: CliInfo | undefined;
  const run = async (file: string, args: string[]) => {
    try {
      return (await exec(file, args, { timeout: cfg.timeoutMs, env: childEnv(cfg), cwd: tmpdir() }))
        .stdout;
    } catch (err) {
      throw classifyExecError(err);
    }
  };
  // The app-bundle CLI is a JS module run through node; an npm install is a standalone executable.
  const script = /\.(?:mjs|js|cjs)$/i.test(cfg.cliPath);
  const argvOf = (args: string[]) => (script ? [cfg.cliPath, ...args] : args);
  const fileOf = () => (script ? process.execPath : cfg.cliPath);
  const entryOk = () => {
    if (!cfg.cliPath || !isAbsolute(cfg.cliPath))
      throw new MausbotCliError('missing', 'MAUSBOT_CLI_PATH is not set to an absolute path.');
    if (!existsSync(cfg.cliPath) || !statSync(cfg.cliPath).isFile())
      throw new MausbotCliError('missing', 'The openmausbot CLI was not found at MAUSBOT_CLI_PATH.');
    try {
      if (!script) accessSync(cfg.cliPath, constants.X_OK);
      else accessSync(cfg.cliPath, constants.R_OK);
    } catch {
      throw new MausbotCliError('missing', 'MAUSBOT_CLI_PATH is not a readable/executable file.');
    }
    return cfg.cliPath;
  };
  return {
    close: () => engine?.close(),
    streamEvents(onLine, onEnd) {
      if (!verified) throw new MausbotCliError('unverified', 'The CLI has not been verified.');
      // The CLI forwards only message/thread/bot/group frames unless told otherwise; deletions and team
      // changes are separate kinds the server does send (`bot.deleted`, `group.deleted`, …).
      const child = spawn(fileOf(), argvOf(['events', '--jsonl', '--quiet', '--kind', EVENT_KINDS.join(',')]), {
        env: childEnv(cfg),
        cwd: tmpdir(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let buf = '';
      let err = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d: string) => {
        buf += d;
        // One event per line; a runaway line without a newline is dropped rather than kept growing.
        if (buf.length > 4_000_000) buf = '';
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (line) onLine(line);
        }
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (d: string) => {
        err = (err + d).slice(-2000);
      });
      let ended = false;
      const end = (code: number | null) => {
        if (ended) return;
        ended = true;
        onEnd(code, err);
      };
      child.on('error', () => end(null));
      child.on('close', (code) => end(code));
      return { stop: () => void child.kill('SIGTERM') };
    },
    async verify() {
      const real = entryOk();
      const version = (await run(fileOf(), argvOf(buildArgs({ cmd: 'version' })))).trim();
      if (!/^\d+\.\d+\.\d+/.test(version))
        throw new MausbotCliError('unverified', 'The CLI did not report an openmausbot version.');
      await engine?.ensure(fileOf(), argvOf([]), cfg.port, childEnv(cfg), cfg.timeoutMs, cfg.headlessDataDir);
      verified = { path: real, version };
      return verified;
    },
    async json(c) {
      if (!verified) throw new MausbotCliError('unverified', 'The CLI has not been verified.');
      const real = entryOk();
      if (real !== verified.path)
        throw new MausbotCliError('unverified', 'The CLI path changed since it was verified.');
      const out = await run(fileOf(), argvOf(buildArgs(c)));
      try {
        return JSON.parse(out);
      } catch {
        throw new MausbotCliError('parse', 'The openmausbot CLI returned output that is not JSON.');
      }
    },
    async exportTask(target, task, out, channel) {
      if (!verified) throw new MausbotCliError('unverified', 'The CLI has not been verified.');
      const real = entryOk();
      if (real !== verified.path)
        throw new MausbotCliError('unverified', 'The CLI path changed since it was verified.');
      const args = argvOf(buildArgs({ cmd: 'export', target, task, out, ...(channel ? { channel } : {}) }));
      let stdout: string;
      try {
        stdout = (
          await exec(fileOf(), args, {
            timeout: Math.max(cfg.timeoutMs, EXPORT_TIMEOUT_MS),
            env: childEnv(cfg),
            cwd: tmpdir(),
          })
        ).stdout;
      } catch (err) {
        throw classifyExecError(err);
      }
      try {
        return JSON.parse(stdout) as unknown;
      } catch {
        throw new MausbotCliError('parse', 'The openmausbot CLI returned output that is not JSON.');
      }
    },
    async send(target, text, sendId, messageFile, where = {}) {
      if (!verified) throw new MausbotCliError('unverified', 'The CLI has not been verified.');
      const real = entryOk();
      if (real !== verified.path)
        throw new MausbotCliError('unverified', 'The CLI path changed since it was verified.');
      const id = sendId ?? randomUUID().replace(/-/g, '').slice(0, 32);
      const args = argvOf(
        buildArgs(
          messageFile
            ? { cmd: 'sendFile', target, file: messageFile, sendId: id, ...where }
            : { cmd: 'send', target, text, sendId: id, ...where },
        ),
      );
      const parse = (s: string) => {
        try {
          return JSON.parse(s) as unknown;
        } catch {
          return undefined;
        }
      };
      try {
        const r = await exec(fileOf(), args, {
          timeout: Math.max(cfg.timeoutMs, SEND_TIMEOUT_MS),
          env: childEnv(cfg),
          cwd: tmpdir(),
        });
        return { ok: true, exitCode: 0, timedOut: false, stdout: r.stdout, stderr: r.stderr, doc: parse(r.stdout) };
      } catch (err) {
        const e = err as { code?: number | string; killed?: boolean; signal?: string | null; stdout?: string; stderr?: string };
        const stdout = e.stdout ?? '';
        return {
          ok: false,
          exitCode: e.code ?? null,
          timedOut: !!e.killed || e.signal === 'SIGKILL',
          stdout,
          stderr: e.stderr ?? '',
          doc: parse(stdout),
        };
      }
    },
    async interrupt(target, channel) {
      if (!verified) throw new MausbotCliError('unverified', 'The CLI has not been verified.');
      const real = entryOk();
      if (real !== verified.path)
        throw new MausbotCliError('unverified', 'The CLI path changed since it was verified.');
      try {
        await run(fileOf(), argvOf(buildArgs({ cmd: 'interrupt', target, ...(channel ? { channel } : {}) })));
        return { ok: true };
      } catch (err) {
        return { ok: false, error: scrub(err instanceof Error ? err.message : String(err)) };
      }
    },
    async newBot(name, opts) {
      return this.json({
        cmd: 'newBot',
        name,
        ...(opts.title ? { title: opts.title } : {}),
        ...(opts.team ? { team: opts.team } : {}),
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.model && opts.effort ? { effort: opts.effort } : {}),
      });
    },
    async setModel(target, model, effort) {
      return this.command({ cmd: 'setModel', target, model, ...(effort ? { effort } : {}) });
    },
    async command(c, timeoutMs) {
      if (!verified) throw new MausbotCliError('unverified', 'The CLI has not been verified.');
      const real = entryOk();
      if (real !== verified.path)
        throw new MausbotCliError('unverified', 'The CLI path changed since it was verified.');
      const args = argvOf(buildArgs(c));
      try {
        const r = await exec(fileOf(), args, { timeout: Math.max(cfg.timeoutMs, timeoutMs ?? 0), env: childEnv(cfg), cwd: tmpdir() });
        return JSON.parse(r.stdout) as unknown;
      } catch (err) {
        const out = (err as { stdout?: string }).stdout;
        if (out)
          try {
            return JSON.parse(out) as unknown;
          } catch {
            /* fall through to the classified error */
          }
        if (err instanceof SyntaxError)
          throw new MausbotCliError('parse', 'The openmausbot CLI returned output that is not JSON.');
        throw classifyExecError(err);
      }
    },
  };
}
