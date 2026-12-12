import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { SIMPLE_WHITE_PGN } from '../fixtures/pgn';
import { chooseSide, continueAfterImport, mockNetwork, playExpected, playLearnLine, playMove } from './helpers';
import type { PuzzleFile } from '../../src/core/puzzleData';

/** Screenshots for docs/screenshots. They also check that each screen is really showing what it should. */
const DIR = join(process.cwd(), 'docs/screenshots');
mkdirSync(DIR, { recursive: true });
// SHOTS=name1,name2 (set by pnpm test:visual) saves only those screenshots; the flow still runs through.
const only = process.env.SHOTS ? new Set(process.env.SHOTS.split(',').map((s) => s.trim())) : undefined;
const shot = async (page: Page, name: string) => {
  if (only && !only.has(name)) return;
  await page.screenshot({ path: join(DIR, `${name}.png`) });
};

test.beforeEach(async ({ page }) => {
  await mockNetwork(page);
});

test('screenshots of the new screens', async ({ page }) => {
  // Home and repertoire, still empty
  await page.goto('/');
  await expect(page.getByTestId('repertoire-empty')).toBeVisible();
  await shot(page, '01-home-empty');
  await page.getByTestId('nav-repertoire').click();
  await expect(page.getByTestId('rep-white-empty')).toBeVisible();
  await shot(page, '02-repertoire-empty');

  // An opening page with the colour picker
  await page.getByTestId('nav-home').click();
  await page.getByTestId('search').fill('caro kann advance');
  await page.getByTestId('search-results').getByText('Caro-Kann Defense: Advance Variation', { exact: true }).first().click();
  await expect(page.getByTestId('chapters')).toContainText('Advance', { timeout: 20_000 });
  await page.getByTestId('color-white').click();
  await expect(page.getByTestId('other-colour-note').first()).toBeVisible();
  await shot(page, '05-opening-colour-picker');
  await page.getByTestId('color-black').click();

  // Learn mode with the Wikibooks box: Black's Advance chapter, at 1...c6
  await page.getByTestId('learn-this').first().click();
  await continueAfterImport(page);
  await expect(page.getByTestId('learn-board')).toBeVisible();
  await playExpected(page, 'black');
  await expect(page.getByTestId('about-position')).toBeVisible();
  if (!(await page.getByTestId('about-position').evaluate((el) => (el as HTMLDetailsElement).open))) await page.getByTestId('about-position').locator('summary').click();
  await shot(page, '06-learn-wikibooks');

  // A white opening too, learned to the end so something is due
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill(SIMPLE_WHITE_PGN);
  await chooseSide(page, 'white');
  await page.getByTestId('add-confirm').click();
  await playLearnLine(page, 'white');
  await expect(page.getByTestId('line-done')).toBeVisible();

  await page.getByTestId('nav-home').click();
  await expect(page.getByTestId('rep-overview')).toContainText('1 as White · 1 as Black');
  await shot(page, '03-home-with-openings');
  await page.getByTestId('nav-repertoire').click();
  await expect(page.getByTestId('opening-card')).toHaveCount(2);
  await shot(page, '04-repertoire-with-openings');

  // A tactics puzzle, played for a moment so the board is mid-solution
  await page.getByTestId('nav-home').click();
  await page.getByTestId('featured').getByText('Caro-Kann Defense', { exact: true }).click();
  await page.getByTestId('tactics-btn').click();
  await expect(page.getByTestId('puzzle-prompt')).toHaveAttribute('data-phase', 'user', { timeout: 10_000 });
  await shot(page, '07-tactics-puzzle');
  const file = JSON.parse(readFileSync(join(process.cwd(), 'src/data/puzzles/fam-caro-kann-defense.json'), 'utf8')) as PuzzleFile;
  const id = (await page.getByTestId('puzzle').getAttribute('data-puzzle-id'))!;
  const [, fen, moves] = file.puzzles.find((p) => p[0] === id)!;
  const color = fen.split(' ')[1] === 'w' ? 'black' : 'white';
  const solution = moves.split(' ').slice(1).filter((_, i) => i % 2 === 0);
  for (const uci of solution) {
    await expect(page.getByTestId('puzzle-prompt').or(page.getByTestId('puzzle-result'))).toBeVisible();
    const before = (await page.getByTestId('puzzle-board').getAttribute('data-fen'))!;
    await expect(page.locator('[data-testid="puzzle-prompt"][data-phase="user"]')).toBeVisible();
    await playMove(page, 'puzzle-board', uci.slice(0, 2), uci.slice(2, 4), color);
    await expect(page.getByTestId('puzzle-board')).not.toHaveAttribute('data-fen', before);
    await expect(page.locator('[data-testid="puzzle-prompt"][data-phase="user"]').or(page.getByTestId('puzzle-result'))).toBeVisible();
  }
  await expect(page.getByTestId('puzzle-result')).toBeVisible();
  await shot(page, '08-tactics-solved');
});
