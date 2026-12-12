import type { AnalyseOptions, Analysis, Engine, EngineLine, EngineScore } from '../../src/core/engine';

export const epd = (fen: string) => fen.split(' ').slice(0, 4).join(' ');

export interface Canned {
  /** Score for the side to move in that position. */
  cp?: number;
  mate?: number;
  /** Variation in UCI. */
  pv?: string[];
}

/** A stand-in for the engine: answers from a table keyed by position (first four FEN fields). */
export class MockEngine implements Engine {
  calls: { fen: string; opts?: AnalyseOptions }[] = [];
  constructor(
    private readonly table: Record<string, Canned>,
    private readonly fallback: Canned = { cp: 0, pv: [] },
  ) {}
  async analyse(fen: string, opts?: AnalyseOptions): Promise<Analysis> {
    this.calls.push({ fen, opts });
    const c = this.table[epd(fen)] ?? this.fallback;
    const score: EngineScore = c.mate !== undefined ? { mate: c.mate } : { cp: c.cp ?? 0 };
    const pv = c.pv ?? [];
    const lines: EngineLine[] = pv.length ? [{ move: pv[0]!, score, pv, depth: opts?.depth ?? 10, rank: 1 }] : [];
    return { lines };
  }
  stop() {}
  dispose() {}
}
