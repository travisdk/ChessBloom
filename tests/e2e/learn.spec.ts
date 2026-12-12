import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseSide, continueAfterImport, dragMove, mockNetwork, playLearnLine, playMove } from './helpers';

test.beforeEach(async ({ page }) => {
  await mockNetwork(page);
});

const prompt = (page: Page) => page.getByTestId('learn-prompt');
const board = (page: Page) => page.getByTestId('learn-board');

/** Import "1. d4 e5" (the Englund Gambit) choosing the given side, and land in Learn. */
async function importEnglund(page: Page, side: 'white' | 'black') {
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill('1. d4 e5');
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await chooseSide(page, side);
  await page.getByTestId('add-confirm').click();
  await continueAfterImport(page);
  await expect(board(page)).toBeVisible();
}

const counts = (page: Page) =>
  page.evaluate(async () => {
    const z = (window as unknown as { __chessbloom: { repos: { db: { select<T>(sql: string): Promise<T[]> } } } }).__chessbloom;
    const n = async (t: string) => (await z.repos.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`))[0]!.n;
    return { cards: await n('review_card'), log: await n('review_log'), learned: await n('learned_line') };
  });

test('Englund as White: the side is asked, never guessed; Learn is played by hand, in two rounds, and only then ready for Drill', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill('1. d4 e5');
  await expect(page.getByTestId('add-preview')).toBeVisible();

  // the question, with the app's suggestion and the reason, and nothing chosen
  await expect(page.getByText('Which side do you want to play?')).toBeVisible();
  await expect(page.getByTestId('side-black')).toContainText('Suggestion');
  await expect(page.getByTestId('side-white')).not.toContainText('Suggestion');
  await expect(page.getByTestId('side-why')).toHaveText('Englund Gambit is usually played by black. Choose white if you want to learn to meet it.');
  await expect(page.getByTestId('side-question')).toHaveAttribute('data-chosen', '');
  await expect(page.getByTestId('add-confirm')).toBeDisabled();
  await expect(page.getByTestId('side-needed')).toHaveText('Choose a side to continue.');
  await page.screenshot({ path: 'docs/screenshots/27-side-question.png' });

  await chooseSide(page, 'white');
  await expect(page.getByTestId('side-question')).toHaveAttribute('data-chosen', 'white');
  await expect(page.getByTestId('add-confirm')).toBeEnabled();
  await page.getByTestId('add-confirm').click();
  await continueAfterImport(page);

  // White at the bottom, the mark says so, and the app explains that this is meeting the opening
  await expect(board(page)).toHaveClass(/orientation-white/);
  await expect(page.getByTestId('color-badge')).toHaveText('You play White');
  await expect(page.getByTestId('color-badge')).toHaveAttribute('data-color', 'white');
  await expect(page.getByTestId('meet-note')).toHaveText('You are learning to meet this opening as white.');

  // my move first: the app stops, shows the arrow and waits; there is no "Next"
  await expect(prompt(page)).toHaveAttribute('data-phase', 'waiting');
  await expect(prompt(page)).toHaveAttribute('data-arrow', 'true');
  await expect(prompt(page)).toHaveAttribute('data-expected', 'd2d4');
  await expect(prompt(page)).toContainText('Round 1 of 3');
  await expect(prompt(page)).toContainText('Play the move shown by the arrow.');
  await expect(page.getByTestId('learn-next')).toHaveCount(0);
  await page.keyboard.press('ArrowRight'); // does nothing: the moves are mine to play
  await page.screenshot({ path: 'docs/screenshots/28-learn-with-arrow.png' });
  const start = await board(page).getAttribute('data-fen');
  expect(await counts(page)).toEqual({ cards: 0, log: 0, learned: 0 });

  // a wrong move (dragged) is put back with a friendly note, and counts for nothing
  await dragMove(page, 'learn-board', 'a2', 'a3');
  await expect(prompt(page)).toContainText('Not quite. Try the move with the arrow.');
  await expect(board(page)).toHaveAttribute('data-fen', start!);
  await page.screenshot({ path: 'docs/screenshots/29-learn-rejected-move.png' });
  expect((await counts(page)).log).toBe(0);

  // the right move, dragged: the app plays Black's answer, and round 2 begins
  await dragMove(page, 'learn-board', 'd2', 'd4');
  await expect(prompt(page)).toHaveAttribute('data-round', '2', { timeout: 10_000 });
  await expect(prompt(page)).toHaveAttribute('data-phase', 'waiting');
  expect(await counts(page)).toMatchObject({ cards: 0, learned: 0 }); // not learned after the round with the arrow

  // round 2: no arrow, from memory
  await expect(prompt(page)).toHaveAttribute('data-arrow', 'false');
  await expect(prompt(page)).toContainText('Play it from memory.');
  await expect(page.getByTestId('comment')).not.toContainText('d4'); // nothing gives the move away
  await page.screenshot({ path: 'docs/screenshots/30-learn-without-arrow.png' });

  // a miss brings the arrow up; the round then has to be played once more without it
  await playMove(page, 'learn-board', 'a2', 'a3'); // click, click
  await expect(prompt(page)).toHaveAttribute('data-arrow', 'true');
  await playMove(page, 'learn-board', 'd2', 'd4');
  await expect(prompt(page)).toContainText('Almost. Once more, without the arrow.');
  await expect(prompt(page)).toHaveAttribute('data-phase', 'waiting', { timeout: 10_000 });
  await expect(prompt(page)).toHaveAttribute('data-arrow', 'false');
  expect(await counts(page)).toMatchObject({ cards: 0, learned: 0 }); // still not learned: it needed the arrow

  // played from memory: round three starts from the beginning of the line, and only then are the moves ready for Drill
  await playMove(page, 'learn-board', 'd2', 'd4');
  await expect(prompt(page)).toHaveAttribute('data-round', '3', { timeout: 10_000 });
  await expect(prompt(page)).toContainText('Round 3 of 3');
  expect(await counts(page)).toMatchObject({ cards: 0, learned: 0 });
  await playMove(page, 'learn-board', 'd2', 'd4');
  await expect(page.getByTestId('line-done')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('line-done')).toContainText('1 move added to your practice.');
  expect(await counts(page)).toEqual({ cards: 1, log: 0, learned: 1 }); // and nothing was ever counted as a mistake
  await page.getByTestId('start-drill').click();
  await expect(page.getByTestId('drill-prompt')).toHaveAttribute('data-phase', 'ask', { timeout: 15_000 });
  await expect(page.getByTestId('drill-board')).toHaveClass(/orientation-white/);
  await expect(page.getByTestId('color-badge')).toHaveText('You play White');
});

test('flip the board with F: a move can be played on the flipped board, nothing is saved, and the view is kept when coming back', async ({ page }) => {
  await importEnglund(page, 'white');
  await expect(prompt(page)).toHaveAttribute('data-phase', 'waiting');
  await expect(board(page)).toHaveClass(/orientation-white/);
  await page.keyboard.press('f');
  await expect(board(page)).toHaveClass(/orientation-black/);
  await expect(page.getByTestId('flip-board')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('color-badge')).toHaveText('You play White'); // the saved side is untouched
  await page.screenshot({ path: 'docs/screenshots/31-board-flipped.png' });
  await playMove(page, 'learn-board', 'd2', 'd4', 'black'); // a move on the flipped board
  await expect(prompt(page)).toHaveAttribute('data-round', '2', { timeout: 10_000 });

  // the saved side is still white
  expect(await page.evaluate(async () => {
    const z = (window as unknown as { __chessbloom: { repos: { openings: { list(): Promise<{ color: string }[]> } } } }).__chessbloom;
    return (await z.repos.openings.list())[0]!.color;
  })).toBe('white');

  // the button flips it back; a flipped view is still flipped after leaving the page
  await page.getByTestId('flip-board').click();
  await expect(board(page)).toHaveClass(/orientation-white/);
  await page.keyboard.press('f');
  await expect(board(page)).toHaveClass(/orientation-black/);
  await page.getByRole('button', { name: /Close/ }).click();
  await expect(page.getByTestId('phase-learn')).toBeVisible();
  await page.getByTestId('phase-learn').click();
  await expect(board(page)).toHaveClass(/orientation-black/);
});

test('Back takes my last move back so I can see the position again, and the line can still be finished', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6');
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await chooseSide(page, 'white');
  await page.getByTestId('add-confirm').click();
  await continueAfterImport(page);
  await expect(prompt(page)).toHaveAttribute('data-phase', 'waiting');
  await expect(page.getByTestId('learn-back')).toBeDisabled(); // nothing to go back to yet

  // round 1: play 1.e4, let the app play e5, play 2.Nf3, then go back to see the position again
  await playMove(page, 'learn-board', 'e2', 'e4');
  await expect(prompt(page)).toHaveAttribute('data-expected', 'g1f3', { timeout: 10_000 });
  const before = await board(page).getAttribute('data-fen');
  await playMove(page, 'learn-board', 'g1', 'f3');
  await expect(prompt(page)).toHaveAttribute('data-expected', 'f1b5', { timeout: 10_000 }); // after Nc6
  await page.getByTestId('learn-back').click(); // back to before my last move
  await expect(prompt(page)).toHaveAttribute('data-expected', 'g1f3');
  await expect(board(page)).toHaveAttribute('data-fen', before!);
  await page.keyboard.press('ArrowLeft'); // and once more: before 1.e4
  await expect(prompt(page)).toHaveAttribute('data-expected', 'e2e4');
  await playLearnLine(page, 'white'); // and on through both rounds
  await expect(page.getByTestId('line-done')).toBeVisible();
});

test('Show move in the round from memory: the round does not count, and it is played again', async ({ page }) => {
  await importEnglund(page, 'white');
  await playMove(page, 'learn-board', 'd2', 'd4'); // round 1
  await expect(prompt(page)).toHaveAttribute('data-round', '2', { timeout: 10_000 });
  await page.getByTestId('learn-show').click(); // the app plays d4 for me
  await expect(prompt(page)).toContainText('Almost. Once more, without the arrow.');
  await expect(prompt(page)).toHaveAttribute('data-phase', 'waiting', { timeout: 10_000 });
  await expect(prompt(page)).toHaveAttribute('data-arrow', 'false');
  expect((await counts(page)).learned).toBe(0);
  await playMove(page, 'learn-board', 'd2', 'd4'); // the round is clean now: round three
  await expect(prompt(page)).toHaveAttribute('data-round', '3', { timeout: 10_000 });
  await playMove(page, 'learn-board', 'd2', 'd4');
  await expect(page.getByTestId('line-done')).toBeVisible({ timeout: 10_000 });
  expect((await counts(page)).learned).toBe(1);
});

test('one round is enough when the setting says so', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('learn-passes').selectOption('1');
  await page.getByTestId('nav-home').click();
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill('1. d4 e5');
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await chooseSide(page, 'white');
  await page.getByTestId('add-confirm').click();
  await continueAfterImport(page);
  await expect(prompt(page)).not.toContainText('Round');
  await playMove(page, 'learn-board', 'd2', 'd4');
  await expect(page.getByTestId('line-done')).toBeVisible({ timeout: 10_000 });
  expect((await counts(page)).learned).toBe(1);
});

test('the side mark opens "switch side" with its warning; it is shown in Danish too', async ({ page }) => {
  await importEnglund(page, 'black'); // the usual side: no note about meeting the opening
  await expect(page.getByTestId('meet-note')).toHaveCount(0);
  await expect(page.getByTestId('color-badge')).toHaveText('You play Black');
  await expect(board(page)).toHaveClass(/orientation-black/);
  await page.getByTestId('color-badge').click();
  await expect(page.getByTestId('switch-confirm')).toBeVisible();
  await expect(page.getByTestId('switch-confirm')).toContainText('progress');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('language').selectOption('da');
  await page.getByTestId('nav-repertoire').click();
  await page.getByTestId('opening-card').first().locator('.card-main').click();
  await expect(page.getByTestId('color-badge')).toHaveText('Du spiller sort');
  await expect(page.getByTestId('color-badge')).toBeVisible();
});

test('a study with several chapters asks for the side of every chapter', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill('https://lichess.org/study/AAAAAAAA');
  await expect(page.getByTestId('add-preview')).toBeVisible({ timeout: 15_000 });
  const questions = page.getByTestId('side-question');
  expect(await questions.count()).toBeGreaterThan(1);
  await expect(page.getByTestId('add-confirm')).toBeDisabled();
  for (let i = 0; i < (await questions.count()) - 1; i++) await questions.nth(i).getByTestId('side-black').click();
  await expect(page.getByTestId('add-confirm')).toBeDisabled(); // one chapter is still unanswered
  await questions.last().getByTestId('side-white').click();
  await expect(page.getByTestId('add-confirm')).toBeEnabled();
  await page.screenshot({ path: 'docs/screenshots/32-side-question-chapters.png', fullPage: true });
});

test('after a learned line: see model games, open one, and from its page save a master game', async ({ page }) => {
  // a signed-in user's explorer answers (the default mock answers 401, which signs the user out again)
  await mockNetwork(page, { explorer: 'ok', requests: [] });
  await importEnglund(page, 'white');
  await playLearnLine(page);
  await expect(page.getByTestId('line-done')).toBeVisible();

  await page.getByTestId('learn-masters').click();
  // the list is for signed-in users: sign in once, as a user does
  await page.getByTestId('model-login-btn').click();
  await expect(page.getByTestId('model-game')).toHaveCount(3);
  // best first for White: the win, the draw, then the loss (the only game the mock can send as a PGN)
  await expect(page.getByTestId('model-game').first()).toContainText('1-0');
  await page.getByTestId('model-open').last().click();
  await expect(page.getByTestId('game-view')).toBeVisible();
  await expect(page.getByTestId('view-headers')).toContainText('Nakamura, Hi');

  // the master games of the position, where a game can be saved with the star
  await page.getByTestId('view-masters').click();
  await expect(page.getByTestId('master-game')).toHaveCount(3);
  await page.getByTestId('master-star').first().click();
  await expect(page.getByTestId('master-star').first()).toHaveAttribute('aria-pressed', 'true');
});
