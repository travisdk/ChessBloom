import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { destsOf, needsPromotion, playBoardMove, START_FEN } from '../../src/core/chessutil';
import type { Route } from '../../src/ui/routes';
import { chooseSide, continueAfterImport, dragMove, mockNetwork, playLearnLine } from './helpers';

/** Screenshots for the review go here, outside the project. */
const SHOTS = join(homedir(), 'Programmering/ClaudeCode/ChessBloom-screenshots/movelist');

/** A legal game of `n` half-moves, the same every run (a small fixed random generator; no castling, no promotion). */
function gameOf(n: number, seed = 7): { ucis: string[]; sans: string[]; fen: string } {
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  let fen = START_FEN;
  const ucis: string[] = [];
  const sans: string[] = [];
  while (ucis.length < n) {
    const pairs: [string, string][] = [];
    for (const [o, ds] of destsOf(fen)) for (const d of ds) pairs.push([o, d]);
    let done = false;
    for (let tries = 0; tries < 200 && !done; tries++) {
      const [o, d] = pairs[Math.floor(rnd() * pairs.length)]!;
      if (needsPromotion(fen, o, d)) continue;
      const m = playBoardMove(fen, o, d);
      if (!m || m.san.startsWith('O-O')) continue;
      ucis.push(m.uci);
      sans.push(m.san);
      fen = m.fen;
      done = true;
    }
    if (!done) throw new Error('no move found');
  }
  return { ucis, sans, fen };
}

type Win = { __chessbloom: { go(r: Route): void } };
async function open(page: Page, r: Route) {
  await page.waitForFunction(() => !!(window as unknown as { __chessbloom?: unknown }).__chessbloom);
  await page.evaluate((route) => (window as unknown as Win).__chessbloom.go(route), r);
}

/** The columns and rows of the list, as measured on the screen. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const box = document.querySelector<HTMLElement>('[data-testid="game-moves"]')!;
    const rect = box.getBoundingClientRect();
    const board = document.querySelector<HTMLElement>('[data-testid="play-board"]')!.getBoundingClientRect();
    const cols = [...box.querySelectorAll<HTMLElement>('.ml-col')];
    const numbers = [...box.querySelectorAll<HTMLElement>('.ml-no')].map((n) => n.getBoundingClientRect());
    const cur = box.querySelector<HTMLElement>('[data-current="true"]');
    const curRect = cur?.getBoundingClientRect();
    return {
      columns: cols.length,
      rows: box.querySelectorAll('.ml-row').length,
      listTop: rect.top,
      listBottom: rect.bottom,
      listLeft: rect.left,
      listRight: rect.right,
      boardTop: board.top,
      boardBottom: board.bottom,
      boardHeight: board.height,
      numberRights: [...new Set(numbers.map((r) => Math.round(r.right)))],
      currentVisible: !!curRect && curRect.top >= rect.top - 1 && curRect.bottom <= rect.bottom + 1,
      scrolls: box.classList.contains('scrolls'),
      currentText: cur?.textContent ?? null,
    };
  });
}

/** Errors in the console, without the expected answers of the mocked network and the dev server's ResizeObserver notice. */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/status of (401|404|500)|ResizeObserver loop/.test(text)) return;
    errors.push(text);
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

for (const width of [1920, 1400, 1000]) {
  for (const n of [5, 20, 40, 80]) {
    test(`play: ${n} half-moves at ${width} px, aligned, filling down before the next column, the last move in view`, async ({ page }) => {
      await mockNetwork(page);
      await page.setViewportSize({ width, height: 1000 });
      const errors = collectErrors(page);
      const g = gameOf(n);
      await page.goto('/');
      await open(page, { name: 'play', fen: START_FEN, ucis: g.ucis });
      // the user is always the side to move, so the move count does not change while the test looks
      await page.getByTestId(n % 2 === 0 ? 'play-color-white' : 'play-color-black').click();
      await page.getByTestId('play-start').click();
      await expect(page.getByTestId('game-moves').locator('.mv')).toHaveCount(n);
      await expect(page.getByTestId('play-status')).toHaveAttribute('data-phase', 'mine');
      await page.waitForTimeout(150); // let the layout settle after the measurements
      const m = await measure(page);
      await page.screenshot({ path: shot(`play-${n}-${width}.png`) });

      expect(m.rows).toBe(Math.ceil(n / 2)); // one row per move number, also when the last row has only White's move
      // the cells of every column group are on the same grid: the numbers end at one x per column
      expect(m.numberRights.length).toBeLessThanOrEqual(m.columns);
      // the list is never taller than the board (it sits lower, under the panel's own header, so compare heights)
      const listHeight = m.listBottom - m.listTop;
      expect(listHeight).toBeLessThanOrEqual(m.boardHeight + 1);
      // and it fills to the board's height before a second column starts
      if (m.columns > 1) expect(listHeight).toBeGreaterThanOrEqual(m.boardHeight - 4);
      // the latest move is marked and in view
      expect(m.currentVisible).toBe(true);
      expect(m.currentText).toBe(g.sans[n - 1]);
      // without a scrolling list, every row is on the screen
      expect(m.listRight).toBeLessThanOrEqual(width);
      expect(errors).toEqual([]);
    });
  }
}

function shot(name: string): string {
  mkdirSync(SHOTS, { recursive: true });
  return join(SHOTS, name);
}

test('learn, analysis and the opening page at 1400 px: the same list', async ({ page }) => {
  await mockNetwork(page);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const errors = collectErrors(page);
  const g = gameOf(40, 11);
  await page.goto('/');

  // analysis: 40 half-moves, the list next to the board
  await open(page, { name: 'analysis', fen: START_FEN, ucis: g.ucis });
  await expect(page.getByTestId('move-list').locator('.mv')).toHaveCount(40);
  await expect(page.getByTestId('move-list').locator('.ml-row').first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: shot('analysis-40-1400.png') });
  expect(errors).toEqual([]);
});

test('learn at 1400 px: a long line in the list, and the opening page', async ({ page }) => {
  await mockNetwork(page);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const errors = collectErrors(page);
  const g = gameOf(24, 3);
  const pgn = g.sans.map((s, i) => (i % 2 === 0 ? `${i / 2 + 1}. ${s}` : s)).join(' ');
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill(pgn);
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await chooseSide(page, 'white');
  await page.getByTestId('add-confirm').click();
  await continueAfterImport(page);
  await expect(page.getByTestId('learn-board')).toBeVisible();
  await playLearnLine(page, 'white');
  await expect(page.getByTestId('line-done')).toBeVisible();
  await expect(page.getByTestId('learn-moves').locator('.mv, .san')).toHaveCount(g.sans.length);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: shot('learn-24-1400.png') });
  expect(errors).toEqual([]);
});

test('an opening group at 1400 px: the line is shown as the same list', async ({ page }) => {
  await mockNetwork(page);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const errors = collectErrors(page);
  await page.goto('/');
  await page.getByTestId('featured').getByText('Caro-Kann Defense', { exact: true }).click();
  await expect(page.getByTestId('group-moves')).toBeVisible();
  await expect(page.getByTestId('group-moves').locator('.ml-row').first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: shot('group-1400.png') });
  expect(errors).toEqual([]);
});

test('piece symbols in the move list, chosen in Settings; no quit button outside the desktop app', async ({ page }) => {
  await mockNetwork(page);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const errors = collectErrors(page);
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('quit-app')).toHaveCount(0); // only in the desktop app
  await page.getByTestId('move-notation').selectOption('symbols');
  await page.getByTestId('nav-analysis').click();
  await dragMove(page, 'analysis-board', 'g1', 'f3');
  // one symbol shape for both sides; a white move sits on a white chip
  await expect(page.getByTestId('move-list').locator('.fig-white')).toContainText('♞');
  await expect(page.getByTestId('move-list')).not.toContainText('Nf3');
  await page.getByTestId('nav-settings').click();
  await page.getByTestId('move-notation').selectOption('letters');
  await page.getByTestId('nav-analysis').click();
  await page.getByTestId('new-position').click(); // the board is kept after leaving the page
  await page.getByTestId('new-start').click();
  await dragMove(page, 'analysis-board', 'e2', 'e4');
  await expect(page.getByTestId('move-list')).toContainText('e4');
  expect(errors).toEqual([]);
});
