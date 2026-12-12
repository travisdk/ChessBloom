import { useEffect, useState } from 'react';
import { whiteScore, whiteShare } from '../core/engine';
import { useApp } from './app';
import { usePageShown } from './keepAlive';

const EVAL_DEPTH = 12;
const EVAL_DEBOUNCE_MS = 200;

/** A thin bar next to the board: the white part grows when White is better. No numbers. */
export function EvalBar({ fen, orientation }: { fen: string; orientation: 'white' | 'black' }) {
  const { engine, t } = useApp();
  const [share, setShare] = useState<number | undefined>();
  const shown = usePageShown();
  useEffect(() => {
    if (!shown) return; // the engine works for the page on screen only
    let alive = true;
    const timer = setTimeout(() => {
      engine.stop();
      engine
        .analyse(fen, { depth: EVAL_DEPTH })
        .then((a) => {
          if (!alive) return;
          const line = a.lines[0];
          if (!line) return setShare(fen.split(' ')[1] === 'b' ? 1 : 0); // no moves: the side to move is mated (or it is a draw)
          setShare(whiteShare(whiteScore(fen, line.score)));
        })
        .catch(() => alive && setShare(undefined));
    }, EVAL_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [fen, engine, shown]);
  return <EvalBarView share={share} orientation={orientation} label={share === undefined ? undefined : share > 0.58 ? t('evalWhite') : share < 0.42 ? t('evalBlack') : t('evalEqual')} />;
}

/** The bar itself: `share` is White's part, 0..1 (undefined while nothing is known). */
export function EvalBarView({ share, orientation, label }: { share: number | undefined; orientation: 'white' | 'black'; label?: string }) {
  if (share === undefined) return <div className="eval-bar pending" aria-hidden />;
  return (
    <div className={`eval-bar ${orientation}`} role="img" aria-label={label} title={label} data-testid="eval-bar" data-share={share.toFixed(2)}>
      <div className="eval-white" style={{ height: `${share * 100}%` }} />
    </div>
  );
}
