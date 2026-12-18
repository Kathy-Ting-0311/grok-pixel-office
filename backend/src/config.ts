import { existsSync } from 'node:fs';

// Load .env once (Node's built-in loader; no dependency). Values already in the
// environment win, so tests and shells can override anything.
if (existsSync('.env')) {
  const before = { ...process.env };
  process.loadEnvFile('.env');
  Object.assign(process.env, before);
}

const num = (v: string | undefined, d: number) =>
  v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d;

export type OfficeConfig = {
  /** Results kept on disk by default (pinned ones are never removed). */
  resultsKeep: number;
};

export function loadOfficeConfig(env: NodeJS.ProcessEnv = process.env): OfficeConfig {
  return {
    resultsKeep: Math.min(100000, Math.max(10, num(env.RESULTS_KEEP, 500))),
  };
}

/** Removes anything token- or key-shaped from text that may reach a log or the browser. */
export const redact = (text: string) =>
  text
    .replace(/xai-[A-Za-z0-9]{20,}/g, '[redacted]')
    .replace(/\b(Bearer|token|key|secret|cookie)\b[=: ]+\S+/gi, '$1 [redacted]')
    .replace(/[A-Za-z0-9+/_-]{48,}={0,2}/g, '[redacted]');
