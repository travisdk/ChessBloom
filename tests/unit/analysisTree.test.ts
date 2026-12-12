import { describe, expect, it } from 'vitest';
import { addBoardMove, addLine, addMove, deleteNode, fensTo, isMainLine, mainLineFrom, newTree, pathTo, promoteToMain, sansTo, treeFromPgn, treeToPgn, validateFen } from '../../src/core/analysisTree';
import { START_FEN } from '../../src/core/chessutil';

const italian = () => addLine(newTree(), 0, ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4']);

describe('analysis tree', () => {
  it('plays moves into a line and numbers nodes in the order they were made', () => {
    const { tree, id } = italian();
    expect(sansTo(tree, id)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4']);
    expect(pathTo(tree, id)).toEqual([1, 2, 3, 4, 5]);
    expect(fensTo(tree, id)).toHaveLength(6);
  });
  it('makes a variation when another move is played from an earlier position, and reuses a move that is already there', () => {
    const base = italian();
    const v = addMove(base.tree, 3, 'f1b5')!; // 3.Bb5 instead of 3.Bc4 after 1.e4 e5 2.Nf3 ... no: from node 3 (after 2.Nf3) black moves; use node 4
    expect(v).toBeUndefined(); // Bb5 is not legal for Black: nothing is added
    const alt = addMove(base.tree, 4, 'f1b5')!;
    expect(alt.tree.nodes[4]!.children).toEqual([5, 6]);
    expect(isMainLine(alt.tree, 5)).toBe(true);
    expect(isMainLine(alt.tree, 6)).toBe(false);
    const again = addMove(alt.tree, 4, 'f1c4')!;
    expect(again.id).toBe(5);
    expect(again.tree.nodes).toHaveLength(alt.tree.nodes.length);
  });
  it('refuses a move that is not legal', () => {
    expect(addMove(newTree(), 0, 'e2e5')).toBeUndefined();
    expect(addBoardMove(newTree(), 0, 'e2', 'e5')).toBeUndefined();
    expect(addBoardMove(newTree(), 0, 'e2', 'e4')?.id).toBe(1);
  });
  it('deletes a move with everything after it, and renumbers', () => {
    const alt = addMove(italian().tree, 4, 'f1b5')!;
    const del = deleteNode(alt.tree, 5); // 3.Bc4 and nothing else (Bb5 gets a new id)
    expect(del.id).toBe(4);
    expect(del.tree.nodes).toHaveLength(6);
    expect(sansTo(del.tree, 5)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5']);
    expect(del.tree.nodes.every((n, i) => n.id === i)).toBe(true);
    const root = deleteNode(del.tree, 0);
    expect(root.tree).toBe(del.tree);
  });
  it('makes a variation the main line all the way back', () => {
    let { tree } = italian();
    tree = addMove(tree, 4, 'f1b5')!.tree; // node 6
    tree = addMove(tree, 1, 'e7e6')!.tree; // 1...e6 as a variation at move one: node 7
    const promoted = promoteToMain(tree, 7);
    expect(mainLineFrom(promoted, 0).map((i) => promoted.nodes[i]!.san).slice(1)).toEqual(['e4', 'e6']);
    const p2 = promoteToMain(tree, 6);
    expect(p2.nodes[4]!.children[0]).toBe(6);
    expect(isMainLine(p2, 6)).toBe(true);
  });
  it('writes PGN with variations and reads it back the same', () => {
    let { tree } = italian();
    tree = addMove(tree, 4, 'f1b5')!.tree;
    tree = addMove(tree, 1, 'c7c5')!.tree;
    const pgn = treeToPgn(tree);
    expect(pgn).toContain('1. e4 e5 ( 1... c5 )');
    expect(pgn).toContain('( 3. Bb5 )');
    const back = treeFromPgn(pgn)!;
    expect(treeToPgn(back)).toBe(pgn);
    expect(back.nodes).toHaveLength(tree.nodes.length);
  });
  it('keeps a starting position that is not the usual one, in the PGN and back', () => {
    const fen = '8/8/8/4k3/8/8/4P3/4K3 w - - 0 1';
    const tree = addLine(newTree(fen), 0, ['e2e4']).tree;
    const pgn = treeToPgn(tree);
    expect(pgn).toContain('[FEN "8/8/8/4k3/8/8/4P3/4K3 w - - 0 1"]');
    expect(pgn).toContain('[SetUp "1"]');
    expect(treeFromPgn(pgn)!.startFen).toBe(fen);
  });
  it('reads pasted PGN with comments and tags, and rejects text that is no game', () => {
    const t = treeFromPgn('[Event "x"]\n\n1. d4 {a comment} d5 2. c4 (2. Nf3) e6 *')!;
    expect(sansTo(t, mainLineFrom(t, 0).at(-1)!)).toEqual(['d4', 'd5', 'c4', 'e6']);
    expect(treeFromPgn('hello there')).toBeUndefined();
    expect(treeFromPgn('')).toBeUndefined();
  });
});

describe('FEN validation', () => {
  it('accepts a full FEN and a position without the counters', () => {
    expect(validateFen(START_FEN)).toEqual({ ok: true, fen: START_FEN });
    const short = validateFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -');
    expect(short.ok && short.fen).toBe(START_FEN);
    const rowsOnly = validateFen('8/8/8/4k3/8/8/4P3/4K3');
    expect(rowsOnly.ok).toBe(true);
  });
  it('says what is wrong with a position that cannot be used', () => {
    expect(validateFen('   ')).toEqual({ ok: false, reason: 'empty' });
    expect(validateFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP w KQkq - 0 1')).toEqual({ ok: false, reason: 'syntax' });
    expect(validateFen('8/8/8/8/8/8/8/4K3 w - - 0 1')).toEqual({ ok: false, reason: 'illegal' }); // no black king
    expect(validateFen('hello world')).toMatchObject({ ok: false });
  });
});
