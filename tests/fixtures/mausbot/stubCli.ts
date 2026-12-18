import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STUB_SEND_REPLY, type StubState } from './fixtures';

/**
 * Writes a stub `openmausbot` CLI (a `.mjs` run through node) into a fresh temp folder outside the repo.
 * It reads its workspace from `<dir>/state.json` on every call, so a test can change the bot list between
 * calls with `setState`. `send` appends the user message plus a canned bot reply, so the next poll sees it.
 */
export function makeStubCli(initial: StubState) {
  const dir = mkdtempSync(join(tmpdir(), 'mausbot-stub-'));
  const statePath = join(dir, 'state.json');
  const cliPath = join(dir, 'openmausbot.mjs');
  writeFileSync(statePath, JSON.stringify(initial));
  // The file a bot "generates" when it is sent an attachment (a real PNG, so the office's checks pass).
  mkdirSync(join(dir, 'attachments'));
  copyFileSync(join(import.meta.dirname, 'red-circle.png'), join(dir, 'attachments', 'red-circle.png'));
  writeFileSync(cliPath, STUB_SOURCE.replace('__STATE__', JSON.stringify(statePath)));
  return {
    dir,
    cliPath,
    setState(s: StubState) {
      writeFileSync(statePath, JSON.stringify(s));
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const STUB_SOURCE = `
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const STATE = __STATE__;
const args = process.argv.slice(2);
const read = () => JSON.parse(readFileSync(STATE, 'utf8'));
if (args.includes('--version')) { console.log('0.1.192'); process.exit(0); }
const cmd = args[0];
if (cmd === 'status') { console.log(JSON.stringify({ bots: read().bots.map(b => ({ id: b.id, state: b.state ?? 'idle' })) })); process.exit(0); }
if (cmd === 'bots' && args[1] === 'get') {
  const bot = read().bots.find(b => b.id === args[2]);
  if (!bot) process.exit(2);
  console.log(JSON.stringify({ bot: { ...bot, createdAt: '2026-01-02T12:00:00Z' } }));
  process.exit(0);
}
if (cmd === 'bots' && args[1] === 'delete') {
  const state = read();
  const bot = state.bots.find((b) => b.id === args[2]);
  if (!bot) { console.log(JSON.stringify({ ok: false, error: 'no bot named ' + args[2] })); process.exit(7); }
  state.bots = state.bots.filter((b) => b.id !== args[2]);
  writeFileSync(STATE, JSON.stringify(state));
  console.log(JSON.stringify({ ok: true, action: 'delete', deleted: 1, results: [{ id: bot.id, name: bot.name, ok: true }] }));
  process.exit(0);
}
if (cmd === 'bots') { console.log(JSON.stringify({ bots: read().bots })); process.exit(0); }
if (cmd === 'models') { console.log(JSON.stringify(read().models ?? { instances: [] })); process.exit(0); }
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const selectionOf = () => {
  const ref = flag('--model');
  if (!ref) return undefined;
  const i = ref.indexOf('/');
  const effort = flag('--effort');
  return { instanceId: ref.slice(0, i), model: ref.slice(i + 1), ...(effort ? { effort } : {}) };
};
if (cmd === 'set-model') {
  const state = read();
  const bot = state.bots.find((b) => b.id === args[1]);
  const sel = selectionOf();
  const inst = (state.models?.instances ?? []).find((x) => x.instanceId === sel?.instanceId);
  if (!bot || !sel || !inst || inst.snapshot?.state !== 'available') {
    console.log(JSON.stringify({ ok: false, error: 'model instance is unavailable: ' + (sel?.instanceId ?? '?'), exitCode: 2 }));
    process.exit(2);
  }
  bot.modelSelection = sel;
  writeFileSync(STATE, JSON.stringify(state));
  console.log(JSON.stringify({ success: true, bot }));
  process.exit(0);
}
if (cmd === 'channels') { console.log(JSON.stringify({ channels: read().channels ?? [] })); process.exit(0); }
if (cmd === 'new-channel') {
  const state = read();
  const members = (flag('--members') ?? '').split(',').filter(Boolean);
  if (members.length < 2 || members.some((m) => !state.bots.some((b) => b.id === m))) {
    console.log(JSON.stringify({ success: false, error: 'unknown members' }));
    process.exit(2);
  }
  const channel = { id: 'stub-room-' + ((state.channels ?? []).length + 1), name: args[1], memberIds: members, section: flag('--team') ?? null, directMessage: false, activeTaskId: null };
  state.channels = [...(state.channels ?? []), channel];
  state.messages[channel.id] = [];
  writeFileSync(STATE, JSON.stringify(state));
  console.log(JSON.stringify({ success: true, channel }));
  process.exit(0);
}
if (cmd === 'team' && args[1] === 'apply') {
  // The subset of team files the office writes: teams, bots (name, team, title, soul, model, computer, skills), rooms.
  const file = JSON.parse(readFileSync(args[2], 'utf8'));
  const dry = args.includes('--dry-run');
  const state = read();
  const plan = [];
  const known = new Set(state.bots.map((b) => b.section).filter(Boolean));
  for (const t of file.teams ?? []) if (!known.has(t.name)) plan.push('team "' + t.name + '": create');
  for (const b of file.bots) {
    const cur = state.bots.find((x) => x.name === (b.was ?? b.name));
    // Profile fields and renames (by "was"): one update line per bot, like the real plan.
    const edits = [];
    if (cur && b.was && b.was !== b.name) edits.push('renamed from "' + b.was + '"');
    for (const k of ['title', 'description', 'soul']) if (cur && b[k] !== undefined && (cur[k] ?? '') !== b[k]) edits.push(k + ' changed');
    if (edits.length) {
      plan.push('bot "' + b.name + '": update ' + edits.join('; '));
      if (!dry) {
        cur.name = b.name;
        for (const k of ['title', 'description', 'soul']) if (b[k] !== undefined) cur[k] = b[k];
      }
    }
    if (!cur) {
      plan.push('bot "' + b.name + '": create' + (b.team ? ' (team ' + b.team + ')' : ''));
      if (!dry) {
        const id = 'stub-bot-' + (state.bots.length + 1);
        const sel = b.model ? { instanceId: b.model.split('/')[0], model: b.model.split('/').slice(1).join('/') } : undefined;
        state.bots.push({ id, name: b.name, ...(b.title ? { title: b.title } : {}), ...(b.team ? { section: b.team } : {}), ...(sel ? { modelSelection: sel } : {}) });
        state.messages[id] = [];
      }
    } else if (b.team && cur.section !== b.team) {
      plan.push('bot "' + b.name + '": update team "' + (cur.section ?? '') + '" → "' + b.team + '"');
      if (!dry) cur.section = b.team;
    }
  }
  for (const r of file.rooms ?? []) {
    if ((state.channels ?? []).some((c) => c.name === r.name)) continue;
    plan.push('room "' + r.name + '": create (' + r.members.length + ' members)');
    if (!dry) {
      const ids = r.members.map((n) => state.bots.find((b) => b.name === n)?.id).filter(Boolean);
      const id = 'stub-room-' + ((state.channels ?? []).length + 1);
      state.channels = [...(state.channels ?? []), { id, name: r.name, memberIds: ids, section: r.team ?? null, directMessage: false }];
      state.messages[id] = [];
    }
  }
  if (!dry) writeFileSync(STATE, JSON.stringify(state));
  const created = plan.filter((l) => l.includes(': create')).length;
  console.log(JSON.stringify({ ok: true, plan, created, changed: plan.length - created, unchanged: 0, deleted: 0, applied: !dry, writes: dry ? 0 : plan.length, warnings: [] }));
  process.exit(0);
}
if (cmd === 'messages') {
  const channel = flag('--channel');
  const id = channel ?? args[1];
  const state = read();
  // Like the real CLI: a top-level taskId, and attachments are not part of the messages output.
  console.log(JSON.stringify({ taskId: state.tasks?.[id] ?? 'task-' + id, messages: (state.messages[id] ?? []).map(({ attachments, ...m }) => m) }));
  process.exit(0);
}
if (cmd === 'export') {
  const id = args[1];
  const out = flag('--out');
  const state = read();
  const list = state.messages[id] ?? [];
  mkdirSync(join(out, 'transcripts'), { recursive: true });
  mkdirSync(join(out, 'files'), { recursive: true });
  writeFileSync(join(out, 'transcripts', 'conversation.json'), JSON.stringify({ threadId: 'task-' + id, messages: list }));
  const files = [];
  for (const m of list)
    for (const a of m.attachments ?? []) {
      const rel = 'files/' + m.id + '-' + a.name;
      copyFileSync(a.path, join(out, rel));
      files.push({ threadId: 'task-' + id, messageId: m.id, link: a.path, file: rel, bytes: 0 });
    }
  console.log(JSON.stringify({ ok: true, threadId: 'task-' + id, transcripts: [{ threadId: 'task-' + id, file: 'transcripts/conversation.json' }], files }));
  process.exit(0);
}
if (cmd === 'send') {
  const channel = flag('--channel');
  const id = channel ?? args[1];
  const file = flag('--message-file');
  const text = file ? readFileSync(file, 'utf8') : args[channel ? 3 : 2];
  const i = args.indexOf('--send-id');
  const sendId = i >= 0 ? args[i + 1] : 'no-send-id';
  const state = read();
  if (flag('--task') === 'new') {
    // A new conversation: the bot's open one from now on (the old messages belong to the previous one).
    state.tasks = { ...(state.tasks ?? {}), [id]: 'task-' + id + '-' + sendId };
    state.messages[id] = [];
  }
  const list = state.messages[id] ?? [];
  const req = 'u-' + sendId;
  if (channel) {
    // A room, like OpenMausBot: mentioned members answer ("@all": everyone), otherwise its first member.
    const room = (state.channels ?? []).find((c) => c.id === id);
    const inRoom = (room?.memberIds ?? []).map((m) => state.bots.find((b) => b.id === m)).filter(Boolean);
    const named = inRoom.filter((b) => text.toLowerCase().includes('@' + b.name.toLowerCase()));
    const answer = /@(all|everyone)\b/i.test(text) ? inRoom : named.length ? named : inRoom.slice(0, 1);
    list.push({ id: req, at: Date.now(), role: 'user', kind: 'text', text });
    answer.forEach((bot, k) =>
      list.push({ id: 'r-' + sendId + '-' + k, at: Date.now() + 2 + k, role: 'bot', kind: 'text', text: ${JSON.stringify(STUB_SEND_REPLY)} + ' (' + bot.name + ')', requestMessageId: req, from: { botId: bot.id, name: bot.name } }),
    );
    state.messages[id] = list;
    writeFileSync(STATE, JSON.stringify(state));
    console.log(JSON.stringify({ messageId: 'r-' + sendId, at: Date.now() }));
    process.exit(0);
  }
  list.push({ id: req, at: Date.now(), role: 'user', kind: 'text', text });
  if (file) {
    // A bot that was sent a file answers with a generated image, then its reply, then the turn digest.
    const png = join(dirname(STATE), 'attachments', 'red-circle.png');
    list.push({ id: 'f-' + sendId, at: Date.now() + 1, role: 'bot', kind: 'text', text: '', requestMessageId: req,
      attachments: [{ kind: 'image', path: png, name: 'red-circle.png', mime: 'image/png', source: 'attach_file' }] });
  }
  list.push({ id: 'r-' + sendId, at: Date.now() + 2, role: 'bot', kind: 'text', text: ${JSON.stringify(STUB_SEND_REPLY)}, requestMessageId: req });
  if (file) list.push({ id: 'd-' + sendId, at: Date.now() + 3, role: 'bot', kind: 'digest', text: '[digest]', requestMessageId: req });
  state.messages[id] = list;
  writeFileSync(STATE, JSON.stringify(state));
  console.log(JSON.stringify({ messageId: 'r-' + sendId, at: Date.now() }));
  process.exit(0);
}
if (cmd === 'interrupt') {
  const state = read();
  state.interrupts = [...(state.interrupts ?? []), args.slice(1).join(' ')];
  writeFileSync(STATE, JSON.stringify(state));
  console.log('ok');
  process.exit(0);
}
if (cmd === 'new-bot') {
  const name = args[1];
  const ti = args.indexOf('--title');
  const title = ti >= 0 ? args[ti + 1] : '';
  const state = read();
  const id = 'stub-bot-' + (state.bots.length + 1);
  const sel = selectionOf();
  const team = flag('--team');
  const bot = { id, name, ...(title ? { title } : {}), ...(team ? { section: team } : {}), ...(sel ? { modelSelection: sel } : {}) };
  state.bots.push(bot);
  state.messages[id] = state.messages[id] ?? [];
  writeFileSync(STATE, JSON.stringify(state));
  console.log(JSON.stringify({ success: true, bot }));
  process.exit(0);
}
console.error('unexpected args: ' + JSON.stringify(args));
process.exit(2);
`;
