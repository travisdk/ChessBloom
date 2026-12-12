import type { ReactNode } from 'react';
import { recognizeAlong } from '../core/catalog';
import type { CatalogOpening } from '../core/types';
import { openExternal } from '../data/http';
import { useApp } from './app';
import { Board } from './Board';

/** The wastebasket on the buttons that delete something. The button names itself with aria-label and title. */
export function TrashIcon() {
  return (
    <svg className="trash-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m3 0-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m5 5v6m4-6v6" />
    </svg>
  );
}

export function ExternalLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a
      href={href}
      className={className ?? 'link'}
      onClick={(e) => {
        e.preventDefault();
        void openExternal(href);
      }}
    >
      {children}
    </a>
  );
}

export function ProgressBar({ value, label }: { value: number; label?: string }) {
  const pct = Math.max(0, Math.min(1, value));
  return (
    <div className="progress" role="progressbar" aria-valuenow={Math.round(pct * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className="progress-fill" style={{ width: `${pct * 100}%` }} />
    </div>
  );
}

/** "You are in: Caro-Kann Defense: Advance Variation (B12)" for the current position(s). */
export function YouAreIn({ fens, opening }: { fens?: string[]; opening?: CatalogOpening }) {
  const { catalog, t } = useApp();
  const found = opening ?? (fens ? recognizeAlong(catalog, fens) : undefined);
  return (
    <div className="you-are-in" data-testid="you-are-in">
      <span className="label">{t('youAreIn')}</span>
      <span className="name">{found ? found.name : t('outOfBook')}</span>
      {found && <span className="eco">{found.eco}</span>}
    </div>
  );
}

export function MiniBoard({ fen, orientation }: { fen: string; orientation: 'white' | 'black' }) {
  return <Board fen={fen} orientation={orientation} mini className="mini" />;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function Page({ title, subtitle, children, actions }: { title: string; subtitle?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <main className="page">
      <header className="page-head">
        <div>
          <h1>{title}</h1>
          {subtitle && <div className="subtitle">{subtitle}</div>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </header>
      {children}
    </main>
  );
}
