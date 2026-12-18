import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeStubCli } from '../fixtures/mausbot/stubCli';
import type { StubState } from '../fixtures/mausbot/fixtures';

/** Ports kept apart from the default webServer (4339/5193) so the flag-on suite is isolated. */
export const MAUSBOT_BACKEND = 'http://127.0.0.1:4349';
export const MAUSBOT_BASE = 'http://127.0.0.1:5203';

/** Starts a backend (flag on, stub CLI) + Vite, waits for both, and returns a stop() that tears them down. */
export async function startMausbotServer(initial: StubState) {
  const stub = makeStubCli(initial);
  const root = process.cwd();
  const backend = spawn(
    process.execPath,
    [join(root, 'node_modules/tsx/dist/cli.mjs'), 'backend/src/index.ts'],
    {
      env: {
        ...process.env,
        OFFICE_DATABASE: ':memory:',
        OFFICE_PORT: '4349',
        OFFICE_RESULTS_DIR: ':memory:',
        ENABLE_MAUSBOT_LIVE_CONTROL: 'true',
        MAUSBOT_CLI_PATH: stub.cliPath,
        MAUSBOT_PORT: '8899',
        MAUSBOT_POLL_ACTIVE_MS: '3000',
        MAUSBOT_POLL_IDLE_MS: '5000',
        MAUSBOT_HEADLESS: 'false',
        MAUSBOT_START_PAUSED: 'true',
        // The shortest allowed catalog re-read, so the auto-update test stays quick.
        MAUSBOT_MODELS_MS: '15000',
      },
      stdio: 'ignore',
    },
  );
  const vite = spawn(
    process.execPath,
    [join(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1'],
    {
      env: { ...process.env, OFFICE_FRONTEND_PORT: '5203', OFFICE_PORT: '4349' },
      stdio: 'ignore',
    },
  );

  const ready = async (url: string, tries = 80) => {
    for (let i = 0; i < tries; i++) {
      try {
        const r = await fetch(url);
        if (r.ok) return;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('server not ready: ' + url);
  };
  await ready(`${MAUSBOT_BACKEND}/api/health`);
  await ready(`${MAUSBOT_BASE}/`);

  return {
    stub,
    /** The stub workspace as the CLI sees it now. */
    state: () => JSON.parse(readFileSync(join(stub.dir, 'state.json'), 'utf8')) as StubState,
    /** Waits for the adapter to finish starting, then resumes it (so discovery syncs the stub bots). */
    resume: async () => {
      for (let i = 0; i < 40; i++) {
        try {
          const r = await fetch(`${MAUSBOT_BACKEND}/api/live-control/status`);
          if (r.ok) {
            const d = (await r.json()) as { state?: string };
            if (d.state !== 'starting') break;
          }
        } catch {
          /* not ready yet */
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      await fetch(`${MAUSBOT_BACKEND}/api/live-control/resume`, { method: 'POST' });
    },
    stop: async () => {
      backend.kill('SIGTERM');
      vite.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 400));
      backend.kill('SIGKILL');
      vite.kill('SIGKILL');
      stub.cleanup();
    },
  };
}
