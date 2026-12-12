import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { SIMPLE_WHITE_PGN } from '../fixtures/pgn';
import { SAN_SQUARES, chooseSide, continueAfterImport, mockNetwork, playExpected, playLearnLine, playMove } from './helpers';

test.beforeEach(async ({ page }) => {
  await mockNetwork(page);
});

test('search finds Caro-Kann from a partial word and a typo', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('search').fill('caro');
  await expect(page.getByTestId('search-results').locator('button').first()).toContainText('Caro-Kann Defense');
  await page.getByTestId('search').fill('sicilan');
  await expect(page.getByTestId('search-results').locator('button').first()).toContainText('Sicilian Defense');
});

test('family page shows variations and "you are in"; variant page offers Lichess search', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('featured').getByText('Caro-Kann Defense', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Caro-Kann Defense' })).toBeVisible();
  await expect(page.getByTestId('you-are-in')).toContainText('Caro-Kann Defense');
  await expect(page.getByTestId('variants').locator('.card').first()).toBeVisible();
  await page.getByTestId('variants').getByText('Advance Variation', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Caro-Kann Defense: Advance Variation' })).toBeVisible();
  await expect(page.getByTestId('you-are-in')).toContainText('Advance Variation');
  await expect(page.getByTestId('find-more')).toBeVisible();
  // explorer needs a token on current Lichess: shown as a quiet hint, not an error
  await expect(page.getByTestId('explorer-hint')).toBeVisible();
});

test('explorer statistics appear when available', async ({ page }) => {
  const mocks = { explorer: 'ok' as const, requests: [] as string[] };
  await page.unrouteAll();
  await mockNetwork(page, mocks);
  await page.goto('/');
  await page.getByTestId('featured').getByText('Caro-Kann Defense', { exact: true }).click();
  await expect(page.getByTestId('explorer')).toContainText('e5');
  expect(mocks.requests.some((u) => u.includes('explorer.lichess.ovh/lichess?'))).toBe(true);
});

async function openCaroAdvance(page: Page) {
  await page.goto('/');
  await page.getByTestId('featured').getByText('Caro-Kann Defense', { exact: true }).click();
  await page.getByTestId('variants').getByText('Advance Variation', { exact: true }).click();
}

test('explorer without login shows a friendly sign-in prompt; signing in there shows the statistics at once', async ({ page }) => {
  const mocks = { explorer: 'login' as const, requests: [] as string[] };
  await page.unrouteAll();
  await mockNetwork(page, mocks);
  await openCaroAdvance(page);
  await expect(page.getByTestId('explorer-hint')).toContainText('Sign in with Lichess to see what is usually played here. It\'s free.');
  await expect(page.getByTestId('explorer')).toHaveCount(0);
  await page.getByTestId('explorer-login').click();
  await expect(page.getByTestId('explorer')).toContainText('e5'); // no reload, no navigation
  await expect(page.getByTestId('explorer-hint')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Caro-Kann Defense: Advance Variation' })).toBeVisible();
});

test('settings: sign in, see the name, sign out; the explorer follows', async ({ page }) => {
  const mocks = { explorer: 'login' as const, requests: [] as string[] };
  await page.unrouteAll();
  await mockNetwork(page, mocks);
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('lichess-section')).toContainText('Signing in is free');
  await expect(page.getByTestId('keychain-note')).toBeVisible(); // a plain browser has no keychain
  await page.getByTestId('login').click();
  await expect(page.getByTestId('login-status')).toContainText('Signed in as TestUser');
  await page.getByTestId('nav-home').click();
  await page.getByTestId('featured').getByText('Caro-Kann Defense', { exact: true }).click();
  await expect(page.getByTestId('explorer')).toContainText('e5');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('logout').click();
  await expect(page.getByTestId('login')).toBeVisible();
  expect(mocks.requests.some((u) => u.startsWith('DELETE') && u.includes('/api/token'))).toBe(true);
  await page.getByTestId('nav-home').click();
  await page.getByTestId('featured').getByText('Caro-Kann Defense', { exact: true }).click();
  await expect(page.getByTestId('explorer-hint')).toBeVisible();
});

test('a login that survives a restart, and a revoked token falls back to the friendly prompt without errors', async ({ page }) => {
  const mocks = { explorer: 'login' as const, requests: [] as string[] };
  await page.unrouteAll();
  await mockNetwork(page, mocks);
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('login').click();
  await expect(page.getByTestId('login-status')).toContainText('TestUser');
  await page.waitForTimeout(900); // the browser database is saved with a short debounce
  // the stored login is picked up again after a restart
  await page.reload();
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('login-status')).toContainText('TestUser');
  // Lichess now rejects the token (revoked on lichess.org): next explorer call says 401
  await page.unrouteAll();
  await mockNetwork(page, { explorer: 'auth', requests: [] });
  await page.getByTestId('nav-home').click();
  await page.getByTestId('featured').getByText('Caro-Kann Defense', { exact: true }).click();
  await expect(page.getByTestId('explorer-hint')).toBeVisible();
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('login')).toBeVisible();
  await expect(page.getByTestId('login-problem')).toHaveCount(0);
});

test('background index offers study chapters on the variant page and Learn this works', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('search').fill('caro kann advance');
  await page.getByTestId('search-results').getByText('Caro-Kann Defense: Advance Variation', { exact: true }).first().click();
  const chapters = page.getByTestId('chapters');
  await expect(chapters).toContainText('Advance', { timeout: 20_000 });
  await expect(chapters).toContainText('Shreksify');
  await expect(chapters.getByRole('link', { name: 'View on Lichess' }).first()).toBeVisible();
  await chapters.getByTestId('learn-this').first().click();
  await continueAfterImport(page); // the study has a position with several moves for the user: the notice first
  await expect(page.getByTestId('learn-board')).toBeVisible();
  await expect(page.getByTestId('comment')).toBeVisible();
});

test('add a pasted PGN, learn it, then drill it with a right and a wrong answer', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill(SIMPLE_WHITE_PGN);
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await expect(page.getByTestId('add-confirm')).toBeDisabled(); // nothing is chosen for the user
  await expect(page.getByTestId('side-needed')).toBeVisible();
  await chooseSide(page, 'white');
  await page.getByTestId('add-confirm').click();

  // Learn: the app plays the opponent, I play my own moves; comments are shown; cards appear at the end of a line
  await expect(page.getByTestId('learn-board')).toBeVisible();
  let sawComment = false;
  const prompt = page.getByTestId('learn-prompt');
  for (let line = 0; line < 2; line++) {
    for (let g = 0; g < 300; g++) {
      const phase = await prompt.getAttribute('data-phase');
      if (phase === 'done') break;
      if (phase === 'waiting') {
        if ((await page.getByTestId('comment').textContent())?.includes('Develops and eyes f7.')) sawComment = true;
        await playExpected(page);
      } else await page.waitForTimeout(30);
    }
    await expect(page.getByTestId('line-done')).toBeVisible();
    await expect(page.getByTestId('you-are-in')).toContainText('Italian Game');
    if (line === 0) await page.getByTestId('learn-next').click(); // next line
  }
  expect(sawComment).toBe(true);
  await expect(page.getByTestId('start-drill')).toBeVisible();

  // Home shows what is due
  await page.getByTestId('nav-home').click();
  await expect(page.getByTestId('today-count')).toHaveText('7');
  await page.getByTestId('train-now').click();

  // Drill: first question is 1.e4 – answer wrong, get the arrow, play it for me, then answer the rest correctly.
  const board = 'drill-board';
  await expect(page.getByTestId('drill-prompt')).toHaveAttribute('data-phase', 'ask');
  await expect(page.getByTestId('drill-prompt')).toHaveAttribute('data-expected', /.+/);
  const first = (await page.getByTestId('drill-prompt').getAttribute('data-expected')) ?? ''; // the lines are mixed: not always 1.e4
  await expect(page.getByTestId('analyse-position')).toHaveCount(0); // not while the question is open
  await playMove(page, board, 'a2', 'a3');
  await expect(page.getByTestId('feedback')).toContainText(first);
  await expect(page.getByTestId('drill-prompt')).toHaveAttribute('data-phase', 'revealed');
  await expect(page.getByTestId('analyse-position')).toBeVisible(); // after an answer
  await expect(page.getByTestId('play-from-here')).toBeVisible();
  await page.keyboard.press('Enter'); // "play it for me"

  // the missed 1.e4 comes back later in this session: play whatever is asked, until the summary
  const drillPrompt = page.getByTestId('drill-prompt');
  const drillSummary = page.getByTestId('summary');
  const asked: string[] = [];
  for (let g = 0; g < 12; g++) {
    await expect(drillPrompt.or(drillSummary)).toBeVisible({ timeout: 15_000 });
    if (await drillSummary.isVisible()) break;
    await expect(drillPrompt).toHaveAttribute('data-phase', 'ask', { timeout: 15_000 });
    await expect(drillPrompt).toHaveAttribute('data-expected', /.+/, { timeout: 15_000 });
    const san = (await drillPrompt.getAttribute('data-expected')) ?? '';
    asked.push(san);
    await playMove(page, board, ...SAN_SQUARES[san]!);
    // wait until the board has moved on to the next question (or the session has ended)
    await page.waitForFunction(
      (prev) => {
        const el = document.querySelector('[data-testid="drill-prompt"]');
        return !el || el.getAttribute('data-phase') !== 'ask' || el.getAttribute('data-expected') !== prev;
      },
      san,
    );
  }
  // the 7 questions: the 6 others, and the one missed first, which came back once
  expect(asked).toHaveLength(7);
  expect(asked.filter((san) => san === first)).toEqual([first]);
  await expect(page.getByTestId('summary')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('summary')).toContainText('6 of 7');
  await page.getByTestId('summary-done').click();
  // nothing left today, but the user can still practise
  await expect(page.getByTestId('train-now')).toHaveText('Practise anyway');
  await expect(page.getByTestId('today-count')).toHaveText('0');

  // the opening's own Train button works too, and the session asks the learned moves again
  await page.getByTestId('nav-repertoire').click();
  await page.getByTestId('opening-card').getByRole('button', { name: 'Train' }).click();
  await expect(page.getByTestId('drill-prompt')).toHaveAttribute('data-phase', 'ask', { timeout: 15_000 });
  await expect(page.getByTestId('drill-progress')).toContainText('of 7');

  await page.getByTestId('nav-home').click();
  await page.getByTestId('train-now').click();
  await expect(page.getByTestId('drill-prompt')).toHaveAttribute('data-phase', 'ask', { timeout: 15_000 });
});

test('importing a Lichess chapter link offers to follow its author', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill('https://lichess.org/study/AAAAAAAA/BBBBBBBB');
  await expect(page.getByTestId('add-preview')).toContainText('Advance');
  await expect(page.getByTestId('add-preview')).toContainText('testauthor');
  await expect(page.getByTestId('side-black')).toContainText('Suggestion'); // a suggestion, not a choice
  await expect(page.getByTestId('side-question')).toHaveAttribute('data-chosen', '');
  await chooseSide(page, 'black');
  await page.getByTestId('add-confirm').click();
  await expect(page.getByTestId('import-notice-continue')).toBeVisible(); // several moves for the user in one position
  await page.getByTestId('import-notice-continue').click();
  await expect(page.getByTestId('follow-ask')).toContainText('testauthor');
  await page.getByTestId('follow-yes').click();
  await expect(page.getByTestId('learn-board')).toBeVisible();
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('authors')).toContainText('testauthor');
});

test('unreadable input and failing links show friendly errors', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill('https://lichess.org/study/ZZZZZZZZ');
  await expect(page.getByTestId('add-error')).toBeVisible();
  await page.getByTestId('add-input').fill('hello there');
  await expect(page.getByTestId('add-preview')).toHaveCount(0);
});

test('settings: switch language to Danish', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('language').selectOption('da');
  await page.getByTestId('nav-home').click();
  await expect(page.getByRole('heading', { name: 'Hvad vil du lære i dag?' })).toBeVisible();
});

test('problem children list and review in Learn', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill(SIMPLE_WHITE_PGN);
  await chooseSide(page, 'white');
  await page.getByTestId('add-confirm').click();
  await continueAfterImport(page);
  await expect(page.getByTestId('learn-board')).toBeVisible();
  await playLearnLine(page, 'white');
  await expect(page.getByTestId('line-done')).toBeVisible();
  await page.getByTestId('nav-home').click();
  await page.evaluate(async () => {
    const z = (window as unknown as { __chessbloom: { repos: { db: { execute(sql: string): Promise<unknown> } }; bump(): void } }).__chessbloom;
    await z.repos.db.execute('UPDATE review_card SET fails = 4 WHERE node_idx = 1');
    z.bump();
  });
  await expect(page.getByRole('button', { name: '1 problem move' })).toBeVisible();
  await page.getByTestId('nav-problems').click();
  await expect(page.getByTestId('problems')).toContainText('e4');
  await page.getByTestId('problem-learn').click();
  await expect(page.getByTestId('learn-board')).toBeVisible();
});
