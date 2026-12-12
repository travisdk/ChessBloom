import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseSide, continueAfterImport, dragMove, mockNetwork, playMove } from './helpers';

test.beforeEach(async ({ page }) => {
  await mockNetwork(page);
});

const status = (page: Page) => page.getByTestId('play-status');
const myTurn = (page: Page) => expect(status(page)).toHaveAttribute('data-phase', 'mine', { timeout: 30_000 });

/** A move on the game board, then wait until the page has taken it. */
async function mv(page: Page, from: string, to: string, orientation: 'white' | 'black' = 'white') {
  const n = await page.getByTestId('game-moves').locator('.mv').count();
  await playMove(page, 'play-board', from, to, orientation);
  await expect(page.getByTestId('game-moves').locator('.mv')).toHaveCount(n + 1);
}

async function importOpening(page: Page, pgn: string, side: 'white' | 'black') {
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill(pgn);
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await chooseSide(page, side);
  await page.getByTestId('add-confirm').click();
  await continueAfterImport(page);
  await expect(page.getByTestId('learn-board')).toBeVisible();
}

const ruyBlack = '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6';

test('a game at level 800 as Black from one of my openings: the opponent follows the line, I leave it, resign, review the game and see the opening check', async ({ page }) => {
  await importOpening(page, ruyBlack, 'black');
  await page.getByTestId('nav-play').click();
  await expect(page.getByTestId('play-setup')).toBeVisible();
  await page.getByTestId('play-color-black').click();
  await page.getByTestId('play-level').fill('2');
  await expect(page.getByTestId('play-level-label')).toHaveText('800 · Beginner');
  await expect(page.getByTestId('play-clock')).toHaveValue('-1'); // no clock unless asked for
  await expect(page.getByTestId('play-human')).toBeChecked(); // on by default
  await page.getByTestId('play-start-opening').check();
  await expect(page.getByTestId('play-color-white')).toBeDisabled(); // the colour of the opening
  await page.screenshot({ path: 'docs/screenshots/34-play-setup.png' });
  await page.getByTestId('play-start').click();

  // the board is turned to Black, the opponent plays the line's first move, and I am asked
  await expect(page.getByTestId('play-board')).toHaveClass(/orientation-black/);
  await expect(page.getByTestId('color-badge')).toHaveText('You play Black');
  await myTurn(page);
  await expect(page.getByTestId('game-moves')).toContainText('e4');
  await expect(page.getByTestId('play-board')).toHaveAttribute('data-fen', /4P3/);
  await expect(page.getByTestId('analyse-game')).toHaveCount(0);
  await expect(page.getByTestId('eval-bar')).toHaveCount(0); // no evaluation during the game
  await expect(page.getByTestId('you-are-in')).toContainText("King's Pawn");

  // I leave my line with 1...c5, a Sicilian
  await mv(page, 'c7', 'c5', 'black');
  await expect(page.getByTestId('left-repertoire')).toHaveText('You left your repertoire here.');
  await myTurn(page);
  await mv(page, 'a7', 'a6', 'black');
  await myTurn(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'docs/screenshots/35-play-in-progress.png' });

  // resign (asks first)
  await page.getByTestId('play-resign').click();
  await page.getByTestId('play-resign-yes').click();
  await expect(page.getByTestId('result-panel')).toBeVisible();
  await expect(page.getByTestId('result-panel')).toHaveAttribute('data-reason', 'resigned');
  await expect(page.getByTestId('result-panel')).toContainText('You lost');
  await expect(page.getByTestId('play-board')).toBeVisible();

  // the opening check: I left on my first move, my line had 1...e5
  await expect(page.getByTestId('opening-check')).toHaveAttribute('data-kind', 'user');
  await expect(page.getByTestId('oc-text')).toContainText('you left your repertoire with 1... c5');
  await expect(page.getByTestId('oc-text')).toContainText('Your repertoire has: e5');
  await page.getByTestId('oc-card').click();
  await expect(page.getByTestId('oc-done')).toBeVisible();
  const due = await page.evaluate(async () => {
    const z = (window as unknown as { __chessbloom: { repos: { db: { select<T>(s: string): Promise<T[]> } } } }).__chessbloom;
    return (await z.repos.db.select<{ due: number }>('SELECT due FROM review_card'))[0]?.due ?? Infinity;
  });
  expect(due).toBeLessThanOrEqual(Date.now()); // it comes up in Drill now

  // the game is in the list, with its level, side and result
  await page.getByTestId('play-new').click();
  await page.getByTestId('games-open').click();
  await expect(page.getByTestId('game-row')).toHaveCount(1);
  await expect(page.getByTestId('game-row')).toContainText('level 800');
  await expect(page.getByTestId('game-row')).toContainText('Black');
  await expect(page.getByTestId('game-row')).toContainText('You lost');

  // review of the game from the list: marks my moves, shows what was better, and shows the opening check again
  await page.getByTestId('game-analyse').click();
  await expect(page.getByTestId('review-summary')).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId('move-list')).toContainText('c5');
  await expect(page.getByTestId('opening-check')).toHaveAttribute('data-kind', 'user');
});

test('the controls: hint, take back, draw offer, clock, and the game list; play again with the same choices', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-play').click();
  await page.getByTestId('play-color-white').click();
  await page.getByTestId('play-level').fill('0');
  await expect(page.getByTestId('play-level-label')).toHaveText('400 · Beginner');
  await page.getByTestId('play-clock').selectOption({ label: '5+3' });
  await page.getByTestId('play-human').uncheck();
  await expect(page.getByTestId('play-human')).not.toBeChecked();
  await page.getByTestId('play-start').click();

  await expect(page.getByTestId('color-badge')).toHaveText('You play White');
  await myTurn(page);
  await expect(page.getByTestId('clock-me')).toHaveText('5:00');
  await expect(page.getByTestId('clock-opponent')).toHaveText('5:00');
  await expect(page.getByTestId('play-undo')).toBeDisabled(); // nothing to take back yet

  // a hint: an arrow, and it is noted
  await page.getByTestId('play-hint').click();
  await expect(page.getByTestId('play-msg')).toContainText('noted in the game');
  await expect(page.locator('[data-testid="play-board"] .cg-shapes line')).not.toHaveCount(0);

  // a draw offer in the opening: not accepted
  await page.getByTestId('play-draw').click();
  await expect(page.getByTestId('play-msg')).toContainText('does not want a draw');

  // a move; the computer answers after a natural pause (not instantly at this level); then take back my move and its answer
  await mv(page, 'a2', 'a3');
  await expect(status(page)).toHaveAttribute('data-phase', 'thinking');
  await myTurn(page);
  await expect(page.getByTestId('game-moves').locator('.mv')).toHaveCount(2);
  await expect(page.getByTestId('clock-me')).not.toHaveText('5:00'); // the clock runs (plus the increment)
  await page.getByTestId('play-undo').click();
  await expect(page.getByTestId('game-moves').locator('.mv')).toHaveCount(0);
  await myTurn(page);

  // a click on the computer's pieces does nothing; an illegal move is put back
  const fen = await page.getByTestId('play-board').getAttribute('data-fen');
  await playMove(page, 'play-board', 'e7', 'e5');
  await playMove(page, 'play-board', 'e2', 'e5');
  await expect(page.getByTestId('play-board')).toHaveAttribute('data-fen', fen!);

  await page.getByTestId('play-resign').click();
  await page.getByTestId('play-resign-yes').click();
  await expect(page.getByTestId('result-panel')).toContainText('You lost');
  await expect(page.getByTestId('result-reason')).toHaveText('Resigned');
  await expect(page.getByTestId('opening-check')).toBeVisible();
  await page.getByTestId('play-again').click();
  await expect(page.getByTestId('play-board')).toBeVisible();
  await expect(page.getByTestId('result-panel')).toHaveCount(0);
  await expect(page.getByTestId('clock-me')).toBeVisible(); // the same choices: a 5+3 clock
  await expect(page.getByTestId('color-badge')).toHaveText('You play White');
});

test('"Play on from here" from an opening page starts from that position, with its moves', async ({ page }) => {
  await importOpening(page, '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5', 'white');
  await page.getByTestId('nav-repertoire').click();
  await page.getByTestId('opening-card').first().locator('.card-main').click();
  await page.getByTestId('play-from-here').click();
  await expect(page.getByTestId('play-start-here')).toBeChecked();
  await page.getByTestId('play-color-white').click();
  await page.getByTestId('play-level').fill('3');
  await page.getByTestId('play-start').click();
  await expect(page.getByTestId('game-moves')).toContainText('Bc4');
  await expect(page.getByTestId('game-moves').locator('.mv')).toHaveCount(6);
  await expect(page.getByTestId('you-are-in')).toContainText('Italian');
  await myTurn(page); // it is White's move after 3...Bc5
  await mv(page, 'c2', 'c3');
  // the computer is on its own now; resign and see the result
  await page.getByTestId('play-resign').click();
  await page.getByTestId('play-resign-yes').click();
  await expect(page.getByTestId('opening-check')).toHaveAttribute('data-kind', /followed|user|opponent/);
});

test('a game the opponent left my repertoire in: "Build on from here" puts the reply in and opens the builder', async ({ page }) => {
  await importOpening(page, '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5', 'white');
  await page.getByTestId('nav-play').click();
  await expect(page.getByTestId('play-setup')).toBeVisible();
  // a finished game is put in the list (as if it had been played): the opponent answered 2...Nf6
  await page.evaluate(async () => {
    const z = (window as unknown as { __chessbloom: { repos: { games: { add(g: unknown): Promise<number> } }; bump: () => void } }).__chessbloom;
    await z.repos.games.add({
      playedAt: Date.now(),
      level: 1000,
      color: 'white',
      result: '1-0',
      reason: 'resigned',
      opening: "Petrov's Defense",
      hints: 0,
      pgn: '[Event "x"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nf6 3. Nxe5 d6 4. Nf3 Nxe4 1-0',
    });
    z.bump();
  });
  await page.getByTestId('games-open').click();
  await page.getByTestId('game-analyse').click();
  await expect(page.getByTestId('opening-check')).toHaveAttribute('data-kind', 'opponent', { timeout: 90_000 });
  await expect(page.getByTestId('oc-text')).toContainText('your opponent played 2... Nf6');
  await page.getByTestId('oc-build').click();
  await expect(page.getByRole('heading', { name: 'Build on your line' })).toBeVisible();
});

test('the review marks my slips with ?! ? ??, shows what was better, and the opening check says where I left my line', async ({ page }) => {
  await importOpening(page, '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3', 'white');
  await page.getByTestId('nav-play').click();
  await expect(page.getByTestId('play-setup')).toBeVisible();
  // a game that was played (put in the list): 4.Nxe5? loses a knight, and my repertoire had 4.c3
  await page.evaluate(async () => {
    const z = (window as unknown as { __chessbloom: { repos: { games: { add(g: unknown): Promise<number> } }; bump: () => void } }).__chessbloom;
    await z.repos.games.add({
      playedAt: Date.now(),
      level: 1200,
      color: 'white',
      result: '0-1',
      reason: 'resigned',
      opening: '',
      hints: 0,
      pgn: '[Event "x"]\n[Result "0-1"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. Nxe5 Nxe5 5. d4 Bxd4 6. Qxd4 Nxc4 0-1',
    });
    z.bump();
  });
  await page.getByTestId('games-open').click();
  await page.getByTestId('game-analyse').click();
  await expect(page.getByTestId('review-summary')).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId('review-summary')).toContainText(/(inaccuracies|mistakes|blunders): [1-9]/);
  expect(await page.getByTestId('issue').count()).toBeGreaterThan(0);
  await expect(page.getByTestId('issue').filter({ hasText: 'Nxe5' })).toContainText('better was');
  await expect(page.getByTestId('an-move').filter({ hasText: 'Nxe5' }).first()).toHaveAttribute('data-kind', /mistake|blunder/);
  await expect(page.getByTestId('move-list')).toContainText(/Nxe5(\?|\?\?)/);
  // it starts where the first slip was made, with what was played (red) and what was better (green)
  await expect(page.getByTestId('analysis-board').locator('.cg-shapes line')).toHaveCount(2);
  await expect(page.getByTestId('opening-check')).toHaveAttribute('data-kind', 'user');
  await expect(page.getByTestId('oc-text')).toContainText('you left your repertoire with 4. Nxe5');
  await expect(page.getByTestId('oc-text')).toContainText('Your repertoire has: c3');
  await expect(page.getByTestId('color-badge')).toHaveText('You play White');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'docs/screenshots/36-review-and-opening-check.png', fullPage: true });
});

test('a piece can be dragged as White from the very first move (the board is ready when the game starts)', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-play').click();
  await page.getByTestId('play-start').click();
  await expect(status(page)).toHaveAttribute('data-phase', 'mine');
  await dragMove(page, 'play-board', 'e2', 'e4');
  await expect(page.getByTestId('game-moves')).toContainText('e4');
});
