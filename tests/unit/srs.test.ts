import { describe, expect, it } from 'vitest';
import { gradeAnswer } from '../../src/core/grading';
import { isNewCard, newCardState, reviewCard } from '../../src/core/srs';

const NOW = new Date('2026-03-10T12:00:00').getTime();
const DAY = 86_400_000;

describe('automatic grading', () => {
  it('wrong answers are Again, regardless of speed', () => {
    expect(gradeAnswer({ wrongAttempts: 1, hintUsed: false, elapsedMs: 500 })).toBe('again');
  });
  it('hint or very slow is Hard', () => {
    expect(gradeAnswer({ wrongAttempts: 0, hintUsed: true, elapsedMs: 500 })).toBe('hard');
    expect(gradeAnswer({ wrongAttempts: 0, hintUsed: false, elapsedMs: 20_000 })).toBe('hard');
  });
  it('normal tempo is Good, very quick is Easy', () => {
    expect(gradeAnswer({ wrongAttempts: 0, hintUsed: false, elapsedMs: 6_000 })).toBe('good');
    expect(gradeAnswer({ wrongAttempts: 0, hintUsed: false, elapsedMs: 1_200 })).toBe('easy');
  });
  it('thresholds are configurable and inclusive at the edges', () => {
    const f = { wrongAttempts: 0, hintUsed: false, elapsedMs: 3000 };
    expect(gradeAnswer(f, 3000, 9000)).toBe('easy');
    expect(gradeAnswer({ ...f, elapsedMs: 9000 }, 3000, 9000)).toBe('hard');
  });
});

describe('FSRS scheduling', () => {
  it('new cards are new and get whole-day intervals after review', () => {
    const c = newCardState(NOW);
    expect(isNewCard(c)).toBe(true);
    const r = reviewCard(c, 'good', NOW, 0.9);
    expect(isNewCard(r.card)).toBe(false);
    expect(r.card.due - NOW).toBeGreaterThanOrEqual(DAY - 1000);
    expect(r.log.rating).toBe('good');
    expect(r.log.stateBefore).toBe(0);
    expect(r.card.reps).toBe(1);
  });

  it('better ratings schedule further out', () => {
    const c = newCardState(NOW);
    const due = (rt: 'again' | 'hard' | 'good' | 'easy') => reviewCard(c, rt, NOW, 0.9).card.due;
    expect(due('again')).toBeLessThanOrEqual(due('hard'));
    expect(due('hard')).toBeLessThanOrEqual(due('good'));
    expect(due('good')).toBeLessThan(due('easy'));
  });

  it('a higher desired retention gives shorter intervals', () => {
    let c = reviewCard(newCardState(NOW), 'good', NOW, 0.9).card;
    const later = c.due;
    const lo = reviewCard(c, 'good', later, 0.8).card.due - later;
    const hi = reviewCard(c, 'good', later, 0.97).card.due - later;
    expect(hi).toBeLessThan(lo);
    c = reviewCard(c, 'again', later, 0.9).card;
    expect(c.lapses).toBe(1);
  });

  it('is deterministic for the same input', () => {
    const c = newCardState(NOW);
    expect(reviewCard(c, 'good', NOW, 0.9)).toEqual(reviewCard(c, 'good', NOW, 0.9));
  });
});
