import { expect, test } from '@playwright/test';
import { chooseSide, continueAfterImport, mockExplorerTable, mockNetwork } from './helpers';
import { fenAfter } from '../unit/mockExplorer';
import { positionKey } from '../../src/core/explorer';

/** Masters have played 1.e4 d6 2.d4 Nf6 3.Nc3 (one game, Black won); nobody has played the user's 3...g6. */
const REACHED = positionKey(fenAfter('e4 d6 d4 Nf6 Nc3'));
const answer = ({ fen }: { source: 'masters' | 'lichess'; fen: string }) =>
  positionKey(fen) === REACHED
    ? JSON.stringify({
        white: 0,
        draws: 0,
        black: 1,
        moves: [],
        topGames: [{ uci: 'e7e5', id: 'zEaZZlau', winner: 'black', black: { name: 'Carlsen, M.', rating: 2839 }, white: { name: 'Nakamura, Hi', rating: 2816 }, year: 2025, month: '2025-10' }],
      })
    : JSON.stringify({ white: 0, draws: 0, black: 0, moves: [], topGames: [] });

test('a line: model games in the panel, and the game opens where it leaves the line, with that move marked', async ({ page }) => {
  const requests: string[] = [];
  await mockNetwork(page);
  await mockExplorerTable(page, answer, requests);

  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill('1. e4 d6 2. d4 Nf6 3. Nc3 g6');
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await chooseSide(page, 'black');
  await page.getByTestId('add-confirm').click();
  await continueAfterImport(page);
  await page.getByTestId('nav-repertoire').click();
  await page.getByTestId('opening-card').first().getByRole('button').first().click();

  // nothing is looked up until the panel is opened
  expect(requests).toHaveLength(0);
  await page.getByTestId('line-model').first().click();
  await page.getByTestId('model-login-btn').click();
  await expect(page.getByTestId('model-followed')).toContainText('move 3');
  await expect(page.getByTestId('model-stops')).toContainText('From move 3');
  await expect(page.getByTestId('model-stats')).toContainText('100% won');
  await expect(page.getByTestId('model-game')).toHaveCount(1);
  await page.screenshot({ path: 'docs/screenshots/43-model-games.png', fullPage: true });

  await page.getByTestId('model-open').click();
  await expect(page.getByTestId('game-view')).toBeVisible();
  // the replay stands where the game leaves the line; the move that leaves it is marked, and stepping on shows the note
  await expect(page.locator('.mv.deviation')).toHaveText(/e5/);
  await expect(page.locator('[data-testid="view-move"][data-current="true"]')).toHaveText(/Nc3/);
  await page.getByTestId('view-next').click();
  await expect(page.locator('[data-testid="view-move"][data-current="true"]')).toHaveText(/e5/);
  await expect(page.getByTestId('left-repertoire-here')).toContainText('left your line');
});
