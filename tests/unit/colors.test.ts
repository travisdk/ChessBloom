import { beforeEach, describe, expect, it } from 'vitest';
import { chapterFit, orderChaptersByColor, otherColor } from '../../src/core/colors';
import { parseChapters } from '../../src/core/pgn';
import { forceColor, importCandidates, prepareCandidates } from '../../src/data/importer';
import { Repos } from '../../src/data/repositories';
import { CARO_STUDY_PGN } from '../fixtures/pgn';
import { realCatalog } from './helpers';
import { memoryDb } from './nodeDriver';
import { trainableNodeIds } from '../../src/core/repertoireChoice';

const NOW = new Date('2026-03-10T10:00:00').getTime();
let repos: Repos;
beforeEach(async () => {
  repos = new Repos(await memoryDb());
});

describe('chapters and colour', () => {
  it('orders chapters so those written for the chosen colour come first, keeping the order otherwise', () => {
    const ch = [
      { name: 'a', orientation: 'black' as const },
      { name: 'b', orientation: 'white' as const },
      { name: 'c', orientation: null },
      { name: 'd', orientation: 'white' as const },
      { name: 'e', orientation: 'black' as const },
    ];
    expect(orderChaptersByColor(ch, 'white').map((c) => c.name)).toEqual(['b', 'd', 'c', 'a', 'e']);
    expect(orderChaptersByColor(ch, 'black').map((c) => c.name)).toEqual(['a', 'e', 'c', 'b', 'd']);
    expect(chapterFit('white', 'white')).toBe('match');
    expect(chapterFit('black', 'white')).toBe('other');
    expect(chapterFit(null, 'white')).toBe('neutral');
    expect(otherColor('white')).toBe('black');
  });

  it('"Learn" uses the colour the user chose, even if the study is written for the other side', async () => {
    const chapters = parseChapters(CARO_STUDY_PGN);
    const cands = prepareCandidates(realCatalog(), chapters).slice(0, 1);
    expect(cands[0]!.suggested).toBe('black'); // the study's own side is only a suggestion
    expect(cands[0]!.color).toBeNull();
    const forced = forceColor(cands, 'white');
    expect(forced.every((c) => c.color === 'white')).toBe(true);
    const { ids } = await importCandidates(repos, forced, { kind: 'chapter', studyId: 'AAAAAAAA' }, NOW);
    const row = (await repos.openings.get(ids[0]!))!;
    expect(row.color).toBe('white');
    const tree = (await repos.openings.getTree(row.id, row.color))!;
    // as White the user plays White's moves: e4 is theirs, c6 is the opponent's
    expect(tree.nodes.find((n) => n.san === 'e4')!.isUserMove).toBe(true);
    expect(tree.nodes.find((n) => n.san === 'c6')!.isUserMove).toBe(false);
  });

  it('keeps the same source twice: once as White and once as Black, and reuses each', async () => {
    const cands = prepareCandidates(realCatalog(), parseChapters(CARO_STUDY_PGN)).slice(0, 1);
    const src = { kind: 'chapter' as const, studyId: 'AAAAAAAA' };
    const white = await importCandidates(repos, forceColor(cands, 'white'), src, NOW);
    const black = await importCandidates(repos, forceColor(cands, 'black'), src, NOW);
    expect(white.created).toBe(1);
    expect(black.created).toBe(1);
    expect(white.ids[0]).not.toBe(black.ids[0]);
    const again = await importCandidates(repos, forceColor(cands, 'white'), src, NOW);
    expect(again.created).toBe(0);
    expect(again.ids[0]).toBe(white.ids[0]);
    expect((await repos.openings.list()).map((o) => o.color).sort()).toEqual(['black', 'white']);
  });
});

describe('switching colour of an existing opening', () => {
  async function add(color: 'white' | 'black') {
    const cands = forceColor(prepareCandidates(realCatalog(), parseChapters(CARO_STUDY_PGN)).slice(0, 1), color);
    const { ids } = await importCandidates(repos, cands, { kind: 'chapter', studyId: 'AAAAAAAA' }, NOW);
    return ids[0]!;
  }

  it('drills the other side afterwards and starts the progress over', async () => {
    const id = await add('black');
    const before = (await repos.openings.getTree(id, 'black'))!;
    const mine = before.nodes.filter((n) => n.isUserMove).map((n) => n.id);
    await repos.cards.ensureCards(id, mine, NOW);
    await repos.openings.markLineLearned(id, mine.at(-1)!, NOW);
    expect((await repos.openings.stats(NOW)).get(id)!.learned).toBeGreaterThan(0);

    expect(await repos.openings.switchColor(id, 'white')).toBe('ok');
    const row = (await repos.openings.get(id))!;
    expect(row.color).toBe('white');
    const after = (await repos.openings.getTree(id, 'white'))!;
    expect(after.nodes.filter((n) => n.isUserMove).map((n) => n.san)).toEqual(before.nodes.filter((n) => n.id > 0 && !n.isUserMove).map((n) => n.san));
    const stats = (await repos.openings.stats(NOW)).get(id)!;
    expect(stats.learned).toBe(0);
    // the progress counts the trained moves: a move set aside is not one to learn
    expect(stats.totalMoves).toBe(after.nodes.filter((n) => n.isUserMove && trainableNodeIds(after).has(n.id)).length);
    expect((await repos.openings.learnedLines(id)).size).toBe(0);
  });

  it('refuses when the same source already exists in the other colour', async () => {
    const black = await add('black');
    await add('white');
    expect(await repos.openings.switchColor(black, 'white')).toBe('duplicate');
    expect((await repos.openings.get(black))!.color).toBe('black');
    expect(await repos.openings.switchColor(9999, 'white')).toBe('missing');
  });
});
