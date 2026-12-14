import { expect, test } from '@playwright/test';
import { mockNetwork } from './helpers';

test('home renders for a new user', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await mockNetwork(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'What do you want to learn today?' })).toBeVisible();
  await expect(page.getByTestId('featured').locator('.card')).toHaveCount(25);
  await page.screenshot({ path: '/tmp/claude-1000/s/479512605377/scratchpad/home.png', fullPage: false });
  expect(errors).toEqual([]);
});
