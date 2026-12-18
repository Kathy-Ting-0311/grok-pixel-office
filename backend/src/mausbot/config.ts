// Loads .env once (side effect of the existing config module), so this file follows the same rules.
import '../config';
import { existsSync } from 'node:fs';

/**
 * OpenMausBot Live Control settings. Everything is off unless ENABLE_MAUSBOT_LIVE_CONTROL is exactly "true".
 * Server-only: never serialise this object to a client.
 */
export type MausbotConfig = {
  enabled: boolean;
  /** Absolute path to the openmausbot CLI entry. Empty = not configured (Live Control stays unavailable). */
  cliPath: string;
  /** The harness port the CLI talks to (`OMB_PORT`). */
  port: number;
  /** MAUSBOT_AGENT_MAP override: "<realBotId>:<rosterId>,…". */
  agentMap: string;
  /** Poll interval for the conversation open in the UI. */
  pollActiveMs: number;
  /** Gap between round-robin polls of the other conversations (one per gap). */
  pollIdleMs: number;
  discoveryMs: number;
  /** How often the model catalog (`models --json`) is re-read, so engine changes in OpenMausBot show up. */
  modelsMs: number;
  timeoutMs: number;
  maxFailures: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  /** MAUSBOT_AUTO_RECONNECT, default true: after `off-error`, reconnect once OpenMausBot answers again. */
  autoReconnect?: boolean;
  /** MAUSBOT_RECOVER_MS (5 s–10 min, default 15 s): how often the recovery probe checks `/api/health`. */
  recoverMs?: number;
  /** Messages read the first time a conversation is synced (1–500). */
  initialLimit: number;
  /** Start the opted-in office paused only when explicitly configured. */
  startPaused: boolean;
  headless?: boolean;
  headlessDataDir?: string;
  /** MAUSBOT_SEND_ENABLED, default true: OpenMausBot accepts direct sends. */
  sendEnabled: boolean;
  /** Live events (`openmausbot events`) push changes at once; polling stays as the fallback. */
  eventsEnabled?: boolean;
  /** Rename bots that share a name (team files address bots by name). Default on. */
  uniqueNames?: boolean;
  /** MAUSBOT_HTTP, default true: OpenMausBot's local HTTP API for room changes the CLI cannot make. */
  httpEnabled?: boolean;
  /** MAUSBOT_ARTIFACT_SYNC, default true: sync finished turns and their files into Results (official `export`). */
  artifactSync: boolean;
};

const num = (v: string | undefined, d: number) =>
  v !== undefined && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : d;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.trunc(v)));

/** The CLI shipped inside the macOS desktop app; used when MAUSBOT_CLI_PATH is not set. */
const DEFAULT_CLI = '/Applications/OpenMausBot.app/Contents/Resources/server/openmausbot.js';

export function loadMausbotConfig(env: NodeJS.ProcessEnv = process.env): MausbotConfig {
  const cliPath = env.MAUSBOT_CLI_PATH?.trim() ?? '';
  return {
    enabled: env.ENABLE_MAUSBOT_LIVE_CONTROL?.trim().toLowerCase() === 'true',
    cliPath: cliPath || (existsSync(DEFAULT_CLI) ? DEFAULT_CLI : ''),
    port: clamp(num(env.MAUSBOT_PORT, 8799), 1, 65535),
    agentMap: env.MAUSBOT_AGENT_MAP?.trim() ?? '',
    pollActiveMs: clamp(num(env.MAUSBOT_POLL_ACTIVE_MS, 10000), 3000, 600000),
    pollIdleMs: clamp(num(env.MAUSBOT_POLL_IDLE_MS, 15000), 5000, 600000),
    discoveryMs: clamp(num(env.MAUSBOT_DISCOVERY_MS, 30000), 30000, 3600000),
    modelsMs: clamp(num(env.MAUSBOT_MODELS_MS, 60000), 15000, 3600000),
    timeoutMs: clamp(num(env.MAUSBOT_CLI_TIMEOUT_MS, 15000), 2000, 120000),
    maxFailures: clamp(num(env.MAUSBOT_MAX_FAILURES, 3), 1, 20),
    backoffBaseMs: 2000,
    backoffMaxMs: 120000,
    autoReconnect: env.MAUSBOT_AUTO_RECONNECT?.trim().toLowerCase() !== 'false',
    recoverMs: clamp(num(env.MAUSBOT_RECOVER_MS, 15000), 5000, 600000),
    initialLimit: clamp(num(env.MAUSBOT_INITIAL_LIMIT, 50), 1, 500),
    headless: env.MAUSBOT_HEADLESS === 'true',
    headlessDataDir: env.MAUSBOT_HEADLESS_DATA_DIR,
    startPaused: env.MAUSBOT_START_PAUSED?.trim().toLowerCase() === 'true',
    sendEnabled: env.MAUSBOT_SEND_ENABLED?.trim().toLowerCase() !== 'false',
    eventsEnabled: env.MAUSBOT_EVENTS?.trim().toLowerCase() !== 'false',
    uniqueNames: env.MAUSBOT_UNIQUE_NAMES?.trim().toLowerCase() !== 'false',
    httpEnabled: env.MAUSBOT_HTTP?.trim().toLowerCase() !== 'false',
    artifactSync: env.MAUSBOT_ARTIFACT_SYNC?.trim().toLowerCase() !== 'false',
  };
}
