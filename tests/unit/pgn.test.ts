import { describe, expect, it } from 'vitest';
import { buildTree, mergeTrees, parseChapters, splitPgnGames, treeFromPgn } from '../../src/core/pgn';
import { buildLines, leaves, pathTo, userMoves } from '../../src/core/tree';
import { BROKEN_BRANCH_PGN, CARO_STUDY_PGN, CRAZYHOUSE_PGN, CUSTOM_START_PGN, SIMPLE_WHITE_PGN } from '../fixtures/pgn';

describe('PGN import', () => {
  it('splits a multi-chapter export and reads tags', () => {
    expect(splitPgnGames(CARO_STUDY_PGN)).toHaveLength(3);
    const ch = parseChapters(CARO_STUDY_PGN);
    expect(ch).toHaveLength(3);
    expect(ch[0]!.meta).toMatchObject({
      name: 'Advance',
      eco: 'B12',
      opening: 'Caro-Kann Defense: Advance Variation',
      orientation: 'black',
      studyId: 'AAAAAAAA',
      chapterId: 'BBBBBBBB',
      annotator: 'testauthor',
    });
    expect(ch[2]!.meta.eco).toBeUndefined();
  });

  it('keeps variations and comments in the tree', () => {
    const tree = treeFromPgn(SIMPLE_WHITE_PGN, 'white')!;
    const san = (id: number) => tree.nodes[id]!.san;
    const main = pathTo(tree, leaves(tree).at(-1)!).map(san);
    expect(main).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'Ng5', 'd5', 'exd5']);
    // 3...Bc5 is the main line, 3...Nf6 the variation; leaves are in main-line-first order
    const first = pathTo(tree, leaves(tree)[0]!).map(san);
    expect(first).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'c3', 'Nf6', 'd4', 'exd4']);
    const bc4 = tree.nodes.find((n) => n.san === 'Bc4')!;
    expect(bc4.comment).toBe('Develops and eyes f7.');
    expect(bc4.children).toHaveLength(2);
  });

  it('extracts text and shapes from comments, dropping engine annotations', () => {
    const tree = buildTree(parseChapters(CARO_STUDY_PGN)[0]!.game, 'black')!;
    expect(tree.nodes[0]!.comment).toBe('Intro to the Advance.');
    expect(tree.nodes[0]!.shapes).toEqual([{ orig: 'c6', dest: 'c5', color: 'green' }]);
    const bf5 = tree.nodes.find((n) => n.san === 'Bf5')!;
    expect(bf5.comment).toBe('Develop the bishop before ...e6.');
    expect(bf5.shapes).toEqual([{ orig: 'f5', dest: undefined, color: 'green' }]);
  });

  it('picks the user moves by colour', () => {
    const black = buildTree(parseChapters(CARO_STUDY_PGN)[0]!.game, 'black')!;
    expect(userMoves(black).every((n) => n.ply % 2 === 0)).toBe(true);
    expect(userMoves(black).map((n) => n.san)).toEqual(['c6', 'd5', 'Bf5', 'e6', 'c5', 'cxd5']);
    const white = buildTree(parseChapters(CARO_STUDY_PGN)[0]!.game, 'white')!;
    expect(userMoves(white).every((n) => n.ply % 2 === 1)).toBe(true);
    expect(userMoves(white).map((n) => n.san)).toEqual(['e4', 'd4', 'e5', 'Nf3', 'Be2', 'dxc5', 'exd5']);
  });

  it('honours custom start positions and colours by side to move', () => {
    const t = treeFromPgn(CUSTOM_START_PGN, 'black')!;
    expect(t.startFen.startsWith('rnbqkbnr/pppppppp/8/8/4P3')).toBe(true);
    expect(t.nodes.map((n) => n.san).slice(1)).toEqual(['c6', 'd4', 'd5']);
    expect(t.nodes[1]!.isUserMove).toBe(true);
    expect(t.nodes[2]!.isUserMove).toBe(false);
  });

  it('flags unsupported variants', () => {
    expect(parseChapters(CRAZYHOUSE_PGN)[0]!.supported).toBe(false);
    expect(parseChapters(SIMPLE_WHITE_PGN)[0]!.supported).toBe(true);
  });

  it('drops illegal branches but keeps the rest', () => {
    const t = treeFromPgn(BROKEN_BRANCH_PGN, 'white')!;
    const sans = t.nodes.map((n) => n.san);
    expect(sans).toContain('Qh5');
    expect(sans).not.toContain('Bxx9');
    expect(sans).toContain('Nc6');
  });

  it('builds lines that start where they diverge', () => {
    const tree = treeFromPgn(SIMPLE_WHITE_PGN, 'white')!;
    const lines = buildLines(tree);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.newFrom).toBe(0);
    expect(lines[1]!.nodes.map((i) => tree.nodes[i]!.san).slice(lines[1]!.newFrom)).toEqual(['Nf6', 'Ng5', 'd5', 'exd5']);
  });

  it('merges chapters into one tree', () => {
    const [a, b] = parseChapters(CARO_STUDY_PGN);
    const m = mergeTrees([buildTree(a!.game, 'black')!, buildTree(b!.game, 'black')!])!;
    const e4 = m.nodes.filter((n) => n.san === 'e4');
    expect(e4).toHaveLength(1);
    expect(m.nodes.find((n) => n.san === 'e4')!.comment).toBe('');
    // exchange line exists in both chapters: only one 3.exd5 node
    expect(m.nodes.filter((n) => n.san === 'exd5')).toHaveLength(1);
    expect(m.nodes.some((n) => n.san === 'c4')).toBe(true);
    // comment from first chapter on the shared exd5 variation node is kept
    expect(m.nodes.find((n) => n.san === 'cxd5')!.comment).toBe('Exchange.');
  });
});
