import { describe, expect, it } from 'vitest';
import { cleanComment, mainLine, nextOf, nodeAtPly, parseViewGame, pathTo, prevOf, siblingsOf, ucisTo } from '../../src/core/gameViewer';

const GAME = `[Event "Club"]
[White "Anna"]
[Black "Bo"]
[WhiteElo "1500"]
[Result "1-0"]

1. e4 e5 (1... c5 2. Nf3) 2. Nf3 {A developing move.} Nc6 3. Bb5 1-0`;

describe('parseViewGame', () => {
  it('reads the headers and the main line', () => {
    const g = parseViewGame(GAME)!;
    expect(g.headers.White).toBe('Anna');
    expect(g.headers.WhiteElo).toBe('1500');
    expect(mainLine(g).map((id) => g.nodes[id]!.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5']);
    expect(g.nodes[1]!.by).toBe('white');
    expect(g.nodes[2]!.by).toBe('black');
  });

  it('keeps variations: the first move is the main line, the others are siblings', () => {
    const g = parseViewGame(GAME)!;
    const e4 = nextOf(g, 0);
    const kids = g.nodes[e4]!.children.map((id) => g.nodes[id]!.san);
    expect(kids).toEqual(['e5', 'c5']);
    const c5 = g.nodes[e4]!.children[1]!;
    expect(siblingsOf(g, c5).map((id) => g.nodes[id]!.san)).toEqual(['e5']);
    expect(g.nodes[c5]!.ply).toBe(2);
  });

  it('moves the cursor forwards, backwards and to a ply on the main line', () => {
    const g = parseViewGame(GAME)!;
    expect(nodeAtPly(g, 3)).toBe(mainLine(g)[2]);
    expect(nodeAtPly(g, 99)).toBe(mainLine(g).at(-1));
    expect(nodeAtPly(g, 0)).toBe(0);
    const last = mainLine(g).at(-1)!;
    expect(nextOf(g, last)).toBe(last);
    expect(prevOf(g, 0)).toBe(0);
    expect(prevOf(g, last)).toBe(g.nodes[last]!.parent);
  });

  it('gives the path and the UCI moves to a node', () => {
    const g = parseViewGame(GAME)!;
    const id = mainLine(g)[2]!;
    expect(pathTo(g, id)).toHaveLength(3);
    expect(ucisTo(g, id)).toEqual(['e2e4', 'e7e5', 'g1f3']);
    expect(pathTo(g, 0)).toEqual([]);
  });

  it('keeps comments and removes clock and evaluation tags', () => {
    const g = parseViewGame(GAME)!;
    expect(g.nodes[mainLine(g)[2]!]!.comment).toBe('A developing move.');
    expect(cleanComment(['[%clk 0:03:00] Good [%eval 0.2]'])).toBe('Good');
    expect(cleanComment(undefined)).toBe('');
  });

  it('starts from the FEN of the game when it has one', () => {
    const fen = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';
    const g = parseViewGame(`[SetUp "1"]\n[FEN "${fen}"]\n\n1. e4 *`)!;
    expect(g.startFen).toBe(fen);
    expect(g.nodes[1]!.san).toBe('e4');
  });

  it('returns undefined for text that has no game', () => {
    expect(parseViewGame('')).toBeUndefined();
  });
});
