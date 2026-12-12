import { beforeEach, describe, expect, it } from 'vitest';
import { parsePgn } from 'chessops/pgn';
import { ExplorerClient, NotCached } from '../../src/core/explorer';
import {
  LOW_COVERAGE,
  SHORT_LINE_PLIES,
  SUGGEST_MIN_GAMES,
  addedUserMoves,
  branchGain,
  branchNodes,
  buildFrom,
  computeCoverage,
  lineText,
  reachProbability,
  sessionDismissals,
  suggestExtension,
  userDepth,
} from '../../src/core/extend';
import { applyAdded, findGaps } from '../../src/core/gaps';
import { buildTree } from '../../src/core/pgn';
import { RepertoireBuilder } from '../../src/core/repertoireBuilder';
import type { Color } from '../../src/core/types';
import { extendOpening } from '../../src/data/builtRepertoire';
import { Repos } from '../../src/data/repositories';
import { makeT } from '../../src/i18n';
import { epd } from './mockEngine';
import { fenAfter, flatEngine, mockExplorer, stat } from './mockExplorer';
import type { ExplorerTable } from './mockExplorer';
import { memoryDb } from './nodeDriver';

const NOW = new Date('2026-03-10T10:00:00').getTime();
const tree = (pgn: string, color: Color) => buildTree(parsePgn(`[Event "x"]\n\n${pgn} *`)[0]!, color)!;
const OPTS = { ratings: [1600] };
const key = (path: string) => epd(fenAfter(path));

/** What White plays on move 1, and how the games go on after 1.d4 e5 (the Englund Gambit). */
const englund: ExplorerTable = {
  tail: 0,
  lichess: {
    '': [stat('e4', 500), stat('d4', 400), stat('Nf3', 100)],
    'd4 e5': [stat('dxe5', 780), stat('Nf3', 90), stat('e3', 60), stat('c4', 40), stat('Bf4', 30)],
    'd4 e5 dxe5': [stat('Nc6', 10)],
  },
  masters: { 'd4 e5 dxe5': [stat('Nc6', 500), stat('Qe7', 100)] },
};

describe('reaching a position', () => {
  it('multiplies how often the opponent plays each move on the way; the user\'s own moves count as 100 %', async () => {
    const t = tree('1. d4 e5', 'black');
    expect(await reachProbability(t, 2, mockExplorer(englund).client, OPTS)).toBeCloseTo(0.4, 5);
    const w = tree('1. e4 e5 2. Nf3 Nc6', 'white');
    const x = mockExplorer({ tail: 0, lichess: { e4: [stat('e5', 800), stat('c5', 200)], 'e4 e5 Nf3': [stat('Nc6', 900), stat('d6', 100)] } });
    expect(await reachProbability(w, 4, x.client, OPTS)).toBeCloseTo(0.72, 5);
  });
  it('is unknown when too few games are known on the way', async () => {
    const t = tree('1. d4 e5', 'black');
    expect(await reachProbability(t, 2, mockExplorer({ tail: 0, lichess: { '': [stat('d4', 5)] } }).client, OPTS)).toBeUndefined();
  });
  it('counts the lines and depth of a node', () => {
    const t = tree('1. d4 e5', 'black');
    expect(lineText(t, 2)).toBe('1. d4 e5');
    expect(userDepth(t, 2)).toBe(1);
  });
});

describe('when an end position is suggested for building on', () => {
  it('Englund: 1.d4 e5 ends where White usually plays on; names the three most common moves with their shares', async () => {
    const t = tree('1. d4 e5', 'black');
    const s = await suggestExtension(t, 2, mockExplorer(englund).client, OPTS);
    expect(s).toBeDefined();
    expect(s!.turn).toBe('opponent');
    expect(s!.probability).toBeCloseTo(0.4, 5);
    expect(s!.moves.map((m) => m.san)).toEqual(['dxe5', 'Nf3', 'e3']);
    expect(Math.round(s!.moves[0]!.share * 100)).toBe(78);
    expect(Math.round(s!.moves[1]!.share * 100)).toBe(9);
    expect(s!.games).toBe(1000);
  });
  it('is the user\'s turn when an answer of the user\'s is missing', async () => {
    const t = tree('1. d4 e5 2. dxe5', 'black');
    const x = mockExplorer({ ...englund, lichess: { ...englund.lichess, 'd4 e5': [stat('dxe5', 1000)], 'd4 e5 dxe5': [stat('Nc6', 700), stat('Qe7', 300)] } });
    const s = await suggestExtension(t, 3, x.client, OPTS);
    expect(s).toMatchObject({ turn: 'user' });
    expect(s!.moves.map((m) => m.san)).toEqual(['Nc6', 'Qe7']);
  });
  it('is not suggested when the chance of getting there is under the threshold', async () => {
    const rare = { ...englund, lichess: { ...englund.lichess, '': [stat('e4', 990), stat('d4', 10)] } };
    expect(await suggestExtension(tree('1. d4 e5', 'black'), 2, mockExplorer(rare).client, OPTS)).toBeUndefined();
    expect(await suggestExtension(tree('1. d4 e5', 'black'), 2, mockExplorer(rare).client, { ...OPTS, minProbability: 0.005 })).toBeDefined();
  });
  it('is not suggested when too few games are played on from the position', async () => {
    const few = { ...englund, lichess: { ...englund.lichess, 'd4 e5': [stat('dxe5', SUGGEST_MIN_GAMES - 10)] } };
    expect(await suggestExtension(tree('1. d4 e5', 'black'), 2, mockExplorer(few).client, OPTS)).toBeUndefined();
    const enough = { ...englund, lichess: { ...englund.lichess, 'd4 e5': [stat('dxe5', SUGGEST_MIN_GAMES + 10)] } };
    expect(await suggestExtension(tree('1. d4 e5', 'black'), 2, mockExplorer(enough).client, OPTS)).toBeDefined();
  });
  it('is not suggested where the line goes on, or where the user ended it on purpose', async () => {
    const t = tree('1. d4 e5 2. dxe5', 'black');
    expect(await suggestExtension(t, 2, mockExplorer(englund).client, OPTS)).toBeUndefined();
    const stops = new Set([key('d4 e5')]);
    expect(await suggestExtension(tree('1. d4 e5', 'black'), 2, mockExplorer(englund).client, { ...OPTS, stops })).toBeUndefined();
  });
  it('does not ask Lichess when only stored answers may be used, and uses stored ones when there are any', async () => {
    const t = tree('1. d4 e5', 'black');
    const stored = new Map<string, { body: string; fetchedAt: number }>();
    const store = { get: async (k: string) => stored.get(k), put: async (k: string, body: string, now: number) => void stored.set(k, { body, fetchedAt: now }) };
    const answers = (await import('./mockExplorer')).explorerAnswers(englund);
    let asked = 0;
    const fetcher = { explorerRaw: async (q: Parameters<typeof answers>[0]) => (asked++, answers(q)) };
    const offline = new ExplorerClient(fetcher, store, { cacheOnly: true });
    await expect(suggestExtension(t, 2, offline, OPTS)).rejects.toBeInstanceOf(NotCached);
    expect(asked).toBe(0);
    // an earlier visit (signed in) stored the answers: they are used without asking
    await suggestExtension(t, 2, new ExplorerClient(fetcher, store, { delayMs: 0, sleep: async () => undefined }), OPTS);
    const before = asked;
    expect(before).toBeGreaterThan(0);
    expect(await suggestExtension(t, 2, offline, OPTS)).toBeDefined();
    expect(asked).toBe(before);
  });
});

describe('how much of the user\'s games a repertoire covers', () => {
  it('Englund as it was imported covers nothing: White plays on and the repertoire has no answer', async () => {
    const c = await computeCoverage(tree('1. d4 e5', 'black'), mockExplorer(englund).client, OPTS);
    expect(c.coverage).toBeCloseTo(0, 5);
    expect(c.best?.nodeId).toBe(2);
    expect(c.best!.probability).toBeCloseTo(0.4, 5);
    expect(c.coverage).toBeLessThan(LOW_COVERAGE);
  });
  it('counts a line the user ended on purpose as covered', async () => {
    const stops = new Set([key('d4 e5')]);
    const c = await computeCoverage(tree('1. d4 e5', 'black'), mockExplorer(englund).client, { ...OPTS, stops });
    expect(c.coverage).toBeCloseTo(0.4, 5); // the games where White plays 1.d4
    expect(c.best).toBeUndefined();
  });
  it('adds up the chances of the positions the repertoire answers', async () => {
    const x = mockExplorer({ tail: 0, lichess: { e4: [stat('e5', 800), stat('c5', 200)], 'e4 e5 Nf3': [stat('Nc6', 900), stat('d6', 100)] } });
    const t = tree('1. e4 e5 2. Nf3 Nc6', 'white');
    const stops = new Set([key('e4 e5 Nf3 Nc6')]);
    const c = await computeCoverage(t, x.client, { ...OPTS, stops });
    expect(c.coverage).toBeCloseTo(0.72, 5); // 80 % x 90 %
  });
  it('ignores positions too rare to say anything about', async () => {
    const t = tree('1. d4 e5', 'black');
    const c = await computeCoverage(t, mockExplorer({ tail: 0, lichess: { '': [stat('d4', 5)] } }).client, OPTS);
    expect(c.coverage).toBeCloseTo(1, 5);
  });
  it('a stop does not count as a gap', async () => {
    const t = tree('1. d4 e5', 'black');
    const gapsBefore = await findGaps(t, mockExplorer(englund).client, OPTS);
    expect(gapsBefore.length).toBeGreaterThan(0);
    const after = await findGaps(t, mockExplorer(englund).client, { ...OPTS, stops: new Set([key('d4 e5')]) });
    expect(after.filter((g) => g.line.startsWith('1. d4 e5'))).toEqual([]);
  });
});

describe('building on from an end position', () => {
  const params = { color: 'black' as Color, coverage: 0.85, ratings: [1600] };
  const make = () => new RepertoireBuilder({ explorer: mockExplorer(englund).client, engine: flatEngine() });

  it('starts at the end position with the user\'s own opening as the starting point, and builds the opponent\'s typical moves', async () => {
    const t = tree('1. d4 e5', 'black');
    const branch = await buildFrom(t, 2, 0.4, make(), params);
    expect(branch.startFen).toBe(t.nodes[2]!.fen);
    const first = branch.nodes[branch.nodes[0]!.children[0]!]!;
    expect(first).toMatchObject({ san: 'dxe5', isUserMove: false, source: 'lichess' });
    const answer = branch.nodes[first.children[0]!]!;
    expect(answer).toMatchObject({ san: 'Nc6', isUserMove: true, source: 'masters' }); // the most played reply in master games
    expect(addedUserMoves(branch)).toBeGreaterThan(0);
    expect(branchGain(branch, 0.4)).toBeGreaterThan(0);
    expect(branchGain(branch, 0.4)).toBeLessThanOrEqual(0.4);
  });
  it('the new nodes continue the tree\'s numbering and hang below the end position', async () => {
    const t = tree('1. d4 e5', 'black');
    const branch = await buildFrom(t, 2, 0.4, make(), params);
    const added = branchNodes(t, 2, branch);
    expect(added[0]).toMatchObject({ id: 3, parent: 2, san: 'dxe5', ply: 3 });
    const grown = applyAdded(t, added);
    expect(grown.nodes[2]!.children[0]).toBe(3);
    expect(grown.nodes[2]!.children.length).toBe(added.filter((n) => n.parent === 2).length);
    expect(new Set(grown.nodes.map((n) => n.id)).size).toBe(grown.nodes.length);
  });
  it('when the user is to move in the end position, the user\'s move is chosen like in the builder (checked by the engine)', async () => {
    const t = tree('1. d4 e5 2. dxe5', 'black');
    // the master favourite Nc6 is judged bad by the engine, so the next candidate is taken
    const engine = flatEngine(['d4 e5 dxe5|Nc6']);
    const branch = await buildFrom(t, 3, 0.31, new RepertoireBuilder({ explorer: mockExplorer(englund).client, engine }), params);
    const mine = branch.nodes[branch.nodes[0]!.children[0]!]!;
    expect(mine).toMatchObject({ san: 'Qe7', isUserMove: true });
    expect(engine.calls).toBeGreaterThan(0);
  });
  it('adds nothing when too few games reach the position', async () => {
    const t = tree('1. d4 e5', 'black');
    const x = mockExplorer({ tail: 0, lichess: {}, masters: {} });
    const branch = await buildFrom(t, 2, 0.4, new RepertoireBuilder({ explorer: x.client, engine: flatEngine() }), params);
    expect(addedUserMoves(branch)).toBe(0);
  });
});

describe('adding the new moves to an existing opening', () => {
  let repos: Repos;
  beforeEach(async () => {
    repos = new Repos(await memoryDb());
  });

  it('leaves existing cards and progress alone and gives the new moves cards', async () => {
    const t = tree('1. d4 e5', 'black');
    const id = await repos.openings.create({ name: 'Englund', color: 'black', catalogOpeningId: null, sourceKind: 'pgn' }, t, NOW);
    const mine = t.nodes.filter((n) => n.isUserMove).map((n) => n.id);
    await repos.cards.ensureCards(id, mine, NOW);
    await repos.openings.markLineLearned(id, 2, NOW);
    const before = await repos.db.select(`SELECT * FROM review_card WHERE user_opening_id = ? ORDER BY node_idx`, [id]);
    expect(before).toHaveLength(1);

    const branch = await buildFrom(t, 2, 0.4, new RepertoireBuilder({ explorer: mockExplorer(englund).client, engine: flatEngine() }), { color: 'black', coverage: 0.85, ratings: [1600] });
    const added = await extendOpening(repos, id, t, 2, branch, NOW + 1000);

    const stored = await repos.openings.getTree(id, 'black');
    expect(stored!.nodes).toHaveLength(t.nodes.length + added.length);
    expect(stored!.nodes[2]!.children[0]).toBe(3); // below the old end position
    const after = await repos.db.select(`SELECT * FROM review_card WHERE user_opening_id = ? ORDER BY node_idx`, [id]);
    expect(after.slice(0, before.length)).toEqual(before); // the old card is untouched
    expect(after.length).toBe(before.length + added.filter((n) => n.isUserMove).length);
    expect(await repos.openings.learnedLines(id)).toEqual(new Set([2])); // nothing is marked learned that was not
    expect(await repos.openings.get(id)).toMatchObject({ name: 'Englund', sourceKind: 'pgn' }); // the same opening, not a new one
    expect((await repos.openings.list()).length).toBe(1);
  });

  it('"my line should stop here" is stored, can be removed again, and goes with the opening', async () => {
    const id = await repos.openings.create({ name: 'E', color: 'black', catalogOpeningId: null, sourceKind: 'pgn' }, tree('1. d4 e5', 'black'), NOW);
    const k = key('d4 e5');
    expect(await repos.extend.stops(id)).toEqual(new Set());
    await repos.extend.addStop(id, k);
    await repos.extend.addStop(id, k);
    expect(await repos.extend.stops(id)).toEqual(new Set([k]));
    await repos.extend.setCoverage(id, 0.3, NOW);
    await repos.extend.removeStop(id, k);
    expect(await repos.extend.stops(id)).toEqual(new Set());
    expect((await repos.extend.coverages()).has(id)).toBe(false); // the figure is worked out again
    await repos.extend.addStop(id, k);
    await repos.openings.remove(id);
    expect(await repos.extend.stops(id)).toEqual(new Set());
  });

  it('stores the coverage, and forgets it when the tree changes', async () => {
    const t = tree('1. d4 e5', 'black');
    const id = await repos.openings.create({ name: 'E', color: 'black', catalogOpeningId: null, sourceKind: 'pgn' }, t, NOW);
    await repos.extend.setCoverage(id, 0.12, NOW);
    expect((await repos.extend.coverages()).get(id)).toEqual({ coverage: 0.12, computedAt: NOW });
    await repos.openings.appendNodes(id, [{ id: 3, parent: 2, ply: 3, san: 'dxe5', uci: 'd4e5', fenBefore: t.nodes[2]!.fen, fen: t.nodes[2]!.fen, comment: '', shapes: [], isUserMove: false, children: [] }]);
    expect((await repos.extend.coverages()).has(id)).toBe(false);
  });
});

describe('the level and thoroughness are asked once', () => {
  it('is not chosen at first; once saved it stays saved and can be changed in Settings', async () => {
    const repos = new Repos(await memoryDb());
    let s = await repos.settings.load();
    expect(s.levelChosen).toBe(false);
    expect(s).toMatchObject({ playerLevel: 'club', buildCoverage: 'normal' });
    await repos.settings.set('playerLevel', 'strong');
    await repos.settings.set('buildCoverage', 'thorough');
    await repos.settings.set('levelChosen', true);
    s = await repos.settings.load();
    expect(s).toMatchObject({ levelChosen: true, playerLevel: 'strong', buildCoverage: 'thorough' });
  });
});

describe('"not now"', () => {
  it('hides a suggestion for that position in this session only, and per opening', () => {
    sessionDismissals.clear();
    const k = key('d4 e5');
    expect(sessionDismissals.has(1, k)).toBe(false);
    sessionDismissals.add(1, k);
    expect(sessionDismissals.has(1, k)).toBe(true);
    expect(sessionDismissals.has(2, k)).toBe(false);
    sessionDismissals.clear(); // a new session
    expect(sessionDismissals.has(1, k)).toBe(false);
  });
  it('a short line is worth a hint before sign-in', () => {
    expect(SHORT_LINE_PLIES).toBeGreaterThan(2);
  });
});

describe('numbers in texts', () => {
  const en = makeT('en');
  const da = makeT('da');
  it('uses the singular for exactly one', () => {
    expect(en('cardsAdded', { n: 1 })).toBe('1 move added to your practice.');
    expect(en('cardsAdded', { n: 2 })).toBe('2 moves added to your practice.');
    expect(da('cardsAdded', { n: 1 })).toBe('1 træk er lagt til din træning.');
    expect(en('gapFilled', { n: 1 })).toBe('Added 1 move. It comes up in Train.');
    expect(en('gapFilled', { n: 3 })).toBe('Added 3 moves. They come up in Train.');
    expect(en('previewSummary', { n: 1, pct: 80 })).toBe('That gives 1 move to learn. You are prepared in about 80 % of your games.');
    expect(en('extendSummary', { n: 1, pct: 5 })).toContain('1 new move to learn');
    expect(en('extendSummary', { n: 4, pct: 5 })).toContain('4 new moves to learn');
    expect(da('extendSummary', { n: 1, pct: 5 })).toContain('1 nyt træk');
    expect(da('extendSummary', { n: 4, pct: 5 })).toContain('4 nye træk');
    expect(en('failedTimes', { n: 1 })).toBe('missed 1 time');
    expect(da('failedTimes', { n: 1 })).toBe('fejlet 1 gang');
    expect(da('failedTimes', { n: 2 })).toBe('fejlet 2 gange');
    expect(en('studiesCount', { n: 1 })).toBe('1 study');
    expect(en('movesLearned', { a: 0, b: 1 })).toBe('0 of 1 move learned');
    expect(en('movesLearned', { a: 3, b: 12 })).toBe('3 of 12 moves learned');
    expect(en('homeExtend', { n: 1 })).toBe('1 of your openings can be extended');
    expect(da('homeExtend', { n: 2 })).toBe('2 af dine åbninger kan udvides');
    expect(en('gapsSearching', { n: 1 })).toBe('Looking … 1 position checked');
    expect(da('gapsSearching', { n: 1 })).toBe('Leder … 1 stilling undersøgt');
  });
  it('is not confused by a "b" that is not a count', () => {
    expect(en('outcomeLabel', { w: 40, d: 20, b: 1 })).toBe('White wins 40%, draws 20%, Black wins 1%');
  });
});
