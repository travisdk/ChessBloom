import { Fragment, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useApp } from './app';
import { usePageShown } from './keepAlive';

/**
 * For a page that works on a copy of openings (a lesson, a training session, building on a line): it stays as it was
 * left, unless one of those openings was changed or removed elsewhere in the meantime. Then it starts again, so it
 * never goes on with moves that are no longer there. `ids` left out means all openings.
 */
export function Fresh({ ids, children }: { ids?: number[]; children: ReactNode }) {
  const { repos } = useApp();
  const shown = usePageShown();
  const [generation, setGeneration] = useState(0);
  /** The openings as they were when the page was left. */
  const left = useRef<Promise<Map<number, string>> | undefined>(undefined);
  const wanted = ids?.join(',');

  useEffect(() => {
    if (!shown) return;
    let alive = true;
    const read = async () => {
      const out = new Map<number, string>();
      for (const row of await repos.openings.list()) {
        if (wanted !== undefined && !wanted.split(',').includes(String(row.id))) continue;
        out.set(row.id, JSON.stringify([row.color, (await repos.openings.getTree(row.id, row.color))?.nodes]));
      }
      return out;
    };
    const before = left.current;
    if (before) {
      void Promise.all([before, read()]).then(([then, now]) => {
        // openings added since do not touch what the page is doing
        if (alive && [...then].some(([id, was]) => now.get(id) !== was)) setGeneration((g) => g + 1);
      });
    }
    return () => {
      alive = false;
      left.current = read();
    };
  }, [shown, wanted, repos]);

  return <Fragment key={generation}>{children}</Fragment>;
}
