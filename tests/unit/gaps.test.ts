import { describe, expect, it } from 'vitest';
import { parsePgn } from 'chessops/pgn';
import { applyAdded, fillAll, fillGap, findGaps } from '../../src/core/gaps';
import { Cancelled } from '../../src/core/explorer';
import { RepertoireBuilder } from '../../src/core/repertoireBuilder';
import { buildTree } from '../../src/core/pgn';
import { flatEngine, mockExplorer, stat } from './mockExplorer';
import type { ExplorerTable } from './mockExplorer';

const ITALIAN = 'e4 e5 Nf3 Nc6 Bc4';
const tree = (pgn: string) => buildTree(parsePgn(`[Event "x"]\n\n${pgn} *`)[0]!, 'white')!;
const pct = (n: number) => Math.round(n * 1000) / 10;

/** The opponent's moves before the opening position: always the same. */
const early = { e4: [stat('e5', 1000)], 'e4 e5 Nf3': [stat('Nc6', 1000)] };

const table: ExplorerTable = {
  tail: 0,
  lichess: {
    ...early,
    [ITALIAN]: [stat('Bc5', 600), stat('Nf6', 300), stat('Be7', 60), stat('d6', 30), stat('h6', 10)],
    [`${ITALIAN} Bc5 c3`]: [stat('Nf6', 500), stat('d6', 300), stat('Qe7', 100), stat('a6', 100)],
    [`${ITALIAN} Bc5 c3 Nf6 d4`]: [stat('exd4', 800), stat('Bb6', 200)],
  },
  masters: {
    [`${ITALIAN} Nf6`]: [stat('d3', 300), stat('Ng5', 100), stat('d4', 100)],
    [`${ITALIAN} Be7`]: [stat('d4', 200)],
    [`${ITALIAN} Bc5 c3 d6`]: [stat('d4', 100)],
  },
};
const OPTS = { ratings: [1600] };
const study = '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4';

describe('finding gaps', () => {
  it('lists positions that occur often but have no answer, most frequent first, with the line and how often', async () => {
    const x = mockExplorer(table);
    const gaps = await findGaps(tree(study), x.client, OPTS);
    expect(gaps).toHaveLength(8);
    expect(gaps[0]).toMatchObject({ opponentMove: { san: 'Nf6' }, line: '1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6', lastMove: '3...Nf6' });
    expect(pct(gaps[0]!.probability)).toBe(30);
    expect(gaps[1]).toMatchObject({ opponentMove: { san: 'exd4' }, lastMove: '5...exd4' });
    expect(gaps[1]!.line).toBe('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4 exd4');
    expect(pct(gaps[1]!.probability)).toBe(24); // 30 % x 80 %
    expect(gaps[2]).toMatchObject({ opponentMove: { san: 'd6' } });
    expect(pct(gaps[2]!.probability)).toBe(18); // 60 % x 30 %
    expect(gaps.map((g) => g.probability)).toEqual([...gaps.map((g) => g.probability)].sort((a, b) => b - a));
  });

  it('asks about each position of the opponent once', async () => {
    const x = mockExplorer(table);
    await findGaps(tree(study), x.client, OPTS);
    expect(x.requests.filter((r) => r.source === 'lichess')).toHaveLength(5); // after 1. e4, after 2. Nf3, and the three positions of the study
    expect(x.requests.every((r) => r.ratings?.[0] === 1600)).toBe(true);
  });

  it('only reports positions above the threshold', async () => {
    const x = mockExplorer(table);
    const gaps = await findGaps(tree(study), x.client, { ...OPTS, minProbability: 0.1 });
    expect(gaps.map((g) => g.opponentMove?.san)).toEqual(['Nf6', 'exd4', 'd6']);
    const none = await findGaps(tree(study), x.client, { ...OPTS, minProbability: 0.9 });
    expect(none).toEqual([]);
  });

  it('reports a position where the user is to move and the line simply ends', async () => {
    const x = mockExplorer({ tail: 0, lichess: { ...early, [ITALIAN]: [stat('Bc5', 700), stat('Nf6', 300)] } });
    const gaps = await findGaps(tree('1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6'), x.client, OPTS);
    const leaf = gaps.find((g) => !g.opponentMove);
    expect(leaf).toBeDefined();
    expect(leaf!.lastMove).toBe('3...Nf6');
    expect(pct(leaf!.probability)).toBe(30);
    expect(gaps.find((g) => g.opponentMove?.san === 'Bc5')).toBeDefined(); // and the more common reply is missing too
  });

  it('does not call a position a gap when another move order reaches a position the tree already has', async () => {
    const t = tree('1. e4 (1. Nf3 Nc6 2. e4) 1... e5 2. Nf3 Nc6');
    const x = mockExplorer({
      tail: 0,
      lichess: { e4: [stat('e5', 100)], 'e4 e5 Nf3': [stat('Nc6', 100)], 'Nf3': [stat('Nc6', 100)], 'Nf3 Nc6 e4': [stat('e5', 100)] },
    });
    const gaps = await findGaps(t, x.client, OPTS);
    expect(gaps.find((g) => g.opponentMove?.san === 'e5')).toBeUndefined();
  });

  it('can be cancelled', async () => {
    await expect(findGaps(tree(study), mockExplorer(table).client, { ...OPTS, signal: { aborted: true } })).rejects.toBeInstanceOf(Cancelled);
  });
});

describe('filling gaps', () => {
  const params = { color: 'white' as const, coverage: 0.85, ratings: [1600], maxUserMoves: 1 };
  const builder = () => new RepertoireBuilder({ explorer: mockExplorer(table).client, engine: flatEngine() });

  it('adds the opponent\'s move and the user\'s answer below it, taken like in the repertoire builder', async () => {
    const t = tree(study);
    const gaps = await findGaps(t, mockExplorer(table).client, OPTS);
    const gap = gaps.find((g) => g.opponentMove?.san === 'Nf6' && g.depth === 3)!;
    const added = await fillGap(t, gap, builder(), params);
    expect(added.length).toBe(2);
    expect(added[0]).toMatchObject({ san: 'Nf6', isUserMove: false, source: 'lichess', id: t.nodes.length });
    expect(added[1]).toMatchObject({ isUserMove: true, source: 'masters', parent: added[0]!.id });
    expect(added[1]!.san).toBe('d3'); // the master games' most played move
    expect(added[0]!.ply).toBe(t.nodes[gap.parentId]!.ply + 1);
    const grown = applyAdded(t, added);
    grown.nodes.forEach((n, i) => expect(n.id).toBe(i));
    expect(grown.nodes[gap.parentId]!.children).toContain(added[0]!.id);
    const again = await findGaps(grown, mockExplorer(table).client, OPTS);
    expect(again.find((g) => g.opponentMove?.san === 'Nf6' && g.depth === 3)).toBeUndefined();
  });

  it('answers a position where the line just ended', async () => {
    const t = tree('1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6');
    const x = mockExplorer({ ...table, lichess: { ...early, [ITALIAN]: [stat('Nf6', 1000)] } });
    const gaps = await findGaps(t, x.client, OPTS);
    const leaf = gaps.find((g) => !g.opponentMove)!;
    const added = await fillGap(t, leaf, new RepertoireBuilder({ explorer: mockExplorer(table).client, engine: flatEngine() }), params);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ san: 'd3', parent: leaf.parentId, isUserMove: true });
  });

  it('adds nothing when no answer can be found, so no dangling opponent move is left behind', async () => {
    const t = tree(study);
    const gap = (await findGaps(t, mockExplorer(table).client, OPTS)).find((g) => g.opponentMove?.san === 'Bb6')!;
    expect(await fillGap(t, gap, builder(), params)).toEqual([]);
  });

  it('fills all gaps and skips those an earlier fill covered', async () => {
    const t = tree(study);
    const gaps = await findGaps(t, mockExplorer(table).client, OPTS);
    const steps: number[] = [];
    const r = await fillAll(t, gaps, builder(), params, (d) => steps.push(d));
    expect(r.filled).toBeGreaterThanOrEqual(3);
    expect(r.added.length).toBeGreaterThan(r.filled);
    r.tree.nodes.forEach((n, i) => expect(n.id).toBe(i));
    r.added.forEach((n) => expect(n.id).toBeGreaterThanOrEqual(t.nodes.length));
    expect(steps.at(-1)).toBe(gaps.length);
    const left = await findGaps(r.tree, mockExplorer(table).client, OPTS);
    expect(left.length).toBeLessThan(gaps.length);
  });
});
