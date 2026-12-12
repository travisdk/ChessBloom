import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { Chess } from 'chessops/chess';
import { parseFen } from 'chessops/fen';
import { makeSquare, makeUci, parseUci } from 'chessops/util';
import { SAN_SQUARES, continueAfterImport, mockNetwork, playExpected, playMove } from './helpers';
import type { PuzzleFile } from '../../src/core/puzzleData';
import { treeFromPgn } from '../../src/core/pgn';
import { SIMPLE_WHITE_PGN } from '../fixtures/pgn';

test.beforeEach(async ({ page }) => {
  await mockNetwork(page);
});

async function openCaroAdvance(page: Page) {
  await page.getByTestId('search').fill('caro kann advance');
  await page.getByTestId('search-results').getByText('Caro-Kann Defense: Advance Variation', { exact: true }).first().click();
  await expect(page.getByTestId('chapters')).toContainText('Advance', { timeout: 20_000 });
}

test('an empty Home and an empty repertoire say so, and lead to openings of that colour', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('repertoire-empty')).toContainText('Your repertoire is empty. Pick an opening below to get started.');
  await expect(page.getByTestId('train-now')).toHaveCount(0);
  // the catalogue is still below it, and no longer claims "You play White"
  await expect(page.getByTestId('featured').locator('.card')).toHaveCount(25);
  await expect(page.getByTestId('featured')).toContainText('Typically as White');
  await expect(page.getByTestId('featured')).not.toContainText('You play');

  await page.getByTestId('nav-repertoire').click();
  await expect(page.getByTestId('rep-white-empty')).toContainText('You have no openings as White yet');
  await expect(page.getByTestId('rep-black-empty')).toContainText('You have no openings as Black yet');

  await page.getByTestId('rep-black-find').click();
  await expect(page.getByTestId('colour-filter')).toContainText('Showing openings for black');
  const cards = page.getByTestId('featured').locator('.card');
  await expect(cards.first()).toBeVisible();
  await expect(page.getByTestId('featured')).toContainText('Caro-Kann Defense');
  await expect(page.getByTestId('featured')).not.toContainText('Italian Game');
  await expect(page.getByTestId('featured')).not.toContainText('Typically as White');
  await page.getByTestId('filter-clear').click();
  await expect(page.getByTestId('featured')).toContainText('Italian Game');
});

test('choose Black with the picker, see it under Black, switch colour with a confirmation', async ({ page }) => {
  await page.goto('/');
  await openCaroAdvance(page);

  // the picker starts at the typical colour, can be changed, flips the board and re-sorts the chapters
  await expect(page.getByTestId('color-black')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('group-board')).toHaveAttribute('data-fen', /.+/);
  await expect(page.getByTestId('group-board')).toHaveClass(/orientation-black/);
  const first = page.getByTestId('chapter').first();
  await expect(first).toHaveAttribute('data-fit', 'match');
  await page.getByTestId('color-white').click();
  await expect(page.getByTestId('group-board')).toHaveClass(/orientation-white/);
  await expect(page.getByTestId('chapter').first()).toHaveAttribute('data-fit', 'other');
  await expect(page.getByTestId('other-colour-note').first()).toContainText('Written for black. You can still learn it as white.');
  await page.getByTestId('color-black').click();
  await expect(page.getByTestId('chapter').first()).toHaveAttribute('data-fit', 'match');

  // the choice is remembered for the family
  await page.getByTestId('nav-home').click();
  await openCaroAdvance(page);
  await expect(page.getByTestId('color-black')).toHaveAttribute('aria-pressed', 'true');

  await page.getByTestId('learn-this').first().click();
  await continueAfterImport(page);
  await expect(page.getByTestId('learn-board')).toBeVisible();

  await page.getByTestId('nav-repertoire').click();
  await expect(page.getByTestId('rep-black').getByTestId('opening-card')).toHaveCount(1);
  await expect(page.getByTestId('rep-white-empty')).toBeVisible();

  // switch colour: a warning first, nothing happens until it is confirmed
  await page.getByTestId('rep-black').getByTestId('opening-card').locator('.card-main').click();
  await page.getByTestId('switch-colour').click();
  await expect(page.getByTestId('switch-confirm')).toContainText('progress for this opening starts over');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByTestId('nav-repertoire').click();
  await expect(page.getByTestId('rep-black').getByTestId('opening-card')).toHaveCount(1);

  await page.getByTestId('rep-black').getByTestId('opening-card').locator('.card-main').click();
  await page.getByTestId('switch-colour').click();
  await page.getByTestId('confirm-switch').click();
  await page.getByTestId('nav-repertoire').click();
  await expect(page.getByTestId('rep-white').getByTestId('opening-card')).toHaveCount(1);
  await expect(page.getByTestId('rep-black-empty')).toBeVisible();

  // Home now shows the overview, with a link to the repertoire
  await page.getByTestId('nav-home').click();
  await expect(page.getByTestId('rep-overview')).toContainText('1 as White · 0 as Black');
  await page.getByTestId('open-repertoire').click();
  await expect(page.getByRole('heading', { name: 'My repertoire' })).toBeVisible();
});

test('an opening can be removed from the repertoire page, after a confirmation', async ({ page }) => {
  await page.goto('/');
  await openCaroAdvance(page);
  await page.getByTestId('learn-this').first().click();
  await continueAfterImport(page);
  await expect(page.getByTestId('learn-board')).toBeVisible();
  await page.getByTestId('nav-repertoire').click();

  const card = page.getByTestId('opening-card');
  await card.getByTestId('remove-opening').click();
  await expect(card).toContainText('Remove it and its progress?');
  await card.getByRole('button', { name: 'Cancel' }).click();
  await expect(card).toHaveCount(1);

  await card.getByTestId('remove-opening').click();
  await card.getByTestId('confirm-remove').click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId('rep-black-empty')).toBeVisible();
});

test('"Learn" uses the chosen colour, even for a chapter written for the other side', async ({ page }) => {
  await page.goto('/');
  await openCaroAdvance(page);
  await page.getByTestId('color-white').click();
  await page.getByTestId('learn-this').first().click();
  await continueAfterImport(page);
  await expect(page.getByTestId('learn-board')).toBeVisible();
  await page.getByTestId('nav-repertoire').click();
  await expect(page.getByTestId('rep-white').getByTestId('opening-card')).toHaveCount(1);
  await expect(page.getByTestId('rep-black-empty')).toBeVisible();
});

test('"About this position" from Wikibooks on the opening page and in Learn mode', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('featured').getByText('Caro-Kann Defense', { exact: true }).click();
  // the family page explains the opening before any study is chosen
  const family = page.getByTestId('about-position');
  await expect(family).toBeVisible();
  await expect(family.locator('summary')).toHaveText('About this position');
  await family.locator('summary').click();
  await expect(family).toContainText('Caro-Kann');
  const credit = family.getByRole('link', { name: 'From Wikibooks, CC BY-SA' });
  await expect(credit).toHaveAttribute('href', /^https:\/\/en\.wikibooks\.org\/wiki\/Chess_Opening_Theory\//);
  await readMoreRoundTrip(family);

  // Learn mode: the study's own comment first, the Wikibooks box under it
  await page.getByTestId('nav-home').click();
  await openCaroAdvance(page);
  await page.getByTestId('learn-this').first().click();
  await continueAfterImport(page);
  await expect(page.getByTestId('learn-board')).toBeVisible();
  await playExpected(page, 'black'); // the app plays 1. e4, I play 1... c6
  await expect(page.getByTestId('comment')).toContainText('The Caro-Kann.');
  const box = page.getByTestId('about-position');
  await expect(box).toBeVisible();
  const order = await page.evaluate(() => {
    const c = document.querySelector('[data-testid="comment"]')!;
    const a = document.querySelector('[data-testid="about-position"]')!;
    return c.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING ? 'after' : 'before';
  });
  expect(order).toBe('after');
  // it stays open while stepping, as the user left it on the family page; open it if not
  if (!(await box.evaluate((el) => (el as HTMLDetailsElement).open))) await box.locator('summary').click();
  await expect(box.locator('.about-text')).toContainText(/\w{4,}/);
  await expect(box.getByRole('link', { name: 'From Wikibooks, CC BY-SA' })).toBeVisible();
  await readMoreRoundTrip(box);
});

/** Long texts show only the first sentences with "Read more"; the rest unfolds and folds again. */
async function readMoreRoundTrip(box: Locator) {
  const text = box.getByTestId('about-text');
  await expect(box.getByTestId('read-more')).toBeVisible();
  await expect(box.getByTestId('read-more')).toHaveText('Read more');
  await expect(text).toHaveAttribute('data-expanded', 'false');
  const short = (await text.textContent())!;
  expect(short.match(/[.!?](\s|$)/g)!.length).toBeLessThanOrEqual(3);
  expect(short.trim()).toMatch(/[.!?]$/); // cut at a sentence boundary
  await box.screenshot({ path: 'docs/screenshots/18-wikibooks-read-more.png' });
  await box.getByTestId('read-more').click();
  await expect(text).toHaveAttribute('data-expanded', 'true');
  expect((await text.textContent())!.length).toBeGreaterThan(short.length);
  await expect(box.getByTestId('read-more')).toHaveText('Show less');
  await box.getByTestId('read-more').click();
  await expect(text).toHaveAttribute('data-expanded', 'false');
}

const puzzleFile = JSON.parse(readFileSync(join(process.cwd(), 'src/data/puzzles/fam-caro-kann-defense.json'), 'utf8')) as PuzzleFile;
const byId = new Map(puzzleFile.puzzles.map((p) => [p[0], p]));

async function solutionOf(page: Page) {
  const id = (await page.getByTestId('puzzle').getAttribute('data-puzzle-id'))!;
  const [, fen, moves] = byId.get(id)!;
  const color = fen.split(' ')[1] === 'w' ? 'black' : 'white';
  return { id, color: color as 'white' | 'black', solution: moves.split(' ').slice(1).filter((_, i) => i % 2 === 0) };
}

/** A legal move that is neither the solution nor a mate: the user's mistake. */
function wrongMove(fen: string, moves: string[]): { from: string; to: string } {
  const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
  pos.play(parseUci(moves[0]!)!);
  for (const [from, dests] of pos.allDests()) {
    const piece = pos.board.get(from)!;
    if (piece.role === 'king') continue;
    for (const to of dests) {
      if (piece.role === 'pawn' && (to >> 3 === 0 || to >> 3 === 7)) continue;
      const uci = makeUci({ from, to });
      const t = pos.clone();
      t.play({ from, to });
      if (uci.slice(0, 4) !== moves[1]!.slice(0, 4) && !t.isCheckmate()) return { from: makeSquare(from), to: makeSquare(to) };
    }
  }
  throw new Error('no wrong move found');
}

async function playSolution(page: Page, color: 'white' | 'black', solution: string[]) {
  const board = page.getByTestId('puzzle-board');
  for (const uci of solution) {
    await expect(page.getByTestId('puzzle-prompt')).toHaveAttribute('data-phase', 'user', { timeout: 10_000 });
    const before = (await board.getAttribute('data-fen'))!;
    await playMove(page, 'puzzle-board', uci.slice(0, 2), uci.slice(2, 4), color);
    await expect(board).not.toHaveAttribute('data-fen', before); // the move landed
    // then the app answers (back to the user's turn), or the puzzle is done
    await expect(page.locator('[data-testid="puzzle-prompt"][data-phase="user"]').or(page.getByTestId('puzzle-result'))).toBeVisible();
  }
}

test('tactics: a puzzle solved without a mistake is not shown again; a failed one becomes a repetition card', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('featured').getByText('Caro-Kann Defense', { exact: true }).click();
  await expect(page.getByTestId('analyse-position')).toBeVisible(); // opening pages have the buttons too
  await expect(page.getByTestId('play-from-here')).toBeVisible();
  await page.getByTestId('color-white').click();
  await page.getByTestId('tactics-btn').click();
  await expect(page.getByTestId('puzzle')).toBeVisible();
  await expect(page.getByTestId('analyse-position')).toHaveCount(0); // not before the puzzle is solved
  await expect(page.getByTestId('tactics-level')).toContainText('Level about 1200');

  // 1) solve cleanly
  const one = await solutionOf(page);
  expect(one.color).toBe('white'); // the colour from the picker
  await expect(page.getByTestId('puzzle-prompt')).toHaveAttribute('data-phase', 'user', { timeout: 10_000 });
  await playSolution(page, one.color, one.solution);
  const result = page.getByTestId('puzzle-result');
  await expect(result).toHaveAttribute('data-outcome', 'clean');
  await expect(result).toContainText('Solved without a mistake');
  await expect(page.getByTestId('analyse-position')).toBeVisible(); // after the solution
  await expect(page.getByTestId('puzzle-opening')).toContainText('From a game in the Caro-Kann Defense');
  await expect(result.getByRole('link', { name: 'See the game on Lichess' })).toBeVisible();
  await expect(page.getByTestId('tactics-level')).not.toContainText('Level about 1200'); // level went up

  // 2) the next one: a wrong move first, then the right ones
  await page.getByTestId('puzzle-next').click();
  await expect(page.getByTestId('puzzle-prompt')).toHaveAttribute('data-phase', 'user', { timeout: 10_000 });
  const two = await solutionOf(page);
  expect(two.id).not.toBe(one.id);
  const wrong = wrongMove(byId.get(two.id)![1], byId.get(two.id)![2].split(' '));
  await playMove(page, 'puzzle-board', wrong.from, wrong.to, two.color);
  await expect(page.getByTestId('puzzle-feedback')).toContainText('Not that one. Try again.');
  await playSolution(page, two.color, two.solution);
  await expect(page.getByTestId('puzzle-result')).toHaveAttribute('data-outcome', 'late');
  await expect(page.getByTestId('puzzle-result')).toContainText('It will come back in a few days');

  const counts = await page.evaluate(async () => {
    const z = (window as unknown as { __chessbloom: { repos: { puzzles: { counts(): Promise<{ solved: number; cards: number }> } } } }).__chessbloom;
    return z.repos.puzzles.counts();
  });
  expect(counts).toEqual({ solved: 1, cards: 1 });

  // the solved one is not offered again: keep going until the pool shows a third puzzle, never the first or second
  await page.getByTestId('puzzle-next').click();
  await expect(page.getByTestId('puzzle')).toBeVisible();
  const three = await solutionOf(page);
  expect([one.id, two.id]).not.toContain(three.id);
});

test('tactics: failed puzzles come back in "Train now", a few a day', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('featured').getByText('Caro-Kann Defense', { exact: true }).click();
  await page.getByTestId('tactics-btn').click();
  await expect(page.getByTestId('puzzle-prompt')).toHaveAttribute('data-phase', 'user', { timeout: 10_000 });
  const p = await solutionOf(page);
  // fail it: show the solution, then play it
  await page.getByTestId('puzzle-solution').click();
  await playSolution(page, p.color, p.solution);
  await expect(page.getByTestId('puzzle-result')).toHaveAttribute('data-outcome', 'late');
  await page.getByTestId('tactics-stop').click();

  // not due today (it comes back in a few days): nothing to train
  await expect(page.getByTestId('train-now')).toHaveCount(0);
  await page.evaluate(async () => {
    const z = (window as unknown as { __chessbloom: { repos: { db: { execute(sql: string, p?: unknown[]): Promise<unknown> } }; bump(): void } }).__chessbloom;
    await z.repos.db.execute(`UPDATE puzzle_card SET due = 0`);
    z.bump();
  });
  await expect(page.getByTestId('today-count')).toHaveText('1');
  await page.getByTestId('train-now').click();
  await expect(page.getByTestId('puzzle')).toBeVisible();
  await expect(page.getByTestId('tactics-progress')).toHaveText('Puzzle 1 of 1');
  const again = await solutionOf(page);
  expect(again.id).toBe(p.id);
  await playSolution(page, again.color, again.solution);
  await expect(page.getByTestId('puzzle-result')).toHaveAttribute('data-outcome', 'clean');
  await page.getByTestId('puzzle-next').click();
  await expect(page.getByTestId('tactics-summary')).toContainText('1 of 1 puzzle solved without a mistake');
  await page.getByTestId('summary-done').click();
  await expect(page.getByTestId('repertoire-empty')).toBeVisible(); // nothing due, and still no opening
});

test("today's plan on the front page: a due repetition first, then a new move", async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('nav-home')).toBeVisible();
  // an opening with seven of White's moves, all new but 1.e4, which is due for a repetition
  const tree = treeFromPgn(SIMPLE_WHITE_PGN, 'white')!;
  await page.evaluate(async (t) => {
    const z = (window as unknown as { __chessbloom: { repos: { openings: { create(i: object, tree: unknown, now: number): Promise<number> }; cards: { ensureCards(id: number, idxs: number[], now: number): Promise<number> }; db: { execute(sql: string, p?: unknown[]): Promise<unknown> } }; bump(): void } }).__chessbloom;
    const now = Date.now();
    const id = await z.repos.openings.create({ name: 'Italian', color: 'white', sourceKind: 'pgn' }, t, now);
    const mine = t.nodes.filter((n: { isUserMove: boolean }) => n.isUserMove).map((n: { id: number }) => n.id);
    await z.repos.cards.ensureCards(id, mine, now);
    await z.repos.db.execute(`UPDATE review_card SET reps = 1, state = 2, scheduled_days = 3, stability = 3, difficulty = 5, due = ?, last_review = ? WHERE user_opening_id = ? AND node_idx = 1`, [now - 86_400_000, now - 2 * 86_400_000, id]);
    z.bump();
  }, tree);
  await page.getByTestId('nav-home').click();
  await expect(page.getByTestId('plan-reviews')).toContainText('1');
  await expect(page.getByTestId('plan-new')).toContainText('6');
  await expect(page.getByTestId('train-now')).toBeEnabled();

  await page.getByTestId('train-now').click();
  // the repetition comes first: 1.e4
  const prompt = page.getByTestId('drill-prompt');
  await expect(prompt).toHaveAttribute('data-phase', 'ask', { timeout: 15_000 });
  expect(await prompt.getAttribute('data-expected')).toBe('e4');
  await playMove(page, 'drill-board', ...SAN_SQUARES.e4!);
  await expect(page.getByTestId('drill-progress')).toHaveText('1 of 7', { timeout: 15_000 });
  // then a new move
  await expect(prompt).toHaveAttribute('data-phase', 'ask', { timeout: 15_000 });
  const next = (await prompt.getAttribute('data-expected')) ?? '';
  expect(['Nf3', 'Bc4', 'c3', 'd4', 'Ng5', 'exd5']).toContain(next);
  await playMove(page, 'drill-board', ...SAN_SQUARES[next]!);
  await expect(page.getByTestId('drill-progress')).toHaveText('2 of 7', { timeout: 15_000 });
});
