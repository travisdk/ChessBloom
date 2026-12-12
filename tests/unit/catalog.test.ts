import { describe, expect, it } from 'vitest';
import { buildCatalog, getGroup, parseTsv, recognize, recognizeAlong, splitName, suggestColor } from '../../src/core/catalog';
import { featuredEntries, resolveFeatured } from '../../src/core/featured';
import { SMALL_TSV, realCatalog } from './helpers';

describe('TSV parsing and hierarchy', () => {
  it('parses rows and skips the header', () => {
    const rows = parseTsv(SMALL_TSV);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toEqual({ eco: 'B10', name: 'Caro-Kann Defense', pgn: '1. e4 c6' });
  });

  it('splits names into family, variant and subvariant', () => {
    expect(splitName('Caro-Kann Defense: Advance Variation, Short Variation')).toEqual({
      family: 'Caro-Kann Defense',
      variant: 'Advance Variation',
      subvariant: 'Short Variation',
    });
    expect(splitName('Italian Game')).toEqual({ family: 'Italian Game' });
    expect(splitName('Sicilian Defense: Najdorf Variation')).toEqual({
      family: 'Sicilian Defense',
      variant: 'Najdorf Variation',
    });
    expect(splitName('London System, with Bd3')).toEqual({ family: 'London System', variant: 'with Bd3' });
    expect(splitName('A: B, C, D')).toEqual({ family: 'A', variant: 'B', subvariant: 'C, D' });
  });

  it('builds the hierarchy with representative openings', () => {
    const c = buildCatalog(parseTsv(SMALL_TSV));
    const fam = getGroup(c, ['Caro-Kann Defense'])!;
    expect(fam.children.map((g) => g.path[1])).toEqual(['Advance Variation', 'Exchange Variation']);
    expect(fam.count).toBe(4);
    const adv = getGroup(c, ['Caro-Kann Defense', 'Advance Variation'])!;
    expect(adv.opening.name).toBe('Caro-Kann Defense: Advance Variation');
    expect(adv.children).toHaveLength(1);
    expect(c.families.map((f) => f.title).sort()).toEqual(['Caro-Kann Defense', 'Italian Game']);
  });
});

describe('"You are in" recognition', () => {
  const c = buildCatalog(parseTsv(SMALL_TSV));
  const fenAfter = (name: string) => c.openings.find((o) => o.name === name)!.fen;

  it('finds the opening for an exact position', () => {
    expect(recognize(c, fenAfter('Caro-Kann Defense: Advance Variation'))?.name).toBe(
      'Caro-Kann Defense: Advance Variation',
    );
  });

  it('ignores move counters when matching', () => {
    const fen = fenAfter('Italian Game').split(' ').slice(0, 4).join(' ') + ' 5 9';
    expect(recognize(c, fen)?.name).toBe('Italian Game');
  });

  it('reports the deepest opening reached along a line, even after leaving the book', () => {
    const fens = [
      fenAfter('Caro-Kann Defense'),
      fenAfter('Caro-Kann Defense: Advance Variation'),
      'rnbqkbnr/pp2pppp/2p5/3pP3/3P4/8/PPP2PPP/RNBQKBNR b KQkq - 0 3'.replace('3pP3', '3pP3'),
      '8/8/8/8/8/8/8/K6k w - - 0 1',
    ];
    expect(recognizeAlong(c, fens)?.name).toBe('Caro-Kann Defense: Advance Variation');
  });

  it('recognizes transpositions in the real dataset', () => {
    const real = realCatalog();
    const a = real.openings.find((o) => o.name === 'Caro-Kann Defense: Advance Variation')!;
    expect(recognize(real, a.fen)?.family).toBe('Caro-Kann Defense');
  });
});

describe('real dataset', () => {
  const real = realCatalog();
  it('loads thousands of openings without dropping lines', () => {
    expect(real.openings.length).toBeGreaterThan(3500);
  });
  it('resolves every featured family', () => {
    const resolved = resolveFeatured(real);
    expect(resolved.map((r) => r.title)).toEqual(featuredEntries.map((e) => e.title));
    expect(featuredEntries.length).toBeGreaterThanOrEqual(20);
    expect(featuredEntries.length).toBeLessThanOrEqual(30);
  });
  it('suggests colours', () => {
    const colorOf = (name: string) => suggestColor(real.openings.find((o) => o.name === name)!);
    expect(colorOf('Caro-Kann Defense')).toBe('black');
    expect(colorOf('Italian Game')).toBe('white');
    expect(colorOf('Sicilian Defense')).toBe('black');
    expect(colorOf("King's Indian Defense")).toBe('black');
    expect(colorOf('Ruy Lopez')).toBe('white');
  });
});
