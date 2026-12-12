import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mockNetwork } from './helpers';
import type { Mocks } from './helpers';

const line = (id: string, createdAt: number, black: string) =>
  JSON.stringify({ id, createdAt, variant: 'standard', pgn: `[Event "Rated blitz game"]\n[White "TestUser"]\n[Black "${black}"]\n[Date "2026.01.01"]\n[Result "1-0"]\n\n1. d4 d5 2. Bf4 1-0` });
const GAMES = [line('aaaaaaaa', 1000, 'Ada'), line('bbbbbbbb', 2000, 'Bo')].join('\n');

/** A token is pasted in Settings: with the mocks that is a signed-in user. */
async function signIn(page: Page) {
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('lichess-section').getByText('Advanced').click();
  await page.getByTestId('token').fill('lio_TEST');
  await page.getByTestId('token').blur();
}

const asked = (mocks: Mocks) => mocks.requests.filter((u) => u.includes('/api/games/user/'));

test('asked once after signing in; yes fetches the games, and they can be removed', async ({ page }) => {
  const mocks: Mocks = { explorer: 'ok', requests: [], userGames: GAMES };
  await mockNetwork(page, mocks);
  await page.goto('/');
  await expect(page.getByTestId('sync-prompt')).toHaveCount(0);
  await signIn(page);
  await expect(page.getByTestId('sync-prompt')).toBeVisible();
  expect(asked(mocks)).toHaveLength(0);

  await page.getByTestId('sync-yes').click();
  await expect(page.getByTestId('sync-last')).toBeVisible();
  await expect(page.getByTestId('sync-prompt')).toHaveCount(0);
  expect(asked(mocks)[0]).toContain('/api/games/user/TestUser?perfType=blitz%2Crapid%2Cclassical%2Ccorrespondence');

  await page.getByTestId('nav-games').click();
  await page.getByTestId('games-tab-collection').click();
  await expect(page.getByTestId('library-imports')).toContainText('Lichess: TestUser · 2 games');

  await page.getByTestId('nav-settings').click();
  await page.getByTestId('sync-remove').click();
  await page.getByTestId('sync-remove-yes').click();
  await expect(page.getByTestId('sync-toggle')).not.toBeChecked();
  await page.getByTestId('nav-games').click();
  await expect(page.getByTestId('library-empty')).toBeVisible();
});

test('"Not now" fetches nothing and is remembered', async ({ page }) => {
  const mocks: Mocks = { explorer: 'ok', requests: [], userGames: GAMES };
  await mockNetwork(page, mocks);
  await page.goto('/');
  await signIn(page);
  await page.getByTestId('sync-no').click();
  await expect(page.getByTestId('sync-prompt')).toHaveCount(0);
  await expect(page.getByTestId('sync-toggle')).not.toBeChecked();
  expect(asked(mocks)).toHaveLength(0);
});
