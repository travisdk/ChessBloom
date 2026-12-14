import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { chooseSide, continueAfterImport, mockNetwork, playLearnLine, playMove, SAN_SQUARES } from './helpers';

// White plays 3.Bc4 or 3.Bb5 after 2...Nc6. The first one in the study is the chosen move; the other is set aside.
const TWO_BISHOPS_PGN = `[Event "Two bishop moves"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 ( 3. Bb5 a6 4. Ba4 ) 3... Bc5 4. c3 *
`;

// the app looks up authors' studies in the background: nothing of that may leave the machine
test.beforeEach(async ({ page }) => {
  await mockNetwork(page);
});

/** In Drill: play a move on the board. */
async function playInDrill(page: Page, san: string) {
  const sq = SAN_SQUARES[san];
  if (!sq) throw new Error(`no squares for ${san}`);
  await playMove(page, 'drill-board', sq[0], sq[1]);
}

test('an import with two moves in one position: the study is chosen for the user, and clean up can change it', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill(TWO_BISHOPS_PGN);
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await chooseSide(page, 'white');
  await page.getByTestId('add-confirm').click();

  // the notice says one position has more than one move; clean up is one click away
  await expect(page.getByTestId('import-notice-text')).toBeVisible();
  await page.getByTestId('import-notice-cleanup').click();

  const item = page.getByTestId('cleanup-item').first();
  await expect(item.getByTestId('cleanup-chosen')).toHaveCount(1);
  await expect(item).toContainText('Bc4');
  await page.screenshot({ path: 'docs/screenshots/39-clean-up.png' });
  await item.getByTestId('cleanup-make-mine').click();
  await expect(item.getByTestId('cleanup-chosen')).toHaveCount(1);
  await expect(item).toContainText('Bb5');
});

test('in Drill, the chosen move is right; playing the move set aside is a gentle hint, not a miss', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('nav-add').click();
  await page.getByTestId('add-input').fill(TWO_BISHOPS_PGN);
  await expect(page.getByTestId('add-preview')).toBeVisible();
  await chooseSide(page, 'white');
  await page.getByTestId('add-confirm').click();
  await continueAfterImport(page);

  // only the chosen line is learned
  await expect(page.getByTestId('learn-board')).toBeVisible();
  await playLearnLine(page);
  await expect(page.getByTestId('line-done')).toBeVisible();

  await page.getByTestId('nav-home').click();
  await page.getByTestId('train-now').click();

  const prompt = page.getByTestId('drill-prompt');
  let sawGentle = false;
  for (let guard = 0; guard < 60; guard++) {
    if (await page.getByTestId('summary').isVisible()) break;
    if ((await prompt.getAttribute('data-phase')) !== 'ask') {
      await page.waitForTimeout(40);
      continue;
    }
    const expected = (await prompt.getAttribute('data-expected')) ?? '';
    if (!expected) {
      await page.waitForTimeout(40);
      continue;
    }
    if (expected === 'Bc4' && !sawGentle) {
      // the move set aside: the question stays, with the chosen move named
      await playInDrill(page, 'Bb5');
      await expect(page.getByTestId('feedback')).toContainText('Good move, but your choice here is Bc4.');
      await expect(prompt).toHaveAttribute('data-phase', 'ask');
      sawGentle = true;
    }
    await playInDrill(page, expected);
    await page.waitForFunction(
      (prev) => {
        if (document.querySelector('[data-testid="summary"]')) return true;
        const p = document.querySelector('[data-testid="drill-prompt"]');
        return !!p && (p.getAttribute('data-phase') !== 'ask' || p.getAttribute('data-expected') !== prev);
      },
      expected,
      { timeout: 15_000 },
    );
  }
  expect(sawGentle).toBe(true);
  await expect(page.getByTestId('summary')).toBeVisible({ timeout: 15_000 });
});
