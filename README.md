# Pixel Office — OpenMausBot 3D Pixel Office

[Try the live demo](https://mausdemo.office-kat.uk/)

An isometric, voxel/pixel-art office where your **OpenMausBot** bots live and work. The office
shows each bot's real conversation, lets you chat with it (text, images and files), and keeps
every finished task with its files in **Results**. Everything runs locally on 127.0.0.1.

Removed (2026-12-05): the xAI Grok API task queue and chat, Simulation Mode and fictional
activity, Historical Replay, demo meetings and Grok Desktop tracking. Old records are backed up,
not deleted — see [Legacy cleanup](#legacy-cleanup).

![Live office](docs/images/live.png)

## Live chat with OpenMausBot

Set `ENABLE_MAUSBOT_LIVE_CONTROL=true` in `.env` and start the office. Select a bot in the Team
list to open its real conversation (read through the official `openmausbot` CLI). You can send a
message, stop the current turn, change the model, and:

- **Send images and files.** Paste an image (Cmd+V / Ctrl+V), drag files onto the chat, use the
  paperclip, or pick a file you already have from Results. Up to 5 files of 25 MB each: images
  (PNG, JPEG, GIF, WebP, SVG), PDF, DOCX, XLSX, PPTX, TXT, Markdown, CSV/JSON, code and ZIP. Each
  file is checked (extension allowlist + content signature) and stored in the office workspace,
  then sent with `openmausbot send --message-file` as an attachment tag the bot's engine opens
  with its Read tool. If the bot's engine reports it cannot take images, the office says so and
  does not send.
- **See what the bot makes.** Images the bot attaches render in the chat (no file paths), with
  fullscreen view, download and **Copy image** (the real image, as PNG). Other files show as cards
  with type, size, download and a preview (PDF, text, Markdown, code, CSV/JSON, DOCX/PPTX/XLSX text,
  ZIP listing).
- While a bot works, the chat shows the four bouncing dots; tool activity, commands and reasoning
  are never shown.

`MAUSBOT_HEADLESS=true` lets the office start the installed CLI in local headless mode when no
engine is listening. **Settings → Connections** offers Pause, Resume and Reconnect.

## Quick Create (+)

The **+** at the top right of the left dashboard (or **Cmd/Ctrl+N**; **N** also works, since Chrome
keeps Cmd+N) opens **New Chat, New Bot, New Group Chat, New Department, Templates, Import**. Bots,
departments (OpenMausBot teams) and group chats (OpenMausBot rooms) are created in OpenMausBot through
its CLI and read back; new bots get a character and a desk, and a department linked to an office room
seats its bots there. The Team list is grouped by department, searchable and collapsible. Details,
evidence and what OpenMausBot cannot do (rename or delete a team, take a bot out of a team):
[QUICK-CREATE.md](docs/openmausbot-integration/QUICK-CREATE.md).

## Sync with OpenMausBot

OpenMausBot is the source of truth. Changes made there reach the office within seconds through its
live event stream; edits made in the office are written with the CLI, checked, and read back. Bot
settings (name, role, department, model, system prompt, computer, skills to add) are edited in the
bot's profile; bots and group chats can be deleted; drag a bot onto a department to move it. Furniture,
desks, avatars, bot order and profile notes stay in the office. Details and what OpenMausBot cannot do:
[SYNC.md](docs/openmausbot-integration/SYNC.md).

## Chat commands and mentions

Type `/` in a chat for commands (`/task`, `/status`, `/stop`, `/model`, `/new`, …), and `@` in a group
chat to mention members (`@all` for everyone). Commands run real actions; mentions are routed by
OpenMausBot to the bots' ids. See [COMMANDS.md](docs/openmausbot-integration/COMMANDS.md).

## Results

Every turn you send to a bot becomes one Result: the request, the final reply, the status
(running → done / failed / cancelled) and the files the bot attached. When OpenMausBot closes a
turn (its digest message), the office runs the official `openmausbot export --task` into a private
temp folder, stores the bot's files once and updates the Result; the temp folder is then removed.

- Stable references: a Result is keyed by bot id + task id + request message id; a file by
  bot/task/message/name. Re-syncing never duplicates. Deleting a Result (or file) is remembered,
  so a later sync does not bring it back. Pinned results are kept past *Keep last N*.
- Images the bot only *read* (your own uploads) are not counted as its output.
- The board (toolbar **Results**, with an unread count): search, bot / status / type / date
  filters, list or grid view (grid shows image thumbnails), detail with request, reply and files,
  Copy, Download (.md), Pin, Delete, **Sync** now, Export all as `.md` or `.zip`.
- Data: `data/results/` (records) and `data/workspace/artifacts/` (files, `index.json`). Both
  persist across restarts. `MAUSBOT_ARTIFACT_SYNC=false` turns the export sync off.

## Security

- The server listens on 127.0.0.1 only and rejects any other `Host` header, except an exact public
  hostname listed in `OFFICE_PUBLIC_HOST`.
- `/api/artifacts` and `/api/results` need the per-boot session cookie the page gets from
  `/api/session` (HttpOnly, SameSite=Strict, `Secure` on a public host, refused for cross-site
  requests).
- Remote access is opt-in and assumes an authenticating proxy (Cloudflare Access or Tailscale) in
  front; the office has no login of its own. See [docs/deployment/remote-access.md](docs/deployment/remote-access.md).
- Files are served **only by id** from the workspace: the id is validated, symlinks are refused and
  the real path must stay inside `data/workspace/artifacts/`. Responses carry `nosniff`, a sandbox
  CSP and `Cross-Origin-Resource-Policy: same-origin`; only images and PDFs open inline, everything
  else downloads. SVG is cleaned of scripts and event handlers.
- The office never reads arbitrary local paths, OpenMausBot's private data or credential stores.
  Files reach the office only through the official CLI export.

## Run

Requires Node.js 24+ (uses the built-in `node:sqlite`).

```sh
npm install        # first time only
npm run dev        # API on 127.0.0.1:4319 + Vite on 127.0.0.1:5173
```

Open http://127.0.0.1:5173. Other ports:

```sh
OFFICE_PORT=4329 OFFICE_FRONTEND_PORT=5183 npm run dev
```

One command for the full app: `npm start` (builds, then serves everything on http://127.0.0.1:4319).

**Starting it twice.** `npm run dev` and `npm start` first run `scripts/free-port.mjs`. If an older
Pixel Office started from this folder still holds the port (another terminal, the app's preview), it
is stopped first, so the new launch never fails with `EADDRINUSE`. A port held by any other program
is left alone; the script names it and suggests other ports. Set `OFFICE_KEEP_RUNNING=1` to keep the
old one running and only report.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OFFICE_PORT` | 4319 | Backend (and production) port |
| `OFFICE_FRONTEND_PORT` | 5173 | Vite dev port |
| `OFFICE_DATABASE` | `data/office.db` | SQLite file (`:memory:` for tests) |
| `OFFICE_RESULTS_DIR` | `data/results` | Result records |
| `OFFICE_WORKSPACE_DIR` | `data/workspace` | Stored files (artifacts) |
| `OFFICE_CACHE_DIR` | — | Pre-authorise a local event folder (operator opt-in) |
| `OFFICE_PUBLIC_HOST` | — | Exact public hostname(s) accepted by the Host guard (remote access) |
| `OFFICE_COOKIE_SECURE` | on with `OFFICE_PUBLIC_HOST` | Add `Secure` to the session cookie |

If the backend is not reachable, the feed shows **OFFLINE** and the page reconnects on its own.

**Remote access.** To open the office from another device, keep it running on the machine with
OpenMausBot and publish `127.0.0.1:4319` through Cloudflare Tunnel + Access (public HTTPS URL with a
login) or Tailscale Serve (private tailnet). Vercel/serverless hosting does not work: see
[docs/deployment/remote-access.md](docs/deployment/remote-access.md) for both setups, the security
notes and troubleshooting.

**Offline demo build.** The [demo build guide](docs/deployment/public-demo.md) describes how to
preview the office with fictional bots and tasks.

## What you can do

- **Watch** bots work at their desks, think, walk and take breaks. Click a bot for its profile,
  conversation and style; double-click to follow.
- **Build** (`B`): place furniture from a searchable catalog (click or drag onto the
  floor), move by dragging, rotate (`R`), delete, paint floors, paint/create rooms,
  add walls / glass / windows / doors / partitions, expand or shrink the office on
  any side, undo/redo, save/load named layouts, export/import JSON, reset. Every edit
  is validated: no overlaps, nothing outside the office, no furniture through walls,
  and routes to the entrance, every assigned desk and every room stay open.
- **Style** each bot: hair, colours, skin, outfit, glasses, hats, accessories,
  expression, idle animation, with a live 3D preview. Cosmetic only.
- **Goals**: cosmetic XP, coins, office level, unlockable furniture/accessories and
  achievements.
- **Settings** in six tabs: General, Connections, Models & Harness, Graphics, Environment
  (seasons, day/night, weather — decorative), Storage & Artifacts.
- **Sound**: procedural Web-Audio office sounds; off until you enable it.

Controls: left-drag pan · wheel zoom · right/middle-drag or `Q`/`E` rotate ·
`WASD`/arrows pan · `0` reset · `F` follow · `B` build · `R` rotate · `Del` delete ·
`Esc` cancel · `Ctrl+Z` / `Ctrl+Shift+Z` undo/redo · `Cmd/Ctrl+N` or `N` create (+ menu).

**On a phone or tablet**: drag to pan, pinch to zoom, twist with two fingers to
rotate, tap a bot to select it. Side panels open one at a time as sheets, the
toolbar shows icons only, and the camera re-fits when you rotate the device.
In Build mode, tap a catalog item (the builder folds away), then tap the floor.
Touch devices start on the LOW graphics preset.

## Data labels

Events carry `real`, `simulated` (only from an event folder that says so) or `unknown`. A task
shows as completed only when a completion event arrives, and XP never counts `unknown` events.

### Local event folder (optional, read-only)

Settings → Connections → *Local event folder*: choose one folder, tick the authorisation box,
Connect. Reads `*.jsonl` / `*.ndjson` in that folder only, with no recursion and no symlinks,
skips names that look like credentials, and refuses `~/.grokbot`, `~/.ssh`, Keychains, Cookies,
`~/.aws`, `~/.gnupg`, `/` and `~`. One JSON object per line:

```json
{"id":"evt-1","botId":"<bot id>","taskId":"t-1","timestamp":"2026-11-20T01:00:00Z",
 "type":"task_started","source":"real","payload":{"title":"…","progress":0.2}}
```

See `examples/local-cache/sample-events.jsonl`.

## Legacy cleanup

`npm run cleanup:legacy -- --dry-run` lists records from removed features (xAI tasks and chats,
simulation events, demo data, Grok Desktop tracking, old-format results). Without `--dry-run` it
copies them to `data/backups/legacy-<time>/` (with `manifest.json`, `events.jsonl`, `kv.json`)
and then removes them from the active workspace. Layout, appearances, profiles, settings and
synced results are kept. A second run finds nothing.

## Tests

```sh
npm test            # unit/integration (vitest): layout, A*, behaviour, events, results, artifacts,
                    #   session guard, export sync from a captured real OpenMausBot export, CLI
npm run test:e2e    # Playwright with a stub openmausbot CLI (PW_CHANNEL=chrome for installed Chrome)
npm run check       # typecheck + lint + unit tests + build
```

See [docs/architecture.md](docs/architecture.md) and
[docs/openmausbot-integration](docs/openmausbot-integration/README.md).
