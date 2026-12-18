# Slash commands and @mentions in the chat composer

Both the bot chat (Live MausBot tab) and the group chat window use the same message box
(`frontend/src/live/Composer.tsx`, with the helpers in `ComposerAssist.tsx`). Commands and mentions
are parsed by `shared/chatCommands.ts`, which the server uses too.

## Slash commands

Typing `/` opens a command menu.
- **Keys:** ↑ and ↓ move through the menu. **Tab** completes. **Enter** picks (a command typed out
  in full runs). **Esc** closes.
- **History:** with no menu open, ↑ and ↓ on an empty box recall earlier commands (kept in
  localStorage, 50 at most).
- **After a command:** the box empties once it has run. On an error the line stays, so you can fix
  it and run it again.
- **Not sent as text:** a command is never sent to a bot as a message. An unknown command is
  refused with "Type /help". Text such as `/usr/bin is a path` is not a command and is sent normally.

| Command | Bot chat | Group chat |
| --- | --- | --- |
| `/help` | Lists the commands | Same, plus the mention rules |
| `/task TEXT` | New OpenMausBot conversation (`send --task new --title`); attachments go with it | New room conversation; it must mention `@bot` or `@all` so it is clear who does it |
| `/new TEXT` | New conversation with this first message | Same, in the room |
| `/status` | Status, connection and model | Every member's live status |
| `/stop` | `interrupt BOT` | `interrupt --channel ROOM --tree`: the room and the teammates working on its job |
| `/model [NAME]` | No name: opens the picker. A name: changes the model (`set-model`, checked against the catalog; must match one model) | Not supported: a room has no model |
| `/skills` | Opens the bot's profile, with its OpenMausBot settings, where skills are added | Not supported: skills belong to a bot |
| `/attach` | Opens the file picker | Same |
| `/results` | Opens Results | Same |
| `/clear` | Clears the box and attachments; OpenMausBot keeps the history | Same |

## @mentions (group chats)

Typing `@` opens a list of the room's members (avatar colour, name, role, live status) and `@all`.
A line under the box shows who will receive the message ("To: @Test, @Fern").

**OpenMausBot itself decides who answers a room message**, from the mentions in its text. Its rules,
read from its code and tested on 0.1.195:
- **Mentions:** `@Name` (the longest member name that matches, any case) makes that member answer.
- **Everyone:** `@all` or `@everyone` makes every member answer.
- **Departments:** `@Department` makes its members answer.
- **No mention:** the room's default responder answers.
- **Bot-to-bot posts:** OpenMausBot limits them with its own room budget (it answers 429 when the
  limit is reached).

**What the office adds:**
- **Mentions by id:** the office sends the mentioned bots' ids along with the text. Right before
  sending, the server re-reads the room's members and resolves the mentions again.
  - It refuses if they no longer match, for example because a bot was renamed or left the group.
  - It refuses a mention of someone who is not a member, instead of letting the default responder
    take it.
  - It refuses a name two members share. Duplicate bot names are renamed automatically; see SYNC.md.
- **Sent once:** each message goes out once, with `--send-id`. A delivery that is `unknown` is never
  resent.
- **No automatic sends:** the office never sends anything because a bot replied, so it cannot start
  a bot-to-bot loop.
- **Files:** attachments work in group chats as well, through the same message file the bot chat uses.

**Evidence** (isolated harness, OpenMausBot 0.1.195). The room was Crew, with members Maple (the
default responder), Test and Fern:
- **Two mentions:** `/task @Test @Fern Reply with only your name and the word done.`, typed in the
  real UI using the `@` menu and Tab. Only Test and Fern answered ("Test done", "Fern done"), and
  OpenMausBot started a new room conversation.
- **@all:** all three members answered.
- **Stop:** `interrupt --channel … --tree` succeeded.

## Not supported

- **`/model` and `/skills` in a group chat:** a room has neither. The menu greys them out with the
  reason.
- **`/skills` does not list skills:** it opens the bot's settings. OpenMausBot can add skills but
  cannot remove them (SYNC.md).
- **`/new` with no text:** OpenMausBot starts a conversation with its first message.
- **A bot's own room posts** (bot-to-bot collaboration) are OpenMausBot's; the office shows them as
  they come.
- **Files in the group chat window:** files you send are delivered, but the window shows message
  text only. Bot files are in Results.

## Tests

- `tests/unit/chatCommands.test.ts`: command parsing, mention rules (longest name, `@all`,
  departments, unknown, e-mail addresses, ambiguous names), stripping mentions for titles.
- `tests/unit/mausbot.test.ts`: room `--task new --title` and room Stop arguments.
- `tests/e2e/quick-create.spec.ts` ("group chat window"):
  - bot chat: `/help`, `/task` and `/status`
  - group chat: `@` menu, routing by id, an unknown mention refused, Tab completion, `/task` with
    two mentions, an unsupported and an unknown command, `/stop` and history
