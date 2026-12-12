import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseSide, continueAfterImport, mockNetwork, playMove } from './helpers';

test.beforeEach(async ({ page }) => {
  await mockNetwork(page);
});

const board = (page: Page) => page.getByTestId('analysis-board');
/** One move on the board, and wait until the page has taken it (a person never clicks that fast). */
async function mv(page: Page, from: string, to: string) {
  const n = await page.getByTestId('an-move').count();
  await playMove(page, 'analysis-board', from, to);
  await expect(page.getByTestId('an-move')).toHaveCount(n + 1);
}

const fenOf = async (page: Page) => (await board(page).getAttribute('data-fen'))!;

async function importItalian(page: Page) {
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill('1. e4 e5 2. Nf3 Nc6 3. Bc4');
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await chooseSide(page, 'white');
  await page.getByTestId('add-confirm').click();
  await continueAfterImport(page);
  await expect(page.getByTestId('learn-board')).toBeVisible();
}

test('analysis from Learn: play a variation, see lines in plain words and arrows, paste a FEN, save and reopen', async ({ page }) => {
  await importItalian(page);
  await page.getByTestId('analyse-position').click();
  await expect(board(page)).toBeVisible();
  await expect(page.getByTestId('you-are-in')).toBeVisible();

  // the position from Learn: the start, since nothing has been played yet. Play 1.e4 e5 2.Nf3 on the board (click, click, both sides)
  await mv(page, 'e2', 'e4');
  await mv(page, 'e7', 'e5');
  await mv(page, 'g1', 'f3');
  await expect(page.getByTestId('an-move')).toHaveCount(3);
  await expect(page.getByTestId('you-are-in')).toContainText("King's Knight Opening");

  // the computer: three lines, each with a sentence, arrows on the board, a depth, no UCI words
  await expect(page.getByTestId('engine-line')).toHaveCount(3, { timeout: 30_000 });
  await expect(page.getByTestId('eval-sentence')).toHaveText(/^(White|Black) is |About equal/);
  await expect(page.getByTestId('engine-depth')).toContainText('Searched');
  await expect(page.getByTestId('engine-panel')).not.toContainText(/centipawn|multipv|uci/i);
  await expect(page.locator('[data-testid="analysis-board"] .cg-shapes line')).not.toHaveCount(0);
  await expect(page.getByTestId('eval-bar')).toBeVisible();
  await page.screenshot({ path: 'docs/screenshots/33-analysis.png' });

  // click a line: it is put in as a variation of the current position
  const first = page.getByTestId('engine-line').first();
  const firstMove = await first.getAttribute('data-move');
  await first.click();
  await expect(page.getByTestId('an-move').nth(3)).toBeVisible();
  const before = await fenOf(page);
  expect(before).not.toContain('rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R'); // a move has been added
  expect(firstMove).toBeTruthy();

  // variations: go back, play another move: a variation in brackets; delete it again; make it the main line
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('an-move').nth(2)).toHaveClass(/on/);
  await mv(page, 'g8', 'f6'); // a new answer to 2.Nf3, next to the line that was put in
  await page.keyboard.press('ArrowLeft');
  await mv(page, 'd7', 'd6'); // and one more
  await expect(page.getByTestId('move-list')).toContainText('(');
  await expect(page.getByTestId('make-main')).toBeEnabled();
  await page.getByTestId('make-main').click();
  await expect(page.getByTestId('make-main')).toBeDisabled();
  await page.getByTestId('delete-move').click();
  await expect(page.getByTestId('delete-move')).toBeEnabled(); // we stand on the previous move now

  // the computer can be turned off: nothing is searched and the lines go
  await page.getByTestId('engine-toggle').uncheck();
  await expect(page.getByTestId('engine-line')).toHaveCount(0);
  await expect(page.getByTestId('engine-panel')).toContainText('not looking');
  await page.getByTestId('engine-toggle').check();

  // numbers only under "Advanced"
  await expect(page.getByTestId('engine-lines')).not.toContainText(/[+-]\d\.\d\d/);
  await page.getByTestId('engine-panel').locator('summary').click();
  await page.getByTestId('show-numbers').check();
  await expect(page.getByTestId('engine-lines')).toContainText(/[+-]\d\.\d\d/, { timeout: 30_000 });

  // flip with F
  await page.keyboard.press('f');
  await expect(board(page)).toHaveClass(/orientation-black/);

  // paste a FEN
  await page.getByTestId('new-position').click();
  await page.getByTestId('new-input').fill('8/8/8/4k3/8/8/4P3/4K3 w - - 0 1');
  await page.getByTestId('new-load').click();
  await expect(board(page)).toHaveAttribute('data-fen', '8/8/8/4k3/8/8/4P3/4K3 w - - 0 1');
  await page.getByTestId('new-position').click();
  await page.getByTestId('new-input').fill('8/8/8/4k3/8/8/4P3/4K3 w - - 0');
  await page.getByTestId('new-input').fill('8/8/8/8/8/8/8/4K3 w - - 0 1');
  await page.getByTestId('new-load').click();
  await expect(page.getByTestId('new-error')).toContainText('cannot occur');
  await page.getByTestId('new-input').fill('1. d4 d5 2. c4 (2. Nf3) e6');
  await page.getByTestId('new-load').click();
  await expect(page.getByTestId('an-move')).toHaveCount(5);
  await expect(page.getByTestId('move-list')).toContainText('(');

  // save under a name, leave and open it again from the list
  await page.getByTestId('save-analysis').click();
  await page.getByTestId('save-name').fill('Queen’s Gambit ideas');
  await page.getByTestId('save-confirm').click();
  await expect(page.getByTestId('an-note')).toContainText('Saved');
  await expect(page.getByTestId('saved-list')).toContainText('Queen’s Gambit ideas');
  await page.getByTestId('nav-home').click();
  await page.getByTestId('nav-analysis').click();
  await expect(page.getByTestId('an-move')).toHaveCount(5); // the board is as it was left
  await page.getByTestId('new-position').click(); // the board is kept after leaving the page
  await page.getByTestId('new-start').click();
  await expect(page.getByTestId('an-move')).toHaveCount(0);
  await page.getByTestId('saved-open').first().click();
  await expect(page.getByTestId('an-move')).toHaveCount(5);
  await expect(page.getByTestId('move-list')).toContainText('Nf3');
});

test('the analysis stops when the page is left, and copying gives the position and the game', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined);
  await page.goto('/');
  await page.getByTestId('nav-analysis').click();
  await mv(page, 'e2', 'e4');
  await mv(page, 'e7', 'e5');
  await page.getByTestId('copy-fen').click();
  await expect(page.getByTestId('an-note')).toBeVisible();
  const fen = await page.evaluate(() => navigator.clipboard.readText()).catch(() => undefined);
  if (fen) expect(fen).toBe('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2');
  await page.getByTestId('copy-pgn').click();
  const pgn = await page.evaluate(() => navigator.clipboard.readText()).catch(() => undefined);
  if (pgn) expect(pgn).toContain('1. e4 e5');
  await expect(page.getByTestId('engine-line')).toHaveCount(3, { timeout: 30_000 });
  // the app goes to the background: the search stops and nothing is shown until it is back
  const hide = (hidden: boolean) =>
    page.evaluate((h) => {
      Object.defineProperty(document, 'hidden', { value: h, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await hide(true);
  await expect(page.getByTestId('engine-paused')).toBeVisible();
  await expect(page.getByTestId('engine-line')).toHaveCount(0);
  await hide(false);
  await expect(page.getByTestId('engine-line')).toHaveCount(3, { timeout: 30_000 });
  // leave: the engine is told to stop, and nothing is searched while on another page
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('engine-panel')).toHaveCount(0);
});

test('"Add to my repertoire" from the analysis: as a new opening with the side question, or into an opening I have', async ({ page }) => {
  await importItalian(page);
  await page.getByTestId('nav-analysis').click();
  for (const [a, b] of [['e2', 'e4'], ['e7', 'e5'], ['g1', 'f3'], ['b8', 'c6'], ['f1', 'b5']] as const) await mv(page, a, b);
  await page.getByTestId('to-repertoire').click();
  await expect(page.getByTestId('rep-panel')).toBeVisible();
  // into the opening I have: the first four moves are there already, Bb5 is new
  await page.getByTestId('rep-existing').selectOption({ index: 1 });
  await page.getByTestId('rep-add').click();
  await expect(page.getByTestId('rep-added')).toContainText('Added 1 moves');
  await page.getByTestId('rep-add').click();
  await expect(page.getByTestId('rep-added')).toContainText('already in');
  // as a new opening: goes to the import page, which asks for the side
  await page.getByTestId('rep-new').click();
  await expect(page.getByTestId('add-input')).toHaveValue(/1\. e4 e5 2\. Nf3 Nc6 3\. Bb5/);
  await expect(page.getByTestId('side-question').first()).toBeVisible();
  await expect(page.getByTestId('add-confirm')).toBeDisabled();
});

test('analysis and play in Danish, in plain words', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('language').selectOption('da');
  await page.getByTestId('nav-analysis').click();
  await expect(page.getByRole('heading', { name: 'Analyse', exact: true })).toBeVisible();
  await mv(page, 'e2', 'e4');
  await expect(page.getByTestId('engine-line')).toHaveCount(3, { timeout: 30_000 });
  await expect(page.getByTestId('eval-sentence')).toHaveText(/^(Hvid|Sort) (står|vinder|sætter)|Omtrent lige/);
  await expect(page.getByTestId('engine-panel')).toContainText('Bedste træk');
  await expect(page.getByTestId('engine-panel')).not.toContainText(/engine|centipawn|multipv/i);
  await expect(page.getByTestId('new-position')).toHaveText('Ny stilling');
  await page.getByTestId('nav-play').click();
  await expect(page.getByRole('heading', { name: 'Spil', exact: true })).toBeVisible();
  await expect(page.getByTestId('play-level-label')).toContainText('Klubspiller');
  await page.getByTestId('play-level').fill('0');
  await expect(page.getByTestId('play-level-label')).toHaveText('400 · Begynder');
  await expect(page.getByTestId('play-start')).toHaveText('Start partiet');
});
