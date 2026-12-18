import { expect, test, type Page } from '@playwright/test';
import { BOT_COZ, BOT_ORION, STUB_SEND_REPLY, stateWith } from '../fixtures/mausbot/fixtures';
import { MAUSBOT_BACKEND, MAUSBOT_BASE, startMausbotServer } from './mausbot-server';

/** Two bots: Coz in Design, Orion without a department. */
const workspace = () => stateWith([{ ...BOT_ORION }, { ...BOT_COZ, section: 'Design' }]);

async function open(page: Page) {
  await page.goto(MAUSBOT_BASE);
  await expect(page.getByTestId('topbar')).toBeVisible();
}

async function menu(page: Page, item: string) {
  await page.getByTestId('quick-create').click();
  await page.getByTestId(`qc-${item}`).click();
}

test.describe.configure({ mode: 'serial' });

test('the + menu: shortcut, keyboard navigation, Esc and click-outside', async ({ page }) => {
  const server = await startMausbotServer(workspace());
  try {
    await open(page);
    await server.resume();
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toBeVisible({ timeout: 20000 });
    const m = page.getByTestId('quick-create-menu');

    // Cmd/Ctrl+N toggles it (Chrome keeps the real Cmd+N, so the page sees the synthetic one), N alone too.
    await page.locator('body').click({ position: { x: 700, y: 400 } });
    await page.keyboard.press('ControlOrMeta+n');
    await expect(m).toBeVisible();
    await expect(page.getByRole('menuitem')).toHaveCount(6);
    await expect(page.getByTestId('qc-new-chat')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('qc-new-bot')).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.getByTestId('qc-import')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('qc-new-chat')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(m).toHaveCount(0);
    await expect(page.getByTestId('quick-create')).toBeFocused();

    await page.keyboard.press('n');
    await expect(m).toBeVisible();
    await page.mouse.click(700, 400);
    await expect(m).toHaveCount(0);

    // Enter on a focused item opens it.
    await page.getByTestId('quick-create').click();
    await expect(page.getByTestId('qc-new-chat')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('qc-new-group')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('new-group-form')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('new-group-form')).toHaveCount(0);
    // Typing "n" in a field does not open the menu.
    await page.getByTestId('team-search').fill('n');
    await expect(m).toHaveCount(0);
  } finally {
    await server.stop();
  }
});

test('team list: grouped by department, searchable, and collapsible across reloads', async ({ page }) => {
  const server = await startMausbotServer(workspace());
  try {
    await open(page);
    await server.resume();
    const design = page.getByTestId('dept-Design');
    await expect(design.getByTestId(`roster-${BOT_COZ.id}`)).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('dept-No department').getByTestId(`roster-${BOT_ORION.id}`)).toBeVisible();

    await page.getByTestId('team-search').fill('design');
    await expect(page.getByTestId(`roster-${BOT_ORION.id}`)).toHaveCount(0);
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toBeVisible();
    await page.getByTestId('team-search').fill('');

    await page.getByTestId('dept-toggle-Design').click();
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('dept-toggle-Design')).toHaveAttribute('aria-expanded', 'false', { timeout: 20000 });
    await page.getByTestId('dept-toggle-Design').click();
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toBeVisible();
  } finally {
    await server.stop();
  }
});

test('New Bot with a department, system prompt and skill, then New Department and room link', async ({ page }) => {
  test.setTimeout(90000);
  const server = await startMausbotServer(workspace());
  try {
    await open(page);
    await server.resume();
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toBeVisible({ timeout: 20000 });

    await menu(page, 'new-bot');
    await page.getByTestId('new-bot-name').fill('Mia');
    await page.getByTestId('new-bot-role').fill('Copywriter');
    await page.getByTestId('new-bot-department').fill('Marketing');
    await page.getByTestId('new-bot-computer').selectOption('off');
    await page.getByTestId('new-bot-soul').fill('Be brief.');
    await page.getByTestId('new-bot-add-skill').click();
    await page.getByLabel('Skill name').fill('Taglines');
    await page.getByLabel('Skill instructions').fill('Give three options.');
    await page.getByTestId('new-bot-submit').click();
    await expect(page.getByTestId('dept-Marketing').getByTestId('roster-stub-bot-3')).toBeVisible({ timeout: 20000 });
    expect(server.state().bots.find((b) => b.name === 'Mia')).toMatchObject({ section: 'Marketing', title: 'Copywriter' });

    // Same name again is refused, not duplicated.
    await menu(page, 'new-bot');
    await page.getByTestId('new-bot-name').fill('mia');
    await page.getByTestId('new-bot-submit').click();
    await expect(page.getByTestId('new-bot-error')).toContainText('already exists');
    await page.keyboard.press('Escape');
    expect(server.state().bots.filter((b) => b.name.toLowerCase() === 'mia')).toHaveLength(1);

    // New Department, moving Orion in and linking an office room.
    await menu(page, 'departments');
    await page.getByTestId('dept-name').fill('Research');
    await page.getByTestId('dept-room').selectOption({ label: 'Common Area' });
    await page.getByTestId(`dept-bots-${BOT_ORION.id}`).check();
    await page.getByTestId('dept-create').click();
    await expect(page.getByTestId('dept-row-Research')).toContainText(BOT_ORION.name, { timeout: 20000 });
    expect(server.state().bots.find((b) => b.id === BOT_ORION.id)?.section).toBe('Research');
    // The default Common Area has no room for a workstation: Orion keeps the old desk, and the window says so.
    await expect(page.getByTestId('dept-row-Research').getByTestId('dept-room-full')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('dept-Research')).toContainText('Common Area');
    // A desk added in that room (as Build mode would): Orion moves to it.
    await page.evaluate(() => {
      type S = { layout: { furniture: unknown[] }; commitLayout: (l: unknown) => void };
      const store = (window as unknown as { __office: { store: { getState: () => S } } }).__office.store;
      const s = store.getState();
      s.commitLayout({ ...s.layout, furniture: [...s.layout.furniture, { uid: 'desk-common', catalogId: 'workstation', x: 13, z: 8, rot: 0 }] });
    });
    await expect
      .poll(() => page.evaluate((id) => (window as unknown as { __office: { store: { getState: () => { layout: { deskAssignments: Record<string, string> } } } } }).__office.store.getState().layout.deskAssignments[id], BOT_ORION.id))
      .toBe('desk-common');
    await menu(page, 'departments');
    await expect(page.getByTestId('dept-row-Research')).toBeVisible();
    await expect(page.getByTestId('dept-room-full')).toHaveCount(0);
    await page.keyboard.press('Escape');

    // Rename: bots move to the new team; the note says the old team stays in OpenMausBot.
    await menu(page, 'departments');
    await page.getByTestId('dept-row-Research').getByTestId('dept-rename').click();
    await page.getByTestId('dept-rename-input').fill('Science');
    await page.getByTestId('dept-rename-save').click();
    await expect(page.getByTestId('dept-note')).toContainText('stays in its sidebar', { timeout: 20000 });
    await expect(page.getByTestId('dept-row-Science')).toBeVisible();
    expect(server.state().bots.find((b) => b.id === BOT_ORION.id)?.section).toBe('Science');
  } finally {
    await server.stop();
  }
});

test('New Chat, New Group Chat and the group chat window', async ({ page }) => {
  test.setTimeout(240000);
  const server = await startMausbotServer(workspace());
  try {
    await open(page);
    await server.resume();
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toBeVisible({ timeout: 20000 });

    await menu(page, 'new-chat');
    await page.getByTestId(`new-chat-bot-${BOT_COZ.id}`).check();
    await page.getByTestId('new-chat-title').fill('Fresh start');
    await page.getByTestId('new-chat-text').fill('A brand new question');
    await page.getByTestId('new-chat-submit').click();
    await expect(page.getByTestId('new-chat-form')).toHaveCount(0);
    // The chat follows the new conversation: the old one is gone, the new question and reply are there.
    const chat = page.getByTestId('live-messages');
    await expect(chat).toContainText('A brand new question', { timeout: 20000 });
    await expect(chat).toContainText(STUB_SEND_REPLY, { timeout: 20000 });
    await expect(chat).not.toContainText('Draft a poster idea');
    expect(server.state().tasks?.[BOT_COZ.id]).toMatch(/^task-/);
    // One-to-one "/" commands: /help lists them, /task starts a new conversation (never sent as "/task").
    const box = page.getByTestId('live-prompt-input');
    await box.fill('/help');
    await box.press('Enter');
    await expect(page.getByTestId('command-help')).toContainText('/skills');
    const before = server.state().tasks?.[BOT_COZ.id];
    await box.fill('/task Write the release notes');
    await box.press('Enter');
    await expect(page.getByTestId('command-output')).toContainText('New conversation started', { timeout: 20000 });
    expect(server.state().tasks?.[BOT_COZ.id]).not.toBe(before);
    expect(server.state().messages[BOT_COZ.id].map((m) => m.text)).toContain('Write the release notes');
    await box.fill('/status');
    await box.press('Enter');
    await expect(page.getByTestId('command-output')).toContainText('Coz:');

    await menu(page, 'new-group');
    await page.getByTestId('new-group-name').fill('Launch room');
    await page.getByTestId(`new-group-members-${BOT_COZ.id}`).check();
    await expect(page.getByTestId('new-group-submit')).toBeDisabled();
    await page.getByTestId(`new-group-members-${BOT_ORION.id}`).check();
    await page.getByTestId('new-group-submit').click();
    await expect(page.getByTestId('group-chat')).toBeVisible({ timeout: 20000 });
    expect(server.state().channels?.[0]).toMatchObject({ name: 'Launch room', memberIds: [BOT_COZ.id, BOT_ORION.id] });

    await page.getByTestId('group-chat-input').fill('Hello team');
    await page.getByTestId('group-chat-send').click();
    const msgs = page.getByTestId('group-chat-messages');
    await expect(msgs).toContainText('Hello team', { timeout: 20000 });
    // Rendered as Markdown (the stub reply's underscores become bold).
    await expect(msgs).toContainText(STUB_SEND_REPLY.replace(/_/g, ''), { timeout: 20000 });
    await expect(msgs).toContainText(BOT_COZ.name);
    expect(server.state().messages['stub-room-1'].filter((m) => m.text === 'Hello team')).toHaveLength(1);

    // @ menu: members with role and status; Enter picks; only the mentioned bot answers (by id).
    const input = page.getByTestId('group-chat-input');
    await input.fill('');
    await input.pressSequentially('@Or');
    await expect(page.getByTestId('mention-menu')).toContainText('Orion');
    await input.press('Enter');
    await expect(input).toHaveValue('@Orion ');
    await input.pressSequentially('Plan the launch');
    await expect(page.getByTestId('group-chat-recipients')).toHaveText('To: @Orion');
    await input.press('Enter');
    await expect(page.getByTestId('group-chat-note')).toContainText('answering: @Orion', { timeout: 20000 });
    await expect.poll(() => server.state().messages['stub-room-1'].filter((m) => (m.from as { botId?: string } | undefined)?.botId === BOT_ORION.id).length).toBe(1);
    // An unknown mention is refused, never sent to the default responder.
    await input.fill('@Ghost hello');
    await input.press('Enter');
    await expect(page.getByTestId('group-chat-error')).toContainText('@Ghost is not a member');
    // "/" menu: Tab completes; /task with two mentions starts a new room conversation for both.
    await input.fill('');
    await input.pressSequentially('/ta');
    await expect(page.getByTestId('command-menu')).toContainText('/task');
    await input.press('Tab');
    await expect(input).toHaveValue('/task ');
    await input.pressSequentially('@Orion @Coz Build a dashboard');
    await input.press('Enter');
    await expect(page.getByTestId('group-chat-note')).toContainText('New task started', { timeout: 20000 });
    const room = () => server.state().messages['stub-room-1'];
    await expect.poll(() => room().filter((m) => m.role === 'bot').map((m) => (m.from as { botId?: string } | undefined)?.botId).sort()).toEqual([BOT_COZ.id, BOT_ORION.id].sort());
    expect(room().filter((m) => m.role === 'user').map((m) => m.text)).toEqual(['@Orion @Coz Build a dashboard']);
    // Unsupported and unknown commands say so; /stop presses Stop on the room.
    await input.fill('/model');
    await input.press('Enter');
    await expect(page.getByTestId('command-error')).toContainText('not supported here');
    await input.fill('/bogus');
    await input.press('Enter');
    await expect(page.getByTestId('command-error')).toContainText('Unknown command /bogus');
    await input.fill('/stop');
    await input.press('Enter');
    await expect(page.getByTestId('group-chat-note')).toContainText('Stop sent');
    expect(server.state().interrupts).toEqual(['--channel stub-room-1 --tree']);
    // History: ↑ on an empty box recalls the last command.
    await input.fill('');
    await input.press('ArrowUp');
    await expect(input).toHaveValue('/stop');
    await input.fill('');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('group-list')).toContainText('Launch room');
  } finally {
    await server.stop();
  }
});

test('Templates and Import: create, use, export; preview, refuse, skip duplicates', async ({ page }) => {
  test.setTimeout(90000);
  const server = await startMausbotServer(workspace());
  try {
    await open(page);
    await server.resume();
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toBeVisible({ timeout: 20000 });

    await menu(page, 'templates');
    await page.getByTestId('template-new').click();
    await page.getByTestId('template-name').fill('Analyst');
    await page.getByTestId('template-role').fill('Data analyst');
    await page.getByTestId('template-soul').fill('Check numbers twice.');
    await page.getByTestId('template-save').click();
    await expect(page.getByTestId('template-row-Analyst')).toContainText('Data analyst');
    const exported = await (await fetch(`${MAUSBOT_BACKEND}/api/templates/export`)).json();
    expect(exported).toMatchObject({ kind: 'pixel-office-bot-templates', templates: [{ name: 'Analyst', soul: 'Check numbers twice.' }] });

    // Use: New Bot opens with the template's fields.
    await page.getByTestId('template-row-Analyst').getByTestId('template-use').click();
    await expect(page.getByTestId('new-bot-role')).toHaveValue('Data analyst');
    await expect(page.getByTestId('new-bot-soul')).toHaveValue('Check numbers twice.');
    await page.keyboard.press('Escape');

    // Import: a file with engine keys is refused and nothing is applied.
    await menu(page, 'import');
    await page.getByTestId('import-text').fill(JSON.stringify({ version: 1, engines: { x: {} }, bots: [{ name: 'Zed' }] }));
    await page.getByTestId('import-check').click();
    await expect(page.getByTestId('import-refused')).toContainText('engine keys');
    await expect(page.getByTestId('import-apply')).toBeDisabled();

    // A team file: Coz exists (skipped), Sam and the room are new.
    const team = {
      version: 1,
      teams: [{ name: 'Support' }],
      bots: [{ name: BOT_COZ.name }, { name: 'Sam', team: 'Support', title: 'Helper' }],
      rooms: [{ name: 'Help desk', members: ['Sam', BOT_COZ.name] }],
    };
    await page.getByTestId('import-text').fill(JSON.stringify(team));
    await page.getByTestId('import-check').click();
    await expect(page.getByTestId('import-duplicates')).toContainText(`bot “${BOT_COZ.name}”`);
    await expect(page.getByTestId('import-plan')).toContainText('bot "Sam": create');
    expect(server.state().bots.some((b) => b.name === 'Sam')).toBe(false);
    await page.getByTestId('import-apply').click();
    await expect(page.getByTestId('import-done')).toBeVisible({ timeout: 20000 });
    expect(server.state().bots.filter((b) => b.name === 'Sam')).toHaveLength(1);
    expect(server.state().channels?.map((c) => c.name)).toEqual(['Help desk']);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('dept-Support')).toContainText('Sam', { timeout: 20000 });
  } finally {
    await server.stop();
  }
});

test('Live Control off: OpenMausBot actions are disabled, Templates still work', async ({ page }) => {
  await page.goto('http://127.0.0.1:5193');
  await expect(page.getByTestId('topbar')).toBeVisible();
  await page.getByTestId('quick-create').click();
  await expect(page.getByTestId('qc-new-bot')).toBeDisabled();
  await expect(page.getByTestId('qc-import')).toBeDisabled();
  await expect(page.getByTestId('qc-templates')).toBeEnabled();
});
