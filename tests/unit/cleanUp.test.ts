import { beforeEach, describe, expect, it } from 'vitest';
import { planDrill } from '../../src/core/drill';
import { findConflicts } from '../../src/core/repertoireChoice';
import { treeFromPgn } from '../../src/core/pgn';
import { chooseMoveIn } from '../../src/data/builtRepertoire';
import { Repos } from '../../src/data/repositories';
import { memoryDb } from './nodeDriver';

const NOW = new Date('2026-03-10T10:00:00').getTime();

// After 2...Nc6 White can play 3.Bc4 or 3.Bb5. Bc4 is first in the study, so it is the chosen one at first.
const PGN = `[Event "t"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 ( 3. Bb5 a6 4. Ba4 ) 3... Bc5 4. c3 *
`;

let repos: Repos;
let id: number;
beforeEach(async () => {
  repos = new Repos(await memoryDb());
  const tree = treeFromPgn(PGN, 'white')!;
  id = await repos.openings.create({ name: 'Italian or Spanish', color: 'white', sourceKind: 'pgn' }, tree, NOW);
  // the cards the chosen moves had before the clean-up (Bc4, e4, Nf3, c3 are chosen; Bb5 is not)
  const loaded = (await repos.openings.getTree(id, 'white'))!;
  await repos.cards.ensureCards(
    id,
    loaded.nodes.filter((n) => n.isUserMove && n.main !== false).map((n) => n.id),
    NOW,
  );
});

const idOf = (tree: { nodes: { san: string; id: number }[] }, san: string) => tree.nodes.find((n) => n.san === san)!.id;

describe('clean up', () => {
  it('lists the position with both moves; the one chosen is marked', async () => {
    const tree = (await repos.openings.getTree(id, 'white'))!;
    const [c] = findConflicts(tree);
    expect(c!.options.map((o) => [o.san, o.chosen])).toEqual([
      ['Bc4', true],
      ['Bb5', false],
    ]);
  });

  it('one click chooses a move: the other is set aside, nothing is deleted, and the chosen one gets a card', async () => {
    const before = (await repos.openings.getTree(id, 'white'))!;
    const [c] = findConflicts(before);
    const bb5Uci = c!.options.find((o) => o.san === 'Bb5')!.uci;
    await chooseMoveIn(repos, id, before, c!.key, bb5Uci, NOW);

    const after = (await repos.openings.getTree(id, 'white'))!;
    expect(after.nodes).toHaveLength(before.nodes.length);
    expect(after.nodes[idOf(after, 'Bb5')]).toMatchObject({ main: true, trained: true, decided: true });
    expect(after.nodes[idOf(after, 'Bc4')]).toMatchObject({ main: false, trained: false });
    expect(findConflicts(after)[0]!.options.find((o) => o.chosen)?.san).toBe('Bb5');

    // Bb5 has its card now; Bc4 keeps the card it had (set aside, not deleted)
    const cards = await repos.db.select<{ node_idx: number }>(`SELECT node_idx FROM review_card WHERE user_opening_id = ?`, [id]);
    const cardIds = cards.map((r) => r.node_idx);
    expect(cardIds).toContain(idOf(after, 'Bb5'));
    expect(cardIds).toContain(idOf(after, 'Bc4'));
  });

  it('"Make this my move" on a set-aside move is the same choice, and it can be undone the same way', async () => {
    const tree = (await repos.openings.getTree(id, 'white'))!;
    const [c] = findConflicts(tree);
    const bc4Uci = c!.options.find((o) => o.san === 'Bc4')!.uci;
    const bb5Uci = c!.options.find((o) => o.san === 'Bb5')!.uci;
    await chooseMoveIn(repos, id, tree, c!.key, bb5Uci, NOW);
    const mid = (await repos.openings.getTree(id, 'white'))!;
    await chooseMoveIn(repos, id, mid, c!.key, bc4Uci, NOW);
    const after = (await repos.openings.getTree(id, 'white'))!;
    expect(findConflicts(after)[0]!.options.find((o) => o.chosen)?.san).toBe('Bc4');
    expect(after.nodes[idOf(after, 'Bb5')]!.main).toBe(false);
  });

  it('an opening stored with two chosen moves in one position is repaired by the next choice', async () => {
    // an older save: both 3.Bc4 and 3.Bb5 are marked as chosen
    await repos.db.execute(`UPDATE move_node SET main = 1, trained = 1 WHERE user_opening_id = ? AND san = 'Bb5'`, [id]);
    const read = (await repos.openings.getTree(id, 'white'))!;
    expect(findConflicts(read)[0]!.options.filter((o) => o.chosen)).toHaveLength(1); // read repaired: one chosen
    const [c] = findConflicts(read);
    await chooseMoveIn(repos, id, read, c!.key, c!.options.find((o) => o.san === 'Bc4')!.uci, NOW);
    const stored = await repos.db.select<{ san: string; main: number }>(`SELECT san, main FROM move_node WHERE user_opening_id = ? AND san IN ('Bc4','Bb5') ORDER BY san`, [id]);
    expect(stored).toEqual([
      { san: 'Bb5', main: 0 },
      { san: 'Bc4', main: 1 },
    ]);
  });

  it('after the choice, Drill asks for the chosen move and not for the one set aside', async () => {
    const tree = (await repos.openings.getTree(id, 'white'))!;
    const [c] = findConflicts(tree);
    await chooseMoveIn(repos, id, tree, c!.key, c!.options.find((o) => o.san === 'Bb5')!.uci, NOW);

    const trees = new Map([[id, (await repos.openings.getTree(id, 'white'))!]]);
    const openings = await repos.cards.loadAll([{ id, name: 'Italian or Spanish', color: 'white' }], trees);
    const plan = planDrill(openings, { now: NOW, newPerDay: 50, newDoneToday: 0 });
    const asked = plan.items.flatMap((it) => [...it.ask]);
    const after = trees.get(id)!;
    expect(asked).toContain(idOf(after, 'Bb5'));
    expect(asked).toContain(idOf(after, 'Ba4')); // on the chosen line
    expect(asked).not.toContain(idOf(after, 'Bc4'));
    // the line below the set-aside Bc4 (3...Bc5 4.c3) is not asked
    expect(asked).not.toContain(idOf(after, 'c3'));
  });
});
