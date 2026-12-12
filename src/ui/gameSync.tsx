import { useCallback, useEffect, useRef, useState } from 'react';
import type { Catalog } from '../core/catalog';
import { LichessError } from '../core/lichess';
import type { LichessApi } from '../core/lichess';
import { LICHESS_SYNC_KEY, SyncCollectionRemoved, syncLichessGames } from '../core/lichessGames';
import type { LichessSyncState } from '../core/lichessGames';
import type { Repos, Settings } from '../data/repositories';
import { useApp } from './app';
import { useAsync } from './hooks';

export type SyncProblem = 'rateLimit' | 'failed';

export interface GameSync {
  running: boolean;
  /** New games fetched in the run that is under way. */
  added: number;
  problem?: SyncProblem;
  syncNow(): void;
  stop(): void;
  /** Turn the sync off and remove the downloaded games. */
  removeGames(): Promise<void>;
}

interface Deps {
  repos: Repos;
  api: LichessApi;
  catalog: Catalog;
  /** The account that is signed in. */
  username: string | undefined;
  enabled: boolean;
  setEnabled(value: Settings['lichessSync']): void;
  bump(): void;
  startDelayMs: number;
  rateWaitMs?: number;
}

/** Runs the sync in the background: shortly after the start (or after it is turned on), and when asked for. */
export function useGameSync(d: Deps): GameSync {
  const [status, setStatus] = useState<{ running: boolean; added: number; problem?: SyncProblem }>({ running: false, added: 0 });
  const deps = useRef(d);
  deps.current = d;
  const signal = useRef({ aborted: false });
  /** Runs follow each other, so two never write at the same time. */
  const queue = useRef(Promise.resolve());

  const stop = useCallback(() => {
    signal.current.aborted = true;
  }, []);

  const start = useCallback(() => {
    stop();
    const mine = { aborted: false };
    signal.current = mine;
    queue.current = queue.current.then(async () => {
      const { repos, api, catalog, username, rateWaitMs } = deps.current;
      if (mine.aborted || !username) return;
      setStatus({ running: true, added: 0 });
      let added = 0;
      let problem: SyncProblem | undefined;
      try {
        await syncLichessGames({
          api,
          store: repos.library,
          catalog,
          username,
          state: (await repos.settings.getRaw(LICHESS_SYNC_KEY)) as LichessSyncState | undefined,
          saveState: (s) => repos.settings.setRaw(LICHESS_SYNC_KEY, s),
          signal: mine,
          rateWaitMs,
          onProgress: (n) => {
            added = n;
            setStatus({ running: true, added: n });
          },
        });
      } catch (e) {
        if (e instanceof SyncCollectionRemoved) {
          await repos.settings.deleteRaw(LICHESS_SYNC_KEY);
          deps.current.setEnabled('off');
        } else {
          // offline or a problem at Lichess: what is saved stays, and the next run continues from there
          problem = e instanceof LichessError && e.status === 429 ? 'rateLimit' : 'failed';
          console.warn('Sync of Lichess games failed', e);
        }
      }
      setStatus({ running: false, added, problem });
      deps.current.bump();
    });
  }, [stop]);

  useEffect(() => {
    if (!d.enabled || !d.username) return;
    const timer = setTimeout(async () => {
      const { repos, username, setEnabled } = deps.current;
      // a collection removed since last time means the user does not want the games any more
      const state = (await repos.settings.getRaw(LICHESS_SYNC_KEY)) as LichessSyncState | undefined;
      if (state && state.username === username && !(await repos.library.imports()).some((i) => i.id === state.importId)) {
        await repos.settings.deleteRaw(LICHESS_SYNC_KEY);
        setEnabled('off');
        return;
      }
      start();
    }, d.startDelayMs);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [d.enabled, d.username, d.startDelayMs, start, stop]);

  const removeGames = useCallback(async () => {
    const { repos, setEnabled, bump } = deps.current;
    stop();
    setEnabled('off');
    await queue.current;
    const state = (await repos.settings.getRaw(LICHESS_SYNC_KEY)) as LichessSyncState | undefined;
    if (state) await repos.library.removeImport(state.importId);
    await repos.settings.deleteRaw(LICHESS_SYNC_KEY);
    setStatus({ running: false, added: 0 });
    bump();
  }, [stop]);

  return { ...status, syncNow: start, stop, removeGames };
}

/** Asked once, the first time someone is signed in with Lichess. */
export function GameSyncPrompt() {
  const { t, authState, settings, setSetting } = useApp();
  if (settings.lichessSync !== 'ask' || authState.phase !== 'in' || !authState.username) return null;
  return (
    <div className="login-card sync-prompt" role="region" aria-label={t('syncTitle')} data-testid="sync-prompt">
      <p>
        <strong>{t('syncAsk')}</strong>
      </p>
      <p className="muted small">{t('syncHint')}</p>
      <div className="row-actions">
        <button className="btn primary" onClick={() => void setSetting('lichessSync', 'on')} data-testid="sync-yes">
          {t('syncYes')}
        </button>
        <button className="btn ghost" onClick={() => void setSetting('lichessSync', 'off')} data-testid="sync-no">
          {t('syncNotNow')}
        </button>
      </div>
    </div>
  );
}

/** The part of Settings for the sync. */
export function GameSyncSettings() {
  const { t, repos, settings, setSetting, authState, gameSync, version } = useApp();
  const [askRemove, setAskRemove] = useState(false);
  const state = useAsync(async () => (await repos.settings.getRaw(LICHESS_SYNC_KEY)) as LichessSyncState | undefined, [version, gameSync.running]);
  const on = settings.lichessSync === 'on';
  const signedIn = authState.phase === 'in';
  return (
    <section className="panel" aria-labelledby="sync-h" data-testid="sync-section">
      <h2 id="sync-h">{t('syncTitle')}</h2>
      <p className="muted small">{t('syncHint')}</p>
      <label className="field-row">
        <span>{t('syncAuto')}</span>
        <input type="checkbox" checked={on} onChange={(e) => void setSetting('lichessSync', e.target.checked ? 'on' : 'off')} data-testid="sync-toggle" />
      </label>
      {!signedIn && <p className="muted small">{t('syncNeedsLogin')}</p>}
      {signedIn && on && (
        <div className="row-actions">
          {gameSync.running ? (
            <>
              <span role="status">{t('syncRunning', { n: gameSync.added })}</span>
              <button className="btn ghost small" onClick={gameSync.stop} data-testid="sync-stop">
                {t('cancel')}
              </button>
            </>
          ) : (
            <button className="btn" onClick={gameSync.syncNow} data-testid="sync-now">
              {t('syncNow')}
            </button>
          )}
        </div>
      )}
      {gameSync.problem && !gameSync.running && (
        <p role="alert" data-testid="sync-problem">
          {t(gameSync.problem === 'rateLimit' ? 'syncRateLimit' : 'syncFailed')}
        </p>
      )}
      {state.data?.lastSyncAt && (
        <p className="muted small" data-testid="sync-last">
          {t('syncLast', { date: new Date(state.data.lastSyncAt).toLocaleString(settings.language === 'da' ? 'da-DK' : 'en-GB') })}
        </p>
      )}
      {state.data &&
        (!askRemove ? (
          <button className="btn ghost small danger" onClick={() => setAskRemove(true)} data-testid="sync-remove">
            {t('syncRemove')}
          </button>
        ) : (
          <span className="confirm-inline" role="alert">
            {t('syncRemoveAsk')}{' '}
            <button className="btn primary small danger" onClick={() => void gameSync.removeGames().then(() => setAskRemove(false))} data-testid="sync-remove-yes">
              {t('libraryRemoveYes')}
            </button>{' '}
            <button className="btn ghost small" onClick={() => setAskRemove(false)}>
              {t('cancel')}
            </button>
          </span>
        ))}
    </section>
  );
}
