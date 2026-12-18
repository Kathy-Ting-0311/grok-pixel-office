# Remote access

The office is a **localhost application**. It runs a Fastify server, spawns the local `openmausbot`
CLI, reads OpenMausBot's local harness on `127.0.0.1:8799`, and keeps SQLite and files under `data/`.
There are two supported ways to reach it from another device:

- **Cloudflare Tunnel + Access** — a public HTTPS URL, protected by Cloudflare Access (email, Google,
  GitHub, …). Best when you want to open the office from any browser.
- **Tailscale Serve** — a private HTTPS URL reachable only from devices in your tailnet. No public
  exposure, no domain needed.

Both keep the app and OpenMausBot on the machine that runs them. Only the authenticated proxy is on
the internet.

> **Do not host the backend on Vercel, Netlify or a serverless platform.** The app needs a long-lived
> process, a writable filesystem, SSE and a local `openmausbot` CLI. See
> [Why not a cloud container](#why-not-a-cloud-container).

## Prerequisites

- Node.js 24+ and the office running locally: `npm start` → <http://127.0.0.1:4319>.
- OpenMausBot running, Live Control configured (`.env`), and the office showing your bots. If
  OpenMausBot is not running, remote access only shows an empty office.
- The machine kept awake: **sleep stops both the office and OpenMausBot**. On macOS, `caffeinate -s`
  (on power) plus Energy settings that prevent sleep; closing the lid still sleeps unless the Mac is
  in clamshell mode with power and a display.
- A backup of `data/` (SQLite database, results and stored files). Remote access does not change how
  data is stored.

Start order: **OpenMausBot → `npm start` → tunnel**. On the Mac, `npm start` builds and serves the
whole app on `127.0.0.1:4319`; the tunnel never needs to bind a public port itself.

## Option A — Cloudflare Tunnel + Access

Requires a domain whose DNS is managed by Cloudflare (the free plan is enough). Access is what makes
this safe: without it, the URL would expose bot control to anyone who finds it.

### 1. Install and authorise cloudflared

```sh
brew install cloudflared
cloudflared tunnel login          # opens a browser; pick the zone
```

### 2. Create the tunnel

```sh
cloudflared tunnel create pixel-office
```

Note the tunnel UUID it prints. The command writes credentials to
`~/.cloudflared/<UUID>.json` — treat that file as a secret.

### 3. Configure the ingress

Create `~/.cloudflared/config.yml`:

```yaml
tunnel: <TUNNEL_UUID>
credentials-file: /Users/<you>/.cloudflared/<TUNNEL_UUID>.json
ingress:
  - hostname: office.example.com
    service: http://127.0.0.1:4319
  - service: http_status:404
```

The public hostname is forwarded as the `Host` header, which the office accepts only when it is
listed in `OFFICE_PUBLIC_HOST` (next step). If you prefer not to list it, add
`originRequest: { httpHostHeader: "127.0.0.1:4319" }` to the first rule instead — the app then sees a
loopback `Host`, but it cannot set the cookie's `Secure` flag automatically.

### 4. Tell the office about the hostname

In `.env` (same folder as `package.json`):

```sh
OFFICE_PUBLIC_HOST=office.example.com
```

Comma-separate several exact hostnames. No scheme, path or wildcard. Requests through the public
hostname then get a `Secure` session cookie (loopback stays non-Secure so `npm run dev` still works);
do not set `OFFICE_COOKIE_SECURE=false` on HTTPS.

Restart the office so the setting is read:

```sh
npm start
```

### 5. Put Access in front **before** publishing DNS

In the Cloudflare dashboard: **Zero Trust → Access → Applications → Add an application → Self-hosted**.

- Application name: `Pixel Office`
- Application domain: `office.example.com` (leave the path empty)
- Policy: **Allow**, Include → **Emails** → your address (add every address that should have access)
- Login method: One-time PIN, or an identity provider you already use
- Session duration: e.g. `24 hours`

Save. Do not add a public DNS record before this policy exists.

### 6. Route DNS and start the tunnel

```sh
cloudflared tunnel route dns pixel-office office.example.com
cloudflared tunnel run pixel-office          # test in the foreground
```

For an always-on service on macOS, install the **launch agent** (no `sudo`; it uses
`~/.cloudflared/` and starts at login):

```sh
cloudflared service install
launchctl list | grep -i cloudflare
```

To start it before login instead, use `sudo cloudflared service install`, which runs as a launch
daemon and reads `/etc/cloudflared/` — copy `config.yml` and the `<UUID>.json` credentials there.
Use one or the other, not both (two connectors would show up in the dashboard).

### 7. Verify

```sh
curl -I https://office.example.com
# 302 to <your-team>.cloudflareaccess.com/... proves Access is in front.
```

Then, in a browser:

1. You are asked to log in through Access; after the code/e-mail, the office loads.
2. The Team list shows your bots and the connection state is not **OFFLINE**.
3. Open a bot's chat, send a message, stop a turn — the same actions as on localhost.
4. DevTools → Application → Cookies → `po_session` is `Secure`, `HttpOnly`, `SameSite=Strict`.

If you see `403 Forbidden host.`, the `Host` the tunnel sends does not match `OFFICE_PUBLIC_HOST`
(exact name, no scheme, office restarted). If the page loads but shows **OFFLINE**, check the tunnel
and the Access session; an expired Access session blocks the SSE stream until you reload.

### Named Tunnel routed to Vite

The `mausdemo.office-kat.uk` route uses `http://127.0.0.1:5173` as its origin. Keep Cloudflare Access
on the entire hostname, including `/api` and the Vite HMR WebSocket. Vite forwards `/api` with the
original `Host` header, so guarded API routes also require `mausdemo.office-kat.uk` in the backend's
`OFFICE_PUBLIC_HOST`. Office events use SSE at `/api/stream`.

Access is the authentication for the whole hostname; the backend adds its Host allowlist and, for
`/api/results` and `/api/artifacts`, the `po_session` cookie (Secure on this hostname). `OFFICE_TOKEN`
is no longer read by the backend.

**`LIVE · OFF-ERROR` with every bot "Status unavailable" (2026-12-18).** Local and remote showed the
same state, so the tunnel, proxy and Access were not involved: the OpenMausBot desktop app had quit to
install an auto-update (ShipIt log, 0.1.201 → 0.1.210) and was not reopened, so nothing listened on
`127.0.0.1:8799`. After 3 failed reads Live Control turned itself off and, before this fix, stayed off
until Reconnect. It now probes `/api/health` every 15 s while `off-error` and reconnects when the app
answers (`MAUSBOT_AUTO_RECONNECT`, `MAUSBOT_RECOVER_MS`). With `MAUSBOT_HEADLESS=false` the app must be
running; reopen it after an update. Check with `lsof -nP -iTCP:8799 -sTCP:LISTEN`.

An isolated smoke test verified the frontend, API proxy, SSE snapshot, HMR WebSocket upgrade, and
rejection of an unlisted hostname. The public frontend, sampled API routes, SSE, and WebSocket upgrade
redirected unauthenticated requests to Cloudflare Access. Authenticated tunnel delivery remains
unverified. During the check, port 5173 had no listener and the running backend returned 403 for the
public hostname on `/api/session`.

## Option B — Tailscale Serve (private)

Use this when you do not want a public URL. Tailscale authenticates devices and users; only your
tailnet can reach the office.

Install Tailscale on the Mac and on every client device, signed in to the same tailnet.

```sh
# On the Mac, with the office listening on 127.0.0.1:4319:
tailscale serve --bg 4319
tailscale serve status
```

The status shows the URL, typically `https://<machine>.<tailnet>.ts.net`. Put that exact hostname in
`.env`:

```sh
OFFICE_PUBLIC_HOST=<machine>.<tailnet>.ts.net
```

Restart `npm start`, then open the URL from a tailnet device. Tailscale Serve forwards the tailnet
hostname as `Host`, which is why the allowlist entry is required.

Stop sharing with `tailscale serve reset`. Do **not** use `tailscale funnel` for this app: Funnel is
public, and the office has no login of its own.

## Why not a cloud container

A Fly.io / Railway / Render / VPS container can run the Fastify process, but Live Control would be
dead on arrival:

- `backend/src/mausbot/cli.ts` spawns the `openmausbot` CLI as a local child process. A container
  does not have it, and even if the npm CLI were installed there it would talk to the harness at
  `127.0.0.1:8799` — which lives on your Mac.
- `backend/src/mausbot/http.ts` and `headless.ts` also hardcode `127.0.0.1`, so tunnelling only the
  harness port is not enough for the CLI path.
- SQLite (`node:sqlite`) and `data/` need a persistent volume and a single writer; serverless
  filesystems are read-only or ephemeral.
- There is no user login in the app. You would need to add authentication as well.

Making that work means building an authenticated "run this allowlisted CLI command" bridge on the
Mac, changing the harness HTTP base URL, adding a volume, and still keeping the Mac awake because
OpenMausBot is a desktop app. Tunnelling the office itself is smaller and safer.

## Operating notes

- **Restart = new session.** The session secret is generated at every boot; open pages must be
  reloaded after a restart (`401 Session expired` until then).
- **Backups.** Stop the office and copy `data/` (or back up the SQLite database and
  `data/workspace/`, `data/results/`). Never expose `data/` through the tunnel.
- **Updates.** Stop the office, `npm install`, `npm run check`, `npm start`; the tunnel can stay up.
- **Secrets.** `~/.cloudflared/*.json` and the tunnel token are credentials. Do not commit them; do
  not share the Access policy more widely than needed. Anyone past Access can send, stop and delete
  bots, so keep the policy to your own identity and use an IdP with MFA.
- **What the proxy can see.** Cloudflare terminates TLS, so Cloudflare can see the traffic. If that
  is not acceptable, use Tailscale (WireGuard end-to-end) instead.
- **Limits.** Uploads are up to 5 files × 25 MB; a tunnel or Access plan must allow that body size.
  The app sends an SSE ping every 15 s, so idle proxies keep the stream open.
- **Localhost still works.** `OFFICE_PUBLIC_HOST` only adds hostnames; loopback requests behave
  exactly as before.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `403 Forbidden host.` | `OFFICE_PUBLIC_HOST` exactly matches the browser URL's host (no `https://`, no trailing slash), and the office was restarted. |
| `401 Session expired. Reload the office.` | The office restarted; reload the page. |
| Page is **OFFLINE**, Actions still local | Tunnel down, Access session expired, or SSE blocked. Reload, then `curl https://<host>/api/health`. |
| Access login loop | Cookie blocked for the domain, wrong application domain/path, or system clock skew. |
| `EADDRINUSE` | Another office is on 4319; `npm start` runs `scripts/free-port.mjs` and stops one started from this folder. |
| Tunnel starts but 502 | The office is not listening on `127.0.0.1:4319`; start it before the tunnel. |
