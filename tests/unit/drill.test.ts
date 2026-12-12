import { describe, expect, it } from 'vitest';
import { DrillSession, findProblems, isDueToday, planDrill, setAsideMoves } from '../../src/core/drill';
import type { DrillCard, DrillOpening } from '../../src/core/drill';
import { treeFromPgn } from '../../src/core/pgn';
import { newCardState, reviewCard } from '../../src/core/srs';
import { userMoves } from '../../src/core/tree';

const NOW = new Date('2026-03-10T10:00:00').getTime();
const DAY = 86_400_000;

// White repertoire: 1.e4 e5 2.Nf3 Nc6 then two variations (3.Bc4 / 3.Bb5)
const PGN = `[Event "t"]
[Result "*"]

1. e4 { Take the centre. } e5 2. Nf3 { Develop with tempo. } Nc6 3. Bc4 { Italian. } ( 3. Bb5 { Spanish. } a6 4. Ba4 ) 3... Bc5 4. c3 *
`;

function makeOpening(id = 1): DrillOpening {
  const tree = treeFromPgn(PGN, 'white')!;
  const cards = new Map<number, DrillCard>();
  for (const n of userMoves(tree)) cards.set(n.id, { nodeId: n.id, state: newCardState(NOW), fails: 0 });
  return { id, name: 'Test', color: 'white', tree, cards };
}

function sans(o: DrillOpening, ids: number[]) {
  return ids.map((i) => o.tree.nodes[i]!.san);
}
function idOf(o: DrillOpening, san: string, ply?: number) {
  return o.tree.nodes.find((n) => n.san === san && (ply === undefined || n.ply === ply))!.id;
}
function makeDue(o: DrillOpening, san: string, daysAgo = 1) {
  const c = o.cards.get(idOf(o, san))!;
  const r = reviewCard(c.state, 'good', NOW - 5 * DAY, 0.9);
  c.state = { ...r.card, due: NOW - daysAgo * DAY };
}
function makeFuture(o: DrillOpening, san: string) {
  const c = o.cards.get(idOf(o, san))!;
  c.state = { ...reviewCard(c.state, 'good', NOW, 0.9).card, due: NOW + 10 * DAY };
}

describe('drill planning', () => {
  it('only new cards: respects the daily limit', () => {
    const o = makeOpening();
    expect(o.cards.size).toBe(6); // e4, Nf3, Bc4, c3, Bb5, Ba4
    const p = planDrill([o], { now: NOW, newPerDay: 3, newDoneToday: 0 });
    expect(p.totalNew).toBe(3);
    expect(p.totalReviews).toBe(0);
    const p2 = planDrill([o], { now: NOW, newPerDay: 3, newDoneToday: 2 });
    expect(p2.totalNew).toBe(1);
    const p3 = planDrill([o], { now: NOW, newPerDay: 3, newDoneToday: 5 });
    expect(p3.items).toHaveLength(0);
  });

  it('due reviews are not limited by the new-card cap and come before new cards', () => {
    const o = makeOpening();
    makeDue(o, 'e4');
    makeDue(o, 'Nf3');
    makeFuture(o, 'c3');
    const p = planDrill([o], { now: NOW, newPerDay: 1, newDoneToday: 0 });
    expect(p.totalReviews).toBe(2);
    expect(p.totalNew).toBe(1);
    expect(p.items[0]!.reviews).toBeGreaterThan(0);
  });

  it('cards due later today count as due, tomorrow does not', () => {
    const o = makeOpening();
    makeDue(o, 'e4');
    const c = o.cards.get(idOf(o, 'Nf3'))!;
    c.state = { ...reviewCard(c.state, 'good', NOW, 0.9).card, due: new Date('2026-03-10T20:00:00').getTime() };
    const tomorrow = o.cards.get(idOf(o, 'Bc4'))!;
    tomorrow.state = { ...reviewCard(tomorrow.state, 'good', NOW, 0.9).card, due: NOW + DAY + 1000 };
    expect(isDueToday(o.cards.get(idOf(o, 'e4'))!, NOW)).toBe(true);
    expect(isDueToday(c, NOW)).toBe(true);
    expect(isDueToday(tomorrow, NOW)).toBe(false);
  });

  it('chooses the variant with the most cards due today', () => {
    const o = makeOpening();
    for (const c of o.cards.values()) c.state = { ...reviewCard(c.state, 'good', NOW - 9 * DAY, 0.9).card, due: NOW + 20 * DAY };
    makeDue(o, 'e4');
    makeDue(o, 'Bb5');
    makeDue(o, 'Ba4');
    const p = planDrill([o], { now: NOW, newPerDay: 0, newDoneToday: 0 });
    expect(p.items).toHaveLength(1);
    expect(sans(o, p.items[0]!.nodes)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4']);
    expect([...p.items[0]!.ask].map((i) => o.tree.nodes[i]!.san).sort()).toEqual(['Ba4', 'Bb5', 'e4']);
  });

  it('extra practice asks every learned move, due or not, and ignores the daily limit', () => {
    const o = makeOpening();
    for (const c of o.cards.values()) c.state = { ...reviewCard(c.state, 'good', NOW, 0.9).card, due: NOW + 20 * DAY };
    o.cards.get(idOf(o, 'c3'))!.state = newCardState(NOW);
    expect(planDrill([o], { now: NOW, newPerDay: 0, newDoneToday: 0 }).items).toHaveLength(0);
    const p = planDrill([o], { now: NOW, newPerDay: 0, newDoneToday: 0, practice: true });
    expect(p.totalReviews).toBe(5);
    expect(p.totalNew).toBe(1);
    const asked = p.items.flatMap((it) => [...it.ask]);
    expect(new Set(asked).size).toBe(6);
    expect(asked).toHaveLength(6);
  });

  it('covers both variants when both have due cards, shared moves asked once', () => {
    const o = makeOpening();
    for (const c of o.cards.values()) c.state = { ...reviewCard(c.state, 'good', NOW - 9 * DAY, 0.9).card, due: NOW + 20 * DAY };
    makeDue(o, 'e4');
    makeDue(o, 'Bc4');
    makeDue(o, 'Ba4');
    const p = planDrill([o], { now: NOW, newPerDay: 0, newDoneToday: 0 });
    expect(p.items).toHaveLength(2);
    const asked = p.items.flatMap((it) => [...it.ask]);
    expect(new Set(asked).size).toBe(asked.length);
    expect(asked).toHaveLength(3);
  });

  it('plans across openings with most due first', () => {
    const a = makeOpening(1);
    const b = makeOpening(2);
    makeDue(b, 'e4');
    makeDue(b, 'Nf3');
    makeDue(a, 'e4');
    for (const o of [a, b]) for (const c of o.cards.values()) if (c.state.reps === 0) c.state = { ...c.state, due: NOW + 99 * DAY, reps: 1, state: 2 };
    const p = planDrill([a, b], { now: NOW, newPerDay: 10, newDoneToday: 0 });
    expect(p.items[0]!.openingId).toBe(2);
    expect(p.totalReviews).toBe(3);
    const only = planDrill([a, b], { now: NOW, newPerDay: 10, newDoneToday: 0, openingIds: [1] });
    expect(only.items.every((i) => i.openingId === 1)).toBe(true);
  });
});

describe('drill session flow', () => {
  function start(o: DrillOpening) {
    makeDue(o, 'e4');
    makeDue(o, 'Nf3');
    for (const c of o.cards.values()) if (c.state.reps === 0) c.state = { ...c.state, due: NOW + 99 * DAY, reps: 1, state: 2 };
    const plan = planDrill([o], { now: NOW, newPerDay: 0, newDoneToday: 0 });
    return new DrillSession(plan, new Map([[o.id, o]]), 0.9);
  }

  it('asks at due user moves, auto-plays the rest, and grades a right answer', () => {
    const o = makeOpening();
    const s = start(o);
    let step = s.current();
    expect(step.kind).toBe('ask');
    if (step.kind !== 'ask') return;
    expect(step.node.san).toBe('e4');
    const out = s.answer('e4', 1000, NOW);
    expect(out.correct).toBe(true);
    expect(out.record?.rating).toBe('easy');
    expect(out.comment).toBe('Take the centre.');
    // opponent's e5 is auto
    step = s.current();
    expect(step.kind).toBe('auto');
    s.advanceAuto();
    step = s.current();
    expect(step.kind === 'ask' && step.node.san).toBe('Nf3');
    const out2 = s.answer('Nf3', 6000, NOW);
    expect(out2.record?.rating).toBe('good');
    expect(s.current().kind).toBe('done');
    expect(s.summary().total).toBe(2);
    expect(s.progress).toEqual({ done: 2, total: 2 });
  });

  it('a wrong move reveals the answer, grades Again once, and requires the right move', () => {
    const o = makeOpening();
    const s = start(o);
    const bad = s.answer('d4', 2000, NOW);
    expect(bad.correct).toBe(false);
    expect(bad.expected).toBe('e4');
    expect(bad.record?.rating).toBe('again');
    const st = s.current();
    expect(st.kind === 'ask' && st.revealed).toBe(true);
    // another wrong try: still blocked, no second grade
    const again = s.answer('c4', 2000, NOW);
    expect(again.correct).toBe(false);
    expect(again.record).toBeUndefined();
    // right move: line continues, no extra grade
    const ok = s.answer('e4', 3000, NOW);
    expect(ok.correct).toBe(true);
    expect(ok.record).toBeUndefined();
    expect(s.records).toHaveLength(1);
    expect(s.current().kind).toBe('auto');
    // card was failed once and rescheduled
    const card = o.cards.get(idOf(o, 'e4'))!;
    expect(card.fails).toBe(1);
    expect(card.state.lapses).toBeGreaterThanOrEqual(1);
  });

  it('a hint makes the answer Hard at best', () => {
    const o = makeOpening();
    const s = start(o);
    s.useHint();
    expect(s.answer('e4', 500, NOW).record?.rating).toBe('hard');
  });

  it('accepts SAN with check/annotation symbols', () => {
    const o = makeOpening();
    const s = start(o);
    expect(s.answer('e4!', 1000, NOW).correct).toBe(true);
  });

  it('summary lists failed nodes', () => {
    const o = makeOpening();
    const s = start(o);
    s.answer('a3', 1000, NOW);
    s.answer('e4', 1000, NOW);
    s.advanceAuto();
    s.answer('Nf3', 1000, NOW);
    const sum = s.summary();
    expect(sum.wrong).toBe(1);
    expect(sum.correct).toBe(1);
    expect(sum.failedNodes).toEqual([{ openingId: 1, nodeId: idOf(o, 'e4') }]);
  });
});

describe('problem children', () => {
  it('flags cards failed at least three times, worst first', () => {
    const o = makeOpening();
    o.cards.get(idOf(o, 'e4'))!.fails = 3;
    o.cards.get(idOf(o, 'Nf3'))!.fails = 5;
    o.cards.get(idOf(o, 'Bc4'))!.fails = 2;
    const p = findProblems([o]);
    expect(p.map((x) => o.tree.nodes[x.nodeId]!.san)).toEqual(['Nf3', 'e4']);
  });

  it('a card becomes a problem child through repeated failures in drill', () => {
    const o = makeOpening();
    for (let i = 0; i < 3; i++) {
      const c = o.cards.get(idOf(o, 'e4'))!;
      c.state = { ...c.state, due: NOW - DAY, reps: 1, state: 2 };
      const plan = planDrill([o], { now: NOW, newPerDay: 0, newDoneToday: 0 });
      const s = new DrillSession(plan, new Map([[1, o]]), 0.9);
      s.answer('d4', 1000, NOW);
    }
    expect(findProblems([o])).toHaveLength(1);
  });
});

describe('the chosen move in drill', () => {
  // Bc4 is the chosen move after 2...Nc6. Bb5 is set aside in the tests that say so.
  function setup(dueSans: string[], opts: { setAside?: string[]; untrained?: string[] } = {}) {
    const o = makeOpening();
    for (const san of opts.setAside ?? []) o.tree.nodes[idOf(o, san)]!.main = false;
    for (const san of opts.untrained ?? []) o.cards.delete(idOf(o, san));
    for (const c of o.cards.values()) c.state = { ...c.state, due: NOW + 99 * DAY, reps: 1, state: 2 };
    for (const san of dueSans) makeDue(o, san);
    const plan = planDrill([o], { now: NOW, newPerDay: 0, newDoneToday: 0 });
    return { o, plan, s: new DrillSession(plan, new Map([[o.id, o]]), 0.9) };
  }
  function playToBishop(s: DrillSession) {
    // e4 e5 Nf3 Nc6 are auto or answered; drive the session to the question at 3.
    for (let guard = 0; guard < 20; guard++) {
      const st = s.current();
      if (st.kind === 'done') return undefined;
      if (st.kind === 'auto') {
        s.advanceAuto();
        continue;
      }
      if (st.node.san === 'Bc4' || st.node.san === 'Bb5') return st;
      s.answer(st.node.san, 1000, NOW);
    }
    return undefined;
  }

  it('lists the user moves set aside in the same position, not the chosen one or the opponent moves', () => {
    const { o } = setup([], { setAside: ['Bb5'] });
    expect(setAsideMoves(o.tree, idOf(o, 'Bc4')).map((n) => n.san)).toEqual(['Bb5']);
    expect(setAsideMoves(o.tree, idOf(o, 'Nf3'))).toHaveLength(0);
  });

  it('a set-aside move, and every line below it, is not asked', () => {
    // Bc4 and c3 (on the chosen line) are due; Bb5 and Ba4 (below the set-aside move) are due too, but not asked
    const { o, plan } = setup(['Bc4', 'c3', 'Bb5', 'Ba4'], { setAside: ['Bb5'] });
    const asked = plan.items.flatMap((it) => [...it.ask]);
    expect(asked).toContain(idOf(o, 'Bc4'));
    expect(asked).toContain(idOf(o, 'c3'));
    expect(asked).not.toContain(idOf(o, 'Bb5'));
    expect(asked).not.toContain(idOf(o, 'Ba4'));
  });

  it('the chosen move is right and gets the grade', () => {
    const { o, s } = setup(['Bc4'], { setAside: ['Bb5'] });
    expect(playToBishop(s)?.node.san).toBe('Bc4');
    const out = s.answer('Bc4', 1500, NOW);
    expect(out.correct).toBe(true);
    expect(out.gentle).toBeUndefined();
    expect(out.record?.nodeId).toBe(idOf(o, 'Bc4'));
  });

  it('playing a set-aside move is gentle: nothing is graded or revealed, and the chosen move is asked for again', () => {
    const { o, s } = setup(['Bc4'], { setAside: ['Bb5'] });
    const before = { ...o.cards.get(idOf(o, 'Bc4'))!.state };
    playToBishop(s);
    const out = s.answer('Bb5', 1500, NOW);
    expect(out).toMatchObject({ correct: false, gentle: true, expected: 'Bc4' });
    expect(out.record).toBeUndefined();
    const still = s.current();
    expect(still.kind === 'ask' && still.revealed).toBe(false);
    expect(still.kind === 'ask' && still.node.san).toBe('Bc4');
    expect(o.cards.get(idOf(o, 'Bc4'))!.state).toEqual(before);
    expect(s.summary().records).toHaveLength(0);
  });

  it('a move the engine judges fine is gentle as well, and not a hard miss', () => {
    const { s } = setup(['Bc4'], { setAside: ['Bb5'] });
    playToBishop(s);
    const out = s.answer('Bd3', 1000, NOW, true);
    expect(out).toMatchObject({ correct: false, gentle: true, expected: 'Bc4' });
    expect(s.summary().records).toHaveLength(0);
  });

  it('after a gentle answer, the chosen move is graded as usual', () => {
    const { o, s } = setup(['Bc4'], { setAside: ['Bb5'] });
    playToBishop(s);
    s.answer('Bb5', 1500, NOW);
    const out = s.answer('Bc4', 1500, NOW);
    expect(out.correct).toBe(true);
    expect(out.record?.nodeId).toBe(idOf(o, 'Bc4'));
    expect(out.record?.wrongAttempts).toBe(0);
  });

  it('a move outside the repertoire is still wrong', () => {
    const { s } = setup(['Bc4']);
    playToBishop(s);
    const out = s.answer('Bd3', 1000, NOW);
    expect(out.correct).toBe(false);
    expect(out.gentle).toBeUndefined();
    expect(out.expected).toBe('Bc4');
    expect(out.record?.rating).toBe('again');
  });

  it('with no set-aside move the other user moves of the position are not right answers', () => {
    const { s } = setup(['Bc4']);
    playToBishop(s);
    // Bb5 is not set aside in this setup, but only the chosen move (the first) is asked and right
    const out = s.answer('Bb5', 1000, NOW);
    expect(out.correct).toBe(false);
  });
});
