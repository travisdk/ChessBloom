import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseSide, continueAfterImport, mockEngine, playExpected, playLearnLine, mockExplorerTable, mockNetwork, playMove } from './helpers';
import { explorerAnswers, stat } from '../unit/mockExplorer';
import type { ExplorerTable } from '../unit/mockExplorer';

/** What White plays on move 1 and after 1.d4 e5 (the Englund Gambit), and how the games go on after 2.dxe5. */
const table: ExplorerTable = {
  tail: 0,
  lichess: {
    '': [stat('e4', 500), stat('d4', 400), stat('Nf3', 100)],
    'd4 e5': [stat('dxe5', 780), stat('Nf3', 90), stat('e3', 60), stat('c4', 40), stat('Bf4', 30)],
    'd4 e5 dxe5 Nc6': [stat('Nf3', 900), stat('e3', 100)],
    e4: [stat('e5', 500), stat('c5', 300), stat('e6', 100), stat('c6', 100)],
  },
  masters: {
    'd4 e5 dxe5': [stat('Nc6', 500), stat('Qe7', 100)],
    'd4 e5 dxe5 Nc6 Nf3': [stat('Qe7', 400)],
    e4: [stat('c5', 500), stat('e5', 400), stat('e6', 100)],
  },
};

test.beforeEach(async ({ page }) => {
  await mockNetwork(page);
  await mockExplorerTable(page, explorerAnswers(table));
  await mockEngine(page, { byFen: {} });
});

async function importEnglund(page: Page) {
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill('1. d4 e5');
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await chooseSide(page, 'black');
  await page.getByTestId('add-confirm').click();
}

async function signIn(page: Page) {
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('login').click();
  await expect(page.getByTestId('login-status')).toBeVisible();
  await page.getByTestId('nav-home').click();
}

/** Step to the end of the first line in Learn. */
async function toLineEnd(page: Page) {
  await expect(page.getByTestId('learn-board')).toBeVisible();
  await playLearnLine(page, 'black');
  await expect(page.getByTestId('line-done')).toBeVisible();
}

const OPPONENT_MOVES = 'White usually plays: 2.dxe5 (78 %), 2.Nf3 (9 %), 2.e3 (6 %).';

test('Englund: the line stops where White plays on; the app offers to build on, after the import and in Learn, and the new moves end up in the same opening', async ({ page }) => {
  await importEnglund(page);

  // right after the import, not signed in: a neutral hint and a sign-in button, not an error
  await expect(page.getByTestId('receipt')).toBeVisible();
  await expect(page.getByTestId('ext-login')).toContainText('The app can suggest how the line usually continues. Sign in with Lichess to use it.');
  await expect(page.getByTestId('ext-login')).not.toContainText(/database|explorer|engine|download/i);
  await page.screenshot({ path: 'docs/screenshots/19-suggestion-without-login.png' });

  // signing in shows the suggestion straight away, without navigating
  await page.getByTestId('ext-login-btn').click();
  await expect(page.getByTestId('extend-box')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('ext-moves')).toHaveText(OPPONENT_MOVES);
  await expect(page.getByTestId('extend-box')).toContainText('Your line stops here, but the game goes on.');
  await expect(page.getByTestId('extend-box')).toContainText('about 40 % of your games');
  await page.screenshot({ path: 'docs/screenshots/20-suggestion-after-import.png' });

  // on to Learn: the line is complete, and the same offer is there
  await page.getByTestId('receipt-continue').click();
  await toLineEnd(page);
  await expect(page.getByTestId('extend-box')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('ext-moves')).toHaveText(OPPONENT_MOVES);
  await expect(page.getByTestId('line-done')).not.toContainText('every line'); // that would be misleading here
  await page.screenshot({ path: 'docs/screenshots/21-suggestion-in-learn.png' });

  // build on from here: a quick question the first time, then the preview
  await page.getByTestId('ext-build').click();
  await expect(page.getByTestId('extend-ask')).toBeVisible();
  await expect(page.getByTestId('ask-level-club')).toBeChecked();
  await page.screenshot({ path: 'docs/screenshots/22-build-on-first-question.png' });
  await page.getByTestId('ask-level-strong').check();
  await page.getByTestId('ask-go').click();
  await expect(page.getByTestId('extend-preview')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('extend-summary')).toHaveText(/^That gives \d+ new moves? to learn\. You will be prepared in about \d+ % more of your games\.$/);
  await expect(page.locator('[data-testid="tree-node"][data-san="dxe5"]')).toBeVisible();
  await expect(page.locator('[data-testid="tree-node"][data-san="Nc6"][data-user="true"]')).toBeVisible();
  await page.screenshot({ path: 'docs/screenshots/23-build-on-preview.png', fullPage: true });

  // the choice was saved as the default in Settings
  await page.evaluate(() => (window as unknown as { __chessbloom: { bump(): void } }).__chessbloom.bump());
  const saved = await page.evaluate(async () => (await (window as unknown as { __chessbloom: { repos: { settings: { load(): Promise<{ playerLevel: string; levelChosen: boolean }> } } } }).__chessbloom.repos.settings.load()));
  expect(saved).toMatchObject({ playerLevel: 'strong', levelChosen: true });

  // add and learn: into the SAME opening, and Learn shows the new line
  await page.getByTestId('extend-add').click();
  await expect(page.getByTestId('learn-board')).toBeVisible();
  await expect(page.getByTestId('learn-move').filter({ hasText: 'dxe5' })).toBeVisible(); // the app plays White's move
  await playExpected(page, 'black'); // and I play the new answer
  await expect(page.getByTestId('learn-move').filter({ hasText: 'Nc6' })).toBeVisible();
  const trees = await page.evaluate(async () => {
    const z = (window as unknown as { __chessbloom: { repos: { openings: { list(): Promise<{ id: number; color: string }[]>; getTree(id: number, c: string): Promise<{ nodes: { san: string }[] }> } } } }).__chessbloom;
    const rows = await z.repos.openings.list();
    return { count: rows.length, sans: (await z.repos.openings.getTree(rows[0]!.id, rows[0]!.color)).nodes.map((n) => n.san).filter(Boolean) };
  });
  expect(trees.count).toBe(1);
  expect(trees.sans.slice(0, 3)).toEqual(['d4', 'e5', 'dxe5']);
  expect(trees.sans).toContain('Nc6');
});

test('a line that ends on the user\'s move gets the user\'s best move suggested, from what strong players play', async ({ page }) => {
  await page.goto('/');
  await signIn(page);
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill('1. e4');
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await chooseSide(page, 'black');
  await page.getByTestId('add-confirm').click();
  await expect(page.getByTestId('extend-box')).toBeVisible({ timeout: 15_000 }); // the receipt
  await expect(page.getByTestId('extend-box')).toHaveAttribute('data-turn', 'user');
  await expect(page.getByTestId('ext-moves')).toHaveText('Real games at your level go on from here. Players there usually choose: 1...e5 (50 %), 1...c5 (30 %), 1...e6 (10 %).');
  await page.getByTestId('ext-build').click();
  await page.getByTestId('ask-go').click();
  await expect(page.getByTestId('extend-preview')).toBeVisible({ timeout: 30_000 });
  // the user's own move comes from master games (the most played there), checked by the engine
  await expect(page.locator('[data-testid="tree-node"][data-san="c5"][data-user="true"]')).toBeVisible();
});

test('"Can be extended" on My repertoire and Home, a note on the opening page, and a line after a training session', async ({ page }) => {
  await importEnglund(page);
  await page.getByTestId('ext-login-btn').click();
  await expect(page.getByTestId('extend-box')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('receipt-continue').click();
  await toLineEnd(page); // makes the practice card

  await page.getByTestId('nav-repertoire').click();
  await expect(page.getByTestId('can-extend')).toHaveText('Can be extended', { timeout: 20_000 });
  await page.screenshot({ path: 'docs/screenshots/24-can-be-extended-badge.png' });
  await page.getByTestId('nav-home').click();
  await expect(page.getByTestId('home-extend')).toHaveText('1 of your openings can be extended');

  await page.getByTestId('nav-repertoire').click();
  await page.getByTestId('opening-card').first().locator('.card-main').click();
  await expect(page.getByTestId('cover-note')).toContainText('Your repertoire covers about 0 % of your games.');
  await page.screenshot({ path: 'docs/screenshots/25-opening-page-coverage.png', fullPage: true });

  // after a session: one friendly line with a link, not a dialog
  await page.getByTestId('nav-home').click();
  await page.getByTestId('train-now').click();
  await expect(page.getByTestId('drill-prompt')).toHaveAttribute('data-phase', 'ask', { timeout: 15_000 });
  await playMove(page, 'drill-board', 'e7', 'e5', 'black');
  await expect(page.getByTestId('summary')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('drill-extend')).toContainText('covers only about 0 % of your games');
  await page.getByTestId('drill-extend-link').click();
  await expect(page.getByTestId('cover-note')).toBeVisible();
  await page.getByTestId('cover-build').click();
  await page.getByTestId('ask-go').click(); // the first time: level and thoroughness
  await expect(page.getByTestId('extend-preview')).toBeVisible({ timeout: 30_000 });
});

test('"Not now" hides the offer for this position; "My line should stop here" is remembered, listed, ignored by gaps, and can be removed', async ({ page }) => {
  await importEnglund(page);
  await page.getByTestId('ext-login-btn').click();
  await expect(page.getByTestId('extend-box')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('receipt-continue').click();
  await toLineEnd(page);
  await expect(page.getByTestId('extend-box')).toBeVisible({ timeout: 15_000 });

  // not now: gone, and it stays gone when coming back in the same session
  await page.getByTestId('ext-later').click();
  await expect(page.getByTestId('extend-box')).toHaveCount(0);
  await page.getByTestId('nav-repertoire').click();
  await page.getByTestId('opening-card').first().locator('.card-main').click();
  await page.getByTestId('phase-learn').click();
  await toLineEnd(page);
  await page.waitForTimeout(800);
  await expect(page.getByTestId('extend-box')).toHaveCount(0);

  // a new session asks again; this time: the line stops here on purpose
  await page.reload();
  await page.getByTestId('nav-repertoire').click();
  await page.getByTestId('opening-card').first().locator('.card-main').click();
  await page.getByTestId('phase-learn').click();
  await toLineEnd(page);
  const login = page.getByTestId('ext-login-btn');
  await expect(login.or(page.getByTestId('extend-box'))).toBeVisible({ timeout: 15_000 });
  if (await login.isVisible()) await login.click();
  await expect(page.getByTestId('extend-box')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('ext-stop').click();
  await expect(page.getByTestId('ext-stopped')).toBeVisible();

  // listed on the opening page, no suggestion to build on, and not a gap
  await page.getByTestId('nav-repertoire').click();
  await page.getByTestId('opening-card').first().locator('.card-main').click();
  await expect(page.getByTestId('stop-item')).toHaveText(/1\. d4 e5/);
  await expect(page.getByTestId('cover-build')).toHaveCount(0);
  await page.getByTestId('gaps-find').click();
  await expect(page.getByTestId('gap-list')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('gap-list')).not.toContainText('dxe5');
  await expect(page.getByTestId('gap-list')).toContainText('1. e4'); // other first moves are still gaps
  await page.screenshot({ path: 'docs/screenshots/26-line-stops-here.png', fullPage: true });

  // remove the mark: the offer is back
  await page.getByTestId('stop-remove').click();
  await expect(page.getByTestId('stop-item')).toHaveCount(0);
  await page.getByTestId('phase-learn').click();
  await toLineEnd(page);
  await expect(page.getByTestId('extend-box')).toBeVisible({ timeout: 15_000 });
});

test('without a net there is no offer and no error', async ({ page }) => {
  await page.route('**/explorer.lichess.ovh/**', (r) => r.abort());
  await page.goto('/');
  await signIn(page);
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill('1. d4 e5');
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await chooseSide(page, 'black');
  await page.getByTestId('add-confirm').click();
  await continueAfterImport(page); // straight to Learn
  await toLineEnd(page);
  await page.waitForTimeout(1000);
  await expect(page.getByTestId('extend-box')).toHaveCount(0);
  await expect(page.getByTestId('ext-login')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
});
