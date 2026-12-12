import { beforeEach, describe, expect, it } from 'vitest';
import { DrillSession, findProblems, planDrill } from '../../src/core/drill';
import { Indexer } from '../../src/core/indexer';
import { INDEXER_MAX_STUDY_ATTEMPTS } from '../../src/core/config';
import { LichessApi } from '../../src/core/lichess';
import { buildTree, parseChapters } from '../../src/core/pgn';
import { trainableNodeIds } from '../../src/core/repertoireChoice';
import { buildLines, userMoves } from '../../src/core/tree';
import type { MoveNodeData } from '../../src/core/types';
import { Repos } from '../../src/data/repositories';
import { migrate } from '../../src/data/schema';
import { CARO_STUDY_PGN } from '../fixtures/pgn';
import { realCatalog } from './helpers';
import { MockHttp, res } from './mocks';
import { memoryDb } from './nodeDriver';

const NOW = new Date('2026-03-10T10:00:00').getTime();

let repos: Repos;
beforeEach(async () => {
  repos = new Repos(await memoryDb());
});

async function addCaro() {
  const tree = buildTree(parseChapters(CARO_STUDY_PGN)[0]!.game, 'black')!;
  const id = await repos.openings.create(
    { name: 'Caro-Kann: Advance', color: 'black', sourceKind: 'chapter', sourceStudyId: 'AAAAAAAA', sourceChapterId: 'BBBBBBBB', author: 'testauthor' },
    tree,
    NOW,
  );
  return { id, tree };
}

describe('schema and settings', () => {
  it('migrates idempotently', async () => {
    await migrate(repos.db);
    await migrate(repos.db);
    const v = await repos.db.select<{ value: string }>(`SELECT value FROM meta WHERE key='schema_version'`);
    expect(v[0]!.value).toBe('13');
  });
  it('returns defaults and stores overrides', async () => {
    const s = await repos.settings.load();
    expect(s).toMatchObject({ newPerDay: 10, retention: 0.9, sound: true, language: 'en' });
    await repos.settings.set('newPerDay', 5);
    await repos.settings.set('language', 'da');
    expect(await repos.settings.load()).toMatchObject({ newPerDay: 5, language: 'da', retention: 0.9 });
  });
});

describe('openings, trees and cards', () => {
  it('round-trips a tree through SQLite', async () => {
    const { id, tree } = await addCaro();
    const loaded = (await repos.openings.getTree(id, 'black'))!;
    // the moves come back as they went in; roles are checked separately
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the three flags are removed on purpose
  const strip = ({ main, trained, decided, ...rest }: MoveNodeData) => rest;
    expect(loaded.nodes.map(strip)).toEqual(tree.nodes.map(strip));
    // Caro-Kann has variations: the second move of a position is set aside (not asked about, nothing to answer)
    expect(loaded.nodes.some((n) => n.isUserMove && n.main === false && n.decided === true && n.trained === false)).toBe(true);
    expect(loaded.startFen).toBe(tree.startFen);
    expect((await repos.openings.list())[0]).toMatchObject({ id, name: 'Caro-Kann: Advance', color: 'black', author: 'testauthor' });
    expect(await repos.openings.findBySource('chapter', 'AAAAAAAA', 'BBBBBBBB', 'black')).toBeDefined();
    expect(await repos.openings.findBySource('chapter', 'AAAAAAAA', 'BBBBBBBB', 'white')).toBeUndefined();
  });

  it('creates cards once per trained user move (set-aside moves and the moves below them get none) and reports stats', async () => {
    const { id, tree } = await addCaro();
    const loaded = (await repos.openings.getTree(id, 'black'))!;
    const ids = userMoves(tree).map((n) => n.id);
    const trained = trainableNodeIds(loaded);
    const trainedMoves = userMoves(loaded).filter((n) => trained.has(n.id)).map((n) => n.id);
    expect(trainedMoves.length).toBeLessThan(ids.length); // one of the two Caro-Kann moves in the same position is set aside
    expect(await repos.cards.ensureCards(id, ids, NOW)).toBe(trainedMoves.length);
    expect(await repos.cards.ensureCards(id, ids, NOW)).toBe(0);
    const st = (await repos.openings.stats(NOW)).get(id)!;
    expect(st).toMatchObject({ totalMoves: trainedMoves.length, learned: trainedMoves.length, newCards: trainedMoves.length, dueToday: 0, memorised: 0 });
  });

  it('only some lines learned means only their moves become cards', async () => {
    const { id, tree } = await addCaro();
    const lines = buildLines(tree);
    const first = userMoves(tree).filter((n) => lines[0]!.nodes.includes(n.id)).map((n) => n.id);
    await repos.cards.ensureCards(id, first, NOW);
    await repos.openings.markLineLearned(id, lines[0]!.nodes.at(-1)!, NOW);
    const st = (await repos.openings.stats(NOW)).get(id)!;
    expect(st.learned).toBe(first.length);
    expect(st.totalMoves).toBeGreaterThan(first.length);
    expect([...(await repos.openings.learnedLines(id))]).toEqual([lines[0]!.nodes.at(-1)]);
  });

  it('persists a drill session: card state, log, and new-today count', async () => {
    const { id, tree } = await addCaro();
    await repos.cards.ensureCards(id, userMoves(tree).map((n) => n.id), NOW);
    const op = (await repos.openings.list())[0]!;
    const drill = await repos.cards.loadAll([op], new Map([[id, tree]]));
    const plan = planDrill(drill, { now: NOW, newPerDay: 2, newDoneToday: await repos.cards.newStartedToday(NOW) });
    expect(plan.totalNew).toBe(2);
    const session = new DrillSession(plan, new Map(drill.map((d) => [d.id, d])), 0.9);
    // First question: answer wrong, then right. Then the second question: right.
    while (session.current().kind === 'auto') session.advanceAuto();
    const first = session.current();
    if (first.kind !== 'ask') throw new Error('expected a question');
    const wrong = session.answer('h3', 1000, NOW);
    await repos.cards.saveReview(wrong.record!);
    session.answer(first.node.san, 1000, NOW);
    while (session.current().kind === 'auto') session.advanceAuto();
    const second = session.current();
    if (second.kind !== 'ask') throw new Error('expected a second question');
    const ok = session.answer(second.node.san, 1000, NOW);
    await repos.cards.saveReview(ok.record!);

    expect(await repos.cards.newStartedToday(NOW)).toBe(2);
    expect(await repos.cards.reviewedToday(NOW)).toBe(2);
    const reloaded = (await repos.cards.loadAll([op], new Map([[id, tree]])))[0]!;
    const c1 = reloaded.cards.get(first.node.id)!;
    expect(c1.fails).toBe(1);
    expect(c1.state.reps).toBe(1);
    const c2 = reloaded.cards.get(second.node.id)!;
    expect(c2.fails).toBe(0);
    expect(c2.state.due).toBeGreaterThan(NOW);
    // new allowance is now used up
    const p2 = planDrill(reloaded ? [reloaded] : [], { now: NOW, newPerDay: 2, newDoneToday: await repos.cards.newStartedToday(NOW) });
    expect(p2.totalNew).toBe(0);
  });

  it('finds problem children from stored fail counts', async () => {
    const { id, tree } = await addCaro();
    const ids = userMoves(tree).map((n) => n.id);
    await repos.cards.ensureCards(id, ids, NOW);
    await repos.db.execute(`UPDATE review_card SET fails = 4 WHERE user_opening_id = ? AND node_idx = ?`, [id, ids[0]!]);
    const op = (await repos.openings.list())[0]!;
    const drill = await repos.cards.loadAll([op], new Map([[id, tree]]));
    expect(findProblems(drill).map((p) => p.nodeId)).toEqual([ids[0]]);
    expect(await repos.cards.problemCount()).toBe(1);
    await repos.cards.resetFails(id, ids[0]!);
    expect(await repos.cards.problemCount()).toBe(0);
  });

  it('removes an opening with all its data', async () => {
    const { id, tree } = await addCaro();
    await repos.cards.ensureCards(id, userMoves(tree).map((n) => n.id), NOW);
    await repos.openings.remove(id);
    for (const t of ['user_opening', 'move_node', 'review_card']) {
      expect((await repos.db.select(`SELECT 1 FROM ${t}`)).length).toBe(0);
    }
  });
});

describe('authors and the study index in SQLite', () => {
  it('syncs curated authors without clobbering user choices', async () => {
    await repos.authors.syncCurated([{ username: 'Alice', reason: 'good' }, { username: 'Bob', reason: 'fine' }], NOW);
    await repos.authors.setEnabled('Bob', false);
    await repos.authors.follow('Carol', NOW);
    await repos.authors.syncCurated([{ username: 'Alice', reason: 'better' }, { username: 'Bob', reason: 'fine' }], NOW);
    const list = await repos.authors.list();
    expect(list.map((a) => [a.username, a.origin, a.enabled])).toEqual([
      ['Carol', 'user', true],
      ['Alice', 'curated', true],
      ['Bob', 'curated', false],
    ]);
    expect(list.find((a) => a.username === 'Alice')!.reason).toBe('better');
    expect(await repos.authors.enabledUsernames(true)).toEqual(['Carol', 'Alice']);
    expect(await repos.authors.enabledUsernames(false)).toEqual(['Carol']);
    expect(await repos.authors.isFollowed('carol')).toBe(true);
    await repos.authors.remove('Carol');
    await repos.authors.remove('Alice'); // curated: cannot be removed, only disabled
    expect((await repos.authors.list()).map((a) => a.username)).toEqual(['Alice', 'Bob']);
    await repos.authors.syncCurated([{ username: 'Alice', reason: '' }], NOW);
    expect((await repos.authors.list()).map((a) => a.username)).toEqual(['Alice']);
  });

  it('indexes into SQLite and finds chapters by catalog opening', async () => {
    const catalog = realCatalog();
    await repos.authors.syncCurated([{ username: 'testauthor', reason: '' }], NOW);
    const http = new MockHttp();
    http.routes.push((method, url) => {
      if (url.includes('/by/')) return res(200, '{"id":"AAAAAAAA","name":"Mini Caro-Kann","createdAt":1,"updatedAt":7}\n');
      if (url.includes('AAAAAAAA.pgn')) return method === 'HEAD' ? res(200, '', { 'last-modified': 'L1' }) : res(200, CARO_STUDY_PGN, { 'last-modified': 'L1' });
      return undefined;
    });
    const indexer = new Indexer(new LichessApi(http), repos.studies, catalog, { sleep: async () => {}, delayMs: 0, now: () => NOW });
    await indexer.runAuthor('testauthor');
    expect(await repos.studies.progress()).toEqual({ ready: 1, pending: 0, failed: 0, total: 1 });
    const adv = catalog.openings.find((o) => o.name === 'Caro-Kann Defense: Advance Variation')!;
    const found = await repos.studies.chaptersForOpenings([adv.id, 'nope']);
    expect(found.map((c) => c.name)).toEqual(['Advance']);
    expect(found[0]).toMatchObject({ author: 'testauthor', studyTitle: 'Mini Caro-Kann', sourceUrl: 'https://lichess.org/study/AAAAAAAA/BBBBBBBB' });
    expect((await repos.studies.getChapter('AAAAAAAA/BBBBBBBB'))!.pgn).toContain('Advance');
    expect(await repos.studies.authorStudyCount('TESTAUTHOR')).toBe(1);
    // re-run after listing expiry: HEAD only
    await repos.studies.setAuthorListedAt('testauthor', 0);
    await indexer.runAuthor('testauthor');
    expect(http.count('GET', 'AAAAAAAA.pgn')).toBe(1);
    await repos.studies.removeAuthorStudies('testauthor');
    expect(await repos.studies.progress()).toEqual({ ready: 0, pending: 0, failed: 0, total: 0 });
  });

  it('retries failed studies only under the cap, and does not count them as still pending', async () => {
    const row = (id: string, state: 'pending' | 'ready' | 'failed', attempts: number) => ({
      id, author: 'a', title: id, updatedAt: 1, lastModified: null, state, chapterCount: 0, attempts,
    });
    for (const r of [row('PPPPPPPP', 'pending', 0), row('FAIL1111', 'failed', 1), row('FAIL2222', 'failed', INDEXER_MAX_STUDY_ATTEMPTS), row('READY111', 'ready', 0)]) await repos.studies.putStudy(r);
    expect((await repos.studies.pendingStudies()).map((s) => s.id).sort()).toEqual(['FAIL1111', 'PPPPPPPP']);
    expect((await repos.studies.pendingStudies('A')).length).toBe(2); // author match ignores case
    expect(await repos.studies.progress()).toEqual({ ready: 1, pending: 1, failed: 2, total: 4 });
    expect((await repos.studies.getStudy('FAIL2222'))!.attempts).toBe(INDEXER_MAX_STUDY_ATTEMPTS);
  });
});
