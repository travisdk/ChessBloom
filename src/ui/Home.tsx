import { useState } from 'react';
import { resolveFeatured } from '../core/featured';
import { pathKey, suggestColor } from '../core/catalog';
import { tacticsQuota } from '../core/puzzle';
import { todayPlan } from '../core/dailyPlan';
import { searchCatalog } from '../core/search';
import { featuredEntries } from '../core/featured';
import type { Color } from '../core/types';
import { useApp } from './app';
import { MiniBoard } from './components';
import { isLowCoverage, useCoverageJob } from './extendUi';
import { useAsync } from './hooks';

interface CatalogCard {
  title: string;
  blurb?: string;
  path: string[];
  fen: string;
  color: Color;
}

export function Home() {
  const { repos, catalog, settings, t, go, version, route } = useApp();
  const filter = route.name === 'home' ? route.color : undefined;
  const [query, setQuery] = useState('');

  const { data } = useAsync(async () => {
    const now = Date.now();
    const [rows, stats, newToday, problems, dueTactics, tacticsDone, coverages] = await Promise.all([
      repos.openings.list(),
      repos.openings.stats(now),
      repos.cards.newStartedToday(now),
      repos.cards.problemCount(),
      repos.puzzles.dueCount(now),
      repos.puzzles.reviewsToday(now),
      repos.extend.coverages(),
    ]);
    return { rows, stats, newToday, problems, dueTactics, tacticsDone, coverages };
  }, [version]);

  const boost = new Set(featuredEntries.map((e) => pathKey(e.path)));
  const hits = (query.trim().length >= 2 ? searchCatalog(catalog, query, filter ? 40 : 10, boost) : []).filter(
    (h) => !filter || suggestColor(h.group.opening) === filter,
  );

  // The suggested openings. Filtered by colour, the curated ones come first and the biggest families fill up.
  const cards: CatalogCard[] = resolveFeatured(catalog)
    .filter((f) => !filter || f.color === filter)
    .map((f) => ({ title: f.title, blurb: f.blurb, path: f.path, fen: f.group.opening.fen, color: f.color }));
  if (filter) {
    const have = new Set(cards.map((c) => pathKey(c.path)));
    for (const g of catalog.families) {
      if (cards.length >= 16) break;
      if (have.has(g.key) || suggestColor(g.opening) !== filter) continue;
      cards.push({ title: g.title, path: g.path, fen: g.opening.fen, color: filter });
    }
  }

  let due = 0;
  let fresh = 0;
  let learned = 0;
  for (const s of data?.stats.values() ?? []) {
    due += s.dueToday;
    fresh += s.newCards;
    learned += s.learned;
  }
  const tactics = tacticsQuota(data?.dueTactics ?? 0, data?.tacticsDone ?? 0, settings.tacticsPerDay);
  const plan = todayPlan({ dueToday: due, newCards: fresh, newPerDay: settings.newPerDay, newDoneToday: data?.newToday ?? 0, tactics });
  const todays = plan.total;
  // with nothing due, Start still trains: extra practice of what has been learned
  const practice = plan.done && learned > 0;
  const hasOpenings = (data?.rows.length ?? 0) > 0;
  const showTrain = hasOpenings || tactics > 0;
  const white = data?.rows.filter((r) => r.color === 'white').length ?? 0;
  const black = data?.rows.filter((r) => r.color === 'black').length ?? 0;

  const explore = (
    <section className="explore" aria-labelledby="explore-h">
      <h2 id="explore-h">{hasOpenings ? t('exploreMore') : t('pickOpening')}</h2>
      {filter && (
        <p className="filter-chip" data-testid="colour-filter">
          {t('filterShowing', { color: t(filter === 'white' ? 'whiteLc' : 'blackLc') })}{' '}
          <button className="link-button" onClick={() => go({ name: 'home' })} data-testid="filter-clear">
            {t('filterClear')}
          </button>
        </p>
      )}
      <div className="search">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('searchPlaceholder')}
          aria-label={t('searchPlaceholder')}
          data-testid="search"
          autoFocus={!hasOpenings && data !== undefined && !filter}
        />
        {query.trim().length >= 2 && (
          <ul className="search-results" data-testid="search-results">
            {hits.length === 0 && <li className="muted">{t('noResults')}</li>}
            {hits.map((h) => (
              <li key={h.group.key}>
                <button className="result" onClick={() => go({ name: 'group', path: h.group.path })}>
                  <span>{h.group.title}</span>
                  <span className="eco">{h.group.opening.eco}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="card-grid featured" data-testid="featured">
        {cards.map((f) => (
          <button key={f.title} className="card family-card" onClick={() => go({ name: 'group', path: f.path })}>
            <MiniBoard fen={f.fen} orientation={f.color} />
            <div className="card-body">
              <div className="card-title">{f.title}</div>
              {f.blurb && <div className="card-sub">{f.blurb}</div>}
              <span className={`pill ${f.color}`}>{f.color === 'white' ? t('typicalWhite') : t('typicalBlack')}</span>
            </div>
          </button>
        ))}
      </div>
      <p className="addlink">
        <button className="link-button" onClick={() => go({ name: 'add', kind: 'repertoire' })}>
          {t('addYourOwn')}
        </button>
      </p>
    </section>
  );

  useCoverageJob(data?.rows, data?.coverages);
  if (data === undefined) return <main className="page" />;
  const extendable = data.rows.filter((r) => isLowCoverage(data.coverages.get(r.id)?.coverage)).length;

  return (
    <main className="page">
      <h1 className="hero-title">{t('homeTitle')}</h1>
      {showTrain ? (
        <section className="train-hero" aria-label={t('repertoireBoxTitle')} data-testid="repertoire-box">
          <div>
            <h2 className="plan-title">{t('todayTitle')}</h2>
            <div className="big-number" data-testid="today-count">
              {todays}
            </div>
            <div className="muted">{todays === 1 ? t('moveToday') : t('movesToday')}</div>
            <ul className="plan-list" data-testid="today-plan">
              <li data-testid="plan-reviews">
                <strong>{plan.reviews}</strong> {t('planReviews')}
              </li>
              <li data-testid="plan-new">
                <strong>{plan.newMoves}</strong> {t('planNew')}
              </li>
              {plan.tactics > 0 && (
                <li data-testid="plan-tactics">
                  <strong>{plan.tactics}</strong> {t('planTactics')}
                </li>
              )}
            </ul>
          </div>
          {plan.done && (
            <p className="lead" data-testid="plan-done">
              {t('planDone')}
            </p>
          )}
          <div className="plan-actions">
            <button className="btn primary huge" disabled={plan.done && !practice} onClick={() => go({ name: 'drill', practice })} data-testid="train-now">
              {practice ? t('practiseAnyway') : t('trainNow')}
            </button>
            {plan.done && plan.extraNew > 0 && (
              <button className="btn" onClick={() => go({ name: 'drill', free: true })} data-testid="continue-anyway">
                {t('planContinue', { n: plan.extraNew })}
              </button>
            )}
          </div>
          <div className="rep-overview">
            <div data-testid="rep-overview">
              <strong>{t('repertoireBoxTitle')}</strong>: {t('repertoireCounts', { w: white, b: black })} · {t('reviewToday', { n: todays })}
            </div>
            <button className="link-button" onClick={() => go({ name: 'repertoire' })} data-testid="open-repertoire">
              {t('openRepertoire')}
            </button>
            {extendable > 0 && (
              <button className="link-button" onClick={() => go({ name: 'repertoire' })} data-testid="home-extend">
                {t('homeExtend', { n: extendable })}
              </button>
            )}
          </div>
          {data.problems > 0 && (
            <button className="btn ghost" onClick={() => go({ name: 'problems' })}>
              {t('problemsLink', { n: data.problems })}
            </button>
          )}
        </section>
      ) : (
        <section className="empty-box repertoire-empty" data-testid="repertoire-empty">
          <h2>{t('repertoireBoxTitle')}</h2>
          <p className="lead">{t('repertoireEmpty')}</p>
        </section>
      )}
      {explore}
    </main>
  );
}
