# Sync between Pixel Office and OpenMausBot

OpenMausBot is the source of truth for bots, departments (teams), group chats (rooms), settings,
messages and results. The office never shows a change as done until OpenMausBot has it.

## How it works

**From OpenMausBot to the office (real time):**
- The office runs `openmausbot events --jsonl` (one live event per line).
  - A `bot` or `group` event triggers a re-read of bots and rooms. Coalesced, this takes about 1 s.
  - A `message` or `message.patch` event re-reads the conversation it belongs to, mapped by the
    conversation/task id from `bots --json`.
- Bot statuses (working, waiting) refresh on every bot event.
- Changes reach open pages over SSE: the `roster` snapshot carries bots, departments and roles,
  and a new `workspace` signal carries room changes.
- **Deletions send no event.** A full re-read every `MAUSBOT_DISCOVERY_MS` (default 30 s, was
  300 s) reconciles them.
  - A deleted bot whose conversation is being read is noticed at once ("no bot or room named …")
    and reconciled. It no longer counts as a failure that could turn Live Control off.
- When the stream ends (OpenMausBot restarted, network), it restarts with back-off (2 s → 60 s),
  followed by a full re-read. On office start, the first re-read reconciles everything.
- If the CLI has no `events` command, the office uses polling only, and Settings → Connections
  says so.

**Message sync (2026-12-10 rework).**

Root causes found (OpenMausBot CLI 0.1.200):
1. **Event payloads were ignored.** A `message` / `message.patch` frame carries the whole message
   (`{kind, threadId, message}`), but the office only used it as a hint: 400 ms debounce, then a
   `messages` CLI read (~0.3–0.35 s per process).
2. **The browser polled.** The open chat re-read the server every 5 s (bot chat) or 2.5 s (group chat),
   which added 0–5 s on top of step 1.
3. **Patches were dropped.** Dedup was by message id only, so a `message.patch` (text filled in or
   edited, a file added) was counted as a duplicate. The office kept the first version, and a reply
   that arrived empty never became a bubble.
4. **Gaps went unnoticed.** Later reads were capped at 50 messages with no check that they overlapped
   the last read. A busy turn (many tool-activity entries) could push messages past the page, and they
   were lost.
5. **Some conversations were never mapped.** Only a room's active conversation was indexed. Events
   from a room's other conversations, or from a chat just started in OpenMausBot, triggered a
   discovery, but nothing then read the conversation.
6. **Reconnects only re-read the roster.** After a reconnect, missed messages came back only through
   the slow round-robin, and room conversations never did.

Fixes:
- **Live events:** the office applies the message in the frame directly. It does so only for a
  conversation it has already read and that is the one the thread follows; anything else gets a real
  read.
- **Patches:** messages are compared by content as well as id, so a patch updates the message in
  place (`onUpdated`). The bridge shows a message once, as soon as it has text.
- **Order:** the buffer is kept in OpenMausBot's time order (`at`).
- **Gaps:** if a full page shares no id with what is already known, the office reads once more with
  `--limit 500` (the counter is `gapRecoveries`).
- **Mapping:** all `tasks[].taskId` of rooms are indexed. Events for unmapped conversations are kept
  and read right after the next discovery.
- **Reconnect:** a stream reconnect re-reads the roster and every conversation already read
  (`reconciles`).
- **Push to the page:** an SSE `thread` signal (coalesced to 120 ms) makes an open chat re-read
  immediately. Polling stays as the fallback.
- **Latency:** measured per message (message `at` → in office memory) and shown in Settings →
  Connections → "Message sync latency".

Evidence: an isolated harness on port 8899 with a throwaway data dir, the real adapter, and
8 messages.

| Path | Median | Max |
| --- | --- | --- |
| New: event applied | 40 ms | 56 ms |
| Old: same messages (event + debounce + CLI read) | 741 ms | 764 ms |
| Old: plus browser poll | adds 0–5 s | |

**Results are file outputs only.** A turn becomes a Result only once at least one of its files has
been exported, validated and stored. It is keyed by bot, task (conversation) and request message, and
it records the ids of the bot messages that carried the files. Text-only turns, and the old "running"
placeholder per request, are not results and do not count as unread. Older text-only records are
hidden from the list but not deleted.

**Group chat and department settings** (gear icon next to each in the left dashboard):

| Setting | How it syncs |
| --- | --- |
| Group: members, description (room brief), "answered by" (default responder), department | `team apply` `rooms[]` (`members`, `brief`, `responder`, `team`). The plan may touch only this room. Read back from `channels` field by field. |
| Group: delete | Needs confirmation. Unchanged: prune on its team. |
| Group: avatar | Office only (`source:office-group-meta`). |
| Department: name, room link, add bots, move a bot elsewhere, delete (with confirmation) | As before. |
| Department: description (team brief) | Written with `team apply` `teams[].brief` and read back with `team export --team T` (into a private temp folder, deleted after). |

**From the office to OpenMausBot:**
- Every write goes through the CLI, is checked, and is read back. All of them run one at a time.

| Office action | OpenMausBot command | Checks |
| --- | --- | --- |
| Edit bot settings (profile → OpenMausBot settings): name, role, description, system prompt, department, model and effort, computer, add skills | `team apply` (one bot; `was` for a rename, which keeps the bot id) | Re-reads the bot first (`bots get ID`). If a field being edited changed since the form opened, nothing is written (409, and the form shows OpenMausBot's values). The dry-run plan may touch only this bot. The result is read back and compared. If an apply fails part-way, the earlier values are written back once. |
| Delete bot | `bots delete ID --yes` (by id) | Needs confirmation, then reads the bots twice to confirm it is gone. |
| Move a bot to a department (drag it onto a department, Departments window, or settings) | `team apply` (`bots[].team`) | By department id. |
| Rename, create, link a department to a room | `team apply` | See QUICK-CREATE.md. |
| Group chat members | `team apply` (`rooms[]`, matched by name) | At least 2 bots. The plan may only update this room. Members are read back and compared. |
| Delete a group chat | `team apply --prune` on the room's team | The file lists every bot and every other room of that team as they are now. Only a dry-run plan of exactly `room "X": delete` is applied; anything else (for example a bot that would be deleted) means nothing is written. |
| Messages, files, stop, model, new chat | `send`, `send --message-file`, `interrupt`, `set-model`, `send --task new` | Unchanged. Sends are idempotent with `--send-id`; an `unknown` delivery is never resent. |

**Stable ids:**
- **Bots:** identified by their OpenMausBot id everywhere (desks, avatars, notes, results).
- **Departments:** OpenMausBot teams have names only, so the office gives each one a stable id
  (kv `source:office-departments`, version 2; version 1 is migrated).
  - A team that disappears while a new one appears with exactly the same bots is a rename. This
    catches renames made in OpenMausBot, and the department keeps its id and room link.

**Stays in the office:** furniture, layout, desks, avatars, bot order in the list (OpenMausBot has
no bot order), profile notes (specialty, bio), templates and room links.
- Name, role and department are no longer stored as office overrides. Older local overrides are
  ignored, so a rename in OpenMausBot always shows.

**Off switches:**
- `ENABLE_MAUSBOT_LIVE_CONTROL` (everything)
- `MAUSBOT_SEND_ENABLED` (all writes)
- `MAUSBOT_EVENTS=false` (polling only)

## Evidence (2026-12-05/06, OpenMausBot CLI 0.1.195, isolated harness)

The harness used port 8899 with its own data folder; the office used ports 4398 and 5298 with
its own database.

**OpenMausBot → office**, with changes made using the `openmausbot` CLI:

| Change made in OpenMausBot | Seen in the office after |
| --- | --- |
| Bot renamed and moved to a new team | 1.2 s |
| Room created | 1.5 s |
| Message sent | 2.9 s |
| Bot deleted while its chat was open | ~1 s |
| Team renamed (Beta → Gamma, same bots) | at the next read; kept its office id |

**Office → OpenMausBot**, each checked with `bots get` and `channels`:
- **Edits:**
  - Rename Anna → Ava, with role, system prompt and model in the same edit; the id was unchanged.
  - Department move by drag and drop in the real UI.
  - Department change from settings; the "kept" lines for other bots were accepted.
- **Refusals:**
  - A stale edit (409, nothing written). In the UI the form rolled back to OpenMausBot's value
    with an explanation.
  - A duplicate name.
  - Removing a bot from its department.
- **Rooms:**
  - Room members changed from 2 to 3, then edited down to 2 again in the UI.
  - A room with a department was deleted, and every bot was kept.
  - A room without a department was refused with an explanation.
- **Delete:** a bot deleted by id (refused without confirmation).

**Reconnection:**
- OpenMausBot was stopped, and a bot was renamed while the office was not connected. Within 19 s
  of OpenMausBot coming back, the office showed it and live events were back.
- After an office restart, department ids were unchanged.

## Bots that share a name

**Problem:** team files address bots only by name. Tested on 0.1.195:
- `bots[].id` is refused ("unknown field").
- A bot id in `was` is ignored.
- Room `members` must be names.

So with two bots called "Maple", OpenMausBot picks one of them by itself, and an edit could land on
the wrong bot. The office used to refuse with "Two bots are named “Maple”…".

**Fix:** the office keeps bot names unique (`MAUSBOT_UNIQUE_NAMES`, on by default).
- **When:** as soon as a duplicate is seen (at start, or within seconds of one being made in
  OpenMausBot), and again before every team-file change.
- **How:** each extra bot is renamed "Maple 2", "Maple 3"… with a `was` rename.
  - The dry-run plan must be exactly that one rename, or nothing is written.
  - The rename is read back by id. The bot keeps its id, conversations, desk and results.
- **What you see:** a notice in the office: "“Oak” → “Oak 3”".
- **Failures** are shown, and not retried until the bot list changes, or for 10 minutes.
- **Prevention:** the office never creates a duplicate (New Bot, rename and Import refuse a name
  OpenMausBot already has).
- **Off:** `MAUSBOT_UNIQUE_NAMES=false` (also off when `MAUSBOT_SEND_ENABLED=false`). Changes to
  those bots are then refused as before.

**Evidence:** isolated harness.
- Duplicates that existed before the office started were fixed 3 s after the office started.
- A duplicate made in OpenMausBot while the office ran ("Oak" twice) became "Oak 3", and the
  office showed the notice.

## Not supported (OpenMausBot's CLI cannot do it)

- **Removing a skill:** a team file only adds skills (an empty list changes nothing).
- **Taking a bot out of a team:** OpenMausBot refuses `team: ""`/`null`; move it to another
  department instead.
- **Renaming or deleting a team in OpenMausBot:**
  - A rename from the office moves the bots to the new name, and the old empty team stays in
    OpenMausBot.
  - A deleted office department may still be listed (empty) in OpenMausBot.
- **Renaming a group chat, back to automatic, deleting a room without a department:** done through
  OpenMausBot's room API when it is usable (see "Room API" below); otherwise refused with the reason.
- **Avatars:** chat avatars are drawn from the office character's appearance (by bot id).
  OpenMausBot's `avatarUrl` cannot be set by the CLI, so they do not sync back.
- **Group chat avatars:** OpenMausBot 0.1.200 rooms have no avatar field (`updateChannel` accepts
  none; `publicGroupState` has none). The office keeps them by room id (`source:office-group-meta`),
  shown as "office only". Syncing them would need an upstream room field.
- **Bot order:** OpenMausBot has none, so the order is kept in this browser.
- **Rooms with duplicate names:** they cannot be edited through team files and are refused.
- **Delay for deletions:** see "Deletions" below (about 1 s with live events).

## Room API, deletions, group results (2026-12-10, OpenMausBot 0.1.200)

### Room API (`backend/src/mausbot/http.ts`)

- **Source:** the CLI's MCP `update_channel` tool is a thin wrapper over `PATCH /api/groups/:id`. The
  server's `updateChannel` accepts `name`, `bulletin`, `memberIds`, `section` and `defaultResponder`.
  `checkedGroupResponder` accepts `{kind:"auto"}`, which the MCP schema omits. `DELETE /api/groups/:id`
  deletes one room by id (refused while it is working).
- **Authentication:** the office sends the same loopback requests as the CLI, with no Origin and no
  token. OpenMausBot grants these its local scopes. A desktop that requires pairing, or a shared
  "service" server, answers 401/403. The office then records `roomWrites: refused` and keeps the
  team-file path. No token is created, read or bypassed, and no OpenMausBot file is touched.
- **Capability detection:** `GET /api/health` must report `app: openmausbot` and a version of 0.1.200
  or later. `MAUSBOT_HTTP=false` turns it off. `/api/live-control/status` reports
  `http: {state, roomWrites, reason}`.
- **Writes:** one PATCH carries every changed field. The room is then read back with `channels` and
  compared field by field, and success is reported only if the read-back shows the change. A timeout
  is not retried; the read-back decides. A rename keeps the room id, and no room is recreated.

### Deletions

- **Root cause:** `openmausbot events` forwards only `message`, `message.patch`, `thread`, `bot` and
  `group` by default. The office never saw `bot.deleted`, `group.deleted` or `thread.deleted`, so
  deletions waited for the 30 s discovery, plus a second one to confirm.
- **Fix:**
  - The office subscribes with `--kind` and adds those kinds plus `sections` and `departmentMeta`.
  - A deletion event triggers a re-read within 150 ms. A bot or room that vanished is confirmed by a
    second read 600 ms later.
  - Without live events, discovery runs every 4 s while an office page is open, and stays at 30 s
    when none is.
  - A page regaining focus calls `POST /api/live-control/refresh`, coalesced to one call per 1.5 s.
  - Every office mutation refreshes immediately.

### Group chat results

- A settled room turn (its digest) is exported with `export --channel ROOM --task TASK`.
- Each file is attributed to the bot whose message carried it (`from.botId`); files with no known
  sender are skipped, not guessed.
- There is one result per (room turn, sender bot): key `botId:taskId:requestId`, plus `roomId` and
  `roomName`. Artifacts carry `roomId` and `messageId`, and stable ids prevent duplicates on
  re-export.

### Evidence: isolated harness

The harness was `serve --port 8899 --local --no-pair` with scratchpad data, killed and deleted
afterwards. The real 8799 instance was not touched.

| Check | Result |
|---|---|
| `detect()` | `ok`, 0.1.200 |
| PATCH `{name:"Launch HQ", defaultResponder:{kind:"auto"}}` | 200 in 15 ms. `channels` read-back shows the same id, the new name, `{"kind":"auto"}`, and 1 room |
| PATCH with a non-member responder | 400 "invalid default responder" (nothing changed) |
| DELETE `/api/groups/:id` | 200 in 11 ms. `group.deleted` frame via `events --kind …` 11 ms later; 0 rooms |
| `export --channel ROOM --task TASK --json` | ok, room transcript returned |

## Tests

- `tests/unit/quickcreate.test.ts` ("sync"): edit by id with read-back, stale or wide edits write
  nothing, department id kept across a rename in OpenMausBot, room delete refused when the prune
  plan is wider.
- `tests/unit/mausbot.test.ts` ("live events"): events trigger re-reads, and a deleted bot is
  reconciled without counting a failure.
- `tests/e2e/mausbot-staff.spec.ts`: settings saved in OpenMausBot by id, office notes and avatar
  stay local, a rename in OpenMausBot shows, delete.
