import { describe, expect, it } from 'vitest';
import { Cancelled } from '../../src/core/explorer';
import { MIN_BRANCH_PROBABILITY, RepertoireBuilder, countUserMoves, numberedMoves, playSanNode, preparedness, rankCandidates, removeBranch, toOpeningTree } from '../../src/core/repertoireBuilder';
import type { BuildParams, BuiltNode, BuiltTree } from '../../src/core/repertoireBuilder';
import { buildTree, treeFromPgn } from '../../src/core/pgn';
import { chooseMove, positionKey } from '../../src/core/repertoireChoice';
import { turnOf } from '../../src/core/chessutil';
import { parsePgn } from 'chessops/pgn';
import { START, fenAfter, flatEngine, mockExplorer, stat } from './mockExplorer';
import type { ExplorerTable } from './mockExplorer';

const ITALIAN = 'e4 e5 Nf3 Nc6 Bc4';
const prefix = ITALIAN.split(' ');

/** A small Italian Game as the explorer sees it. White is the user. */
const table: ExplorerTable = {
  lichess: {
    [ITALIAN]: [stat('Bc5', 600), stat('Nf6', 300), stat('Be7', 60), stat('d6', 40)],
    [`${ITALIAN} Bc5 c3`]: [stat('Nf6', 500), stat('d6', 300), stat('Qe7', 100), stat('a6', 100)],
    [`${ITALIAN} Nf6 d3`]: [stat('Bc5', 700), stat('d5', 300)],
  },
  masters: {
    [`${ITALIAN} Bc5`]: [stat('c3', 400), stat('b4', 200), stat('d3', 150), stat('O-O', 50)],
    [`${ITALIAN} Bc5 c3 Nf6`]: [stat('d4', 90), stat('d3', 10)],
    [`${ITALIAN} Nf6`]: [stat('d3', 300), stat('Ng5', 100), stat('d4', 100)],
    [`${ITALIAN} Nf6 d3 Bc5`]: [stat('c3', 60)],
    [`${ITALIAN} Nf6 d3 d5`]: [stat('exd5', 50)],
  },
};

const base = (over: Partial<BuildParams> = {}): BuildParams => ({
  color: 'white',
  startFen: fenAfter(ITALIAN),
  prefix,
  coverage: 0.85,
  ratings: [1600],
  maxUserMoves: 3,
  ...over,
});

const find = (tree: BuiltTree, path: string): BuiltNode => {
  let node = tree.nodes[0]!;
  for (const san of path.split(' ').filter(Boolean)) {
    const next = node.children.map((i) => tree.nodes[i]!).find((n) => n.san === san);
    if (!next) throw new Error(`no ${san} after ${node.san || 'start'}`);
    node = next;
  }
  return node;
};
const sans = (tree: BuiltTree) => tree.nodes.map((n) => n.san).filter(Boolean);

describe('probabilities and the opponent\'s moves', () => {
  it('multiplies the opponent\'s move shares along the way; the user\'s own moves count as 100 %', async () => {
    const x = mockExplorer({ ...table, tail: 0 });
    const tree = await new RepertoireBuilder({ explorer: x.client, engine: flatEngine() }).build(base());
    const bc5 = find(tree, `${ITALIAN} Bc5`);
    const c3 = find(tree, `${ITALIAN} Bc5 c3`);
    expect(bc5.prob).toBeCloseTo(0.6, 5);
    expect(c3.prob).toBeCloseTo(0.6, 5); // the user's move does not change the chance
    expect(find(tree, `${ITALIAN} Bc5 c3 Nf6`).prob).toBeCloseTo(0.6 * 0.5, 5);
    expect(find(tree, `${ITALIAN} Nf6`).prob).toBeCloseTo(0.3, 5);
  });

  it('takes the opponent\'s moves in falling order of popularity until the chosen share is covered', async () => {
    const x = mockExplorer(table);
    const at = async (coverage: number) => {
      const t = await new RepertoireBuilder({ explorer: x.client, engine: flatEngine() }).build(base({ coverage, maxUserMoves: 1 }));
      return t.nodes[t.nodes.length - 1]!.parent === null ? [] : find(t, ITALIAN).children.map((i) => t.nodes[i]!.san);
    };
    expect(await at(0.5)).toEqual(['Bc5']); // 60 % is enough for 50 %
    expect(await at(0.7)).toEqual(['Bc5', 'Nf6']); // 60 % is not enough for 70 %
    expect(await at(0.95)).toEqual(['Bc5', 'Nf6', 'Be7']); // 96 % reached after three
  });

  it('records where the opponent\'s moves come from and stays away from branches below 1 %', async () => {
    const x = mockExplorer({ lichess: { [ITALIAN]: [stat('Bc5', 970), stat('Nf6', 20), stat('d6', 10)] } });
    const tree = await new RepertoireBuilder({ explorer: x.client, engine: flatEngine() }).build(base({ coverage: 0.99, maxUserMoves: 1 }));
    const kids = find(tree, ITALIAN).children.map((i) => tree.nodes[i]!);
    expect(kids.map((n) => n.san)).toEqual(['Bc5', 'Nf6']); // d6 is 1.0 % = at the limit, Nf6 2 %
    expect(kids.every((n) => n.source === 'lichess')).toBe(true);
    const x2 = mockExplorer({ lichess: { [ITALIAN]: [stat('Bc5', 985), stat('Nf6', 8), stat('d6', 7)] } });
    const t2 = await new RepertoireBuilder({ explorer: x2.client, engine: flatEngine() }).build(base({ coverage: 0.999, maxUserMoves: 1 }));
    expect(find(t2, ITALIAN).children.map((i) => t2.nodes[i]!.san)).toEqual(['Bc5']);
    expect(find(t2, ITALIAN).leak).toBeCloseTo(0.015, 3); // the pruned moves count as not covered
    expect(MIN_BRANCH_PROBABILITY).toBe(0.01);
  });

  it('does not prepare for positions that hardly ever occur', async () => {
    const x = mockExplorer({ lichess: { [ITALIAN]: [stat('Bc5', 10), stat('Nf6', 5)] } });
    const tree = await new RepertoireBuilder({ explorer: x.client, engine: flatEngine() }).build(base());
    expect(find(tree, ITALIAN).children).toEqual([]);
    expect(find(tree, ITALIAN).leak).toBe(0);
  });
});

describe('the user\'s own moves', () => {
  it('prefers popularity and score: the most played, best scoring master move comes first', () => {
    const r = rankCandidates(
      [
        { san: 'c3', uci: 'c2c3', white: 200, draws: 100, black: 100, total: 400 },
        { san: 'b4', uci: 'b2b4', white: 150, draws: 20, black: 30, total: 200 },
        { san: 'a3', uci: 'a2a3', white: 3, draws: 0, black: 0, total: 3 },
      ],
      'white',
      620,
    );
    expect(r.map((c) => c.san)).toEqual(['c3', 'b4']); // a3 has too few games
    expect(r[0]!.score).toBeCloseTo(0.625, 3);
    const black = rankCandidates([{ san: 'e5', uci: 'e7e5', white: 100, draws: 0, black: 300, total: 400 }], 'black', 400);
    expect(black[0]!.score).toBe(0.75);
  });

  it('plays the master move the engine accepts and notes where it came from', async () => {
    const x = mockExplorer(table);
    const tree = await new RepertoireBuilder({ explorer: x.client, engine: flatEngine() }).build(base({ maxUserMoves: 1 }));
    const c3 = find(tree, `${ITALIAN} Bc5 c3`);
    expect(c3.isUserMove).toBe(true);
    expect(c3.source).toBe('masters');
    expect(c3.alts?.map((a) => a.san)).toContain('b4'); // other good candidates for the preview
  });

  it('skips a candidate the engine says loses more than half a pawn, and takes the next one', async () => {
    const x = mockExplorer(table);
    const engine = flatEngine([`${ITALIAN} Bc5|c3`]);
    const tree = await new RepertoireBuilder({ explorer: x.client, engine }).build(base({ maxUserMoves: 1 }));
    const reply = find(tree, ITALIAN + ' Bc5').children.map((i) => tree.nodes[i]!);
    expect(reply).toHaveLength(1);
    expect(reply[0]!.san).not.toBe('c3');
    expect(['b4', 'd3', 'O-O']).toContain(reply[0]!.san);
    expect(reply[0]!.alts?.map((a) => a.san)).not.toContain('c3');
  });

  it('falls back to the engine\'s own move when every popular move is bad', async () => {
    const x = mockExplorer(table);
    const engine = flatEngine([`${ITALIAN} Bc5|c3`, `${ITALIAN} Bc5|b4`, `${ITALIAN} Bc5|d3`, `${ITALIAN} Bc5|O-O`]);
    const tree = await new RepertoireBuilder({ explorer: x.client, engine }).build(base({ maxUserMoves: 1 }));
    const reply = tree.nodes[find(tree, ITALIAN + ' Bc5').children[0]!]!;
    expect(reply.source).toBe('engine');
  });

  it('uses strong Lichess players when the masters have too few games, and stops when they have too few as well', async () => {
    const x = mockExplorer({
      lichess: { [ITALIAN]: [stat('Bc5', 1000)], [`${ITALIAN} Bc5`]: [stat('c3', 900), stat('d3', 300)] },
      masters: { [`${ITALIAN} Bc5`]: [stat('c3', 10)] }, // 10 master games: too few
    });
    const tree = await new RepertoireBuilder({ explorer: x.client, engine: flatEngine() }).build(base({ maxUserMoves: 1 }));
    const c3 = find(tree, `${ITALIAN} Bc5 c3`);
    expect(c3.source).toBe('lichess');
    const strong = x.requests.find((r) => r.source === 'lichess' && r.ratings?.includes(2000));
    expect(strong?.ratings).toEqual([2000, 2200, 2500]);
    const none = mockExplorer({ lichess: { [ITALIAN]: [stat('Bc5', 1000)], [`${ITALIAN} Bc5`]: [stat('c3', 30)] }, masters: {} });
    const t2 = await new RepertoireBuilder({ explorer: none.client, engine: flatEngine() }).build(base({ maxUserMoves: 1 }));
    expect(find(t2, `${ITALIAN} Bc5`).children).toEqual([]);
  });

  it('follows the study when it has a move for the position, and asks no one for those positions', async () => {
    const studyPgn = '[Event "x"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. b4 Bxb4 5. c3 *';
    const study = buildTree(parsePgn(studyPgn)[0]!, 'white')!;
    const x = mockExplorer(table);
    const tree = await new RepertoireBuilder({ explorer: x.client, engine: flatEngine() }).build(base({ base: study, maxUserMoves: 1 }));
    const b4 = find(tree, `${ITALIAN} Bc5 b4`);
    expect(b4.source).toBe('study');
    expect(find(tree, `${ITALIAN} Bc5`).children).toHaveLength(1);
    expect(x.requests.some((r) => r.source === 'masters' && r.fen === fenAfter(`${ITALIAN} Bc5`))).toBe(false);
  });

  it('stops at the maximum number of the user\'s moves in a line', async () => {
    const x = mockExplorer(table);
    const t1 = await new RepertoireBuilder({ explorer: x.client, engine: flatEngine() }).build(base({ maxUserMoves: 1 }));
    expect(find(t1, `${ITALIAN} Bc5 c3`).children).toEqual([]);
    const t2 = await new RepertoireBuilder({ explorer: x.client, engine: flatEngine() }).build(base({ maxUserMoves: 2 }));
    expect(find(t2, `${ITALIAN} Bc5 c3`).children.length).toBeGreaterThan(0);
    expect(find(t2, `${ITALIAN} Bc5 c3 Nf6`).children.map((i) => t2.nodes[i]!.san)).toEqual(['d4']);
    expect(countUserMoves(t1)).toBeLessThan(countUserMoves(t2));
  });
});

describe('comments', () => {
  const study = () => buildTree(parsePgn('[Event "x"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 {The study says: prepare d4.} *')[0]!, 'white')!;
  const wiki = (fen: string) => (fen.startsWith(fenAfter(`${ITALIAN} Bc5 c3`).split(' ')[0]!) ? 'Wikibooks first. Wikibooks second. Third one. Fourth one is left out.' : undefined);

  it('uses the study\'s comment, otherwise Wikibooks (shortened), otherwise nothing', async () => {
    const withBoth = await new RepertoireBuilder({ explorer: mockExplorer(table).client, engine: flatEngine(), wiki }).build(base({ base: study(), maxUserMoves: 1 }));
    expect(find(withBoth, `${ITALIAN} Bc5 c3`).comment).toBe('The study says: prepare d4.');
    const wikiOnly = await new RepertoireBuilder({ explorer: mockExplorer(table).client, engine: flatEngine(), wiki }).build(base({ maxUserMoves: 1 }));
    expect(find(wikiOnly, `${ITALIAN} Bc5 c3`).comment).toBe('Wikibooks first. Wikibooks second. Third one.');
    expect(find(wikiOnly, `${ITALIAN} Bc5`).comment).toBe('');
  });
});

describe('progress, cancel and the finished tree', () => {
  it('reports progress while it works', async () => {
    const seen: { done: number; pending: number }[] = [];
    await new RepertoireBuilder({ explorer: mockExplorer(table).client, engine: flatEngine(), onProgress: (p) => seen.push(p) }).build(base());
    expect(seen.length).toBeGreaterThan(3);
    expect(seen.at(-1)!.pending).toBe(0);
    expect(seen.at(-1)!.done).toBeGreaterThan(5);
    expect(seen.map((s) => s.done)).toEqual([...seen.map((s) => s.done)].sort((a, b) => a - b));
  });

  it('can be cancelled', async () => {
    const signal = { aborted: false };
    const b = new RepertoireBuilder({ explorer: mockExplorer(table).client, engine: flatEngine(), signal, onProgress: (p) => void (p.done >= 2 && (signal.aborted = true)) });
    await expect(b.build(base())).rejects.toBeInstanceOf(Cancelled);
  });

  it('estimates how many of the games stay inside the repertoire', async () => {
    const x = mockExplorer({ ...table, tail: 0 });
    const tree = await new RepertoireBuilder({ explorer: x.client, engine: flatEngine() }).build(base({ coverage: 0.85, maxUserMoves: 1 }));
    // after 3. Bc4: Bc5 (60 %) and Nf6 (30 %) are answered, Be7 and d6 (10 %) are not; deeper positions end at the depth limit
    expect(preparedness(tree)).toBeCloseTo(0.9, 2);
  });

  it('removing a branch counts its share as not covered, and the numbers stay consistent', async () => {
    const x = mockExplorer({ ...table, tail: 0 });
    const tree = await new RepertoireBuilder({ explorer: x.client, engine: flatEngine() }).build(base({ maxUserMoves: 2 }));
    const before = preparedness(tree);
    const moves = countUserMoves(tree);
    const nf6 = find(tree, `${ITALIAN} Nf6`);
    const smaller = removeBranch(tree, nf6.id);
    expect(preparedness(smaller)).toBeCloseTo(before - nf6.prob, 4);
    expect(countUserMoves(smaller)).toBeLessThan(moves);
    expect(sans(smaller)).not.toContain('d3');
    smaller.nodes.forEach((n, i) => expect(n.id).toBe(i));
    smaller.nodes.forEach((n) => n.children.forEach((c) => expect(smaller.nodes[c]!.parent).toBe(n.id)));
  });

  it('removing one of the user\'s moves removes the opponent move that led there', async () => {
    const x = mockExplorer({ ...table, tail: 0 });
    const tree = await new RepertoireBuilder({ explorer: x.client, engine: flatEngine() }).build(base({ maxUserMoves: 1 }));
    const smaller = removeBranch(tree, find(tree, `${ITALIAN} Bc5 c3`).id);
    expect(find(smaller, ITALIAN).children.map((i) => smaller.nodes[i]!.san)).not.toContain('Bc5');
    expect(preparedness(smaller)).toBeLessThan(preparedness(tree));
  });

  it('switches the user\'s move to another candidate and rebuilds below it', async () => {
    const x = mockExplorer({ ...table, tail: 0 });
    const b = new RepertoireBuilder({ explorer: x.client, engine: flatEngine() });
    const tree = await b.build(base({ maxUserMoves: 2 }));
    const c3 = find(tree, `${ITALIAN} Bc5 c3`);
    const alt = c3.alts!.find((a) => a.san === 'b4')!;
    const next = await b.switchMove(tree, c3.id, alt, base({ maxUserMoves: 2 }));
    const b4 = find(next, `${ITALIAN} Bc5 b4`);
    expect(b4.source).toBe('user');
    expect(b4.alts?.map((a) => a.san)).toContain('c3'); // and back
    expect(find(next, `${ITALIAN} Bc5`).children.map((i) => next.nodes[i]!.san)).toEqual(['b4']);
    expect(next.nodes.every((n, i) => n.id === i)).toBe(true);
  });

  it('turns into a tree the app can store', async () => {
    const tree = await new RepertoireBuilder({ explorer: mockExplorer(table).client, engine: flatEngine() }).build(base({ maxUserMoves: 1 }));
    const stored = toOpeningTree(tree);
    expect(stored.startFen).toBe(START);
    expect(stored.nodes[0]!.id).toBe(0);
    expect('prob' in stored.nodes[1]!).toBe(false);
    expect(stored.nodes.filter((n) => n.isUserMove).length).toBeGreaterThanOrEqual(5); // the opening's own white moves count
    expect(find(tree, 'e4').source).toBe('opening');
  });
});

describe('helpers', () => {
  it('writes move lists with numbers', () => {
    expect(numberedMoves(START, ['e4', 'e5', 'Nf3'])).toBe('1. e4 e5 2. Nf3');
    expect(numberedMoves(fenAfter('e4 e5 Nf3 Nc6 Bc4'), ['Bc5', 'c3'])).toBe('3...Bc5 4. c3');
  });
  it('plays moves in the notation the rest of the app uses', () => {
    const castle = playSanNode('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'O-O')!;
    expect(castle.engineUci).toBe('e1g1');
    expect(castle.uci).toBe('e1h1');
  });
});

describe('one move for the user per position', () => {
  const STUDY = 'e4 e5 Nf3 Nc6';
  // the masters prefer 3.Bc4, the study has 3.Bb5 chosen (and Bc4 set aside)
  const table: ExplorerTable = {
    masters: { [STUDY]: [stat('Bc4', 500), stat('Bb5', 100)], [`${STUDY} Bb5`]: [stat('a6', 300)], [`${STUDY} Bc4`]: [stat('Bc5', 300)] },
    lichess: { [STUDY]: [stat('Bc4', 500), stat('Bb5', 100)] },
    tail: 0,
  } as ExplorerTable;

  it('builds with the move the user has chosen in the study, not the one the masters prefer', async () => {
    const parsed = treeFromPgn(`[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 ( 3. Bb5 a6 ) 3... Bc5 *\n`, 'white')!;
    const key = positionKey(fenAfter(STUDY));
    const { tree: study } = chooseMove(parsed, key, 'f1b5');
    const b = new RepertoireBuilder({ explorer: mockExplorer(table).client, engine: flatEngine() });
    const tree = await b.build(base({ prefix: STUDY.split(' '), startFen: fenAfter(STUDY), maxUserMoves: 2, base: study }));
    expect(find(tree, `${STUDY} Bb5`).isUserMove).toBe(true);
    expect(tree.nodes.some((n) => n.san === 'Bc4')).toBe(false);
  });

  it('a user move is never followed by a second one of the user in the same position', async () => {
    const b = new RepertoireBuilder({ explorer: mockExplorer({ ...table, tail: 0 }).client, engine: flatEngine() });
    const tree = await b.build(base({ maxUserMoves: 3 }));
    const byKey = new Map<string, Set<string>>();
    for (const n of tree.nodes) {
      if (!n.isUserMove || n.parent === null) continue;
      byKey.set(positionKey(n.fenBefore), (byKey.get(positionKey(n.fenBefore)) ?? new Set()).add(n.uci));
    }
    for (const ucis of byKey.values()) expect(ucis.size).toBe(1);
    // where the user is to move there is one move; the opponent's turn may branch
    for (const n of tree.nodes) {
      if (turnOf(n.fen) === 'white') expect(n.children.length).toBeLessThanOrEqual(1);
    }
  });
});
