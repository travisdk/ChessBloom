import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mockNetwork } from './helpers';
import type { Mocks } from './helpers';

async function openFamily(page: Page, mocks: Mocks, title: string) {
  await mockNetwork(page, mocks);
  await page.goto('/');
  await page.getByTestId('featured').getByText(title, { exact: true }).click();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
}

test('the opening page fills up while studies are found, and says it is searching', async ({ page }) => {
  await openFamily(page, { explorer: 'auth', requests: [], studies: 'two-slow' }, 'Caro-Kann Defense');
  await page.getByTestId('variants').getByText('Advance Variation', { exact: true }).click();
  const chapters = page.getByTestId('chapters');
  // the first study arrives and shows up while the second is still being fetched
  await expect(chapters).toContainText('Mini Caro-Kann', { timeout: 15_000 });
  await expect(chapters).not.toContainText('Slow Caro-Kann');
  await expect(page.getByTestId('group-indexing')).toBeVisible();
  // then the slow one joins, without any navigation, and the searching line goes away
  await expect(chapters).toContainText('Slow Caro-Kann', { timeout: 20_000 });
  await expect(page.getByTestId('group-indexing')).toHaveCount(0, { timeout: 20_000 });
});

test('nothing found: friendly, honest text with the two actions, and no "still looking"', async ({ page }) => {
  await openFamily(page, { explorer: 'auth', requests: [] }, 'Sicilian Defense');
  await expect(page.getByTestId('no-studies')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('no-studies')).toContainText("didn't find a study for this opening");
  await expect(page.getByTestId('group-indexing')).toHaveCount(0);
  await expect(page.getByTestId('find-more')).toBeVisible();
  await expect(page.getByTestId('find-more')).toHaveText('Find more on Lichess');
  await page.getByTestId('paste-link').click();
  await expect(page.getByTestId('add-input')).toBeVisible();
});

test('studies that fail to load do not keep "still looking" on forever', async ({ page }) => {
  await openFamily(page, { explorer: 'auth', requests: [], exports: 'fail' }, 'Caro-Kann Defense');
  await page.getByTestId('variants').getByText('Advance Variation', { exact: true }).click();
  await expect(page.getByTestId('no-studies')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('group-indexing')).toHaveCount(0);
});

test('a rate limit is waited out and indexing carries on in the same session', async ({ page }) => {
  const mocks: Mocks = { explorer: 'auth', requests: [], exports: { rateLimited: 3 } };
  await openFamily(page, mocks, 'Caro-Kann Defense');
  await page.getByTestId('variants').getByText('Advance Variation', { exact: true }).click();
  await expect(page.getByTestId('chapters')).toContainText('Mini Caro-Kann', { timeout: 20_000 });
  expect(mocks.requests.filter((u) => u.startsWith('GET') && u.includes('AAAAAAAA.pgn')).length).toBeGreaterThanOrEqual(4); // 3 x 429, then the real one
});

test('explorer: bars are filled in proportion to the move, split into white / draw / black', async ({ page }) => {
  await openFamily(page, { explorer: 'ok', requests: [] }, 'Caro-Kann Defense');
  const bars = page.getByTestId('outcome-bar');
  await expect(bars).toHaveCount(2);
  const [top, second] = await Promise.all([bars.nth(0).boundingBox(), bars.nth(1).boundingBox()]);
  expect(top!.width).toBeGreaterThan(60);
  expect(second!.width / top!.width).toBeCloseTo(330 / 500, 1); // 330 of 500 games
  // e5: 300 white / 50 draws / 150 black -> 60 / 10 / 30 % of the bar
  const seg = async (cls: string) => (await bars.nth(0).locator(`.seg.${cls}`).boundingBox())!.width / top!.width;
  expect(await seg('w')).toBeCloseTo(0.6, 1);
  expect(await seg('d')).toBeCloseTo(0.1, 1);
  expect(await seg('b')).toBeCloseTo(0.3, 1);
  await expect(bars.nth(0)).toHaveAttribute('aria-label', 'White wins 60%, draws 10%, Black wins 30%');
});

for (const scheme of ['light', 'dark'] as const) {
  test(`explorer bars are readable in the ${scheme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openFamily(page, { explorer: 'ok', requests: [] }, 'Caro-Kann Defense');
    const bar = page.getByTestId('outcome-bar').first();
    await expect(bar).toBeVisible();
    const colors = await bar.evaluate((el) => {
      const bg = (c: string) => getComputedStyle(el.querySelector(`.seg.${c}`)!).backgroundColor;
      return { w: bg('w'), d: bg('d'), b: bg('b'), outline: getComputedStyle(el).outlineStyle };
    });
    expect(new Set([colors.w, colors.d, colors.b]).size).toBe(3); // three clearly different fills
    expect(colors.outline).toBe('solid'); // an edge, so the white part never disappears into a light page
    await page.screenshot({ path: `test-results/explorer-bars-${scheme}.png`, clip: (await bar.boundingBox())! });
  });
}
