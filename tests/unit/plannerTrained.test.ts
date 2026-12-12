import { beforeEach, describe, expect, it } from 'vitest';
import { planDrill } from '../../src/core/drill';
import { treeFromPgn } from '../../src/core/pgn';
import { findConflicts, trainableNodeIds } from '../../src/core/repertoireChoice';
import { chooseMoveIn } from '../../src/data/builtRepertoire';
import { Repos } from '../../src/data/repositories';
import { memoryDb } from './nodeDriver';

const NOW = new Date('2026-03-10T10:00:00').getTime();
const DAY = 86_400_000;

// Bc4 is first in the study, so it is chosen; Bb5 and the line below it (Ba4) are set aside at first
const PGN = `[Event "t"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 ( 3. Bb5 a6 4. Ba4 ) 3... Bc5 4. c3 *
`;

let repos: Repos;
let id: number;
beforeEach(async () => {
  repos = new Repos(await memoryDb());
  id = await repos.openings.create({ name: 'Italian or Spanish', color: 'white', sourceKind: 'pgn' }, treeFromPgn(PGN, 'white')!, NOW);
});

const idOf = (san: string, tree: { nodes: { san: string; id: number }[] }) => tree.nodes.find((n) => n.san === san)!.id;

describe('cards that are not trained are never asked', () => {
  it('a set-aside move with a due card, and the moves below it, do not come out of the card store or the plan', async () => {
    // Bc4 is chosen first, so Bc4 and c3 get cards; then Bb5 is chosen, which sets Bc4 and c3 aside
    // (their cards stay in the database, but they are not trained)
    const first = (await repos.openings.getTree(id, 'white'))!;
    const [c] = findConflicts(first);
    await chooseMoveIn(repos, id, first, c!.key, c!.options.find((o) => o.san === 'Bc4')!.uci, NOW);
    const second = (await repos.openings.getTree(id, 'white'))!;
    const [c2] = findConflicts(second);
    await chooseMoveIn(repos, id, second, c2!.key, c2!.options.find((o) => o.san === 'Bb5')!.uci, NOW);
    const now = (await repos.openings.getTree(id, 'white'))!;
    const trained = trainableNodeIds(now);
    expect(trained.has(idOf('Bb5', now))).toBe(true);
    expect(trained.has(idOf('Ba4', now))).toBe(true);
    expect(trained.has(idOf('Bc4', now))).toBe(false);
    expect(trained.has(idOf('c3', now))).toBe(false);

    // every card is due, and failed three times
    await repos.db.execute(`UPDATE review_card SET due = ?, reps = 1, state = 2, fails = 3 WHERE user_opening_id = ?`, [NOW - DAY, id]);
    const allCards = await repos.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM review_card WHERE user_opening_id = ?`, [id]);
    expect(allCards[0]!.n).toBeGreaterThan(0);
    const setAsideCards = await repos.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM review_card WHERE user_opening_id = ? AND node_idx = ?`, [id, idOf('Bc4', now)]);
    expect(setAsideCards[0]!.n).toBe(1); // it is in the store, just not trained

    // the store returns the trained cards only
    const loaded = await repos.cards.loadAll([{ id, name: 'Italian or Spanish', color: 'white' }], new Map([[id, now]]));
    const cardIds = [...loaded[0]!.cards.keys()];
    expect(cardIds).not.toContain(idOf('Bc4', now));
    expect(cardIds).not.toContain(idOf('c3', now));
    expect(cardIds).toContain(idOf('Bb5', now));
    expect(cardIds).toContain(idOf('Ba4', now));

    // the plan asks only the chosen line
    const plan = planDrill(loaded, { now: NOW, newPerDay: 0, newDoneToday: 0 });
    const asked = plan.items.flatMap((it) => [...it.ask]);
    expect(asked).toContain(idOf('Bb5', now));
    expect(asked).not.toContain(idOf('Bc4', now));
    expect(asked).not.toContain(idOf('c3', now));

    // the problem count (Home) counts only the trained cards too
    expect(await repos.cards.problemCount()).toBe(cardIds.length);
  });
});
