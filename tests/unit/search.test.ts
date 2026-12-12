import { describe, expect, it } from 'vitest';
import { pathKey } from '../../src/core/catalog';
import { featuredEntries } from '../../src/core/featured';
import { searchCatalog } from '../../src/core/search';
import { realCatalog } from './helpers';

const c = realCatalog();
const top = (q: string, n = 1, boost?: Set<string>) => searchCatalog(c, q, n, boost).map((h) => h.group.title);

describe('name search', () => {
  it('finds by partial word', () => {
    expect(top('caro')[0]).toBe('Caro-Kann Defense');
    expect(top('scandi')[0]).toBe('Scandinavian Defense');
    expect(top('ital')[0]).toBe('Italian Game');
  });
  it('tolerates typos and transpositions', () => {
    expect(top('sicilan')[0]).toBe('Sicilian Defense');
    expect(top('ruy lopes')[0]).toBe('Ruy Lopez');
    expect(top('caro cann')[0]).toBe('Caro-Kann Defense');
    expect(top('grunfeld')[0]).toBe('Grünfeld Defense');
    expect(top('frnech')[0]).toBe('French Defense');
  });
  it('handles missing separators and apostrophes', () => {
    expect(top('carokann')[0]).toBe('Caro-Kann Defense');
    expect(top('kings indian')[0]).toBe("King's Indian Defense");
    expect(top("king's indian")[0]).toBe("King's Indian Defense");
  });
  it('finds variants by name and ignores very short queries', () => {
    expect(top('najdorf')[0]).toBe('Sicilian Defense: Najdorf Variation');
    expect(searchCatalog(c, 'c')).toEqual([]);
    expect(searchCatalog(c, 'zzzzqqqq')).toEqual([]);
  });
  it('lets featured entries win ties', () => {
    const boost = new Set(featuredEntries.map((e) => pathKey(e.path)));
    expect(top('london', 1, boost)[0]).toBe("Queen's Pawn Game: London System");
  });
});
