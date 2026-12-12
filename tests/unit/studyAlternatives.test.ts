import { beforeEach, describe, expect, it } from 'vitest';
import { chooseMove, findConflicts, trainableNodeIds } from '../../src/core/repertoireChoice';
import { parseChapters, treeFromPgn } from '../../src/core/pgn';
import { prepareCandidates, importCandidates } from '../../src/data/importer';
import { Repos } from '../../src/data/repositories';
import { realCatalog } from './helpers';
import { memoryDb } from './nodeDriver';

const NOW = Date.now();
let repos: Repos;
beforeEach(async () => {
  repos = new Repos(await memoryDb());
});

const catalog = realCatalog();

/** The user (White) plays 3.Bc4 in the first chapter and 3.Bb5 in the second, after the same moves. */
const TWO_CHAPTERS = `[Event "Bc4 line"]
[Study "Test study"]
[Chapter "Italian"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 *

[Event "Bb5 line"]
[Study "Test study"]
[Chapter "Spanish"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 *
`;

/** One chapter where the user has two moves in the same position (main line first). */
const ONE_CHAPTER = `[Event "t"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 ( 3. Bb5 a6 4. Ba4 ) 3... Bc5 4. c3 *
`;

async function importText(text: string) {
  const cands = prepareCandidates(catalog, parseChapters(text)).map((c) => ({ ...c, color: 'white' as const }));
  return importCandidates(repos, cands, { kind: 'study', studyId: 'TESTSTUD', studyTitle: 'Test', author: 'tester' }, NOW);
}

describe('importing a study with several moves in one position', () => {
  it('the first move in the study is the chosen one; the others are set aside, nothing is asked', async () => {
    const r = await importText(TWO_CHAPTERS);
    expect(r.created).toBe(1);
    expect(r.alternatives).toBe(1);
    const tree = (await repos.openings.getTree(r.ids[0]!, 'white'))!;
    const [conflict] = findConflicts(tree);
    expect(conflict!.options.map((o) => o.san)).toEqual(['Bc4', 'Bb5']);
    expect(conflict!.options.find((o) => o.chosen)?.san).toBe('Bc4');
    const bb5 = tree.nodes.find((n) => n.san === 'Bb5')!;
    expect(bb5).toMatchObject({ main: false, trained: false, decided: true });
    // Nothing is asked: every user move has a role
    expect(tree.nodes.filter((n) => n.isUserMove && n.parent !== null).every((n) => n.decided === true)).toBe(true);
  });

  it('the line below a set-aside move is not trained', async () => {
    const r = await importText(TWO_CHAPTERS);
    const tree = (await repos.openings.getTree(r.ids[0]!, 'white'))!;
    const trained = trainableNodeIds(tree);
    const id = (san: string) => tree.nodes.find((n) => n.san === san)!.id;
    expect(trained.has(id('Bc4'))).toBe(true);
    expect(trained.has(id('Bb5'))).toBe(false);
    expect(trained.has(id('Ba4'))).toBe(false);
  });

  it('a single chapter with a variation gives the same result', async () => {
    const r = await importText(ONE_CHAPTER);
    expect(r.alternatives).toBe(1);
    const tree = (await repos.openings.getTree(r.ids[0]!, 'white'))!;
    expect(findConflicts(tree)[0]!.options.find((o) => o.chosen)?.san).toBe('Bc4');
  });

  it('an import without alternatives reports none', async () => {
    const r = await importText(`[Event "t"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 *\n`);
    expect(r.created).toBe(1);
    expect(r.alternatives).toBe(0);
  });

  it('importing the study again keeps the choice the user has made', async () => {
    const r = await importText(TWO_CHAPTERS);
    const id = r.ids[0]!;
    const loaded = (await repos.openings.getTree(id, 'white'))!;
    const key = findConflicts(loaded)[0]!.key;
    const { changes } = chooseMove(loaded, key, loaded.nodes.find((n) => n.san === 'Bb5')!.uci);
    await repos.openings.setChosen(id, changes);
    // the same study, read again from its text: the new tree has no roles of its own
    const fresh = treeFromPgn(`[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 ( 3. Bb5 a6 4. Ba4 ) 3... Bc5 4. c3 *\n`, 'white')!;
    await repos.openings.saveTree(id, fresh);
    const after = (await repos.openings.getTree(id, 'white'))!;
    expect(findConflicts(after)[0]!.options.find((o) => o.chosen)?.san).toBe('Bb5');
  });
});
