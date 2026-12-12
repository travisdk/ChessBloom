import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface PageHandle {
  /** The page is the one on screen. */
  shown: boolean;
  /** The page has finished: drop it once it is left (or keep it after all). */
  setDone(done: boolean): void;
}

const PageContext = createContext<PageHandle>({ shown: true, setDone: () => undefined });

/** False while the page is kept in the background: shortcuts, clocks and the engine pause then. */
export const usePageShown = () => useContext(PageContext).shown;

/** For an action that ends what the page was for (saved, imported): the next visit starts afresh. */
export function useClosePage() {
  const { setDone } = useContext(PageContext);
  return () => setDone(true);
}

/** The same for a page that shows an end state, such as a finished training session. */
export function useCloseWhenLeft(done: boolean) {
  const { setDone } = useContext(PageContext);
  useEffect(() => {
    if (done) setDone(true);
  }, [done, setDone]);
}

/**
 * One page. It is drawn into an element of its own, which is taken out of the document while another page is shown: its
 * state, its form fields and any work under way stay as they are, and nothing of it can be seen or clicked.
 */
export function PageSlot({ shown, onDone, scroll, children }: { shown: boolean; onDone(done: boolean): void; scroll: number; children: ReactNode }) {
  const [element] = useState(() => {
    const div = document.createElement('div');
    div.className = 'page-slot';
    return div;
  });
  const host = useRef<HTMLDivElement>(null);
  // drawn only once the element is in place, so what measures itself on the first draw gets real sizes
  const [placed, setPlaced] = useState(false);
  const done = useRef(onDone);
  done.current = onDone;
  const [setDone] = useState(() => (value: boolean) => done.current(value));

  useLayoutEffect(() => {
    if (!shown) return;
    host.current?.appendChild(element);
    setPlaced(true);
    window.scrollTo?.(0, scroll);
    return () => element.remove();
    // the position is applied when the page is put on screen, not while it is there
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, element]);

  return (
    <div ref={host} className="page-host">
      {placed && createPortal(<PageContext.Provider value={{ shown, setDone }}>{children}</PageContext.Provider>, element)}
    </div>
  );
}
