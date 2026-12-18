import { spawn, type ChildProcess } from 'node:child_process';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';

function listening(port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(1000);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('Local engine connection timed out.')); });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED') resolve(false);
      else reject(error);
    });
  });
}

/** Own only the child started by this office. An existing desktop or CLI service stays independent. */
export class HeadlessEngine {
  private child?: ChildProcess;
  private closed = false;

  async ensure(file: string, prefix: string[], port: number, env: NodeJS.ProcessEnv, timeout: number, dataDir?: string) {
    if (await listening(port)) return;
    if (this.closed) throw new Error('Office is shutting down.');
    if (this.child) throw new Error('The local engine is already starting.');
    const args = [...prefix, 'serve', '--port', String(port), '--local', '--no-open', '--no-pair'];
    if (dataDir) args.push('--data-dir', dataDir);
    const child = spawn(file, args, { env, cwd: tmpdir(), stdio: 'ignore' });
    this.child = child;
    let error: Error | undefined;
    child.once('error', (e) => { error = e; });
    child.once('close', () => { if (this.child === child) this.child = undefined; });
    const deadline = Date.now() + timeout;
    try {
      while (Date.now() < deadline && !this.closed) {
        if (error) throw error;
        if (child.exitCode !== null || child.signalCode !== null) throw new Error('Headless OpenMausBot exited during startup.');
        if (await listening(port)) return;
        await wait(200);
      }
      throw new Error('Headless OpenMausBot did not start in time. Start the local service and reconnect.');
    } catch (e) {
      child.kill();
      throw e;
    }
  }

  close() {
    this.closed = true;
    this.child?.kill();
  }
}
