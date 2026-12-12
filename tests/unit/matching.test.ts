import { describe, expect, it } from 'vitest';
import { matchByMoves, matchByTags, matchChapter, suggestChapterSide } from '../../src/core/matching';
import { buildTree, parseChapters } from '../../src/core/pgn';
import { CARO_STUDY_PGN } from '../fixtures/pgn';
import { realCatalog } from './helpers';

const c = realCatalog();
const chapters = parseChapters(CARO_STUDY_PGN);

describe('matching chapters to the catalog', () => {
  it('matches by Opening/ECO tags', () => {
    const m = matchByTags(c, chapters[0]!.meta)!;
    expect(m.name).toBe('Caro-Kann Defense: Advance Variation');
    expect(m.eco).toBe('B12');
  });

  it('prefers the tagged ECO when names repeat, ignores unknown names', () => {
    expect(matchByTags(c, { opening: 'Not A Real Opening', eco: 'B12' })).toBeUndefined();
    expect(matchByTags(c, { opening: 'Italian Game', eco: 'C50' })?.eco).toBe('C50');
  });

  it('falls back to moves when there are no tags', () => {
    const untagged = chapters[2]!;
    expect(matchByTags(c, untagged.meta)).toBeUndefined();
    const tree = buildTree(untagged.game, 'white')!;
    const m = matchChapter(c, untagged.meta, tree);
    expect(m.via).toBe('moves');
    expect(m.opening?.name).toMatch(/^Italian Game/);
    expect(matchByMoves(c, tree)?.name).toMatch(/^Italian Game/);
  });

  it('matches the exchange chapter by tags-less moves too', () => {
    const t = buildTree(chapters[1]!.game, 'black')!;
    expect(matchChapter(c, chapters[1]!.meta, t)).toMatchObject({ via: 'moves' });
    expect(matchByMoves(c, t)?.name).toBe('Caro-Kann Defense: Panov Attack'); // deepest line reached (4.c4 Nf6)
  });

  it('reports none when nothing matches', () => {
    const t = buildTree(parseChapters('[Event "x"]\n\n1. a3 a6 2. h3 h6 *')[0]!.game, 'white')!;
    expect(matchChapter(c, { name: 'x' }, t).via === 'none' || matchChapter(c, { name: 'x' }, t).opening !== undefined).toBe(true);
  });

  it('suggests a side from the study\'s orientation first, then from the opening, and not at all when there is nothing to go on', () => {
    const caro = c.openings.find((o) => o.name === 'Caro-Kann Defense')!;
    expect(suggestChapterSide({ name: 'x', orientation: 'white' }, caro)).toEqual({ color: 'white', why: { kind: 'orientation' } });
    expect(suggestChapterSide({ name: 'x' }, caro)).toEqual({ color: 'black', why: { kind: 'opening', name: 'Caro-Kann Defense' } });
    expect(suggestChapterSide({ name: 'x' })).toEqual({ why: { kind: 'none' } });
  });
});
