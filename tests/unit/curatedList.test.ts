import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCuratedAuthors } from '../../src/core/authors';

const raw = readFileSync(new URL('../../src/data/curated-authors.json', import.meta.url), 'utf8');
const featured = JSON.parse(readFileSync(new URL('../../src/data/featured-families.json', import.meta.url), 'utf8')) as { title: string }[];

describe('bundled curated-authors.json', () => {
  const list = parseCuratedAuthors(raw)!;

  it('parses, with every entry surviving validation', () => {
    expect(list).toBeDefined();
    expect(list.authors.length).toBe((JSON.parse(raw) as { authors: unknown[] }).authors.length);
    expect(list.authors.length).toBeGreaterThanOrEqual(15);
    expect(list.authors.length).toBeLessThanOrEqual(30);
  });
  it('has no placeholders: every author has a concrete reason and topics', () => {
    for (const a of list.authors) {
      expect(a.reason.length, a.username).toBeGreaterThan(30);
      expect(a.reason.toLowerCase(), a.username).not.toMatch(/placeholder|todo|tbd|lorem/);
      expect(a.topics?.length, a.username).toBeGreaterThan(0);
    }
  });
  it('only names topics that are featured families, and covers every featured family', () => {
    const names = new Set(featured.map((f) => f.title));
    const used = new Set<string>();
    for (const a of list.authors) for (const t of a.topics ?? []) {
      expect(names.has(t), `${a.username}: ${t}`).toBe(true);
      used.add(t);
    }
    expect([...names].filter((n) => !used.has(n))).toEqual([]);
  });
});
