# Mausbot Pixel Office

Mausbot Pixel Office is a self-hosted 3D workspace for your [OpenMausBot](docs/openmausbot-integration/README.md) bots. Each bot is a voxel character with its own desk in an isometric pixel-art office. See who is working, open a conversation from the office floor, manage your team, and find finished work and its files in **Results**.

Everything runs on your own machine. The backend listens on `127.0.0.1` and talks to OpenMausBot only through its official `openmausbot` CLI.

[Open the hosted demo](https://mausdemo.office-kat.uk/) · [Run locally](#run-locally) · [Project structure](#project-structure) · [Architecture](docs/architecture.md)

![The office with four bots at their desks](docs/images/live.png)

## What you can do

- **Chat with your bots.** Open a bot from the Team list or the office floor. Send messages and attachments, stop the current turn, or switch to a model available in OpenMausBot. Paste, drop, or attach up to five supported files per message, up to 25 MiB each. Bot images appear inline with full-screen viewing and download. Other files show as cards with a preview.
- **Manage the team.** Use **+** to start a chat or create a bot, group chat, or department. Save reusable bot templates and preview an import before applying it. Edit bot profiles, organize the searchable Team list by department, and link departments to office rooms so bots get desks there when space is available.
- **Work in group chats.** Mention bots by name or use `@all`. Type `/` to see available commands, including `/task`, `/status`, `/stop`, and `/model`. Some room-management actions depend on the connected OpenMausBot version.
- **Find finished work.** Results collects requests, replies, turn status, and files exported by OpenMausBot. Search and filter entries, switch between list and grid views, preview files, pin entries, or export your results as Markdown or ZIP. Files from a bot become available after its turn closes.
- **Customize the office.** Build rooms and place furniture, save or share layouts as JSON, and customize bot appearances. Seasons, lighting, sound, and progression are cosmetic. The office supports touch controls and a compact layout on phones.

| Live chat | Results |
| --- | --- |
| ![A bot conversation with a Markdown reply and an attached DOCX file](docs/images/chat.png) | ![The Results board with a finished turn and its file](docs/images/results.png) |

<img src="docs/images/quick-create-menu.png" alt="The Quick Create menu: New Chat, New Bot, New Group Chat, New Department, Templates, Import" width="420">

## How it works

1. With Live Control on, the backend discovers your bots through the OpenMausBot CLI. Each new bot is hired into the office, gets a voxel character, and is assigned a desk. The office grows when it runs out of space.
2. The backend polls each bot's conversation and pushes updates to the browser over server-sent events. A bot's state (working, idle, waiting for you) decides what its character does: work at its desk, take a break, join a meeting.
3. Messages you send go through `openmausbot send` with a `--send-id`, so a repeated request is never delivered twice. If delivery is unknown, the office shows it and does not resend.
4. When a turn settles, the backend exports it and stores the reply and its files in Results.

## Run locally

You'll need Node.js 24 or later and a browser with WebGL support. For live bots, run OpenMausBot on the same machine as the Pixel Office backend.

```sh
npm ci
cp -n .env.example .env
```

Set `ENABLE_MAUSBOT_LIVE_CONTROL=true` in `.env` and open OpenMausBot. On macOS, Pixel Office detects the CLI bundled in the desktop app at its default installation path. For a different installation, set `MAUSBOT_CLI_PATH` to the absolute path of the official CLI entry point. Set `MAUSBOT_PORT` if OpenMausBot uses a port other than `8799`.

```sh
npm run dev
```

Open <http://127.0.0.1:5173>. Vite forwards API requests to the backend on port `4319`. Once the connection is live, select a bot in **Team** to open its profile and chat. **Settings → Connections** shows the connection state and offers **Pause**, **Resume**, and **Reconnect**.

Use `npm start` to build and serve the full app at <http://127.0.0.1:4319>. To use other ports in development, start it with `OFFICE_PORT=4329 OFFICE_FRONTEND_PORT=5183 npm run dev`.

## Configuration

Live Control is opt-in. After you enable it, Pixel Office reads the roster and conversations through the official OpenMausBot CLI. It reconnects when OpenMausBot becomes available after an outage. If a send returns an unknown delivery status, check the conversation before sending again.

| Setting | Default | Purpose |
| --- | --- | --- |
| `ENABLE_MAUSBOT_LIVE_CONTROL` | `false` | Connect the office to OpenMausBot. |
| `MAUSBOT_CLI_PATH` | Detected macOS desktop CLI | Select a CLI entry point for a custom installation. |
| `MAUSBOT_PORT` | `8799` | Connect to the local OpenMausBot engine on this port. |
| `MAUSBOT_SEND_ENABLED` | `true` | Allow sending messages. |
| `MAUSBOT_HEADLESS` | `false` | Start a local headless engine when the configured port has no listener. |
| `MAUSBOT_ARTIFACT_SYNC` | `true` | Export settled turns and bot files into Results. |
| `MAUSBOT_AUTO_RECONNECT` | `true` | Reconnect automatically after OpenMausBot returns. |

Office state is stored in `data/office.db`, result records in `data/results/`, and stored files in `data/workspace/artifacts/`. The `data/` folder is not committed. The advanced **Local event folder** option in **Settings → Connections** can read JSONL or NDJSON from an authorized folder. [Environment template](.env.example) · [Sample events](examples/local-cache/sample-events.jsonl)

### Remote access and offline demo

- **Remote access to your office.** Run the backend on the machine that hosts OpenMausBot. Use Cloudflare Tunnel with Access or Tailscale Serve for authentication, and list the exact hostname in `OFFICE_PUBLIC_HOST`. The backend binds to loopback and uses a session cookie to guard Results and artifact routes. [Remote access guide](docs/deployment/remote-access.md)
- **Offline sample office.** Run `npm run build:demo` followed by `npx vite preview --mode demo --strictPort --port 4187`. Open <http://127.0.0.1:4187> to explore sample bots and tasks. The static build uses `dist-demo/` and runs without a backend. [Demo build guide](docs/deployment/public-demo.md)

## Office controls

| Action | Desktop |
| --- | --- |
| Pan, zoom, rotate | Left-drag or `WASD`, scroll to zoom, right-drag or `Q` / `E` to rotate |
| Reset camera or follow a bot | `0` to reset, `F` or double-click a bot to follow |
| Open Quick Create | `N` or the **+** button |
| Build and edit | `B` for Build mode, `R` to rotate an item, `Delete` to remove it, `Esc` to cancel |

On touch screens, drag to pan, pinch to zoom, twist to rotate, and tap a bot to select it. In Build mode, tap a catalog item and then tap the floor to place it.

## Project structure

```
backend/src/              Fastify API on 127.0.0.1, SSE stream, SQLite (node:sqlite)
  index.ts                Server entry point and core routes
  artifacts.ts            Stored files: type allowlist, content checks, previews
  artifactRoutes.ts       /api/artifacts and /api/results routes
  results.ts              One Results record per OpenMausBot turn; .md / .zip export
  session.ts              Session cookie that guards Results and artifact routes
  hostCheck.ts            Allowed Host headers for remote access
  localCache.ts           Read-only watcher for a local JSONL event folder
  mausbot/                OpenMausBot integration through the official CLI
    cli.ts                Argument allowlist for every CLI call
    adapter.ts            Polling, send, stop, export, rooms, reconnect
    rosterSync.ts         Bot discovery → office hires and departures
    resultSync.ts         Settled turns → Results with their files
    quickCreate.ts        New bot, department, group chat, templates, import
    attachments.ts        Outgoing files via --message-file
frontend/src/             React + React Three Fiber client
  App.tsx, store.ts       App shell and Zustand store (layout, appearances, settings)
  api.ts                  SSE connection and REST calls
  scene/                  3D office: camera, floor, walls, furniture, characters, weather
  systems/                Bot behaviour directives, staff sync, procedural audio
  live/                   Live chat: composer, model picker, transcript, thinking dots
  ui/                     Panels: Team list, Quick Create, Results, Build, Settings
  demo/                   Entry point and sample team for the offline demo
shared/                   Pure TypeScript used by backend, frontend and tests
                          (layout, A* pathfinding, behaviour, events, staffing, catalog)
tests/
  unit/                   Vitest suites
  e2e/                    Playwright suites with an isolated server
  fixtures/mausbot/       Stub OpenMausBot CLI and sample data
scripts/                  free-port helper, legacy-data cleanup
docs/                     Architecture, deployment, OpenMausBot integration notes
examples/local-cache/     Sample JSONL events for the local event folder
```

See [docs/architecture.md](docs/architecture.md) for the data flow, the Results flow, and rendering notes.

## Development

The interface uses React 19, TypeScript, Tailwind CSS, and React Three Fiber (three.js). Fastify runs the local API, SQLite stores office state, Zod validates events, and server-sent events carry updates to the browser.

| Command | What it does |
| --- | --- |
| `npm run dev` | API (`tsx watch`) and Vite dev server together |
| `npm start` | Production build, served by the backend on port `4319` |
| `npm run build:demo` | Static offline demo in `dist-demo/` |
| `npm run check` | Type checking, lint, unit tests, and production build |
| `npm run test:e2e` | Browser tests with an isolated server and a stub OpenMausBot CLI |
| `npm run cleanup:legacy` | Back up and remove legacy Grok and simulation records |

Before the first browser test run, install Chromium with `npx playwright install chromium`, or use an installed Google Chrome with `PW_CHANNEL=chrome npm run test:e2e`.

### Upgrading an older workspace

Run `npm run cleanup:legacy -- --dry-run` to see which old Grok, simulation, and legacy Results records would be removed from the active workspace. Running without `--dry-run` backs those records up to `data/backups/legacy-<time>/` before cleanup. Current office layouts, appearances, profiles, settings, and synced results are kept.

## Further reading

- [OpenMausBot integration and model selection](docs/openmausbot-integration/README.md)
- [Quick Create, departments, and groups](docs/openmausbot-integration/QUICK-CREATE.md)
- [Staff and workspace sync](docs/openmausbot-integration/SYNC.md)
- [Attachments and Results](docs/openmausbot-integration/MULTIMEDIA.md)
- [Chat commands and mentions](docs/openmausbot-integration/COMMANDS.md)
- [專案介紹（繁體中文）](docs/project-overview.zh-TW.md)
