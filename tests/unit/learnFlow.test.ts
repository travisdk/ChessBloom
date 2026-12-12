import { describe, expect, it } from 'vitest';
import { LEARN_PASSES_DEFAULT, arrowVisible, attempt, autoStep, back, isLearned, nextRound, normalisePasses, pending, show, startLine } from '../../src/core/learnFlow';
import type { FlowMove, FlowState } from '../../src/core/learnFlow';
import { meetsOpening, viewOrientation } from '../../src/core/colors';
import { canImport, prepareCandidates } from '../../src/data/importer';
import { realCatalog } from './helpers';
import { suggestChapterSide } from '../../src/core/matching';
import { parseChapters } from '../../src/core/pgn';

/** 1. d4 (opponent) e5 (me) 2. dxe5 (opponent) Nc6 (me) 3. Nf3 (opponent) Qe7 (me), as Black. */
const line: FlowMove[] = [
  { san: 'd4', isUser: false },
  { san: 'e5', isUser: true },
  { san: 'dxe5', isUser: false },
  { san: 'Nc6', isUser: true },
  { san: 'Nf3', isUser: false },
  { san: 'Qe7', isUser: true },
];

/** Play the line the way an app and a user would: the app plays the opponent, the user plays what is asked. */
function playRound(s: FlowState, mistakes: Record<number, string> = {}): FlowState {
  let cur = s;
  for (let guard = 0; guard < 50 && cur.status === 'playing'; guard++) {
    const p = pending(line, cur);
    if (p === 'opponent') cur = autoStep(line, cur);
    else if (p === 'user') {
      if (mistakes[cur.step]) cur = attempt(line, cur, mistakes[cur.step]!).state;
      cur = attempt(line, cur, line[cur.step]!.san).state;
    }
  }
  return cur;
}

describe('Learn flow', () => {
  it('plays the opponent\'s moves by itself and waits for the user at their own', () => {
    let s = startLine(line);
    expect(pending(line, s)).toBe('opponent');
    s = autoStep(line, s);
    expect(s.step).toBe(1);
    expect(pending(line, s)).toBe('user');
    // the app does not play the user's move for them
    expect(autoStep(line, s).step).toBe(1);
    s = attempt(line, s, 'e5').state;
    expect(s.step).toBe(2);
    expect(pending(line, s)).toBe('opponent');
    // the opponent's move cannot be "played" by the user
    expect(attempt(line, s, 'dxe5').result).toBe('ignored');
  });

  it('turns down a wrong move without a trace: the position stays, nothing is counted against the user', () => {
    const s = autoStep(line, startLine(line));
    const r = attempt(line, s, 'a6');
    expect(r.result).toBe('wrong');
    expect(r.state).toEqual(s); // first round: the arrow is showing already; nothing changes at all
    expect(arrowVisible(r.state)).toBe(true);
  });

  it('goes through a line in two rounds: with the arrow, then without', () => {
    let s = startLine(line, { passes: 2 });
    expect(arrowVisible(s)).toBe(true);
    s = playRound(s);
    expect(s).toMatchObject({ status: 'roundEnd', outcome: 'next', pass: 1 });
    expect(isLearned(s)).toBe(false); // not yet: it has not been played from memory
    s = nextRound(line, s);
    expect(s).toMatchObject({ status: 'playing', pass: 2, step: 0 });
    expect(arrowVisible(s)).toBe(false); // second round: no arrow
    s = playRound(s);
    expect(s).toMatchObject({ status: 'done', outcome: 'learned' });
    expect(isLearned(s)).toBe(true);
  });

  it('a miss in the second round brings the arrow up, and the round is then played again without it', () => {
    let s = nextRound(line, playRound(startLine(line, { passes: 2 })));
    s = autoStep(line, s);
    const r = attempt(line, s, 'a6');
    expect(r.result).toBe('wrong');
    expect(arrowVisible(r.state)).toBe(true);
    expect(r.state.clean).toBe(false);
    s = playRound(r.state); // plays the right move now and on
    expect(s).toMatchObject({ status: 'roundEnd', outcome: 'repeat', pass: 2 });
    expect(isLearned(s)).toBe(false); // not learned: it needed the arrow
    s = nextRound(line, s);
    expect(s).toMatchObject({ pass: 2, step: 0, clean: true });
    expect(arrowVisible(s)).toBe(false);
    expect(isLearned(playRound(s))).toBe(true);
  });

  it('"Show move" plays the user\'s move, but the round then does not count as played from memory', () => {
    let s = nextRound(line, playRound(startLine(line, { passes: 2 })));
    s = autoStep(line, s);
    s = show(line, s);
    expect(s.step).toBe(2);
    s = playRound(s);
    expect(s).toMatchObject({ status: 'roundEnd', outcome: 'repeat' });
    expect(isLearned(s)).toBe(false);
  });

  it('moves count as learned only after the round without the arrow, never after the first', () => {
    let s = startLine(line, { passes: 2 });
    s = playRound(s, { 1: 'a6', 3: 'h6' }); // misses in round one do not matter
    expect(s.outcome).toBe('next');
    expect(isLearned(s)).toBe(false);
    expect(isLearned(playRound(nextRound(line, s)))).toBe(true);
  });

  it('with one round the line is learned after a single go with the arrow', () => {
    const s = playRound(startLine(line, { passes: 1 }));
    expect(s).toMatchObject({ status: 'done', outcome: 'learned' });
    // but not if the app had to play a move for the user
    let t = autoStep(line, startLine(line, { passes: 1 }));
    t = playRound(show(line, t));
    expect(isLearned(t)).toBe(false);
    expect(t.outcome).toBe('repeat');
  });

  it('goes back to the position before the user\'s last move, and replays from there', () => {
    let s = startLine(line, { passes: 2 });
    s = playRound({ ...s, step: 0 }); // finished round, to get a state in the middle:
    s = nextRound(line, s);
    s = autoStep(line, s); // d4
    s = attempt(line, s, 'e5').state; // e5
    s = autoStep(line, s); // dxe5
    expect(s.step).toBe(3);
    s = back(line, s);
    expect(s.step).toBe(1); // before my e5
    expect(pending(line, s)).toBe('user');
    expect(s.pass).toBe(2);
    expect(back(line, s).step).toBe(0); // and once more: right back to the beginning of the line
    expect(back(line, back(line, s)).step).toBe(0);
  });

  it('a shared beginning that was already gone through is skipped: rounds start after it', () => {
    let s = startLine(line, { from: 3, passes: 2 });
    expect(s.step).toBe(3);
    expect(pending(line, s)).toBe('user'); // Nc6
    s = playRound(s);
    expect(s).toMatchObject({ outcome: 'next' });
    s = nextRound(line, s);
    expect(s.step).toBe(3); // the second round starts at the same place
    expect(back(line, s).step).toBe(3); // back never goes into the skipped beginning
  });

  it('is done at the end of a line, and no more moves are accepted', () => {
    const done = playRound(nextRound(line, playRound(startLine(line, { passes: 2 }))));
    expect(attempt(line, done, 'Qe7').result).toBe('ignored');
    expect(back(line, done)).toEqual(done);
  });

});

describe('Choosing a side', () => {
  const cat = realCatalog();
  const chapter = (pgn: string) => parseChapters(`[Event "x"]\n\n${pgn} *`);
  const suggestionFor = (pgn: string) => prepareCandidates(cat, chapter(pgn))[0]!;

  it('an import cannot be saved until the user has chosen a side', () => {
    const [c] = prepareCandidates(cat, chapter('1. d4 e5'));
    expect(c!.color).toBeNull(); // nothing is chosen for the user
    expect(canImport([c!])).toBe(false);
    expect(canImport([{ ...c!, color: 'white' }])).toBe(true);
    expect(canImport([{ ...c!, color: 'white', include: false }])).toBe(false); // nothing picked
    expect(canImport([{ ...c!, color: 'white' }, { ...c!, color: null }])).toBe(false); // every chapter needs a side
  });

  it('suggests, with a reason: Englund is played by Black, Ruy Lopez by White, Caro-Kann by Black', () => {
    expect(suggestionFor('1. d4 e5')).toMatchObject({ suggested: 'black', why: { kind: 'opening', name: 'Englund Gambit' } });
    expect(suggestionFor('1. e4 e5 2. Nf3 Nc6 3. Bb5')).toMatchObject({ suggested: 'white', why: { kind: 'opening', name: 'Ruy Lopez' } });
    expect(suggestionFor('1. e4 c6 2. d4 d5')).toMatchObject({ suggested: 'black', why: { kind: 'opening', name: 'Caro-Kann Defense' } });
  });

  it('suggests nothing when it cannot tell', () => {
    expect(suggestChapterSide({ name: 'x' })).toEqual({ why: { kind: 'none' } }); // not recognised, no orientation: the user has to choose
    expect(suggestChapterSide({ name: 'x', orientation: 'black' })).toEqual({ color: 'black', why: { kind: 'orientation' } });
  });

  it('tells the user when they are learning to meet an opening', () => {
    expect(meetsOpening('black', 'white')).toBe(true); // Englund as White
    expect(meetsOpening('black', 'black')).toBe(false);
    expect(meetsOpening(undefined, 'white')).toBe(false);
  });

  it('flipping the board changes the view only, never the saved side', () => {
    const saved = 'white' as const;
    expect(viewOrientation(saved, false)).toBe('white');
    expect(viewOrientation(saved, true)).toBe('black');
    expect(saved).toBe('white');
  });

  it('three rounds by default, and the 1 and 2 choices stay; anything else is the default', () => {
    expect(LEARN_PASSES_DEFAULT).toBe(3);
    expect(normalisePasses(1)).toBe(1);
    expect(normalisePasses(2)).toBe(2);
    expect(normalisePasses(3)).toBe(3);
    expect(normalisePasses(undefined)).toBe(3);
    expect(normalisePasses(0)).toBe(3);
    expect(normalisePasses('2')).toBe(3);
    expect(startLine(line).passes).toBe(3);
  });

  it('the third round goes through the whole line from its first move, without the arrow', () => {
    // the line shares its first three moves with the line before: rounds one and two start after them
    let s = startLine(line, { from: 3, passes: 3 });
    s = playRound(s);
    expect(s).toMatchObject({ outcome: 'next', pass: 1 });
    s = nextRound(line, s);
    expect(s).toMatchObject({ pass: 2, step: 3, from: 3 });
    s = playRound(s);
    expect(s).toMatchObject({ outcome: 'next', pass: 2 });
    expect(isLearned(s)).toBe(false); // not learned until the round from memory is played
    s = nextRound(line, s);
    expect(s).toMatchObject({ pass: 3, step: 0, from: 0 });
    expect(arrowVisible(s)).toBe(false);
    expect(back(line, s).step).toBe(0); // nothing before the start of the line to go back to
    s = playRound(s);
    expect(s).toMatchObject({ status: 'done', outcome: 'learned' });
    expect(isLearned(s)).toBe(true);
  });

  it('a miss in the third round is played again from the start, and nothing is learned until a clean round', () => {
    let s = nextRound(line, playRound(startLine(line, { passes: 3 })));
    s = nextRound(line, playRound(s));
    expect(s.pass).toBe(3);
    s = autoStep(line, s);
    const miss = attempt(line, s, 'a6');
    expect(miss.result).toBe('wrong');
    s = miss.state; // a wrong move in round three: no arrow, nothing shows
    expect(arrowVisible(s)).toBe(false);
    s = playRound(s);
    expect(s).toMatchObject({ status: 'roundEnd', outcome: 'repeat', pass: 3 });
    expect(isLearned(s)).toBe(false);
    s = nextRound(line, s);
    expect(s).toMatchObject({ pass: 3, step: 0 });
    expect(isLearned(playRound(s))).toBe(true);
  });

  it('a second round that needed help is played again before the third one starts', () => {
    let s = nextRound(line, playRound(startLine(line, { passes: 3 })));
    s = autoStep(line, s);
    s = show(line, s); // the app plays the user's move in round two
    s = playRound(s);
    expect(s).toMatchObject({ status: 'roundEnd', outcome: 'repeat', pass: 2 });
    s = nextRound(line, s);
    expect(s).toMatchObject({ pass: 2, step: 0 }); // the same round again, not round three
    s = playRound(s);
    expect(s).toMatchObject({ outcome: 'next', pass: 2 });
    expect(nextRound(line, s).pass).toBe(3);
  });
});
