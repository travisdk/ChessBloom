import { beforeEach, describe, expect, it } from 'vitest';
import { parsePgn } from 'chessops/pgn';
import { applyAdded, fillGap, findGaps } from '../../src/core/gaps';
import { RepertoireBuilder } from '../../src/core/repertoireBuilder';
import { buildTree } from '../../src/core/pgn';
import { playUci } from '../../src/core/engine';
import { acceptUserMove, addGapNodes, parseBuildChoices, saveBuilt } from '../../src/data/builtRepertoire';
import { Repos } from '../../src/data/repositories';
import { fenAfter, flatEngine, mockExplorer, stat } from './mockExplorer';
import { memoryDb } from './nodeDriver';

const NOW = new Date('2026-03-10T10:00:00').getTime();
const ITALIAN = 'e4 e5 Nf3 Nc6 Bc4';
let repos: Repos;
beforeEach(async () => {
  repos = new Repos(await memoryDb());
});

const table = {
  tail: 0,
  lichess: {
    e4: [stat('e5', 1000)],
    'e4 e5 Nf3': [stat('Nc6', 1000)],
    [ITALIAN]: [stat('Bc5', 600), stat('Nf6', 400)],
  },
  masters: { [`${ITALIAN} Bc5`]: [stat('c3', 400), stat('b4', 100)], [`${ITALIAN} Nf6`]: [stat('d3', 300)] },
};

describe('saving a built repertoire', () => {
  it('stores it as a new opening with where each move comes from, and the choices it was built with', async () => {
    const builder = new RepertoireBuilder({ explorer: mockExplorer(table).client, engine: flatEngine() });
    const tree = await builder.build({ color: 'white', startFen: fenAfter(ITALIAN), prefix: ITALIAN.split(' '), coverage: 0.85, ratings: [1400, 1600], maxUserMoves: 1 });
    const choices = { path: ['Italian Game'], coverage: 0.85, ratings: [1400, 1600], speeds: ['blitz', 'rapid', 'classical'] };
    const id = await saveBuilt(repos, tree, { name: 'Italian Game', choices }, NOW);
    const row = await repos.openings.get(id);
    expect(row).toMatchObject({ sourceKind: 'built', color: 'white', name: 'Italian Game' });
    expect(parseBuildChoices(row!.buildOpts)).toEqual(choices);
    const stored = await repos.openings.getTree(id, 'white');
    expect(stored!.nodes).toHaveLength(tree.nodes.length);
    const c3 = stored!.nodes.find((n) => n.san === 'c3')!;
    expect(c3).toMatchObject({ source: 'masters', isUserMove: true });
    expect(stored!.nodes.find((n) => n.san === 'e4')!.source).toBe('opening');
    expect(stored!.nodes.find((n) => n.san === 'Bc5')!.source).toBe('lichess');
  });

  it('can be saved twice, and imported openings have no source on their moves', async () => {
    const tree = buildTree(parsePgn('[Event "x"]\n\n1. e4 e5 *')[0]!, 'white')!;
    const id = await repos.openings.create({ name: 'Imported', color: 'white', sourceKind: 'pgn' }, tree, NOW);
    expect((await repos.openings.getTree(id, 'white'))!.nodes.every((n) => n.source === undefined)).toBe(true);
    expect(parseBuildChoices(null)).toBeUndefined();
    expect(parseBuildChoices('not json')).toBeUndefined();
  });
});

describe('filling a gap in a stored opening', () => {
  it('appends the nodes and creates cards for the user\'s new moves', async () => {
    const tree = buildTree(parsePgn('[Event "x"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 *')[0]!, 'white')!;
    const id = await repos.openings.create({ name: 'Mine', color: 'white', sourceKind: 'pgn' }, tree, NOW);
    await repos.cards.ensureCards(id, tree.nodes.filter((n) => n.isUserMove).map((n) => n.id), NOW);
    const before = (await repos.openings.stats(NOW)).get(id)!.learned;
    const x = mockExplorer(table);
    const gaps = await findGaps(tree, x.client, { ratings: [1600] });
    const gap = gaps.find((g) => g.opponentMove?.san === 'Nf6')!;
    expect(gap).toBeDefined();
    const added = await fillGap(tree, gap, new RepertoireBuilder({ explorer: mockExplorer(table).client, engine: flatEngine() }), { color: 'white', coverage: 0.85, ratings: [1600], maxUserMoves: 1 });
    await addGapNodes(repos, id, added, NOW);
    const stored = (await repos.openings.getTree(id, 'white'))!;
    expect(stored.nodes).toHaveLength(tree.nodes.length + added.length);
    expect(stored.nodes.find((n) => n.san === 'd3')).toMatchObject({ isUserMove: true, source: 'masters' });
    expect((await repos.openings.stats(NOW)).get(id)!.learned).toBe(before + 1); // one new card: d3
    const grown = applyAdded(tree, added);
    expect(stored.nodes.map((n) => n.children)).toEqual(grown.nodes.map((n) => n.children));
  });
});

describe('accepting the user\'s own move', () => {
  it('replaces the repertoire move and what followed it, keeps the other cards, and adds a card for the new move', async () => {
    const tree = buildTree(parsePgn('[Event "x"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *')[0]!, 'white')!;
    const id = await repos.openings.create({ name: 'Ruy', color: 'white', sourceKind: 'pgn' }, tree, NOW);
    const mine = tree.nodes.filter((n) => n.isUserMove).map((n) => n.id);
    await repos.cards.ensureCards(id, mine, NOW);
    const bb5 = tree.nodes.find((n) => n.san === 'Bb5')!;
    const e4 = tree.nodes.find((n) => n.san === 'e4')!;
    const bc4 = playUci(bb5.fenBefore, 'f1c4')!;
    expect(await acceptUserMove(repos, id, bb5.id, { san: bc4.san, uci: 'f1c4', fen: bc4.fen }, NOW)).toBe(true);

    const stored = (await repos.openings.getTree(id, 'white'))!;
    expect(stored.nodes.map((n) => n.san)).toEqual(['', 'e4', 'e5', 'Nf3', 'Nc6', 'Bc4']); // Bb5 and ...a6 are gone
    stored.nodes.forEach((n, i) => expect(n.id).toBe(i));
    expect(stored.nodes[5]).toMatchObject({ source: 'user', isUserMove: true, parent: 4 });

    const cards = (await repos.cards.loadAll([{ id, name: 'Ruy', color: 'white' }], new Map([[id, stored]])))[0]!.cards;
    expect([...cards.keys()].sort()).toEqual([1, 3, 5]); // e4, Nf3 and the new Bc4: no card for the removed move
    void e4;
  });

  it('keeps the progress of the cards that stay, even though ids shift', async () => {
    const tree = buildTree(parsePgn('[Event "x"]\n\n1. e4 e5 (1... c5 2. Nf3) 2. Nf3 Nc6 3. Bb5 *')[0]!, 'white')!;
    const id = await repos.openings.create({ name: 'Mixed', color: 'white', sourceKind: 'pgn' }, tree, NOW);
    await repos.cards.ensureCards(id, tree.nodes.filter((n) => n.isUserMove).map((n) => n.id), NOW);
    const sicilianNf3 = tree.nodes.find((n) => n.san === 'Nf3' && n.parent === tree.nodes.find((m) => m.san === 'c5')!.id)!;
    const ruyBb5 = tree.nodes.find((n) => n.san === 'Bb5')!;
    // the Sicilian move was reviewed once: its card has history
    await repos.db.execute(`UPDATE review_card SET reps = 4, fails = 2 WHERE user_opening_id = ? AND node_idx = ?`, [id, sicilianNf3.id]);
    const bc4 = playUci(ruyBb5.fenBefore, 'f1c4')!;
    await acceptUserMove(repos, id, ruyBb5.id, { san: bc4.san, uci: 'f1c4', fen: bc4.fen }, NOW);
    const stored = (await repos.openings.getTree(id, 'white'))!;
    const newSicilianNf3 = stored.nodes.find((n) => n.san === 'Nf3' && stored.nodes[n.parent!]!.san === 'c5')!;
    const row = (await repos.db.select<{ reps: number; fails: number }>(`SELECT reps, fails FROM review_card WHERE user_opening_id = ? AND node_idx = ?`, [id, newSicilianNf3.id]))[0];
    expect(row).toEqual({ reps: 4, fails: 2 });
  });

  it('refuses moves that are not the user\'s', async () => {
    const tree = buildTree(parsePgn('[Event "x"]\n\n1. e4 e5 *')[0]!, 'white')!;
    const id = await repos.openings.create({ name: 'x', color: 'white', sourceKind: 'pgn' }, tree, NOW);
    const e5 = tree.nodes.find((n) => n.san === 'e5')!;
    expect(await acceptUserMove(repos, id, e5.id, { san: 'c5', uci: 'e7c5', fen: e5.fen }, NOW)).toBe(false);
    expect(await acceptUserMove(repos, id, 99, { san: 'c5', uci: 'e7c5', fen: e5.fen }, NOW)).toBe(false);
  });
});
