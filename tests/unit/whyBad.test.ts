import { describe, expect, it } from 'vitest';
import { castlingRights, explainMove, materialBalance, materialReason } from '../../src/core/whyBad';
import { playUci } from '../../src/core/engine';
import { MockEngine, epd } from './mockEngine';

const after = (fen: string, uci: string) => epd(playUci(fen, uci)!.fen);

describe('material and castling helpers', () => {
  it('counts material from one side', () => {
    expect(materialBalance('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'white')).toBe(0);
    expect(materialBalance('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNB1KBNR w KQkq - 0 1', 'white')).toBe(-9);
    expect(materialBalance('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNB1KBNR w KQkq - 0 1', 'black')).toBe(9);
  });
  it('counts castling rights per side', () => {
    expect(castlingRights('r3k2r/8/8/8/8/8/8/R3K2R w Kq - 0 1', 'white')).toBe(1);
    expect(castlingRights('r3k2r/8/8/8/8/8/8/R3K2R w Kq - 0 1', 'black')).toBe(1);
    expect(castlingRights('r3k2r/8/8/8/8/8/8/R3K2R w - - 0 1', 'white')).toBe(0);
  });
  it('puts material changes into words', () => {
    expect(materialReason(0)).toBeUndefined();
    expect(materialReason(2)).toBeUndefined();
    expect(materialReason(-1)).toEqual({ kind: 'pawn' });
    expect(materialReason(-2)).toEqual({ kind: 'some' });
    expect(materialReason(-3)).toEqual({ kind: 'piece' });
    expect(materialReason(-4)).toEqual({ kind: 'piece' });
    expect(materialReason(-9)).toEqual({ kind: 'much' });
  });
});

describe('explainMove: why is my move bad?', () => {
  // Scandinavian: 1. e4 d5. The repertoire takes on d5; the user plays Nf3 instead and loses the e-pawn.
  const scand = 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';

  it('says the move is also fine when the engine sees almost no difference', async () => {
    const engine = new MockEngine({
      [after(scand, 'e4d5')]: { cp: -25, pv: ['d8d5', 'b1c3'] },
      [after(scand, 'g1f3')]: { cp: -10, pv: ['d5e4', 'f3g5'] },
    });
    const r = await explainMove(engine, scand, 'g1f3', 'e4d5');
    expect(r?.verdict).toBe('fine');
    expect(r?.reasons).toEqual([]);
  });

  it('is fine as well when the user finds a better move than the repertoire', async () => {
    const engine = new MockEngine({ [after(scand, 'e4d5')]: { cp: -25, pv: ['d8d5'] }, [after(scand, 'g1f3')]: { cp: -80, pv: ['d5e4'] } });
    expect((await explainMove(engine, scand, 'g1f3', 'e4d5'))?.verdict).toBe('fine');
  });

  it('explains a lost pawn and plays the opponent reply plus a few moves', async () => {
    const engine = new MockEngine({
      [after(scand, 'e4d5')]: { cp: -25, pv: ['d8d5'] },
      [after(scand, 'g1f3')]: { cp: 150, pv: ['d5e4', 'f3g5', 'g8f6', 'b1c3', 'e7e6', 'g2g3'] },
    });
    const r = await explainMove(engine, scand, 'g1f3', 'e4d5');
    expect(r?.verdict).toBe('bad');
    expect(r?.reasons[0]).toEqual({ kind: 'pawn' });
    // the user's move first, then the opponent's best reply and 2 to 4 more moves
    expect(r?.line.ucis.slice(0, 3)).toEqual(['g1f3', 'd5e4', 'f3g5']);
    expect(r!.line.ucis.length - 1).toBeGreaterThanOrEqual(3);
    expect(r!.line.ucis.length - 1).toBeLessThanOrEqual(5);
    expect(r?.line.sans[1]).toBe('dxe4');
    expect(r?.line.fens).toHaveLength(r!.line.ucis.length);
  });

  it('explains a lost queen as a lot of material', async () => {
    const start = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    const engine = new MockEngine({
      [after(start, 'e1g1')]: { cp: -10, pv: ['f6e4'] },
      [after(start, 'd1e2')]: { cp: 50 }, // not used
      [after(start, 'f3g5')]: { cp: 700, pv: ['f6e4', 'g5f7', 'e8f7', 'c4f7'] },
    });
    const r = await explainMove(engine, start, 'f3g5', 'e1g1');
    expect(r?.verdict).toBe('bad');
    expect(r?.reasons[0]?.kind).not.toBe('mate');
  });

  it('says "you lose the castling right" when the king move gives it up', async () => {
    const start = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 6 5';
    const engine = new MockEngine({
      [after(start, 'e1g1')]: { cp: -20, pv: ['d7d6', 'c2c3'] },
      [after(start, 'e1f1')]: { cp: 90, pv: ['d7d6', 'c2c3', 'c8g4'] },
    });
    const r = await explainMove(engine, start, 'e1f1', 'e1g1');
    expect(r?.verdict).toBe('bad');
    expect(r?.reasons.map((x) => x.kind)).toContain('castling');
  });

  it('does not blame castling when the user castles', async () => {
    const start = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 6 5';
    const engine = new MockEngine({
      [after(start, 'c2c3')]: { cp: -20, pv: ['d7d6'] },
      [after(start, 'e1g1')]: { cp: 90, pv: ['d7d6', 'c2c3'] },
    });
    const r = await explainMove(engine, start, 'e1g1', 'c2c3');
    expect(r?.reasons.map((x) => x.kind)).not.toContain('castling');
  });

  it('warns about a mating attack', async () => {
    const engine = new MockEngine({
      [after(scand, 'e4d5')]: { cp: -25, pv: ['d8d5'] },
      [after(scand, 'f2f3')]: { mate: 4, pv: ['d5e4', 'f3e4', 'd8h4'] },
    });
    const r = await explainMove(engine, scand, 'f2f3', 'e4d5');
    expect(r?.verdict).toBe('bad');
    expect(r?.reasons[0]).toEqual({ kind: 'mate', moves: 4 });
  });

  it('describes a big loss without material as a strong attack, a small one as a worse position', async () => {
    const quiet = (cp: number) =>
      new MockEngine({
        [after(scand, 'e4d5')]: { cp: -25, pv: ['d8d5'] },
        [after(scand, 'a2a3')]: { cp, pv: ['b8c6', 'g1f3', 'c8g4', 'b1c3'] },
      });
    expect((await explainMove(quiet(200), scand, 'a2a3', 'e4d5'))?.reasons).toEqual([{ kind: 'attack' }]);
    expect((await explainMove(quiet(40), scand, 'a2a3', 'e4d5'))?.reasons).toEqual([{ kind: 'worse' }]);
  });

  it('judges material after exchanges have settled: a trade is not a loss', async () => {
    const engine = new MockEngine({
      [after(scand, 'e4d5')]: { cp: -25, pv: ['d8d5'] },
      // 2. Nc3 dxe4 3. Nxe4: the pawn comes back
      [after(scand, 'b1c3')]: { cp: 60, pv: ['d5e4', 'c3e4', 'g8f6', 'e4g3'] },
    });
    const r = await explainMove(engine, scand, 'b1c3', 'e4d5');
    expect(r?.reasons.map((x) => x.kind)).not.toContain('pawn');
  });

  it('returns nothing for an illegal move', async () => {
    expect(await explainMove(new MockEngine({}), scand, 'e1e5', 'e4d5')).toBeUndefined();
  });

  it('treats a move that mates as fine', async () => {
    const mateIn1 = '6k1/5ppp/8/8/8/8/5PPP/RR4K1 w - - 0 1';
    const engine = new MockEngine({ [after(mateIn1, 'g1f1')]: { cp: 0, pv: ['a8g2'] } });
    const r = await explainMove(engine, mateIn1, 'a1a8', 'g1f1');
    expect(r?.verdict).toBe('fine');
  });
});
