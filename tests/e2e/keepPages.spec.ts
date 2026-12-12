import { expect, test } from '@playwright/test';
import { mockNetwork, playMove } from './helpers';

test.beforeEach(async ({ page }) => {
  await mockNetwork(page, { explorer: 'ok', requests: [] });
  await page.goto('/');
});

test('the analysis is as it was after a visit to Settings, by Back and by the menu', async ({ page }) => {
  await page.getByTestId('nav-analysis').click();
  await playMove(page, 'analysis-board', 'e2', 'e4');
  const moves = page.getByTestId('analysis-board');
  await expect(page.getByText('e4', { exact: true }).first()).toBeVisible();
  await expect(moves).toBeVisible();

  await page.getByTestId('nav-settings').click();
  await expect(moves).toHaveCount(0);
  await page.getByTestId('back').click();
  await expect(page.getByText('e4', { exact: true }).first()).toBeVisible();

  await page.getByTestId('nav-games').click();
  await page.getByTestId('nav-analysis').click();
  await expect(page.getByText('e4', { exact: true }).first()).toBeVisible();
  // the board still takes moves where they are clicked
  await playMove(page, 'analysis-board', 'e7', 'e5');
  await expect(page.getByText('e5', { exact: true }).first()).toBeVisible();
});

test('fields, tabs and the scroll position are kept', async ({ page }) => {
  await page.getByTestId('nav-games').click();
  await page.getByTestId('games-tab-collection').click();
  await page.getByTestId('nav-add').click();
  await page.getByRole('textbox').first().fill('not finished yet');
  await page.getByTestId('nav-settings').click();
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  const at = await page.evaluate(() => window.scrollY);
  await page.getByTestId('nav-add').click();
  await expect(page.getByRole('textbox').first()).toHaveValue('not finished yet');
  await page.getByTestId('nav-settings').click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(at);
  await page.getByTestId('nav-games').click();
  await expect(page.getByTestId('games-panel')).toHaveAttribute('data-tab', 'collection');
});
