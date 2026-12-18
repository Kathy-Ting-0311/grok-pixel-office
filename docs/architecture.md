# Architecture

```
backend/src/        Fastify (127.0.0.1 only), SSE stream, SQLite (node:sqlite)
  index.ts          routes: /api/health, roster, sources, stream (SSE), events, state/:key, settings/info
  providers.ts      ProviderManager: LocalCache (read-only event folder) + publish/broadcast
  session.ts        per-boot session cookie guarding /api/artifacts and /api/results
  artifacts.ts      ArtifactStore: workspace files by id, allowlist + content check, previews, tombstones
  artifactRoutes.ts /api/artifacts (upload, file, preview, pin, delete) and /api/results
  results.ts        ResultStore: one record per OpenMausBot turn (stable key), retention, export .md/.zip
  mausbot/          official openmausbot CLI: adapter (poll, send, export, rooms, new chat, team apply),
                    cli (argv allowlist), transcript, attachments (send files via --message-file),
                    resultSync (export → results), quickCreate (departments, full New Bot, import,
                    templates; /api/live-control/{departments,bots/full,chats,groups,import}, /api/templates)
  localCache.ts     read-only JSONL folder watcher (fs.watch + 3 s poll, offsets, rotation, dedupe)
  db.ts             events table (id PK → duplicate-proof) + kv app state
shared/             pure TypeScript, unit-tested, used by backend, frontend and tests
  types.ts          BotEvent, Task, Room, Wall, FurnitureItem, OfficeLayout, Appearance, Meeting
  artifacts.ts      file types allowlist, attachment tags, size limits
  results.ts        Result entry/record types
  roster.ts         empty baseRoster + syncedBot (OpenMausBot bots get id-derived cosmetics)
  catalog.ts        data-driven furniture: footprint mask (B/S/F), interaction points, unlocks
  layout.ts         grid, rotation maths, nav grid with edge walls, validation, resize, default office
  pathfinding.ts    8-way A* (octile, no corner cutting, seat cost, dynamic penalties)
  behavior.ts       OfficeWorld + AgentBrain FSM (IDLE…OFFLINE), reservations, chats, avoidance
  events.ts         zod schema, source classification, Deduper, task reducer, stats, filters
  meetings.ts       reachable meeting seats + deterministic seat allocation
  bubbles.ts        priority/collision layout for head labels and speech bubbles
  progression.ts    cosmetic XP/coins/achievements/unlocks (separate from monitoring)
  staffRoster.ts    OpenMausBot staff snapshot: baseline, joins, deletions confirmed after 2 complete discoveries
  staffing.ts       one desk per Bot: reuse vacant → add workstation → expand office east (never shrinks);
                    a department's linked room is preferred when it has space
  quickCreate.ts    limits, bot config / template / import schemas for the + menu
frontend/src/
  store.ts          Zustand: live TaskState, layout + undo/redo, appearances,
                    progression, settings, UI state. Persisted to SQLite kv + localStorage.
  api.ts            SSE connection (offline retry), session, results/artifacts API, persistence
  systems/world.ts  task/meeting state → brain directives; seat plans
  systems/audio.ts  procedural Web Audio engine (gesture-gated)
  systems/staff.ts  SSE `roster` → hire/retire characters, desks, 新人入職 / 離開本公司 notices (once, ack persisted)
  scene/            R3F scene: CameraRig (ortho iso + MapControls), Floor (canvas atlas),
                    Walls (merged, camera-aware cutaway), Furniture (merged vertex-colour voxels,
                    animated screens/LEDs/steam/fish), Character (voxel chibi, procedural anims),
                    Environment (seasons, day/night, instanced trees, particles, clouds, sun),
                    BuildLayer (ghosts, painting, walls), Overlay (DOM labels, imperative positions)
  live/             LiveMausBotTab (chat), Composer (paste/drop/attach), ThinkingDots, ModelPicker,
                    workspace (departments, group chats, templates; refreshed every 10 s)
  ui/               TopBar, sidebars, TeamList (departments, search), QuickCreate (+ menu) and
                    QuickCreateModals, NewBotModal, toolbar, BuildPanel, Settings (6 tabs), ResultsBoard,
                    Artifacts (gallery, cards, fullscreen viewer, copy image), Modals
```

**Results flow.** Poll sees a turn's digest → `onTurnSettled` → `resultSync` exports the task to
`<workspace>/tmp/export-*` → transcript → turns → `ArtifactStore.put` (stable id) +
`ResultStore.upsertTurn` (stable key) → SSE `results` → the board and chat refresh.

**Data flow.** Providers → `ProviderManager.publish` → SQLite (`INSERT OR IGNORE`) → SSE →
`store.ingest` (client dedupe) → `applyEvent` reducer → `world.ts` derives directives
(`work` / `meeting` / `idle` / `offline`) → `OfficeWorld` brains → renderer reads brains in
`useFrame` (no React re-render per frame).

**Rendering.** Orthographic camera at true isometric elevation; pixel look from rendering at
0.42–0.7 device-pixel ratio with `image-rendering: pixelated` plus nearest-filtered canvas
textures. Lambert materials, one directional shadow-casting light whose shadow map is
re-rendered on demand (layout, season or sun changes), blob shadows for characters.
Each furniture item is one merged, vertex-coloured geometry cached per catalog id.
Trees are instanced. Measured headless (software GL, SwiftShader): ~207 draw calls,
~11.5k triangles, 37 geometries, 24 textures for the default office. FPS under software
rendering is not representative; check the overlay on your GPU.

## Three.js skills

The `threejs-*` skills live in `~/.agents/skills` but are not registered with the Claude
Code Skill tool here, so their SKILL.md files were read directly:
`threejs-react-three-fiber`, `threejs-textures` (filtering), `threejs-performance` (draw
calls, merging, instancing, Clock deprecation) and `threejs-gameplay-systems`. The other
listed skills were not loaded. Their subsystems use official three.js / R3F / drei APIs:
no GLTF loaders or post-processing were needed, because all assets are procedural and
pixelation comes from the resolution scale.

## Known limitations

- Bot files reach the office only through `openmausbot export`, after a turn closes. A file a
  bot sends mid-turn shows in chat once that turn's digest arrives.
- The office never reads OpenMausBot's private data or Grok Bot credential stores.
- Characters avoid each other with a soft path cost plus a short yield, not full crowd
  simulation, so brief overlaps can happen in tight aisles.
- Character draw calls are not merged (~20 meshes per Bot). A skinned or instanced
  character would cut ~120 calls.
- Speech-bubble collision avoidance lifts labels up to 3 steps and otherwise hides the
  lower-priority one.
- Layout save slots live in browser localStorage. The active layout, appearances,
  progression and settings are also stored in SQLite.
- drei/fiber emit the upstream `THREE.Clock` deprecation warning.
