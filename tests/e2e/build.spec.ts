import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseSide, continueAfterImport, mockEngine, playExpected, playLearnLine, mockExplorerTable, mockNetwork, playMove, SAN_SQUARES } from './helpers';
import { explorerAnswers, fenAfter, stat } from '../unit/mockExplorer';
import type { ExplorerTable } from '../unit/mockExplorer';

const epd = (fen: string) => fen.split(' ').slice(0, 4).join(' ');
const RUY = '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6';

test.beforeEach(async ({ page }) => {
  await mockNetwork(page);
});

/** Add the Ruy Lopez line as white, step through it in Learn, and start the drill: the first questions are 1.e4, 2.Nf3, 3.Bb5. */
async function startRuyDrill(page: Page) {
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill(RUY);
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await chooseSide(page, 'white');
  await page.getByTestId('add-confirm').click();
  await expect(page.getByTestId('learn-board')).toBeVisible();
  await playLearnLine(page, 'white');
  await expect(page.getByTestId('line-done')).toBeVisible();
  await page.getByTestId('nav-home').click();
  await page.getByTestId('train-now').click();
  const board = page.getByTestId('drill-board');
  for (const san of ['e4', 'Nf3']) {
    await expect(page.getByTestId('drill-prompt')).toHaveAttribute('data-phase', 'ask', { timeout: 15_000 });
    const before = await board.getAttribute('data-fen');
    const [from, to] = SAN_SQUARES[san]!;
    await playMove(page, 'drill-board', from, to);
    await expect(board).not.toHaveAttribute('data-fen', before!); // the move has landed; only then wait for the next question
  }
  await expect(page.getByTestId('drill-prompt')).toHaveAttribute('data-phase', 'ask', { timeout: 15_000 });
  await expect(board).toHaveAttribute('data-fen', /^r1bqkbnr\/pppp1ppp\/2n5\/4p3\/4P3\/5N2/); // 3. ? is asked
}

const AFTER = (path: string) => epd(fenAfter(path));

test('"Why is my move bad?": plays the opponent\'s answer on the board and says what goes wrong, without numbers', async ({ page }) => {
  await mockEngine(page, {
    byFen: {
      [AFTER('e4 e5 Nf3 Nc6 Bb5')]: { cp: -20, pv: ['a7a6'] },
      // 3.Nxe5? Nxe5 4.d4 Ng6: a knight for a pawn
      [AFTER('e4 e5 Nf3 Nc6 Nxe5')]: { cp: 300, pv: ['c6e5', 'd2d4', 'e5g6'] },
    },
  });
  await startRuyDrill(page);
  const board = page.getByTestId('drill-board');
  const questionFen = await board.getAttribute('data-fen');
  await expect(page.getByTestId('why-btn')).toHaveCount(0); // only after a wrong move
  await playMove(page, 'drill-board', ...SAN_SQUARES.Nxe5!);
  await expect(page.getByTestId('drill-prompt')).toHaveAttribute('data-phase', 'revealed');
  await page.getByTestId('why-btn').click();

  // the board plays: my move, the opponent's best answer and a few more
  await expect(page.getByTestId('why-reasons')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('why-reasons')).toContainText('The opponent wins some material.');
  await expect(page.getByTestId('why-line')).toHaveText('Nxe5 Nxe5 d4 Ng6');
  expect(await board.getAttribute('data-fen')).not.toBe(questionFen);
  await expect(page.getByTestId('why')).not.toContainText(/[+-]\d/); // no centipawn numbers
  await page.screenshot({ path: 'docs/screenshots/09-why-is-my-move-bad.png' });

  // back to the question: the right move is still waiting, and the board is back
  await page.getByTestId('why-back').click();
  await expect(page.getByTestId('why')).toHaveCount(0);
  await expect(board).toHaveAttribute('data-fen', questionFen!);
  await expect(page.getByTestId('drill-prompt')).toHaveAttribute('data-phase', 'revealed');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('drill-prompt')).toHaveAttribute('data-phase', 'ask', { timeout: 15_000 });
});

test('"Why is my move bad?" with the real chess engine in the browser', async ({ page }) => {
  await startRuyDrill(page);
  await playMove(page, 'drill-board', ...SAN_SQUARES.Nxe5!);
  await expect(page.getByTestId('drill-prompt')).toHaveAttribute('data-phase', 'revealed');
  await page.getByTestId('why-btn').click();
  await expect(page.getByTestId('why-reasons')).toBeVisible({ timeout: 40_000 });
  expect(await page.getByTestId('why-reasons').locator('li').count()).toBeGreaterThan(0);
  await expect(page.getByTestId('why-line')).toContainText('Nxe5');
  await expect(page.getByTestId('why')).not.toContainText(/[+-]\d/);
});

test('a move the engine calls fine: a gentle hint, the question stays, nothing is replaced', async ({ page }) => {
  await mockEngine(page, {
    byFen: {
      [AFTER('e4 e5 Nf3 Nc6 Bb5')]: { cp: -20, pv: ['a7a6'] },
      [AFTER('e4 e5 Nf3 Nc6 Bd3')]: { cp: -15, pv: ['g8f6', 'd2d3'] },
    },
  });
  await startRuyDrill(page);
  // Bb5 is the chosen move (first in the study). Bd3 is neither chosen nor set aside, and the engine says it is fine: gentle.
  await playMove(page, 'drill-board', 'f1', 'd3');
  await expect(page.getByTestId('feedback')).toContainText('Good move, but your choice here is Bb5.');
  await expect(page.getByTestId('why-btn')).toHaveCount(0);
  await expect(page.getByTestId('drill-prompt')).toHaveAttribute('data-phase', 'ask');
});

// ---------------------------------------------------------------- the repertoire builder and gap finder

const EARLY = { e4: [stat('e5', 1000)], 'e4 e5 Nf3': [stat('Nc6', 1000)] };
const ITALIAN = 'e4 e5 Nf3 Nc6 Bc4';
const table: ExplorerTable = {
  tail: 0,
  lichess: {
    ...EARLY,
    [ITALIAN]: [stat('Bc5', 600), stat('Nf6', 400)],
    [`${ITALIAN} Bc5 c3`]: [stat('Nf6', 500), stat('d6', 300), stat('Qe7', 100), stat('a6', 100)],
  },
  masters: {
    [`${ITALIAN} Bc5`]: [stat('c3', 400), stat('b4', 100)],
    [`${ITALIAN} Nf6`]: [stat('d3', 300), stat('d4', 50)],
    [`${ITALIAN} Bc5 c3 Nf6`]: [stat('d4', 90)],
    [`${ITALIAN} Bc5 c3 d6`]: [stat('d4', 100)],
  },
};

async function openItalianGroup(page: Page) {
  await page.goto('/');
  await page.getByTestId('search').fill('italian game');
  await page.getByTestId('search-results').getByText('Italian Game', { exact: true }).first().click();
  await expect(page.getByTestId('build-btn')).toBeVisible();
}

test('"Build my repertoire": the guide from the first step to a saved opening, with a preview you can change', async ({ page }) => {
  const requests: string[] = [];
  await mockExplorerTable(page, explorerAnswers(table), requests);
  await mockEngine(page, { byFen: {} });
  await openItalianGroup(page);
  await page.getByTestId('color-white').click();
  await page.getByTestId('build-btn').click();

  // step 1: opening and colour are filled in from the page
  await expect(page.getByTestId('build-opening')).toContainText('Italian Game');
  await expect(page.getByTestId('color-white')).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: 'docs/screenshots/11-build-step-1-opening.png' });
  await page.getByTestId('build-next').click();
  // step 2: level
  await expect(page.getByTestId('build-guide')).toHaveAttribute('data-step', '2');
  await expect(page.getByTestId('level-club')).toBeChecked();
  await page.screenshot({ path: 'docs/screenshots/12-build-step-2-level.png' });
  await page.getByTestId('build-next').click();
  // step 3: coverage, explained in plain words
  await expect(page.getByTestId('coverage-normal')).toBeChecked();
  await expect(page.getByTestId('build-guide')).toContainText('about 85 in 100 opponents');
  await page.screenshot({ path: 'docs/screenshots/13-build-step-3-coverage.png' });
  await page.getByTestId('build-next').click();
  // step 4: a study as the starting point (optional); not signed in, so the guide asks to sign in instead of failing
  await expect(page.getByTestId('start-none')).toBeChecked();
  await expect(page.getByTestId('build-go')).toBeDisabled();
  await page.screenshot({ path: 'docs/screenshots/14-build-step-4-start.png' });
  await page.getByTestId('build-login-btn').click();
  await expect(page.getByTestId('build-go')).toBeEnabled({ timeout: 15_000 });

  await page.getByTestId('build-go').click();
  await expect(page.getByTestId('build-preview')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('preview-summary')).toHaveText(/That gives 4 moves to learn\. You are prepared in about \d+ % of your games\./);
  const nodes = page.getByTestId('tree-node');
  await expect(page.locator('[data-testid="tree-node"][data-san="Bc5"]')).toBeVisible();
  await expect(page.locator('[data-testid="tree-node"][data-san="c3"]')).toBeVisible();
  await expect(page.locator('[data-testid="tree-node"][data-san="d3"]')).toBeVisible();
  expect(requests.some((r) => r.startsWith('masters'))).toBe(true);
  expect(requests.some((r) => r.startsWith('lichess'))).toBe(true);
  await page.screenshot({ path: 'docs/screenshots/15-build-preview.png', fullPage: true });
  const before = await nodes.count();

  // remove a branch: the numbers follow
  const prepared = async () => Number(/about (\d+) %/.exec((await page.getByTestId('preview-summary').textContent())!)![1]);
  const p0 = await prepared();
  await page.locator('ul.build-tree').first().locator(':scope > li[data-san="Nf6"]').getByTestId('tree-remove').first().click();
  await expect(page.getByTestId('preview-summary')).toContainText('That gives 3 moves to learn.');
  expect(await prepared()).toBeLessThan(p0);
  expect(await nodes.count()).toBeLessThan(before);

  // swap my own move in a position for another good one
  await page.locator('[data-testid="tree-node"][data-san="c3"]').getByTestId('tree-swap').first().selectOption('b4');
  await expect(page.locator('[data-testid="tree-node"][data-san="b4"]')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-testid="tree-node"][data-san="c3"]')).toHaveCount(0);

  // save and learn
  await page.getByTestId('build-name').fill('My Italian');
  await page.getByTestId('build-save').click();
  await expect(page.getByTestId('learn-board')).toBeVisible();
  // step to the move I chose myself and see where it comes from
  const source = page.locator('[data-testid="move-source"][data-source="user"]');
  for (let g = 0; g < 100 && !(await source.isVisible()); g++) {
    if ((await page.getByTestId('learn-prompt').getAttribute('data-phase')) === 'waiting') await playExpected(page);
    else await page.waitForTimeout(30);
  }
  await expect(source).toHaveText('Your choice');
  await page.screenshot({ path: 'docs/screenshots/16-learn-move-source.png' });

  await page.getByTestId('nav-repertoire').click();
  await expect(page.getByTestId('rep-white')).toContainText('My Italian');
  await page.getByTestId('rep-white').getByText('My Italian').click();
  await expect(page.getByTestId('built-badge')).toBeVisible();
});

test('"Find gaps": lists what is missing with how often it happens, and fills it in with new cards', async ({ page }) => {
  await mockExplorerTable(page, explorerAnswers(table));
  await mockEngine(page, { byFen: {} });
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3');
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await chooseSide(page, 'white');
  await page.getByTestId('add-confirm').click();
  await continueAfterImport(page);
  await expect(page.getByTestId('learn-board')).toBeVisible();
  await page.getByTestId('nav-repertoire').click();
  await page.getByTestId('rep-white').locator('.card').first().click();

  // not signed in: a sign-in button, not an error
  await expect(page.getByTestId('gaps-login')).toBeVisible();
  await page.getByTestId('gaps-login-btn').click();
  await page.getByTestId('gaps-find').click();
  await expect(page.getByTestId('gap-list')).toBeVisible({ timeout: 20_000 });
  const first = page.getByTestId('gap-text').first();
  await expect(first).toHaveText('After 3...Nf6 you have no answer. It happens in 40 % of your games.');
  await expect(page.getByTestId('gap').first()).toContainText('1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6');
  const count = await page.getByTestId('gap').count();
  expect(count).toBeGreaterThan(3);
  await page.screenshot({ path: 'docs/screenshots/17-gaps-list.png', fullPage: true });

  const stats = () =>
    page.evaluate(async () => {
      const z = (window as unknown as { __chessbloom: { repos: { openings: { list: () => Promise<{ id: number }[]>; stats: (n: number) => Promise<Map<number, { learned: number; totalMoves: number }>> } } } }).__chessbloom;
      const row = (await z.repos.openings.list())[0]!;
      const s = (await z.repos.openings.stats(Date.now())).get(row.id)!;
      return { learned: s.learned, total: s.totalMoves };
    });
  const before = await stats();

  // fill one gap: the master games' favourite answer is added and gets a card
  await page.getByTestId('gap-fill').first().click();
  await expect(page.getByTestId('gaps-message')).toHaveText('Added 1 move. It comes up in Train.', { timeout: 20_000 });
  await expect(page.getByTestId('gap')).toHaveCount(count - 1);
  await expect.poll(async () => (await stats()).learned).toBe(before.learned + 1);

  // fill all of the rest that have an answer
  await page.getByTestId('gap-fill-all').click();
  await expect(page.getByTestId('gaps-message')).toContainText('Added', { timeout: 30_000 });
  await expect.poll(async () => (await stats()).total).toBeGreaterThan(before.total + 1);
});
