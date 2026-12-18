import { expect, test, type Page } from '@playwright/test';
import { stateWith } from '../fixtures/mausbot/fixtures';
import { MAUSBOT_BASE, startMausbotServer } from './mausbot-server';

const BOTS = [
  { id: 'bot-a', name: 'Bot A' },
  { id: 'bot-b', name: 'Bot B' },
  { id: 'bot-c', name: 'Bot C' },
  { id: 'bot-d', name: 'Bot D' },
];

const shots = process.env.SHOT_DIR;
const shot = async (page: Page, name: string) =>
  shots && page.screenshot({ path: `${shots}/${name}.png` });

let server: Awaited<ReturnType<typeof startMausbotServer>>;
test.beforeAll(async () => {
  server = await startMausbotServer(stateWith(BOTS));
  // Resume once so the first discovery syncs the stub bots into the office.
  await server.resume();
});
test.afterAll(async () => {
  await server.stop();
});

async function boot(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(MAUSBOT_BASE);
  await expect(page.getByTestId('topbar')).toBeVisible();
  await page.waitForFunction(() => (window as any).__office?.camera?.project);
  await expect(page.getByTestId('feed-label')).toHaveText(/^LIVE/);
  return errors;
}

test('first playable scene: synced OpenMausBot bots appear and are labelled', async ({ page }) => {
  const errors = await boot(page);
  for (const b of BOTS)
    await expect(page.getByTestId(`roster-${b.id}`)).toBeVisible({ timeout: 20000 });
  await shot(page, '01-live');
  expect(errors).toEqual([]);
});

test('build mode: place, collide, undo, expand', async ({ page }) => {
  await boot(page);
  await page.getByTestId('build-toggle').click();
  await expect(page.getByTestId('build-panel')).toBeVisible();
  const count = () =>
    page.evaluate(() => (window as any).__office.store.getState().layout.furniture.length);
  const before = await count();
  await page.getByTestId('catalog-plant_small').click();
  // Free tile (3,10) in the work area.
  const p = await page.evaluate(() => (window as any).__office.camera.project(3.5, 0, 10.5));
  await page.mouse.move(p.x, p.y);
  await page.mouse.click(p.x, p.y);
  await expect.poll(count).toBe(before + 1);
  // Occupied tile (desk at 1,7) is refused.
  const q = await page.evaluate(() => (window as any).__office.camera.project(1.5, 0, 7.5));
  await page.mouse.click(q.x, q.y);
  await expect.poll(count).toBe(before + 1);
  await shot(page, '05-build');
  await page.keyboard.press('Control+z');
  await expect.poll(count).toBe(before);
  await page.getByTestId('expand-east').click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__office.store.getState().layout.width))
    .toBe(17);
  await page.getByTestId('build-toggle').click();
  await expect(page.getByTestId('left-sidebar')).toBeVisible();
});

test('characters never stand inside blocked tiles; camera controls respond', async ({ page }) => {
  await boot(page);
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(800);
    const bad = await page.evaluate(() => {
      const o = (window as any).__office;
      return [...o.world.brains.values()]
        .filter(
          (b: any) =>
            o.world.grid.cells[Math.floor(b.z) * o.world.grid.width + Math.floor(b.x)] === 2,
        )
        .map((b: any) => b.id);
    });
    expect(bad).toEqual([]);
  }
  const zoom = () => page.evaluate(() => (window as any).__office.camera.zoomLevel());
  const z0 = await zoom();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(zoom).toBeGreaterThan(z0 + 1);
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-tab-graphics').click();
  await page.getByTestId('stats-toggle').check();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('stats')).toContainText('Draw calls');
  await page.waitForTimeout(1500);
  await shot(page, '07-stats');
});
