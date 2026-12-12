import { describe, expect, it } from 'vitest';
import { layoutMoves, pairMoves, splitColumns } from '../../src/core/moveRows';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const BLACK_START = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
const moves = (n: number) => Array.from({ length: n }, (_, i) => `m${i + 1}`);

describe('pairMoves', () => {
  it('no moves: no rows', () => {
    expect(pairMoves([], START)).toEqual([]);
  });
  it('only White’s first move: a row with an empty Black cell', () => {
    expect(pairMoves(['d4'], START)).toEqual([{ no: 1, white: 'd4', black: null }]);
  });
  it('an odd number of half-moves ends on White, an even one on Black', () => {
    const odd = pairMoves(['d4', 'd5', 'Nc3'], START);
    expect(odd).toEqual([
      { no: 1, white: 'd4', black: 'd5' },
      { no: 2, white: 'Nc3', black: null },
    ]);
    const even = pairMoves(['d4', 'd5', 'Nc3', 'e6'], START);
    expect(even[1]).toEqual({ no: 2, white: 'Nc3', black: 'e6' });
    expect(even).toHaveLength(2);
  });
  it('a game that starts with Black’s move: the first row has an empty White cell and the number is kept', () => {
    expect(pairMoves(['e5', 'Nf3'], BLACK_START)).toEqual([
      { no: 1, white: null, black: 'e5' },
      { no: 2, white: 'Nf3', black: null },
    ]);
  });
  it('starts the numbering from the move number of the start position', () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 7';
    expect(pairMoves(['d4', 'd5'], fen)).toEqual([{ no: 7, white: 'd4', black: 'd5' }]);
  });
  it('keeps the cells as they are (a cell can be any content)', () => {
    const cells = [{ id: 1 }, { id: 2 }];
    expect(pairMoves(cells, START)[0]).toEqual({ no: 1, white: cells[0], black: cells[1] });
  });
});

describe('layoutMoves', () => {
  const base = { rowPx: 32, colPx: 240, gapPx: 12 };
  it('an empty list has no columns', () => {
    expect(layoutMoves({ ...base, rows: 0, width: 500, height: 300 })).toEqual({ perColumn: 0, columns: 1, scrolls: false });
  });
  it('a short list is one column, as tall as it needs', () => {
    expect(layoutMoves({ ...base, rows: 5, width: 500, height: 400 })).toEqual({ perColumn: 5, columns: 1, scrolls: false });
  });
  it('fills down to the height before a second column starts', () => {
    // 400 px high = 12 rows; 20 rows need two columns: 12 + 8
    expect(layoutMoves({ ...base, rows: 20, width: 600, height: 400 })).toEqual({ perColumn: 12, columns: 2, scrolls: false });
  });
  it('uses a third column when the width allows it', () => {
    // three columns need 3*240 + 2*12 = 744 px
    expect(layoutMoves({ ...base, rows: 40, width: 760, height: 400 })).toEqual({ perColumn: 14, columns: 3, scrolls: true }); // 4 needed, only 3 fit: they scroll
    expect(layoutMoves({ ...base, rows: 30, width: 760, height: 400 })).toEqual({ perColumn: 12, columns: 3, scrolls: false });
  });
  it('scrolls when the rows do not fit the width', () => {
    const l = layoutMoves({ ...base, rows: 80, width: 300, height: 400 });
    expect(l.scrolls).toBe(true);
    expect(l.columns).toBe(1);
    expect(l.perColumn).toBe(80);
  });
  it('without a known height it is one column (no height to fill)', () => {
    expect(layoutMoves({ ...base, rows: 80, width: 900, height: undefined })).toEqual({ perColumn: 80, columns: 1, scrolls: false });
  });
  it('never has fewer than one row per column', () => {
    expect(layoutMoves({ ...base, rows: 3, width: 900, height: 10 })).toEqual({ perColumn: 1, columns: 3, scrolls: false });
  });
});

describe('splitColumns', () => {
  it('cuts the rows into the column groups in order, the last one shorter', () => {
    const cols = splitColumns(moves(20), layoutMoves({ rowPx: 32, colPx: 240, gapPx: 12, rows: 20, width: 600, height: 400 }));
    expect(cols).toHaveLength(2);
    expect(cols[0]).toHaveLength(12);
    expect(cols[1]).toEqual(moves(20).slice(12));
  });
  it('gives no columns for no rows', () => {
    expect(splitColumns([], { perColumn: 0, columns: 1, scrolls: false })).toEqual([]);
  });
  it('a scrolling list keeps every row, in order', () => {
    const rows = moves(80);
    const cols = splitColumns(rows, layoutMoves({ rowPx: 32, colPx: 240, gapPx: 12, rows: 80, width: 300, height: 400 }));
    expect(cols.flat()).toEqual(rows);
  });
});
