import { scrub } from './cli';

/**
 * OpenMausBot's own HTTP API, for the room changes its CLI cannot make (rename a room, set its responder
 * back to automatic, delete a room by id). This complements the CLI and does not replace it.
 *
 * Authentication is unchanged: these are the same local requests the `openmausbot` CLI and its MCP server
 * make (`http://127.0.0.1:<OMB_PORT>`, no browser Origin, no token). OpenMausBot grants them its local
 * scopes. A server that refuses them (a shared "service" server, a remote one, a desktop that requires
 * pairing) answers 401/403. The office then records the capability as unavailable and keeps the CLI path.
 * Nothing here reads or writes OpenMausBot's files.
 *
 * Checked against OpenMausBot 0.1.200: `PATCH /api/groups/:id` (`name`, `bulletin`, `memberIds`,
 * `section`, `defaultResponder` incl. `{kind:"auto"}`) and `DELETE /api/groups/:id`.
 */

export type HttpCapability = {
  state: 'off' | 'unknown' | 'ok' | 'unavailable';
  reason?: string;
  version?: string;
  /** Room writes (rename, responder reset, delete by id) answered as allowed at least once, or not yet tried. */
  roomWrites: 'unknown' | 'ok' | 'refused' | 'unsupported';
};

export type HttpResult<T> = { ok: true; status: number; body: T } | { ok: false; status: number; error: string; unknown?: boolean };

type Fetch = typeof fetch;

/** Lowest version whose room routes were checked. Older servers fall back to the CLI. */
const CHECKED = [0, 1, 200];
const atLeast = (v: string) => {
  const p = v.split(/[.-]/).slice(0, 3).map((x) => parseInt(x, 10));
  for (let i = 0; i < 3; i++) if ((p[i] ?? 0) !== CHECKED[i]) return (p[i] ?? 0) > CHECKED[i];
  return true;
};

export function createHttpApi(opts: { port: number; enabled: boolean; fetch?: Fetch; timeoutMs?: number }) {
  const f = opts.fetch ?? fetch;
  const base = `http://127.0.0.1:${opts.port}`;
  const timeout = opts.timeoutMs ?? 15_000;
  const cap: HttpCapability = opts.enabled ? { state: 'unknown', roomWrites: 'unknown' } : { state: 'off', reason: 'MAUSBOT_HTTP=false.', roomWrites: 'unknown' };

  async function call<T>(method: string, path: string, body?: unknown): Promise<HttpResult<T>> {
    let r: Response;
    try {
      r = await f(`${base}${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
        headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (err) {
      const timedOut = (err as { name?: string })?.name === 'TimeoutError';
      // A timed-out write may or may not have been applied: the caller reads back, never retries.
      return { ok: false, status: 0, unknown: timedOut, error: timedOut ? 'OpenMausBot did not answer in time.' : 'OpenMausBot is not reachable over HTTP.' };
    }
    const doc = (await r.json().catch(() => ({}))) as T & { error?: unknown };
    if (r.ok) return { ok: true, status: r.status, body: doc };
    return { ok: false, status: r.status, error: scrub(typeof doc?.error === 'string' ? doc.error : `HTTP ${r.status}`, 400) };
  }

  /** `GET /api/health`: is this OpenMausBot, which version. Cheap; run at start and on reconnect. */
  async function detect(): Promise<HttpCapability> {
    if (cap.state === 'off') return { ...cap };
    const r = await call<{ app?: unknown; version?: unknown }>('GET', '/api/health');
    if (!r.ok) Object.assign(cap, { state: 'unavailable', reason: r.error });
    else if (r.body.app !== 'openmausbot') Object.assign(cap, { state: 'unavailable', reason: 'The server on this port is not OpenMausBot.' });
    else {
      const version = typeof r.body.version === 'string' ? r.body.version : '';
      cap.version = version;
      if (!version || !atLeast(version)) Object.assign(cap, { state: 'unavailable', reason: `OpenMausBot ${version || '(unknown version)'} is older than the checked API (0.1.200).` });
      else Object.assign(cap, { state: 'ok', reason: undefined });
    }
    return { ...cap };
  }

  /** Records what a write answered, so later requests and the UI know whether room writes work here. */
  function note(r: HttpResult<unknown>) {
    if (r.ok) cap.roomWrites = 'ok';
    else if (r.status === 401 || r.status === 403) Object.assign(cap, { roomWrites: 'refused', reason: `OpenMausBot refused the office's room changes: ${r.error}` });
    else if (r.status === 404 && /no such room/i.test(r.error) === false) cap.roomWrites = 'unsupported';
    return r;
  }

  const usable = () => cap.state === 'ok' && cap.roomWrites !== 'refused' && cap.roomWrites !== 'unsupported';

  /**
   * Is an OpenMausBot server answering on the port right now? A cheap `GET /api/health` with a short timeout,
   * independent of MAUSBOT_HTTP, used only to decide when Live Control may reconnect after an outage.
   */
  async function ping(): Promise<boolean> {
    try {
      const r = await f(`${base}/api/health`, { redirect: 'error', signal: AbortSignal.timeout(Math.min(timeout, 3000)) });
      if (!r.ok) return false;
      const doc = (await r.json().catch(() => undefined)) as { app?: unknown } | undefined;
      return doc?.app === 'openmausbot';
    } catch {
      return false;
    }
  }

  return {
    detect,
    ping,
    capability: (): HttpCapability => ({ ...cap }),
    /** True when room writes may go over HTTP (detected, not refused). */
    roomWritesUsable: usable,
    async patchGroup(id: string, patch: Record<string, unknown>) {
      if (!/^[\w-]{1,128}$/.test(id)) return { ok: false as const, status: 400, error: 'Room id is malformed.' };
      return note(await call<{ group?: unknown }>('PATCH', `/api/groups/${encodeURIComponent(id)}`, patch));
    },
    async deleteGroup(id: string) {
      if (!/^[\w-]{1,128}$/.test(id)) return { ok: false as const, status: 400, error: 'Room id is malformed.' };
      return note(await call<{ ok?: boolean }>('DELETE', `/api/groups/${encodeURIComponent(id)}`));
    },
  };
}

export type HttpApi = ReturnType<typeof createHttpApi>;
