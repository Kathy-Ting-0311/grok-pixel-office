import { expect, test } from '@playwright/test';
import { BOT_COZ, BOT_ORION, ORION, stateWith } from '../fixtures/mausbot/fixtures';
import { MAUSBOT_BACKEND, MAUSBOT_BASE, startMausbotServer } from './mausbot-server';

const post = async (path: string) => fetch(`${MAUSBOT_BACKEND}${path}`, { method: 'POST' });

/** Polls until the roster snapshot exists (the first discovery has completed and persisted). */
async function waitRoster() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${MAUSBOT_BACKEND}/api/live-control/roster`);
      if (r.ok && (await r.json()).roster) return;
    } catch {
      /* server not ready */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('roster never synced');
}

test('new OpenMausBot bot joins: 新人入職 notice and a new office character', async ({ page }) => {
  const server = await startMausbotServer(stateWith([BOT_COZ]));
  try {
    await page.goto(MAUSBOT_BASE);
    await expect(page.getByTestId('topbar')).toBeVisible();

    // Resume so the first discovery runs and syncs the stub bots.
    await server.resume();
    await waitRoster();
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toBeVisible();

    // Add an unmapped bot, then force a fresh discovery via reconnect.
    server.stub.setState(stateWith([BOT_COZ, BOT_ORION]));
    await post('/api/live-control/reconnect');

    await expect(page.getByTestId('staff-notice-joined')).toContainText('Orion', { timeout: 20000 });
    await expect(page.getByTestId('staff-notice-live')).toContainText('OpenMausBot Live');
    await expect(page.getByTestId(`roster-${ORION}`)).toBeVisible({ timeout: 20000 });
  } finally {
    await server.stop();
  }
});

test('New Bot from the interface: creates in OpenMausBot and syncs into the office', async ({
  page,
}) => {
  const server = await startMausbotServer(stateWith([BOT_COZ]));
  try {
    await page.goto(MAUSBOT_BASE);
    await expect(page.getByTestId('topbar')).toBeVisible();
    await server.resume();
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toBeVisible({ timeout: 20000 });

    await page.getByTestId('quick-create').click();
    await page.getByTestId('qc-new-bot').click();
    await expect(page.getByTestId('new-bot-form')).toBeVisible();
    await page.getByTestId('new-bot-name').fill('Researcher');
    await page.getByTestId('new-bot-submit').click();

    // The stub appends the bot; the office re-discovers and syncs it in.
    await expect(page.getByTestId('roster-stub-bot-2')).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('staff-notice-joined')).toContainText('Researcher', {
      timeout: 20000,
    });
  } finally {
    await server.stop();
  }
});

test('profile: name and role are saved in OpenMausBot (by id); office notes and avatar stay local; delete', async ({ page }) => {
  const server = await startMausbotServer(stateWith([BOT_COZ]));
  try {
    await page.goto(MAUSBOT_BASE);
    await server.resume();
    const openProfile = async () => {
      await page.getByTestId(`roster-${BOT_COZ.id}`).click();
      await page.getByRole('button', { name: 'Back to profile' }).click();
    };
    await openProfile();
    const card = page.getByRole('region', { name: 'Employee profile' });
    await expect(card.locator('time')).toHaveAttribute('datetime', '2026-01-02T12:00:00.000Z');
    await expect(card).toContainText(BOT_COZ.id);
    const desk = await page.getByLabel('Assigned desk').inputValue();
    // OpenMausBot settings: rename + role, read back from OpenMausBot.
    await page.getByTestId('bot-settings-name').fill('Juniper');
    await page.getByTestId('bot-settings-role').fill('Art director');
    await page.getByTestId('bot-settings-save').click();
    await expect(page.getByTestId('bot-settings-note')).toHaveText('Saved in OpenMausBot.');
    expect(server.state().bots[0]).toMatchObject({ id: BOT_COZ.id, name: 'Juniper', title: 'Art director' });
    // Office-only notes.
    await card.getByRole('button', { name: 'Edit profile' }).click();
    await card.getByLabel('Specialty').fill('Pixel art');
    await card.getByLabel('Bio').fill('Designs the office.');
    await card.getByRole('button', { name: 'Done editing profile' }).click();
    await card.getByRole('button', { name: 'Customize avatar' }).click();
    await page.getByRole('button', { name: 'bun', exact: true }).click();
    await page.getByTestId('save-style').click();
    await expect.poll(async () => {
      const r = await fetch(MAUSBOT_BACKEND + '/api/state/appearances');
      return (await r.json()).value?.[BOT_COZ.id]?.hairStyle;
    }).toBe('bun');
    await page.reload();
    await openProfile();
    await expect(card).toContainText('Juniper');
    await expect(card).toContainText('Art director');
    await expect(card).toContainText('Pixel art');
    await expect(card).toContainText('Designs the office.');
    await expect(page.getByLabel('Assigned desk')).toHaveValue(desk);
    // A rename made in OpenMausBot shows in the office (it is the source of truth).
    server.stub.setState({ ...server.state(), bots: [{ ...server.state().bots[0], name: 'June' }] });
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toContainText('June', { timeout: 60000 });
    // Delete in OpenMausBot from the office.
    await page.getByTestId('bot-delete').click();
    await page.getByTestId('bot-delete-yes').click();
    await expect.poll(() => server.state().bots.length).toBe(0);
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toHaveCount(0, { timeout: 60000 });
  } finally {
    await server.stop();
  }
});
