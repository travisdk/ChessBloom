import { describe, expect, it } from 'vitest';
import { moverOf, sanSegments } from '../../src/core/figurines';

const text = (san: string, notation: 'letters' | 'symbols') =>
  sanSegments(san, notation)
    .map((s) => ('symbol' in s ? s.symbol : s.text))
    .join('');

describe('sanSegments', () => {
  it('letters: the move is one plain text segment', () => {
    expect(sanSegments('Nf3', 'letters')).toEqual([{ text: 'Nf3' }]);
    expect(text('Qxd5+', 'letters')).toBe('Qxd5+');
  });
  it('symbols: the leading piece letter becomes a symbol, the rest stays text', () => {
    expect(sanSegments('Nf3', 'symbols')).toEqual([{ symbol: '♞︎' }, { text: 'f3' }]);
    expect(sanSegments('Qxd5+', 'symbols')).toEqual([{ symbol: '♛︎' }, { text: 'xd5+' }]);
    expect(sanSegments('Kg1', 'symbols')[0]).toEqual({ symbol: '♚︎' });
  });
  it('symbols: the same symbol for both sides (the colour comes from the chip)', () => {
    expect(text('Bb5', 'symbols')).toBe('♝︎b5');
  });
  it('pawn moves and captures without a letter are unchanged', () => {
    expect(text('e4', 'symbols')).toBe('e4');
    expect(text('exd5', 'symbols')).toBe('exd5');
  });
  it('a promotion piece becomes a symbol too', () => {
    expect(text('e8=Q+', 'symbols')).toBe('e8=♛︎+');
  });
  it('castling is unchanged', () => {
    expect(text('O-O-O', 'symbols')).toBe('O-O-O');
  });
});

describe('moverOf', () => {
  it('the side that moved is the opposite of the side to move after the move', () => {
    // after 1. e4 it is Black to move, so White moved
    expect(moverOf('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1')).toBe('white');
    expect(moverOf('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2')).toBe('black');
  });
});
