#!/usr/bin/env node
// Runs before `npm run dev` / `npm start` so a second launch never dies with EADDRINUSE.
//
// For each port (API, and the Vite port for `dev`):
// - free                                   → nothing to do.
// - held by an older Pixel Office started from THIS folder → stop it (its whole npm job), wait, go on.
// - held by anything else                  → stop nothing, explain, exit 1.
// Off switch: OFFICE_KEEP_RUNNING=1 (or `--check-only`) only reports. Plain Node, no dependencies.

import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const args = process.argv.slice(2);
const checkOnly = args.includes('--check-only') || process.env.OFFICE_KEEP_RUNNING === '1';
const withWeb = args.includes('--web');
const ports = [
  ['API', Number(process.env.OFFICE_PORT ?? 4319)],
  ...(withWeb ? [['web', Number(process.env.OFFICE_FRONTEND_PORT ?? 5173)]] : []),
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (file, argv) => {
  try {
    return execFileSync(file, argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
  } catch (e) {
    return typeof e?.stdout === 'string' ? e.stdout : '';
  }
};

/** True when nothing listens on 127.0.0.1:port. */
const isFree = (port) =>
  new Promise((ok) => {
    const s = createServer()
      .once('error', () => ok(false))
      .once('listening', () => s.close(() => ok(true)));
    s.listen(port, '127.0.0.1');
  });

const listeners = (port) =>
  run('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'])
    .split('\n')
    .map((x) => Number(x.trim()))
    .filter((n) => n > 0);
const command = (pid) => run('ps', ['-o', 'command=', '-p', String(pid)]).trim();
const pgidOf = (pid) => Number(run('ps', ['-o', 'pgid=', '-p', String(pid)]).trim()) || 0;
const cwdOf = (pid) => {
  const line = run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'])
    .split('\n')
    .find((l) => l.startsWith('n'));
  if (!line) return '';
  try {
    return realpathSync(line.slice(1));
  } catch {
    return line.slice(1);
  }
};
const groupMembers = (pgid) =>
  run('ps', ['-A', '-o', 'pid=,pgid='])
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter(([pid, g]) => pid > 0 && g === pgid)
    .map(([pid]) => pid);

/** An office server (API or Vite) running from this project folder. */
const isOurs = (pid) =>
  cwdOf(pid) === ROOT && /backend\/src\/index\.ts|vite/.test(command(pid));

async function freePort(label, port) {
  if (await isFree(port)) return true;
  let pids = listeners(port);
  // A server that is still starting may hold the port before lsof can see it.
  for (let i = 0; i < 5 && !pids.length; i++) {
    await sleep(300);
    if (await isFree(port)) return true;
    pids = listeners(port);
  }
  if (!pids.length) {
    console.error(`[free-port] Port ${port} (${label}) is in use, and its owner can't be identified.`);
    return false;
  }
  const foreign = pids.filter((p) => !isOurs(p));
  if (foreign.length) {
    console.error(
      `[free-port] Port ${port} (${label}) is used by another program, which was left alone:\n` +
        foreign.map((p) => `  PID ${p}: ${command(p).slice(0, 160)}`).join('\n') +
        `\nStop it, or start on other ports: OFFICE_PORT=4329 OFFICE_FRONTEND_PORT=5183 npm run dev`,
    );
    return false;
  }
  if (checkOnly) {
    console.error(
      `[free-port] Pixel Office is already running on port ${port} (PID ${pids.join(', ')}). ` +
        'OFFICE_KEEP_RUNNING=1 is set, so it was kept.',
    );
    return false;
  }
  // Stop the old launch as a whole (npm → concurrently → tsx/vite), so nothing respawns it. Only when
  // every process in that job runs from this folder and it is not our own job; otherwise just the holder.
  const ownPgid = pgidOf(process.pid);
  for (const pid of pids) {
    const pgid = pgidOf(pid);
    const members = pgid ? groupMembers(pgid) : [];
    const wholeJob =
      pgid > 1 && pgid !== ownPgid && members.length > 0 && members.every((m) => cwdOf(m) === ROOT);
    console.log(
      `[free-port] Stopping the older Pixel Office on port ${port} (${label}, PID ${pid}${wholeJob ? `, job ${pgid}` : ''}).`,
    );
    try {
      process.kill(wholeJob ? -pgid : pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
  for (let i = 0; i < 40; i++) {
    await sleep(200);
    if (await isFree(port)) return true;
  }
  for (const pid of listeners(port).filter(isOurs))
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  await sleep(500);
  if (await isFree(port)) return true;
  console.error(`[free-port] Port ${port} (${label}) is still in use after stopping the old server.`);
  return false;
}

if (process.platform === 'win32') process.exit(0); // lsof/ps are not available; the server reports it.
let ok = true;
for (const [label, port] of ports) if (!(await freePort(label, port))) ok = false;
process.exit(ok ? 0 : 1);
