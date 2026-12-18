// DNS-rebinding guard: a page on another site can point its own hostname at 127.0.0.1, but the browser then
// still sends that hostname in the Host header. Only local Host values and explicitly configured public
// hostnames are accepted on guarded paths.

/** Paths that carry live office events, OpenMausBot transcripts, results or files. */
export const HOST_GUARDED_PREFIXES = [
  '/api/stream',
  '/api/live-control',
  '/api/artifacts',
  '/api/results',
  '/api/session',
  '/api/settings',
  '/api/templates',
];

/** `127.0.0.1:<digits>` or `localhost:<digits>` (case-insensitive). Anything else, including IPv6, is rejected. */
export function isLocalHost(host: unknown): boolean {
  return typeof host === 'string' && /^(127\.0\.0\.1|localhost):\d{1,5}$/i.test(host);
}

/** A DNS hostname, optionally with a port: `office.example.com` or `office.example.com:8443`. */
const PUBLIC_HOST =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?::\d{1,5})?$/i;

/**
 * `OFFICE_PUBLIC_HOST` → the exact hostnames a reverse proxy (Cloudflare Tunnel, Tailscale Serve) may send.
 * Comma-separated, case-insensitive, optional ports. Wildcards, schemes and paths are refused: an allowlist
 * that can be widened by a DNS name someone else controls would defeat the rebinding guard.
 */
export function parsePublicHosts(value: string | undefined): string[] {
  return [
    ...new Set(
      (value ?? '')
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter((h) => PUBLIC_HOST.test(h)),
    ),
  ];
}

/**
 * True for a loopback Host (unchanged local behaviour) or one of the configured public hostnames.
 * Ports are ignored when comparing, because an HTTPS proxy usually forwards the default port implicitly.
 */
export function isAllowedHost(host: unknown, publicHosts: readonly string[] = []): boolean {
  if (isLocalHost(host)) return true;
  if (typeof host !== 'string') return false;
  const name = host.toLowerCase().replace(/:\d{1,5}$/, '');
  return name.length > 0 && publicHosts.some((h) => h.replace(/:\d{1,5}$/, '') === name);
}

export const hostGuarded = (url: string) => HOST_GUARDED_PREFIXES.some((p) => url.startsWith(p));
