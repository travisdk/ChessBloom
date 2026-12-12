import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NAV_ORDER, fitNav } from '../core/navLayout';
import type { NavFit, NavName } from '../core/navLayout';
import type { Route } from './routes';
import { useApp } from './app';

const LABEL: Record<NavName, 'navHome' | 'navRepertoire' | 'navAnalysis' | 'navPlay' | 'navGames' | 'navAdd' | 'navProblems'> = {
  home: 'navHome',
  repertoire: 'navRepertoire',
  analysis: 'navAnalysis',
  play: 'navPlay',
  games: 'navGames',
  add: 'navAdd',
  problems: 'navProblems',
};

/**
 * The menu of the top bar: one line, always. The items that do not fit move into a "More" menu, the least used first.
 * The natural width of each item is measured in a hidden copy, so the choice does not depend on what is drawn.
 */
export function TopNav() {
  const { t, route, go } = useApp();
  const navRef = useRef<HTMLElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<NavFit | undefined>();
  const [open, setOpen] = useState(false);
  const labels = NAV_ORDER.map((n) => t(LABEL[n])).join('|');

  useLayoutEffect(() => {
    const nav = navRef.current;
    const measure = measureRef.current;
    if (!nav || !measure) return;
    const compute = () => {
      const widths: Partial<Record<NavName, number>> = {};
      for (const el of Array.from(measure.querySelectorAll<HTMLElement>('[data-nav]'))) widths[el.dataset.nav as NavName] = el.offsetWidth;
      const more = measure.querySelector<HTMLElement>('[data-nav-more]')?.offsetWidth ?? 0;
      const gap = parseFloat(getComputedStyle(nav).columnGap || '0') || 0;
      const next = fitNav(widths, nav.clientWidth, more, gap);
      setFit((prev) => (prev && prev.visible.join() === next.visible.join() ? prev : next));
    };
    compute();
    const observer = new ResizeObserver(compute);
    observer.observe(nav);
    void document.fonts?.ready.then(compute);
    return () => observer.disconnect();
  }, [labels]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('click', close);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('click', close);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  const item = (name: NavName, extra?: string) => (
    <button key={name} className={`nav-item ${route.name === name ? 'active' : ''} ${extra ?? ''}`} onClick={() => go({ name } as Route)} data-testid={`nav-${name}`}>
      {t(LABEL[name])}
    </button>
  );
  const visible = fit?.visible ?? [...NAV_ORDER];
  const overflow = fit?.overflow ?? [];
  const moreActive = overflow.some((n) => n === route.name);

  return (
    <nav ref={navRef} className={fit ? '' : 'measuring'}>
      {visible.map((n) => item(n))}
      {overflow.length > 0 && (
        <div className="more">
          <button
            className={`nav-item ${moreActive ? 'active' : ''}`}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={(e) => {
              e.stopPropagation();
              setOpen((v) => !v);
            }}
            data-testid="nav-more"
          >
            {t('navMore')} ▾
          </button>
          {open && (
            <div className="more-menu" role="menu" data-testid="nav-more-menu">
              {overflow.map((n) => (
                <button key={n} role="menuitem" className={`nav-item ${route.name === n ? 'active' : ''}`} onClick={() => go({ name: n } as Route)} data-testid={`nav-${n}`}>
                  {t(LABEL[n])}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="nav-measure" ref={measureRef} aria-hidden="true" {...{ inert: true }}>
        {NAV_ORDER.map((n) => (
          <span key={n} className="nav-item" data-nav={n}>
            {t(LABEL[n])}
          </span>
        ))}
        <span className="nav-item" data-nav-more>
          {t('navMore')} ▾
        </span>
      </div>
    </nav>
  );
}
