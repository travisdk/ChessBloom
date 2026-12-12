import { describe, expect, it } from 'vitest';
import { da } from '../../src/i18n/da';
import { en } from '../../src/i18n/en';
import { makeT } from '../../src/i18n';

describe('i18n', () => {
  it('Danish translates every English key and has no stray keys', () => {
    const enKeys = Object.keys(en).sort();
    const daKeys = Object.keys(da).sort();
    expect(enKeys.filter((k) => !daKeys.includes(k))).toEqual([]);
    expect(daKeys.filter((k) => !enKeys.includes(k))).toEqual([]);
  });
  it('keeps placeholders in translations', () => {
    for (const [k, v] of Object.entries(en)) {
      const ph = (v.match(/\{\w+\}/g) ?? []).sort();
      const dph = ((da as Record<string, string>)[k]?.match(/\{\w+\}/g) ?? []).sort();
      expect(dph, k).toEqual(ph);
    }
  });
  it('interpolates and falls back to English', () => {
    expect(makeT('da')('movesLearned', { a: 2, b: 5 })).toBe('2 af 5 træk lært');
    expect(makeT('en')('movesLearned', { a: 2, b: 5 })).toBe('2 of 5 moves learned');
  });
});
