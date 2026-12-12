import { describe, expect, it } from 'vitest';
import { DrillSession, planDrill } from '../../src/core/drill';
import type { DrillOpening } from '../../src/core/drill';
import { playUci } from '../../src/core/engine';
import type { Engine } from '../../src/core/engine';
import { isGentle, judgeMove } from '../../src/core/moveJudge';
import { treeFromPgn } from '../../src/core/pgn';
import { chooseMove, findConflicts } from '../../src/core/repertoireChoice';
import { newCardState } from '../../src/core/srs';
import { userMoves } from '../../src/core/tree';
import type { OpeningTree } from '../../src/core/types';
import { MockEngine, epd } from './mockEngine';

const NOW = new Date('2026-03-10T10:00:00').getTime();

// After 2...Nc6 the chosen move is 3.Bc4; 3.Bb5 is set aside
const PGN = `[Event "t"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 ( 3. Bb5 a6 4. Ba4 ) 3... Bc5 4. c3 *
`;

function setup(): { tree: OpeningTree; opening: DrillOpening } {
  const parsed = treeFromPgn(PGN, 'white')!;
  const [c] = findConflicts(parsed);
  const { tree } = chooseMove(parsed, c!.key, c!.options.find((o) => o.san === 'Bc4')!.uci);
  const cards = new Map(userMoves(tree).filter((n) => n.main !== false).map((n) => [n.id, { nodeId: n.id, state: newCardState(NOW), fails: 0 }] as const));
  return { tree, opening: { id: 1, name: 'Test', color: 'white', tree, cards } };
}

/** Plays the questions before 3.Bc4 correctly and returns the session at that question. */
function toBishopQuestion(opening: DrillOpening) {
  const session = new DrillSession(planDrill([opening], { now: NOW, newPerDay: 50, newDoneToday: 0 }), new Map([[opening.id, opening]]), 0.9);
  for (let guard = 0; guard < 20; guard++) {
    const st = session.current();
    if (st.kind === 'done') throw new Error('no question');
    if (st.kind === 'auto') {
      session.advanceAuto();
      continue;
    }
    if (st.node.san === 'Bc4') return { session, node: st.node };
    session.answer(st.node.san, 1000, NOW);
  }
  throw new Error('no question');
}

describe('judging a move in a question', () => {
  it('the chosen move is chosen, and the engine is not asked', async () => {
    const { tree, opening } = setup();
    const { node } = toBishopQuestion(opening);
    const engine = new MockEngine({});
    expect(await judgeMove(engine, tree, node.id, { san: 'Bc4', uci: node.uci })).toBe('chosen');
    expect(engine.calls).toHaveLength(0);
  });

  it('a move set aside is gentle, and the engine is not asked', async () => {
    const { tree, opening } = setup();
    const { node } = toBishopQuestion(opening);
    const engine = new MockEngine({});
    const v = await judgeMove(engine, tree, node.id, { san: 'Bb5', uci: 'f1b5' });
    expect(v).toBe('set-aside');
    expect(isGentle(v)).toBe(true);
    expect(engine.calls).toHaveLength(0);
  });

  it('a move the engine judges as costing next to nothing is fine, and gentle', async () => {
    const { tree, opening } = setup();
    const { node } = toBishopQuestion(opening);
    // every position scores 0 for the side to move: 3.Bd3 loses nothing against 3.Bc4
    const engine = new MockEngine({});
    const v = await judgeMove(engine, tree, node.id, { san: 'Bd3', uci: 'f1d3' });
    expect(v).toBe('fine');
    expect(isGentle(v)).toBe(true);
    expect(engine.calls.length).toBeGreaterThan(0);
  });

  it('a clearly bad move is a miss: the engine says the move loses a lot', async () => {
    const { tree, opening } = setup();
    const { node } = toBishopQuestion(opening);
    // after 3.Nxe5 Black is 3 pawns up in the engine's view
    const fenAfterNxe5 = playUci(node.fenBefore, 'f3e5')!.fen;
    // (a principal variation is needed for the mock to report a score)
    const engine = new MockEngine({ [epd(fenAfterNxe5)]: { cp: 300, pv: ['d7d6'] } });
    const v = await judgeMove(engine, tree, node.id, { san: 'Nxe5', uci: 'f3e5' });
    expect(v).toBe('miss');
    expect(isGentle(v)).toBe(false);
  });

  it('an engine that cannot judge gives a miss, never a gentle answer', async () => {
    const { tree, opening } = setup();
    const { node } = toBishopQuestion(opening);
    const broken: Engine = {
      analyse: async () => {
        throw new Error('no engine');
      },
      stop() {},
      dispose() {},
    };
    expect(await judgeMove(broken, tree, node.id, { san: 'Bd3', uci: 'f1d3' })).toBe('miss');
  });
});

describe('only a hard miss is graded in FSRS', () => {
  it('a set-aside move: nothing graded, the card is unchanged, the question stays', async () => {
    const { tree, opening } = setup();
    const { session, node } = toBishopQuestion(opening);
    const before = { ...opening.cards.get(node.id)!.state };
    const v = await judgeMove(new MockEngine({}), tree, node.id, { san: 'Bb5', uci: 'f1b5' });
    const out = session.answer('Bb5', 1000, NOW, isGentle(v));
    expect(out).toMatchObject({ correct: false, gentle: true, expected: 'Bc4' });
    expect(out.record).toBeUndefined();
    expect(opening.cards.get(node.id)!.state).toEqual(before);
    expect(session.summary().records.map((r) => r.nodeId)).not.toContain(node.id);
  });

  it('a move the engine calls fine: nothing graded either, the question stays', async () => {
    const { tree, opening } = setup();
    const { session, node } = toBishopQuestion(opening);
    const before = { ...opening.cards.get(node.id)!.state };
    const v = await judgeMove(new MockEngine({}), tree, node.id, { san: 'Bd3', uci: 'f1d3' });
    const out = session.answer('Bd3', 1000, NOW, isGentle(v));
    expect(out.gentle).toBe(true);
    expect(opening.cards.get(node.id)!.state).toEqual(before);
    expect(session.summary().records.map((r) => r.nodeId)).not.toContain(node.id);
  });

  it('a clearly bad move: graded Again in FSRS, the card changes, the right move is shown', async () => {
    const { tree, opening } = setup();
    const { session, node } = toBishopQuestion(opening);
    const before = { ...opening.cards.get(node.id)!.state };
    const fenAfterNxe5 = playUci(node.fenBefore, 'f3e5')!.fen;
    const v = await judgeMove(new MockEngine({ [epd(fenAfterNxe5)]: { cp: 300, pv: ['d7d6'] } }), tree, node.id, { san: 'Nxe5', uci: 'f3e5' });
    const out = session.answer('Nxe5', 1000, NOW, isGentle(v));
    expect(out.correct).toBe(false);
    expect(out.gentle).toBeUndefined();
    expect(out.expected).toBe('Bc4');
    expect(out.record?.rating).toBe('again');
    expect(opening.cards.get(node.id)!.state).not.toEqual(before);
    expect(session.summary().wrong).toBe(1);
  });
});
