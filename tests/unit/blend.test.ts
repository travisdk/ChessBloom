import { describe, expect, it } from 'vitest';
import { blendPlan, movesText, seededRandom } from '../../src/core/blend';
import { DrillSession, planDrill, setAsideMoves } from '../../src/core/drill';
import type { DrillCard, DrillItem, DrillOpening, DrillPlan } from '../../src/core/drill';
import { treeFromPgn } from '../../src/core/pgn';
import { newCardState, reviewCard } from '../../src/core/srs';
import { pathTo, userMoves } from '../../src/core/tree';
import { drive } from './drillDriver';

const NOW = new Date('2026-03-10T10:00:00').getTime();
const DAY = 86_400_000;

// Two lines that share only 1.e4: 1...c5 2.Nf3 d6 3.d4 and 1...e5 2.Nf3 Nc6 3.Bc4
const TWO_LINES = `[Event "t"]
[Result "*"]

1. e4 e5 ( 1... c5 2. Nf3 d6 3. d4 ) 2. Nf3 Nc6 3. Bc4 *
`;

// 1.e4 e5 2.Nf3 Nc6 3.Bc4 with 3.Bb5 a6 4.Ba4 set aside below it
const SET_ASIDE = `[Event "t"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 ( 3. Bb5 a6 4. Ba4 ) 3... Bc5 4. c3 *
`;

function opening(pgn: string, id = 1, setAside?: string): DrillOpening {
  const tree = treeFromPgn(pgn, 'white')!;
  if (setAside) tree.nodes.find((n) => n.san === setAside)!.main = false;
  const cards = new Map<number, DrillCard>();
  for (const n of userMoves(tree)) cards.set(n.id, { nodeId: n.id, state: newCardState(NOW), fails: 0 });
  return { id, name: 'Test', color: 'white', tree, cards };
}
const id = (o: DrillOpening, san: string) => o.tree.nodes.find((n) => n.san === san)!.id;

describe('seededRandom', () => {
  it('gives the same sequence for the same seed, and values in [0, 1)', () => {
    const a = seededRandom(42);
    const b = seededRandom(42);
    const xs = Array.from({ length: 50 }, () => a());
    expect(xs).toEqual(Array.from({ length: 50 }, () => b()));
    for (const x of xs) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  it('different seeds give different sequences', () => {
    expect(seededRandom(1)()).not.toBe(seededRandom(2)());
  });
});

describe('blendPlan: lines are mixed', () => {
  it('with the same seed the plan comes out in the same order', () => {
    const o = opening(TWO_LINES);
    const plan = planDrill([o], { now: NOW, newPerDay: 50, newDoneToday: 0 });
    const a = blendPlan(plan, seededRandom(7));
    const b = blendPlan(plan, seededRandom(7));
    expect(a.items.map((it) => [...it.nodes, it.start])).toEqual(b.items.map((it) => [...it.nodes, it.start]));
  });

  it('questions from both lines come first, across seeds', () => {
    const o = opening(TWO_LINES);
    const plan = planDrill([o], { now: NOW, newPerDay: 50, newDoneToday: 0 });
    expect(plan.items.length).toBe(2);
    const firstLine = new Set<number>();
    for (let seed = 1; seed <= 40; seed++) {
      const blended = blendPlan(plan, seededRandom(seed), 0);
      firstLine.add(blended.items[0]!.nodes[1]!); // the second move tells the lines apart: e5 / c5
    }
    expect(firstLine.size).toBe(2);
  });

  it('keeps every question and the counts; due repetitions still come before new moves', () => {
    const o = opening(TWO_LINES);
    // make the 3.Bc4 card due: that line has a repetition, the other line does not
    const bc4 = id(o, 'Bc4');
    const c = o.cards.get(bc4)!;
    c.state = { ...reviewCard(c.state, 'good', NOW - 5 * DAY, 0.9).card, due: NOW - DAY };
    const plan = planDrill([o], { now: NOW, newPerDay: 50, newDoneToday: 0 });
    for (let seed = 1; seed <= 30; seed++) {
      const blended = blendPlan(plan, seededRandom(seed));
      const asks = blended.items.reduce((s, it) => s + it.ask.size, 0);
      expect(asks).toBe(plan.items.reduce((s, it) => s + it.ask.size, 0));
      expect(blended.totalReviews).toBe(plan.totalReviews);
      const reviewPositions = blended.items.map((it, i) => (it.reviews > 0 ? i : -1)).filter((i) => i >= 0);
      const freshPositions = blended.items.map((it, i) => (it.reviews === 0 ? i : -1)).filter((i) => i >= 0);
      if (reviewPositions.length && freshPositions.length) expect(Math.max(...reviewPositions)).toBeLessThan(Math.min(...freshPositions));
    }
  });
});

describe('blendPlan: some lines start in the middle', () => {
  // a line where the first question is the third move: 1.e4 e5 2.Nf3 (asked), so it may start at e5 or Nf3
  function middleItem(o: DrillOpening): DrillPlan {
    const nf3 = id(o, 'Nf3');
    const item: DrillItem = { openingId: o.id, nodes: pathTo(o.tree, id(o, 'Bc4')), ask: new Set([nf3, id(o, 'Bc4')]), reviews: 0, fresh: 2 };
    return { items: [item], totalReviews: 0, totalNew: 2 };
  }

  it('never starts later than the first question, and the moves before are context', () => {
    const o = opening(TWO_LINES);
    const seen = new Set<number>();
    for (let seed = 1; seed <= 60; seed++) {
      const start = blendPlan(middleItem(o), seededRandom(seed), 1).items[0]!.start!;
      seen.add(start);
      expect(start).toBeGreaterThanOrEqual(1);
      expect(start).toBeLessThanOrEqual(2);
    }
    expect([...seen].sort()).toEqual([1, 2]);
  });

  it('never starts in the middle when the chance is 0', () => {
    const o = opening(TWO_LINES);
    for (let seed = 1; seed <= 20; seed++) expect(blendPlan(middleItem(o), seededRandom(seed), 0).items[0]!.start).toBe(0);
  });

  it('the session shows the position after the context moves and asks from there', () => {
    const o = opening(TWO_LINES);
    const plan = blendPlan(middleItem(o), seededRandom(3), 1);
    const start = plan.items[0]!.start!;
    const session = new DrillSession(plan, new Map([[o.id, o]]), 0.9);
    expect(session.atLineStart).toBe(true);
    expect(session.lineStartFen).toBe(o.tree.nodes[plan.items[0]!.nodes[start - 1]!]!.fen);
    expect(session.contextText).toBe(start === 1 ? '1. e4' : '1. e4 e5');
    const r = drive(session, () => false);
    expect(r.asked).toEqual(['Nf3', 'Bc4']);
  });

  it('a line from its first move has no context', () => {
    const o = opening(TWO_LINES);
    const plan = planDrill([o], { now: NOW, newPerDay: 50, newDoneToday: 0 });
    const session = new DrillSession(plan, new Map([[o.id, o]]), 0.9);
    expect(session.contextText).toBe('');
    expect(session.lineStartFen).toBe(o.tree.startFen);
  });
});

describe('movesText: the moves before a position, with move numbers', () => {
  it('numbers White moves, and writes Black moves after a White move without a number', () => {
    const o = opening(TWO_LINES);
    const e4 = id(o, 'e4');
    const ids = pathTo(o.tree, id(o, 'Nc6')).slice(0, 4);
    expect(movesText(o.tree, ids)).toBe('1. e4 e5 2. Nf3 Nc6');
    expect(movesText(o.tree, [e4])).toBe('1. e4');
  });

  it('a path that starts with a Black move reads "1..."', () => {
    const o = opening(TWO_LINES);
    const blackFirst = o.tree.nodes.find((n) => n.san === 'c5')!;
    expect(movesText(o.tree, [blackFirst.id])).toBe('1... c5');
  });
});

describe('set-aside moves do not appear in the mixed Drill', () => {
  it('no question, and no context, shows a set-aside move or one below it, across seeds', () => {
    const o = opening(SET_ASIDE, 1, 'Bb5');
    const hidden = new Set(setAsideMoves(o.tree, id(o, 'Bb5')).map((n) => n.id));
    const plan = planDrill([o], { now: NOW, newPerDay: 50, newDoneToday: 0 });
    for (let seed = 1; seed <= 25; seed++) {
      const blended = blendPlan(plan, seededRandom(seed), 1);
      for (const item of blended.items) {
        for (const nodeId of item.nodes) {
          const below = pathTo(o.tree, nodeId).some((n) => hidden.has(n));
          expect(below || hidden.has(nodeId), `seed ${seed}`).toBe(false);
        }
      }
      const session = new DrillSession(blended, new Map([[o.id, o]]), 0.9);
      const r = drive(session, (_san, times) => times === 1); // every question missed once
      expect(r.asked).not.toContain('Bb5');
      expect(r.asked).not.toContain('Ba4');
      expect(session.contextText).not.toMatch(/Bb5|Ba4/);
    }
  });
});
