import type { DrillSession } from '../../src/core/drill';

/** A move that is never in these test trees: a miss. */
export const WRONG = 'Kh9';
const NOW = new Date('2026-03-10T10:00:00').getTime();

/**
 * Play a session through the way a user would: automatic moves are skipped; each question is answered by
 * `wrong(san, times)`, where true means a wrong move first (then the revealed move is played).
 * Returns the questions in the order asked, and whether the session ended.
 */
export function drive(session: DrillSession, wrong: (san: string, times: number) => boolean) {
  const asked: string[] = [];
  const count = new Map<string, number>();
  const outcomes: { san: string; released?: boolean; correct: boolean }[] = [];
  for (let guard = 0; guard < 500; guard++) {
    const s = session.current();
    if (s.kind === 'done') return { asked, outcomes, finished: true };
    if (s.kind === 'auto') {
      session.advanceAuto();
      continue;
    }
    if (s.revealed) {
      session.answer(s.node.san, 1000, NOW); // the user plays the revealed move
      continue;
    }
    const times = (count.get(s.node.san) ?? 0) + 1;
    count.set(s.node.san, times);
    asked.push(s.node.san);
    if (wrong(s.node.san, times)) {
      const out = session.answer(WRONG, 1000, NOW);
      outcomes.push({ san: s.node.san, released: out.released, correct: false });
    } else {
      const out = session.answer(s.node.san, 1000, NOW);
      outcomes.push({ san: s.node.san, correct: out.correct });
    }
  }
  return { asked, outcomes, finished: false };
}
