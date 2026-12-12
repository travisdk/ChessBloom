import { useApp } from './app';
import { Page } from './components';
import { OpeningCard } from './OpeningCard';
import { useCoverageJob } from './extendUi';
import { useAsync } from './hooks';
import type { Color } from '../core/types';

/** Everything the user is learning, always shown in two sections: White and Black. */
export function RepertoirePage() {
  const { repos, settings, t, go, version } = useApp();
  const { data } = useAsync(async () => {
    const now = Date.now();
    const [rows, stats, newToday, coverages] = await Promise.all([repos.openings.list(), repos.openings.stats(now), repos.cards.newStartedToday(now), repos.extend.coverages()]);
    return { rows, stats, newToday, coverages };
  }, [version]);
  useCoverageJob(data?.rows, data?.coverages);
  if (!data) return <main className="page" />;
  const newAllowance = Math.max(0, settings.newPerDay - data.newToday);

  return (
    <Page
      title={t('repertoireTitle')}
      subtitle={t('repertoireSubtitle')}
      actions={
        <>
          <button className="btn" onClick={() => go({ name: 'cleanup' })} data-testid="cleanup-from-repertoire">
            {t('cleanupButton')}
          </button>
          <button className="btn" onClick={() => go({ name: 'build' })} data-testid="build-from-repertoire">
            {t('buildRepertoire')}
          </button>
        </>
      }
    >
      {(['white', 'black'] as Color[]).map((color) => {
        const mine = data.rows.filter((r) => r.color === color);
        return (
          <section key={color} aria-labelledby={`rep-${color}`} data-testid={`rep-${color}`}>
            <h2 id={`rep-${color}`} className="rep-heading">
              <span className={`dot ${color}`} aria-hidden /> {t(color)}
            </h2>
            {mine.length === 0 ? (
              <div className="empty-box" data-testid={`rep-${color}-empty`}>
                <p className="lead">{t(color === 'white' ? 'emptyWhite' : 'emptyBlack')}</p>
                <p className="muted">{t('emptyHint')}</p>
                <button className="btn primary" onClick={() => go({ name: 'home', color })} data-testid={`rep-${color}-find`}>
                  {t(color === 'white' ? 'findWhite' : 'findBlack')}
                </button>
              </div>
            ) : (
              <div className="card-grid mine">
                {mine.map((o) => (
                  <OpeningCard key={o.id} o={o} stats={data.stats.get(o.id)} newAllowance={newAllowance} coverage={data.coverages.get(o.id)?.coverage} removable />
                ))}
              </div>
            )}
          </section>
        );
      })}
    </Page>
  );
}
