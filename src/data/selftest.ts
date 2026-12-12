import { UciEngine, playUci } from '../core/engine';
import { WorkerTransport } from './stockfishWorker';

const MATE_IN_ONE = '6k1/5ppp/8/8/8/8/5PPP/RR4K1 w - - 0 1';

/**
 * `chessbloom --engine-selftest` (desktop app only): run the bundled engine on a mate in one, report, exit.
 * Returns true when it took over (the process exits afterwards).
 */
export async function runEngineSelftestIfRequested(): Promise<boolean> {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke: (cmd: string, args?: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__;
  if (!internals) return false;
  if (!(await internals.invoke('selftest_requested'))) return false;
  const started = performance.now();
  let ok = false;
  let report: string;
  try {
    const engine = new UciEngine(new WorkerTransport());
    const a = await engine.analyse(MATE_IN_ONE, { depth: 8 });
    const best = a.lines[0];
    ok = best?.score.mate === 1 && !!best && !!playUci(MATE_IN_ONE, best.move);
    report = `bestmove=${best?.move} mate=${best?.score.mate} ms=${Math.round(performance.now() - started)} crossOriginIsolated=${String(window.crossOriginIsolated)} sab=${typeof SharedArrayBuffer} ua=${navigator.userAgent}`;
    engine.dispose();
  } catch (e) {
    report = `error=${e instanceof Error ? e.message : String(e)} ua=${navigator.userAgent}`;
  }
  await internals.invoke('selftest_done', { ok, report });
  return true;
}
