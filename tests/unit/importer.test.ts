import { beforeEach, describe, expect, it } from 'vitest';
import { parseChapters } from '../../src/core/pgn';
import { prepareCandidates, importCandidates } from '../../src/data/importer';
import { Repos } from '../../src/data/repositories';
import { CARO_STUDY_PGN, SIMPLE_WHITE_PGN } from '../fixtures/pgn';
import { realCatalog } from './helpers';
import { memoryDb } from './nodeDriver';

const NOW = Date.now();
let repos: Repos;
beforeEach(async () => {
  repos = new Repos(await memoryDb());
});

describe('importing chapters as openings', () => {
  const catalog = realCatalog();

  /** What the user does in the import dialog: accept the suggested side for every chapter. */
  const accept = (cands: ReturnType<typeof prepareCandidates>) => cands.map((c) => ({ ...c, color: c.suggested ?? 'white' }));

  it('suggests a side and a catalog match per chapter, but chooses nothing for the user', () => {
    const cands = prepareCandidates(catalog, parseChapters(CARO_STUDY_PGN));
    expect(cands.map((c) => c.suggested)).toEqual(['black', 'black', 'white']);
    expect(cands.map((c) => c.color)).toEqual([null, null, null]);
    expect(cands[0]!.matched?.name).toBe('Caro-Kann Defense: Advance Variation');
    expect(cands[0]!.via).toBe('tags');
    expect(cands.every((c) => c.include)).toBe(true);
  });

  it('merges a whole study into one opening per colour', async () => {
    const cands = accept(prepareCandidates(catalog, parseChapters(CARO_STUDY_PGN)));
    const r = await importCandidates(repos, cands, { kind: 'study', studyId: 'AAAAAAAA', studyTitle: 'Mini Caro-Kann', author: 'testauthor' }, NOW);
    expect(r.created).toBe(2);
    const list = await repos.openings.list();
    expect(list.map((o) => [o.name, o.color]).sort()).toEqual([
      ['Mini Caro-Kann · Black', 'black'],
      ['Mini Caro-Kann · White', 'white'],
    ]);
    const black = list.find((o) => o.color === 'black')!;
    const tree = (await repos.openings.getTree(black.id, 'black'))!;
    expect(tree.nodes.some((n) => n.san === 'Bf5')).toBe(true);
    expect(tree.nodes.some((n) => n.san === 'c4')).toBe(true); // from the second chapter
    expect(black.author).toBe('testauthor');
  });

  it('names a single chapter after its catalog opening and does not import it twice', async () => {
    const cands = accept(prepareCandidates(catalog, parseChapters(CARO_STUDY_PGN))).map((c, i) => ({ ...c, include: i === 0 }));
    const a = await importCandidates(repos, cands, { kind: 'study', studyId: 'AAAAAAAA' }, NOW);
    expect(a.created).toBe(1);
    const op = (await repos.openings.list())[0]!;
    expect(op).toMatchObject({ name: 'Caro-Kann Defense: Advance Variation', sourceKind: 'chapter', sourceChapterId: 'BBBBBBBB', author: 'testauthor' });
    expect(op.sourceUrl).toBe('https://lichess.org/study/AAAAAAAA/BBBBBBBB');
    expect(op.catalogOpeningId).toMatch(/^B12-/);
    const b = await importCandidates(repos, cands, { kind: 'study', studyId: 'AAAAAAAA' }, NOW);
    expect(b.created).toBe(0);
    expect(b.ids).toEqual(a.ids);
    expect(await repos.openings.list()).toHaveLength(1);
  });

  it('refuses to save an import where a side has not been chosen', async () => {
    const cands = prepareCandidates(catalog, parseChapters(SIMPLE_WHITE_PGN));
    await expect(importCandidates(repos, cands, { kind: 'pgn' }, NOW)).rejects.toThrow(/side/);
    expect(await repos.openings.list()).toHaveLength(0);
  });

  it('respects a colour chosen by the user and excluded chapters', async () => {
    const cands = prepareCandidates(catalog, parseChapters(SIMPLE_WHITE_PGN));
    expect(cands[0]!.suggested).toBe('white');
    cands[0]!.color = 'black';
    await importCandidates(repos, cands, { kind: 'pgn', name: 'My Italian' }, NOW);
    const op = (await repos.openings.list())[0]!;
    expect(op).toMatchObject({ name: 'My Italian', color: 'black', sourceKind: 'pgn' });
    const empty = await importCandidates(repos, cands.map((c) => ({ ...c, include: false })), { kind: 'pgn' }, NOW);
    expect(empty.ids).toEqual([]);
  });
});
