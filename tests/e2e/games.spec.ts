import { expect, test } from '@playwright/test';
import { mockNetwork, playMove } from './helpers';

test.beforeEach(async ({ page }) => {
  await mockNetwork(page);
});

/** A move on the board, then wait until the page has shown it. */
async function mv(page: import('@playwright/test').Page, from: string, to: string) {
  const n = await page.getByTestId('game-moves').locator('.mv').count();
  await playMove(page, 'play-board', from, to, 'white');
  await expect(page.getByTestId('game-moves').locator('.mv')).toHaveCount(n + 1);
}

test('a game against the computer is saved while it is played, can be continued, and is replayed from My games', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-play').click();
  await page.getByTestId('play-level').fill('2');
  await page.getByTestId('play-start').click();
  await expect(page.getByTestId('play-status')).toHaveAttribute('data-phase', 'mine', { timeout: 30_000 });
  await mv(page, 'e2', 'e4');

  // within the session the game is simply still there after looking elsewhere
  await page.getByTestId('nav-home').click();
  await page.getByTestId('nav-play').click();
  await expect(page.getByTestId('game-moves')).toContainText('e4');

  // leaving the game unfinished keeps it: a new game can be set up, and the old one continued from there
  await page.getByTestId('play-new').click();
  await expect(page.getByTestId('play-setup')).toBeVisible();
  await page.getByTestId('unfinished-continue').click();
  await expect(page.getByTestId('game-moves')).toContainText('e4');
  await expect(page.getByTestId('play-status')).toHaveAttribute('data-phase', 'mine', { timeout: 30_000 });

  // resign, then the finished game is in My games and can be replayed
  await page.getByTestId('play-resign').click();
  await page.getByTestId('play-resign-yes').click();
  await expect(page.getByTestId('result-panel')).toHaveAttribute('data-reason', 'resigned');
  await page.getByTestId('play-new').click();
  await page.getByTestId('games-open').click();
  await expect(page.getByTestId('game-row')).toHaveCount(1);
  await expect(page.getByTestId('game-row')).toContainText('You lost');
  await page.screenshot({ path: 'docs/screenshots/41-my-games.png' });
  await page.getByTestId('game-open').click();

  const view = page.getByTestId('game-view');
  await expect(view).toBeVisible();
  await expect(page.getByTestId('view-first')).toBeDisabled(); // starts at the beginning
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('view-first')).toBeEnabled();
  await page.keyboard.press('End');
  await expect(page.getByTestId('view-next')).toBeDisabled();
  await expect(view.getByTestId('view-move').first()).toContainText('e4');
  await page.screenshot({ path: 'docs/screenshots/42-game-replay.png' });
});
