import type { OpeningStats, UserOpeningRow } from '../data/repositories';
import { useApp } from './app';
import { ProgressBar } from './components';
import { isLowCoverage } from './extendUi';
import { RemoveOpening } from './RemoveOpening';

/** One of the user's openings, with progress and a Learn / Train button. */
export function OpeningCard({ o, stats, newAllowance, coverage, removable }: { o: UserOpeningRow; stats?: OpeningStats; newAllowance: number; coverage?: number; removable?: boolean }) {
  const { t, go } = useApp();
  const trainable = (stats?.dueToday ?? 0) + Math.min(stats?.newCards ?? 0, newAllowance);
  return (
    <div className="card opening-card" data-testid="opening-card">
      <button className="card-main" onClick={() => go({ name: 'opening', id: o.id })} aria-label={o.name}>
        <div className="card-title">
          <span className={`dot ${o.color}`} title={o.color === 'white' ? t('asWhite') : t('asBlack')} />
          {o.name}
        </div>
        {o.author && <div className="card-sub">{t('by', { author: o.author })}</div>}
        {isLowCoverage(coverage) && (
          <div className="badge-extend" data-testid="can-extend">
            {t('canExtend')}
          </div>
        )}
        <ProgressBar value={stats && stats.totalMoves ? stats.memorised / stats.totalMoves : 0} label={t('progress')} />
        <div className="card-meta">
          <span>{t('movesLearned', { a: stats?.learned ?? 0, b: stats?.totalMoves ?? 0 })}</span>
          <span className={trainable ? 'due' : 'muted'}>{t('dueCount', { n: trainable })}</span>
        </div>
      </button>
      <div className="card-actions">
        {(stats?.learned ?? 0) === 0 ? (
          <button className="btn primary" onClick={() => go({ name: 'learn', id: o.id })}>
            {t('learn')}
          </button>
        ) : (
          <button className="btn primary" onClick={() => go({ name: 'drill', ids: [o.id], practice: trainable === 0 })}>
            {t('train')}
          </button>
        )}
        {removable && <RemoveOpening id={o.id} />}
      </div>
    </div>
  );
}
