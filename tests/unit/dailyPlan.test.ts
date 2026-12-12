import { describe, expect, it } from 'vitest';
import { todayPlan, lineStatus, lineStatuses } from '../../src/core/dailyPlan';
import type { DrillCard, DrillOpening } from '../../src/core/drill';
import { treeFromPgn } from '../../src/core/pgn';
import { newCardState, reviewCard } from '../../src/core/srs';
import { buildLines, userMoves } from '../../src/core/tree';
import { trainableNodeIds } from '../../src/core/repertoireChoice';

const NOW = new Date('2026-03-10T10:00:00').getTime();
const DAY = 86_400_000;

const base = { dueToday: 0, newCards: 0, newPerDay: 10, newDoneToday: 0, tactics: 0 };

describe("todayPlan: what is left for today", () => {
  it('lists due repetitions first, then new moves within the limit', () => {
    const p = todayPlan({ ...base, dueToday: 4, newCards: 3 });
    expect(p).toMatchObject({ reviews: 4, newMoves: 3, extraNew: 0, total: 7, done: false });
  });

  it('caps new moves at the daily limit, the rest waits for "continue anyway"', () => {
    const p = todayPlan({ ...base, newCards: 15, newPerDay: 10 });
    expect(p.newMoves).toBe(10);
    expect(p.extraNew).toBe(5);
    expect(p.done).toBe(false);
  });

  it('counts the limit as used up when new moves were already started today', () => {
    const p = todayPlan({ ...base, dueToday: 2, newCards: 6, newPerDay: 10, newDoneToday: 7 });
    expect(p.newMoves).toBe(3);
    expect(p.extraNew).toBe(3);
  });

  it('is done when nothing is due and the limit is reached', () => {
    const p = todayPlan({ ...base, newCards: 4, newPerDay: 5, newDoneToday: 5 });
    expect(p).toMatchObject({ reviews: 0, newMoves: 0, extraNew: 4, total: 0, done: true });
  });

  it('is done with nothing left at all, nothing to continue with', () => {
    const p = todayPlan(base);
    expect(p).toMatchObject({ total: 0, done: true, extraNew: 0 });
  });

  it('adds tactics to the total, not to the repertoire counts', () => {
    const p = todayPlan({ ...base, dueToday: 1, tactics: 2 });
    expect(p).toMatchObject({ reviews: 1, newMoves: 0, tactics: 2, total: 3, done: false });
  });

  it('never shows negative numbers for bad input', () => {
    const p = todayPlan({ dueToday: -1, newCards: -2, newPerDay: 5, newDoneToday: 9, tactics: -3 });
    expect(p).toMatchObject({ reviews: 0, newMoves: 0, extraNew: 0, tactics: 0, total: 0, done: true });
  });
});

// White repertoire: 1.e4 e5 2.Nf3 Nc6 then 3.Bc4 (chosen) or 3.Bb5 (set aside), with a line under the set-aside move.
const PGN = `[Event "t"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 ( 3. Bb5 a6 4. Ba4 ) 3... Bc5 4. c3 *
`;

function makeOpening(): DrillOpening {
  const tree = treeFromPgn(PGN, 'white')!;
  const cards = new Map<number, DrillCard>();
  for (const n of userMoves(tree)) cards.set(n.id, { nodeId: n.id, state: newCardState(NOW), fails: 0 });
  return { id: 1, name: 'Test', color: 'white', tree, cards };
}

const idOf = (o: DrillOpening, san: string) => o.tree.nodes.find((n) => n.san === san)!.id;

describe('lineStatus: new, learning, stuck or known', () => {
  it('a line with only new cards is new', () => {
    const o = makeOpening();
    const line = buildLines(o.tree, trainableNodeIds(o.tree))[0]!;
    expect(lineStatus(o, line.nodes)).toBe('new');
  });

  it('a line with a memorised move and a reviewed one is learning, or known when all are memorised', () => {
    const o = makeOpening();
    const line = buildLines(o.tree, trainableNodeIds(o.tree))[0]!;
    const userIds = line.nodes.filter((n) => o.tree.nodes[n]!.isUserMove);
    const [first] = userIds;
    // one move seen once (still learning), the others not seen yet
    o.cards.get(first!)!.state = { ...newCardState(NOW), reps: 1, state: 1, scheduledDays: 1 };
    expect(lineStatus(o, line.nodes)).toBe('learning');
    // every move memorised: a review card scheduled at least a week ahead
    for (const id of userIds) o.cards.get(id)!.state = { ...newCardState(NOW), reps: 3, state: 2, scheduledDays: 30 };
    expect(lineStatus(o, line.nodes)).toBe('known');
  });

  it('a line with a move failed three times is stuck, whatever the rest says', () => {
    const o = makeOpening();
    const line = buildLines(o.tree, trainableNodeIds(o.tree))[0]!;
    const userId = line.nodes.find((n) => o.tree.nodes[n]!.isUserMove)!;
    o.cards.get(userId)!.fails = 3;
    expect(lineStatus(o, line.nodes)).toBe('stuck');
  });

  it('lines hanging below a set-aside move are not shown at all', () => {
    const o = makeOpening();
    const setAside = o.tree.nodes.find((n) => n.san === 'Bb5')!;
    expect(setAside.isUserMove).toBe(true);
    o.tree.nodes[setAside.id]!.main = false;
    const statuses = lineStatuses(o);
    expect(statuses.length).toBeGreaterThan(0);
    for (const s of statuses) expect(s.nodes).not.toContain(setAside.id);
    expect(statuses.some((s) => s.nodes.some((n) => o.tree.nodes[n]!.san === 'a6'))).toBe(false);
  });
});

describe('the daily numbers do not count set-aside moves', () => {
  it('a set-aside move with a due card is not a repetition', () => {
    const o = makeOpening();
    const bb5 = idOf(o, 'Bb5');
    // mark the set-aside move as due: it must still not be planned
    o.tree.nodes[bb5]!.main = false;
    const c = o.cards.get(bb5)!;
    c.state = { ...reviewCard(c.state, 'good', NOW - 5 * DAY, 0.9).card, due: NOW - DAY };
    const lines = lineStatuses(o);
    expect(lines.every((l) => !l.nodes.includes(bb5))).toBe(true);
  });
});
