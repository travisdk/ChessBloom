import { useEffect, useState } from 'react';
import type { EngineLine } from '../core/engine';
import { useApp } from './app';
import { usePageShown } from './keepAlive';

export const LIVE_DEPTH = 18;
export const LIVE_LINES = 3;
export const LIVE_DEBOUNCE_MS = 200;

/** True while the app is in the foreground and this page is the one on screen. */
export function useVisible(): boolean {
  const shown = usePageShown();
  const [visible, setVisible] = useState(() => !document.hidden);
  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible && shown;
}

export interface Live {
  lines: EngineLine[];
  /** Depth reached by the best line. */
  depth: number;
  status: 'off' | 'thinking' | 'done' | 'error';
}

/**
 * The best lines in a position, updated as the engine searches deeper. Runs as background work: it stops when
 * the position changes, the switch is turned off, the app goes to the background or the page is left, so it
 * never uses the processor without someone looking.
 */
export function useLiveAnalysis(fen: string, enabled: boolean, lines = LIVE_LINES): Live {
  const { engine } = useApp();
  const visible = useVisible();
  const [state, setState] = useState<Live & { fen: string }>({ lines: [], depth: 0, status: 'off', fen });
  const active = enabled && visible;
  useEffect(() => {
    if (!active) {
      setState({ lines: [], depth: 0, status: 'off', fen });
      return;
    }
    let alive = true;
    setState({ lines: [], depth: 0, status: 'thinking', fen });
    const timer = setTimeout(() => {
      engine
        .analyse(fen, {
          depth: LIVE_DEPTH,
          multipv: lines,
          background: true,
          onInfo: (ls) => alive && setState({ lines: ls, depth: ls[0]?.depth ?? 0, status: 'thinking', fen }),
        })
        .then((a) => alive && setState({ lines: a.lines, depth: a.lines[0]?.depth ?? 0, status: 'done', fen }))
        .catch(() => alive && setState((s) => ({ ...s, status: 'error' })));
    }, LIVE_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
      engine.stop();
    };
  }, [fen, active, engine, lines]);
  // never show lines of another position than the one on the board
  return state.fen === fen ? state : { lines: [], depth: 0, status: active ? 'thinking' : 'off' };
}
