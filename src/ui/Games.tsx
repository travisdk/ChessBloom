import { useMemo, useState } from 'react';
import { GAMES_TABS, tabToOpen } from '../core/importChoice';
import type { GamesTab } from '../core/importChoice';
import { NO_FILTER, filterGames, levelsIn, pgnFileName, sortGames, userOutcome } from '../core/gameRecord';
import type { GameFilter, GameType, UserOutcome } from '../core/gameRecord';
import { countPgnMoves } from '../core/gameViewer';
import type { Color } from '../core/types';
import type { Key } from '../i18n';
import { useApp } from './app';
import { copyText } from './clipboard';
import { Empty, Page, TrashIcon } from './components';
import { useAsync } from './hooks';
import { LibrarySection, StarredMastersSection } from './Library';

const OUTCOME_KEY: Record<UserOutcome, Key> = { win: 'resultWin', loss: 'resultLoss', draw: 'resultDraw' };

/** Save text as a file (a download in the browser). */
export function saveTextFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/x-chess-pgn' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const TAB_KEY: Record<GamesTab, Key> = { mine: 'gamesTabMine', starred: 'gamesTabStarred', collection: 'gamesTabCollection' };

/** Games: three tabs. Only the chosen one is shown, and the one chosen last is remembered. */
export function GamesPage({ tab }: { tab?: GamesTab }) {
  const { t, settings, setSetting } = useApp();
  const [current, setCurrent] = useState<GamesTab>(() => tabToOpen(tab, settings.gamesTab));
  const choose = (next: GamesTab) => {
    setCurrent(next);
    void setSetting('gamesTab', next);
  };
  return (
    <Page title={t('navGames')} subtitle={t('gamesPageSub')}>
      <div className="tabs" role="tablist" aria-label={t('gamesTabsLabel')}>
        {GAMES_TABS.map((k) => (
          <button
            key={k}
            role="tab"
            id={`games-tab-${k}`}
            aria-selected={current === k}
            aria-controls="games-panel"
            className={`tab ${current === k ? 'on' : ''}`}
            onClick={() => choose(k)}
            data-testid={`games-tab-${k}`}
          >
            {t(TAB_KEY[k])}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="games-panel" aria-labelledby={`games-tab-${current}`} data-testid="games-panel" data-tab={current}>
        {current === 'mine' ? <MyGames /> : current === 'starred' ? <StarredMastersSection /> : <LibrarySection />}
      </div>
    </Page>
  );
}

function MyGames() {
  const { repos, t, go, bump, version } = useApp();
  const games = useAsync(() => repos.games.list(), [version]);
  const [filter, setFilter] = useState<GameFilter>(NO_FILTER);
  const [newest, setNewest] = useState(true);
  const [askDelete, setAskDelete] = useState<number | undefined>();
  const [copied, setCopied] = useState<number | undefined>();

  const all = useMemo(() => games.data ?? [], [games.data]);
  const shown = useMemo(() => sortGames(filterGames(all, filter), newest ? 'newest' : 'oldest'), [all, filter, newest]);
  const levels = useMemo(() => levelsIn(all), [all]);
  const set = (patch: Partial<GameFilter>) => setFilter((f) => ({ ...f, ...patch }));

  return (
    <>
      <p className="muted">{t('gamesSub')}</p>
      <section aria-labelledby="gf-h" className="games-filters">
        <h2 id="gf-h" className="sr-only">{t('gamesFilters')}</h2>
        <label>
          {t('gamesFilterText')}
          <input type="search" value={filter.text} onChange={(e) => set({ text: e.target.value })} placeholder={t('gamesFilterTextHint')} data-testid="games-text" />
        </label>
        <label>
          {t('gamesFilterOutcome')}
          <select value={filter.outcome} onChange={(e) => set({ outcome: e.target.value as GameFilter['outcome'] })} data-testid="games-outcome">
            <option value="all">{t('filterAll')}</option>
            {(['win', 'loss', 'draw'] as UserOutcome[]).map((o) => (
              <option key={o} value={o}>
                {t(OUTCOME_KEY[o])}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('gamesFilterColor')}
          <select value={filter.color} onChange={(e) => set({ color: e.target.value as GameFilter['color'] })} data-testid="games-color">
            <option value="all">{t('filterAll')}</option>
            {(['white', 'black'] as Color[]).map((c) => (
              <option key={c} value={c}>
                {t(c)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('gamesFilterLevel')}
          <select value={filter.level} onChange={(e) => set({ level: e.target.value === 'all' ? 'all' : Number(e.target.value) })} data-testid="games-level">
            <option value="all">{t('filterAll')}</option>
            {levels.map((n) => (
              <option key={n} value={n}>
                {t('levelShort', { n })}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('gamesFilterStatus')}
          <select value={filter.status} onChange={(e) => set({ status: e.target.value as GameFilter['status'] })} data-testid="games-status">
            <option value="all">{t('filterAll')}</option>
            <option value="ongoing">{t('gameOngoing')}</option>
            <option value="finished">{t('gameFinished')}</option>
          </select>
        </label>
        <label>
          {t('gamesFilterType')}
          <select value={filter.gameType} onChange={(e) => set({ gameType: e.target.value as GameType | 'all' })} data-testid="games-type">
            <option value="all">{t('filterAll')}</option>
            <option value="free">{t('gameTypeFree')}</option>
            <option value="opening">{t('gameTypeOpening')}</option>
          </select>
        </label>
        <label>
          {t('gamesSort')}
          <select value={newest ? 'newest' : 'oldest'} onChange={(e) => setNewest(e.target.value === 'newest')} data-testid="games-sort">
            <option value="newest">{t('gamesNewest')}</option>
            <option value="oldest">{t('gamesOldest')}</option>
          </select>
        </label>
      </section>

      {games.data === undefined ? null : all.length === 0 ? (
        <Empty>{t('gamesEmptyMine')}</Empty>
      ) : shown.length === 0 ? (
        <Empty>{t('gamesNoneMatch')}</Empty>
      ) : (
        <ul className="saved-list game-list" data-testid="game-list">
          {shown.map((g) => {
            const outcome = userOutcome(g.color, g.result);
            const plies = g.plies || countPgnMoves(g.pgn);
            return (
              <li key={g.id} data-testid="game-row" data-status={g.status} className="game-row">
                <div className="game-row-text">
                  <span className="when">{new Date(g.playedAt).toLocaleDateString()}</span>{' '}
                  <span className="muted">· {t('levelShort', { n: g.level })} · {t(g.color)}</span>{' '}
                  {g.status === 'ongoing' ? <b className="ongoing-tag">{t('gameOngoing')}</b> : outcome && <b>{t(OUTCOME_KEY[outcome])}</b>}
                  {g.opening && <span className="muted"> · {g.opening}</span>}
                  {plies > 0 && <span className="muted"> · {t('movesCount', { n: plies })}</span>}
                </div>
                <div className="game-row-actions">
                  {g.status === 'ongoing' ? (
                    <button className="btn primary small" onClick={() => go({ name: 'play', resumeId: g.id })} data-testid="game-resume">
                      {t('gameResume')}
                    </button>
                  ) : (
                    <button className="btn ghost small" onClick={() => go({ name: 'game', id: g.id })} data-testid="game-open">
                      {t('gameOpen')}
                    </button>
                  )}
                  {g.status === 'finished' && (
                    <button className="btn ghost small" onClick={() => go({ name: 'analysis', pgn: g.pgn, review: g.color })} data-testid="game-analyse">
                      {t('analyseGame')}
                    </button>
                  )}
                  <button
                    className="btn ghost small"
                    onClick={() => saveTextFile(pgnFileName(g), g.pgn)}
                    data-testid="game-export"
                  >
                    {t('gameExport')}
                  </button>
                  <button className="btn ghost small" onClick={() => void copyText(g.pgn).then(() => setCopied(g.id))} data-testid="game-copy">
                    {copied === g.id ? t('copiedPgn') : t('copyPgn')}
                  </button>
                  {askDelete !== g.id ? (
                    <button className="btn ghost small danger" onClick={() => setAskDelete(g.id)} data-testid="game-delete" aria-label={t('delete')} title={t('delete')}>
                      <TrashIcon />
                    </button>
                  ) : (
                    <span className="confirm-inline" role="alert" data-testid="game-delete-confirm">
                      {t('gameDeleteAsk')}{' '}
                      <button
                        className="btn primary small danger"
                        onClick={() => void repos.games.remove(g.id).then(() => { setAskDelete(undefined); bump(); })}
                        data-testid="game-delete-yes"
                      >
                        {t('gameDeleteYes')}
                      </button>{' '}
                      <button className="btn ghost small" onClick={() => setAskDelete(undefined)}>
                        {t('cancel')}
                      </button>
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

