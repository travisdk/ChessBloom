import { describe, expect, it } from 'vitest';
import { isStillSearching, nameTokens, pickNext, studyMatchScore } from '../../src/core/priority';

describe('"still looking for studies"', () => {
  const p = (pending: number, total: number) => ({ pending, total });
  it('is on while the indexer runs, whatever is stored', () => {
    expect(isStillSearching('running', p(0, 10))).toBe(true);
    expect(isStillSearching('running', undefined)).toBe(true);
  });
  it('is off once settled: leftover pending or failed studies never keep it on', () => {
    expect(isStillSearching('settled', p(5, 10))).toBe(false);
    expect(isStillSearching('settled', p(0, 10))).toBe(false);
  });
  it('before the indexer starts it is on only if there is something to do', () => {
    expect(isStillSearching('waiting', p(3, 10))).toBe(true); // queued studies
    expect(isStillSearching('waiting', p(0, 0))).toBe(true); // nothing indexed yet at all
    expect(isStillSearching('waiting', p(0, 10))).toBe(false); // all done or failed: nothing to wait for
    expect(isStillSearching('waiting', undefined)).toBe(true);
  });
});

describe('priority by opening name', () => {
  it('tokenises names without filler words, apostrophes and diacritics', () => {
    expect(nameTokens("Queen's Gambit Declined")).toEqual(['queens', 'gambit', 'declined']);
    expect(nameTokens('Caro-Kann Defense')).toEqual(['caro', 'kann']);
    expect(nameTokens('Réti Opening')).toEqual(['reti']);
  });
  it('scores studies by how well the title matches the path, deeper matches higher', () => {
    const path = ['Caro-Kann Defense', 'Advance Variation'];
    expect(studyMatchScore('The Caro Kann Defence: Complete Repertoire', path)).toBe(1);
    expect(studyMatchScore('Caro-Kann Advance Variation', path)).toBe(3);
    expect(studyMatchScore('CaroKann crush', path)).toBe(1);
    expect(studyMatchScore('Sicilian Najdorf', path)).toBe(0);
    expect(studyMatchScore('Jobava London System', ["Queen's Pawn Game", 'London System'])).toBe(2);
  });
  it('picks the best match, otherwise keeps the given order', () => {
    const q = [{ title: 'French' }, { title: 'Caro-Kann Advance' }, { title: 'Caro-Kann' }];
    expect(pickNext(q, ['Caro-Kann Defense', 'Advance Variation'])).toBe(q[1]);
    expect(pickNext(q, ['Dutch Defense'])).toBe(q[0]);
    expect(pickNext(q, undefined)).toBe(q[0]);
    expect(pickNext([], ['x'])).toBeUndefined();
  });
});
