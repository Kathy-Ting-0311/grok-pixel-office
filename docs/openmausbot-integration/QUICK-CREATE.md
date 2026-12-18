# Quick Create ("+" menu)

The **+** button at the top right of the left dashboard (it replaces the old "+ New Bot" button)
opens a menu after OpenMausBot's own "+" menu: **New Chat, New Bot, New Group Chat, New Department,
Templates, Import**. Everything that exists in OpenMausBot is created **in OpenMausBot** through
the official `openmausbot` CLI and then read back. The office never pretends something worked, and
it never makes a bot of its own.

- **Open it:** click **+**, or press **Cmd+N** (Mac) / **Ctrl+N**. Chrome keeps the real Cmd+N
  / Ctrl+N for a new window, so **N** alone also opens it when you are not typing and no window is
  open.
- **Use it from the keyboard:** ↑/↓, Home/End and Enter. Esc, Tab or a click outside closes it.
  It uses ARIA `menu`/`menuitem` roles, and focus returns to **+** when it closes.
- **When Live Control is off:** the OpenMausBot actions are greyed out with "Live Control is off".
  Templates still work, because templates are office data.

## What each action does

| Action | OpenMausBot command | Notes |
| --- | --- | --- |
| New Chat | `send BOT TEXT --task new [--title T] --send-id ID` | Starts a new conversation, which becomes the bot's open one; the office chat follows it and shows only the newest conversation. |
| New Bot (plain) | `new-bot NAME [--title] [--team] [--model I/M --effort]` | Used when there is no system prompt, description, skills or computer. |
| New Bot (full) | `team apply FILE --dry-run`, then `team apply FILE` | One-bot team file with `soul` (system prompt), `description`, `computer` and `skills` (Markdown files written next to it). It is applied only if the dry-run plan says `bot "NAME": create`. |
| New Group Chat | `new-channel NAME --members ID,ID [--team T]` | An OpenMausBot room (2–50 bots). It opens in a group chat window: `messages --channel`, `send --channel`. Replies are labelled with the sender from `from.botId`. |
| New Department | `team apply` (teams + `bots[].team`) | A department is an OpenMausBot **team** (a bot's `section`). Create it, move bots in, rename it, and optionally link it to an office room. |
| Templates | — (office SQLite kv) | Role, system prompt, model, effort, computer, department and skills. **Use** opens New Bot pre-filled; New Bot can also "save as template". Export is JSON. |
| Import | `team apply --dry-run` → `team apply` | Takes an OpenMausBot team file (JSON, v1) or a Pixel Office templates file. Shows a preview (plan, duplicates, refused parts) first; **Skip** or **Update** existing items. |

Every change is followed by a re-discovery (`bots`, `channels`). The dashboard also re-reads
departments, group chats and templates every 10 s, so changes made in OpenMausBot itself show
up too.

## In the office

- **Team list:**
  - Grouped by department, with "No department" last; each group can be collapsed, and collapsed
    groups are remembered in localStorage.
  - The search box matches bot name, role and department.
  - Group chats are listed below the team.
- **Avatar:** chosen in New Bot. It is office-local and cosmetic, keyed by the new bot's
  OpenMausBot id.
- **Desks:** each new bot gets a character and a workstation through the usual roster sync (one
  desk per bot id).
- **Department rooms:** linking a department to a room moves its bots to a free desk in that room,
  or to a new workstation there. If the room is full, they keep their desk and the Departments
  window says so; adding a desk there in Build mode moves them in.
- **Persistence:**
  - Bots, teams and rooms live in OpenMausBot.
  - The office keeps its own data in SQLite kv: `source:office-departments` (room links, empty
    departments) and `source:office-templates`.
  - Bots are identified by their OpenMausBot id.

## Safeguards

- **Off switch:** all routes exist only with `ENABLE_MAUSBOT_LIVE_CONTROL=true`. Creating
  anything also needs `MAUSBOT_SEND_ENABLED` (default `true`).
- **No retries:**
  - Sends use `--send-id`. A send whose delivery is `unknown` (CLI timeout) is never resent;
    the window says to check OpenMausBot first.
  - `new-channel` and `team apply` run once.
- **Timeouts:** 15 s per command (60 s for `team apply`), with discovery afterwards.
- **No duplicate bots:**
  - New Bot refuses a name OpenMausBot already has (case-insensitive).
  - The full path checks the dry-run plan.
  - Bots that share a name are renamed "Name 2"… first, because team files address bots by name (see SYNC.md).
- **Input checks:**
  - Names are one line and length-checked against OpenMausBot's limits (name 100, title 200,
    description 4000, soul 24000, team 60).
  - At most 10 skills, 64 KB each.
- **Team files:** written to a private temp folder (mode 0700/0600) and removed afterwards. The
  file path must be absolute and end in `.json`.
- **Import refuses:**
  - YAML
  - `engines` (keys)
  - any `{ "file": … }` reference (souls, briefs or skills from other files on this computer)
  - `cwd` working folders
  - files over 512 KB
  - a bot listed twice
- **Templates** are guarded by the session cookie, like Results.

## Evidence (2026-12-05, OpenMausBot CLI 0.1.195, isolated harness)

The test harness was separate from the real workspace: its own `openmausbot serve` on port 8899
with its own data folder, and the office on ports 4398 and 5298 with its own database. The run
drove the real UI in Chrome (Playwright script):

1. Cmd/Ctrl+N opened the menu with 6 items. ↓ and Enter opened New Bot.
2. **New Bot** "Theo" (role, department QA, computer off, system prompt): `bots --json` showed
   it in section QA. The office showed it under QA with a desk and a "新人入職" notice.
3. **New Department** "Quality" linked to Common Area, with Theo moved in: `bots` showed section
   Quality. The room was full, so the "keep their old desk" note appeared. After a workstation
   was added there, Theo's desk moved into Common Area and the note went away.
4. **New Chat** with Theo, titled "Real run": `threads list Theo` showed "Real run" as the
   active conversation. The chat showed only it, with Theo's real reply ("Hello there, friend!").
5. **New Group Chat** "QA huddle" (Theo, Ada): `channels` listed it. One message in the room got
   Theo's real reply ("Care."), attributed to Theo.
6. **Import:** the preview listed Theo as a duplicate (skipped) and the plan `bot "Uma": create
   (team QA · computer off)`. After Import, Uma was in OpenMausBot (section QA) and in the office.

Earlier calls straight to the API on the same harness covered a full bot with a soul and a skill
(`team export` showed `soul` and `skills/mia/taglines/SKILL.md`), a rename (`Marketing → Growth`),
refused imports (engines, file references), a re-apply with nothing new, and a template import.

## Not supported (and why)

- **Renaming or deleting a team in OpenMausBot.**
  - Team files have no `was` for teams, and the CLI has no team command. A rename here creates
    the new team and moves the bots; the empty old team stays in OpenMausBot's sidebar (the
    window says so).
  - Delete removes only an empty office department.
- **Taking a bot out of a team.** `team: ""` and `team: null` are refused by `team apply`, so a
  bot can only move to another team.
- **Empty teams.** OpenMausBot lists teams only through their bots, so a new department shows
  as "empty" until a bot is in it.
- **Editing group chat members, or deleting group chats.** Not built. The CLI can add rooms
  through team files, but has no command to remove or delete them.
- **Room replies.** In an OpenMausBot room only the default responder answers a message.
- **Bots with the same name.** They are renamed "Name 2"… automatically (see SYNC.md), because team
  files cannot tell them apart.
- **Import formats.** YAML team files are not read: export JSON with
  `openmausbot team export --out team.json`.
- **"Computer: local" in a headless harness.** It needs the OpenMausBot app open on this computer
  ("Only the OpenMausBot app on this computer can let a bot use it"). Choose `off`, `browser` or
  `cloud` for bots that work without the app.
- **Cmd+N in Chrome** opens a new window before the page sees it; use the **+** button or **N**.

## Tests

- `tests/unit/mausbot.test.ts`:
  - CLI argv for `channels`, `messages --channel`, `send --channel` and `--task new`,
    `new-channel` and `team apply`
  - room discovery and attribution
  - New Chat sends once
  - team-apply plan and refusal handling
- `tests/unit/quickcreate.test.ts`:
  - departments (anchor bot, rename note, room link, deleting only empty ones, ambiguous names)
  - New Bot paths (plain, full team file with skill front matter, refusing a non-create plan)
  - import refusals, duplicates and skip mode, template import
  - the template store
  - the chat showing only the newest conversation
- `tests/unit/behavior.test.ts`: the department-room desk preference.
- `tests/e2e/quick-create.spec.ts` (stub CLI):
  - menu keyboard, shortcut, Esc and click-outside
  - grouped, searchable and collapsible team list
  - New Bot, New Department with room link and rename
  - New Chat, New Group Chat and the chat window
  - Templates and Import
  - Live Control off
