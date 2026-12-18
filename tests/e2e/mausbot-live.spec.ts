import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BOT_COZ, BOT_ORION, STUB_INITIAL_REPLY, STUB_SEND_REPLY, stateWith } from '../fixtures/mausbot/fixtures';
import { MAUSBOT_BASE, startMausbotServer } from './mausbot-server';

test('flag off (default server): the empty office makes no live-control requests', async ({ page }) => {
  const live: string[] = [];
  page.on('request', (r) => r.url().includes('/api/live-control') && live.push(r.url()));
  await page.goto('http://127.0.0.1:5193');
  await expect(page.getByTestId('topbar')).toBeVisible();
  // The office starts empty (no built-in bots), so the page never calls Live Control.
  expect(live).toEqual([]);
});

test('same-name bots have separate transcripts and sends', async ({
  page,
}) => {
  const server = await startMausbotServer(stateWith([{ ...BOT_ORION, name: 'Maple' }, { ...BOT_COZ, name: 'Maple' }]));
  try {
    await page.goto(MAUSBOT_BASE);
    await expect(page.getByTestId('topbar')).toBeVisible();
    // Every server start begins paused; resume once so the first discovery syncs the stub bot.
    await server.resume();

    // The synced bot appears as its own office character.
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toBeVisible({ timeout: 20000 });
    await page.getByTestId(`roster-${BOT_COZ.id}`).click();
    await expect(page.getByTestId('bot-activity')).toHaveText('Idle');
    const workspace = server.state();
    const now = Date.now();
    workspace.messages[BOT_COZ.id].push(
      { id: 'u3', at: now, role: 'user', kind: 'text', text: 'Review this' },
      { id: 'm4', at: now + 1, role: 'bot', kind: 'activity', text: 'terminal command' },
      { id: 'm5', at: now + 2, role: 'system', kind: 'digest', text: 'private activity log' },
      { id: 'm6', at: now + 3, role: 'bot', kind: 'text', text: 'Intermediate progress' },
    );
    workspace.bots[1].state = 'working';
    server.stub.setState(workspace);
    const dots = page.getByTestId('thinking-dots');
    await expect(dots.locator('i')).toHaveCount(4);
    const chat = page.getByTestId('live-messages');
    await expect(chat).toContainText('Review this');
    await expect(chat).not.toContainText(/Unknown sender|Intermediate progress|terminal command|activity log|\[activity\]/);
    workspace.messages[BOT_COZ.id].push({ id: 'm7', at: Date.now(), role: 'bot', kind: 'text', text: 'Review complete' });
    workspace.messages[BOT_COZ.id].push({ id: 'm8', at: Date.now(), role: 'bot', kind: 'text', phase: 'analysis', text: 'Private reasoning' });
    workspace.bots[1].state = 'idle';
    server.stub.setState(workspace);
    await expect(chat).toContainText('Review complete');
    await expect(dots).toHaveCount(0);
    await expect(chat).not.toContainText(/Intermediate progress|Private reasoning/);
    workspace.bots[1].state = 'waiting on you';
    server.stub.setState(workspace);
    await expect(page.getByTestId('bot-activity')).toHaveText('Waiting for you');

    // The bot's stub transcript is polled back.
    await expect(page.getByTestId('live-messages')).toContainText(STUB_INITIAL_REPLY, {
      timeout: 25000,
    });

    // Direct send to OpenMausBot; the stub appends a reply that the next poll reads.
    await expect(page.getByTestId('live-prompt-input')).toBeVisible({ timeout: 20000 });
    await page.getByTestId('live-prompt-input').fill('Do the thing');
    await page.getByTestId('live-send').click();
    await expect(page.getByTestId('live-messages')).toContainText(STUB_SEND_REPLY, {
      timeout: 25000,
    });
    expect(server.state().messages[BOT_ORION.id]).toEqual([]);
    expect(server.state().messages[BOT_COZ.id].filter((m) => m.text === 'Do the thing')).toHaveLength(1);
  } finally {
    await server.stop();
  }
});

test('paste an image, the bot answers with an image, and the turn lands in Results with its file', async ({ page }) => {
  const server = await startMausbotServer(stateWith([BOT_COZ]));
  try {
    await page.goto(MAUSBOT_BASE);
    await server.resume();
    await page.getByTestId(`roster-${BOT_COZ.id}`).click({ timeout: 20000 });
    const input = page.getByTestId('live-prompt-input');
    await expect(input).toBeVisible({ timeout: 20000 });

    // Paste a real PNG from the clipboard into the composer.
    const png = readFileSync(join(process.cwd(), 'tests/fixtures/mausbot/red-circle.png')).toString('base64');
    await input.focus();
    await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
      document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, png);
    await expect(page.getByTestId('live-pending-file')).toHaveCount(1);
    await expect(page.getByTestId('live-pending-file')).not.toContainText('Uploading', { timeout: 10000 });
    await input.fill('What shape is this?');
    await page.getByTestId('live-send').click();

    // The CLI got the text plus an attachment tag pointing at the office's stored copy, through --message-file.
    await expect.poll(() => server.state().messages[BOT_COZ.id].find((m) => m.role === 'user' && m.text.startsWith('What shape'))?.text, { timeout: 20000 })
      .toMatch(/^What shape is this\?\n\n<attached-image path="\/.+\/artifacts\/[a-f0-9]{24}\/pasted\.png" name="pasted\.png" \/>$/);

    // The owner bubble shows the image, not a path; the bot's generated image renders inline.
    const chat = page.getByTestId('live-messages');
    await expect(chat).not.toContainText('attached-image');
    await expect(chat).toContainText(STUB_SEND_REPLY, { timeout: 25000 });
    const botImage = chat.getByRole('img', { name: 'red-circle.png' });
    await expect(botImage).toBeVisible({ timeout: 25000 });
    expect(await botImage.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);

    // Fullscreen viewer, then download the real bytes.
    await botImage.click();
    await expect(page.getByTestId('artifact-viewer')).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('artifact-viewer').getByTestId('artifact-download').click()]);
    expect(download.suggestedFilename()).toBe('red-circle.png');
    expect(readFileSync((await download.path())!).toString('base64')).toBe(png);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('artifact-viewer')).toHaveCount(0);

    // Results: one done entry for the turn, with the file.
    await page.evaluate(() => (window as any).__office.store.getState().openModal('results'));
    const board = page.getByTestId('results-board');
    // Two turns in this conversation: the stub's earlier "Draft a poster idea" and this one.
    await expect(board.getByTestId('results-list').getByRole('option')).toHaveCount(2, { timeout: 20000 });
    await board.getByTestId('results-search').fill('shape');
    const rows = board.getByTestId('results-list').getByRole('option');
    await expect(rows).toHaveCount(1);
    await rows.first().click();
    await expect(rows.first()).toContainText('What shape is this?');
    await expect(rows.first()).toContainText('done');
    await expect(board.getByTestId('result-detail').getByRole('img', { name: 'red-circle.png' })).toBeVisible();
    await board.getByTestId('results-view-grid').click();
    await expect(board.getByTestId('results-grid').locator('img')).toHaveCount(1);
    await board.getByTestId('results-search').fill('');
    await board.getByTestId('results-type').selectOption('image');
    await expect(board.getByTestId('results-grid').getByRole('option')).toHaveCount(1);
    await board.getByTestId('results-type').selectOption('');
    await board.getByTestId('results-status').selectOption('failed');
    await expect(board.getByTestId('results-empty')).toBeVisible();
  } finally {
    await server.stop();
  }
});
