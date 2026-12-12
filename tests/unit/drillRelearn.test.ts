import { describe, expect, it } from 'vitest';
import { DrillSession, planDrill, setAsideMoves } from '../../src/core/drill';
import type { DrillCard, DrillItem, DrillOpening, DrillPlan } from '../../src/core/drill';
import { treeFromPgn } from '../../src/core/pgn';
import { newCardState } from '../../src/core/srs';
import { pathTo, userMoves } from '../../src/core/tree';
import { drive } from './drillDriver';

const NOW = new Date('2026-03-10T10:00:00').getTime();

// 1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 with 3.Bb5 a6 4.Ba4 set aside below it
const PGN = `[Event "t"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 ( 3. Bb5 a6 4. Ba4 ) 3... Bc5 4. c3 *
`;

function opening(setAsideBb5 = false): DrillOpening {
  const tree = treeFromPgn(PGN, 'white')!;
  if (setAsideBb5) tree.nodes.find((n) => n.san === 'Bb5')!.main = false;
  const cards = new Map<number, DrillCard>();
  for (const n of userMoves(tree)) cards.set(n.id, { nodeId: n.id, state: newCardState(NOW), fails: 0 });
  return { id: 1, name: 'Test', color: 'white', tree, cards };
}

const id = (o: DrillOpening, san: string) => o.tree.nodes.find((n) => n.san === san)!.id;

/** Single-question items, one per move, as a line would be cut when every move is its own question. */
function singleItems(o: DrillOpening, sans: string[]): DrillPlan {
  const items: DrillItem[] = sans.map((san) => {
    const nodeId = id(o, san);
    return { openingId: o.id, nodes: pathTo(o.tree, nodeId), ask: new Set([nodeId]), reviews: 0, fresh: 1 };
  });
  return { items, totalReviews: 0, totalNew: items.length };
}

describe('Drill: a missed question is asked again in the same session', () => {
  it('comes back after three other questions, then the session goes on', () => {
    const o = opening();
    const plan = singleItems(o, ['e4', 'Nf3', 'Bc4', 'c3']);
    const session = new DrillSession(plan, new Map([[o.id, o]]), 0.9);
    const r = drive(session, (san, times) => san === 'e4' && times === 1);
    expect(r.finished).toBe(true);
    expect(r.asked).toEqual(['e4', 'Nf3', 'Bc4', 'c3', 'e4']);
  });

  it('is not graded again: FSRS sees the first answer only', () => {
    const o = opening();
    const plan = singleItems(o, ['e4', 'Nf3']);
    const session = new DrillSession(plan, new Map([[o.id, o]]), 0.9);
    const r = drive(session, (san, times) => san === 'e4' && times === 1);
    expect(r.asked).toEqual(['e4', 'Nf3', 'e4']);
    const sum = session.summary();
    expect(sum.records).toHaveLength(2); // e4 (first answer, graded Again) and Nf3
    expect(sum.records.filter((rec) => rec.nodeId === id(o, 'e4'))).toHaveLength(1);
    expect(sum.records.find((rec) => rec.nodeId === id(o, 'e4'))!.rating).toBe('again');
    expect(o.cards.get(id(o, 'e4'))!.fails).toBe(1);
  });

  it('after the third miss the move is let go, with a friendly outcome, and the session still ends', () => {
    const o = opening();
    const plan = singleItems(o, ['e4', 'Nf3', 'Bc4', 'c3']);
    const session = new DrillSession(plan, new Map([[o.id, o]]), 0.9);
    const r = drive(session, (san) => san === 'e4');
    expect(r.finished).toBe(true);
    const e4 = r.asked.filter((s) => s === 'e4');
    expect(e4).toHaveLength(3); // asked, missed, asked again, missed, asked a last time, missed: released
    const released = r.outcomes.filter((o2) => o2.san === 'e4').map((o2) => o2.released);
    expect(released).toEqual([false, false, true]);
    expect(r.asked.slice(-1)).toEqual(['e4']);
  });

  it('a session that ends with a miss still waiting asks it at the end', () => {
    const o = opening();
    const plan = singleItems(o, ['e4']);
    const session = new DrillSession(plan, new Map([[o.id, o]]), 0.9);
    const r = drive(session, (_san, times) => times === 1);
    expect(r.asked).toEqual(['e4', 'e4']);
    expect(r.finished).toBe(true);
  });

  it('the progress counts the questions that come back', () => {
    const o = opening();
    const plan = singleItems(o, ['e4', 'Nf3']);
    const session = new DrillSession(plan, new Map([[o.id, o]]), 0.9);
    expect(session.progress.total).toBe(2);
    session.answer('Kh9', 1000, NOW); // e4 wrong: revealed, not closed yet
    session.answer('e4', 1000, NOW); // the user plays the revealed move: e4 closed
    expect(session.progress.done).toBe(1);
    expect(session.progress.total).toBe(3); // done 1, plus Nf3 and the e4 that comes back
  });
});

describe('set-aside moves never come back in Drill', () => {
  it('a set-aside move and the moves below it are not asked, even when missed', () => {
    const o = opening(true);
    const plan = planDrill([o], { now: NOW, newPerDay: 50, newDoneToday: 0 });
    const session = new DrillSession(plan, new Map([[o.id, o]]), 0.9);
    const r = drive(session, () => true); // every question missed: the most that can come back
    const hidden = setAsideMoves(o.tree, id(o, 'Bb5')).map((n) => n.id);
    const below = (nodeId: number): boolean => pathTo(o.tree, nodeId).some((n) => hidden.includes(n));
    for (const nodeId of o.tree.nodes.map((n) => n.id)) {
      if (below(nodeId) || hidden.includes(nodeId)) expect(r.asked, `node ${nodeId}`).not.toContain(o.tree.nodes[nodeId]!.san);
    }
    expect(r.asked).not.toContain('Bb5');
    expect(r.asked).not.toContain('Ba4');
    expect(r.finished).toBe(true);
  });
});
