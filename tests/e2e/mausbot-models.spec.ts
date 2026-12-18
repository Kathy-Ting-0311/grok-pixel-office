import { expect, test } from '@playwright/test';
import { BOT_COZ, stateWith } from '../fixtures/mausbot/fixtures';
import { MODELS_DOC, withXaiConnected } from '../fixtures/mausbot/models';
import { MAUSBOT_BASE, startMausbotServer } from './mausbot-server';

const workspace = () => ({
  ...stateWith([
    { ...BOT_COZ, modelSelection: { instanceId: 'claude', model: 'claude-sonnet-5-5' } },
  ]),
  models: MODELS_DOC,
});

test('Live tab: the model picker lists OpenMausBot\'s models and changes the bot\'s model', async ({
  page,
}) => {
  const server = await startMausbotServer(workspace());
  try {
    await page.goto(MAUSBOT_BASE);
    await server.resume();
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toBeVisible({ timeout: 20000 });
    await page.getByTestId(`roster-${BOT_COZ.id}`).click();
    await expect(page.getByTestId('live-tab')).toBeVisible();

    // The bot's current model, as OpenMausBot reports it.
    await expect(page.getByTestId('live-model-picker-current')).toHaveText(
      'Claude · Claude Sonnet 5.5',
      { timeout: 20000 },
    );
    await page.getByTestId('live-model-picker-trigger').click();
    const panel = page.getByTestId('live-model-picker-panel');
    await expect(panel).toBeVisible();

    // Ready engines are listed; engines that need setup are folded away and can't be chosen.
    await expect(panel.getByRole('group', { name: 'Claude' })).toBeVisible();
    await expect(panel.getByRole('group', { name: 'Codex' })).toBeVisible();
    await expect(panel.getByRole('group', { name: 'Kimi' })).toHaveCount(0);
    await page.getByTestId('live-model-picker-setup-toggle').click();
    await expect(panel.locator('[data-model="kimi/kimi-code/k3"]')).toBeDisabled();

    // Search, then pick Codex GPT-6.2-Sol: applied in OpenMausBot straight away.
    await page.getByTestId('live-model-picker-search').fill('sol');
    await expect(panel.locator('[data-model^="claude/"]')).toHaveCount(0);
    await panel.locator('[data-model="codex/gpt-6.2-sol"]').click();
    await expect(page.getByTestId('live-model-note')).toHaveText(/Model changed/, { timeout: 15000 });
    await expect(page.getByTestId('live-model-picker-current')).toHaveText('Codex · GPT-6.2-Sol');
    expect(server.state().bots[0].modelSelection).toEqual({ instanceId: 'codex', model: 'gpt-6.2-sol' });

    // Reasoning effort for a model that takes one.
    await page.getByTestId('live-model-picker-trigger').click();
    await page.getByTestId('live-model-picker-effort-high').click();
    await expect(page.getByTestId('live-model-picker-current')).toHaveText(
      'Codex · GPT-6.2-Sol · High',
      { timeout: 15000 },
    );
    expect(server.state().bots[0].modelSelection).toEqual({
      instanceId: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'high',
    });
  } finally {
    await server.stop();
  }
});

test('an engine connected in OpenMausBot appears in the open picker by itself', async ({ page }) => {
  test.setTimeout(90000);
  const server = await startMausbotServer(workspace());
  try {
    await page.goto(MAUSBOT_BASE);
    await server.resume();
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toBeVisible({ timeout: 20000 });
    await page.getByTestId('quick-create').click();
    await page.getByTestId('qc-new-bot').click();
    await page.getByTestId('new-bot-model-trigger').click();
    const panel = page.getByTestId('new-bot-model-panel');
    await expect(panel.getByRole('group', { name: 'Codex' })).toBeVisible({ timeout: 15000 });
    await expect(panel.getByRole('group', { name: 'xAI' })).toHaveCount(0);

    // The person connects xAI in OpenMausBot. No click here: the server re-reads the catalog
    // (MAUSBOT_MODELS_MS) and the open picker picks up the new revision.
    server.stub.setState({ ...server.state(), models: withXaiConnected() });
    await expect(panel.getByRole('group', { name: 'xAI' })).toBeVisible({ timeout: 45000 });
    await expect(panel.locator('[data-model="xaiApi/grok-4.7"]')).toBeEnabled();
  } finally {
    await server.stop();
  }
});

test('New Bot: create with a chosen model and effort; Refresh re-reads OpenMausBot', async ({
  page,
}) => {
  const server = await startMausbotServer(workspace());
  try {
    await page.goto(MAUSBOT_BASE);
    await server.resume();
    await expect(page.getByTestId(`roster-${BOT_COZ.id}`)).toBeVisible({ timeout: 20000 });

    await page.getByTestId('quick-create').click();
    await page.getByTestId('qc-new-bot').click();
    await page.getByTestId('new-bot-name').fill('Researcher');
    await expect(page.getByTestId('new-bot-model-current')).toHaveText('Agent default');
    await page.getByTestId('new-bot-model-trigger').click();
    const panel = page.getByTestId('new-bot-model-panel');

    // Refresh: a change made in OpenMausBot shows at once.
    server.stub.setState({ ...server.state(), models: withXaiConnected() });
    await page.getByTestId('new-bot-model-refresh').click();
    await expect(panel.getByRole('group', { name: 'xAI' })).toBeVisible({ timeout: 15000 });

    // Rails filter by where the engine runs.
    await page.getByTestId('new-bot-model-rail-local').click();
    await expect(panel.getByRole('group', { name: 'Hermes' })).toBeVisible();
    await expect(panel.getByRole('group', { name: 'Codex' })).toHaveCount(0);
    await page.getByTestId('new-bot-model-rail-all').click();

    await panel.locator('[data-model="codex/gpt-6.2-sol"]').click();
    await page.getByTestId('new-bot-model-trigger').click();
    await page.getByTestId('new-bot-model-effort-max').click();
    // Esc closes the picker first, not the New Bot window.
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(page.getByTestId('new-bot-form')).toBeVisible();
    await expect(page.getByTestId('new-bot-model-current')).toHaveText('Codex · GPT-6.2-Sol · Max');

    await page.getByTestId('new-bot-submit').click();
    await expect(page.getByTestId('roster-stub-bot-2')).toBeVisible({ timeout: 20000 });
    expect(server.state().bots[1].modelSelection).toEqual({
      instanceId: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'max',
    });
  } finally {
    await server.stop();
  }
});
