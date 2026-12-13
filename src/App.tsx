import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { APP_NAME } from './core/config';
import { storedCuratedList } from './core/authors';
import type { Catalog } from './core/catalog';
import { Indexer } from './core/indexer';
import type { IndexProgress } from './core/indexer';
import type { IndexPhase } from './core/priority';
import { LichessApi } from './core/lichess';
import { ExplorerClient } from './core/explorer';
import type { AnalyseOptions, Analysis, Engine } from './core/engine';
import { sharedEngine } from './data/stockfishWorker';
import { createAuth } from './data/authEnv';
import { createHttp } from './data/http';
import { Repos } from './data/repositories';
import type { Settings } from './data/repositories';
import { bundledCurated } from './data/curatedBundled';
import { makeT } from './i18n';
import { GameSyncPrompt, useGameSync } from './ui/gameSync';
import { TopNav } from './ui/TopNav';
import { ECO_BACKFILL_KEY, backfillEco } from './core/libraryImport';
import { FullscreenButton } from './ui/FullscreenButton';
import { LogoMark } from './ui/LogoMark';
import { Screen } from './ui/pages';
import { PageSlot } from './ui/keepAlive';
import { pageKey, resumeRoute, showPage } from './core/pageHistory';
import type { KeptPage } from './core/pageHistory';
import { AppContext } from './ui/app';
import type { AppCtx } from './ui/app';
import type { Route } from './ui/routes';
import { setSoundEnabled } from './ui/sound';
import { getCurrentWindow } from '@tauri-apps/api/window';

/** Test-only knobs; set by Playwright before the app loads, absent in normal use. */
interface TestConfig {
  startDelayMs?: number;
  indexerDelayMs?: number;
  rateLimitWaitMs?: number;
  explorerDelayMs?: number;
  /** Pretend the browser sign-in succeeded (no real Lichess in tests). */
  fakeLogin?: boolean;
  /** Replace the chess engine with a scripted one (deterministic end-to-end tests). */
  engineMock?: (fen: string, opts?: AnalyseOptions) => Analysis;
}
const testConfig = (): TestConfig | undefined => (window as unknown as { __CHESSBLOOM_TEST__?: TestConfig }).__CHESSBLOOM_TEST__;

export function App({ repos, catalog, initial }: { repos: Repos; catalog: Catalog; initial: Settings }) {
  const [settings, setSettings] = useState(initial);
  const [stack, setStack] = useState<Route[]>([{ name: 'home' }]);
  const [version, setVersion] = useState(0);
  const [indexing, setIndexing] = useState<IndexProgress | null>(null);
  const [reindexKey, setReindexKey] = useState(0);
  const [indexPhase, setIndexPhase] = useState<IndexPhase>('waiting');
  const focusRef = useRef<string[] | undefined>(undefined);
  const setIndexFocus = useCallback((path: string[] | undefined) => void (focusRef.current = path), []);
  const http = useMemo(() => createHttp(), []);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const auth = useMemo(() => createAuth(repos, http, () => settingsRef.current.language, !!testConfig()?.fakeLogin), [repos, http]);
  const authState = useSyncExternalStore(auth.subscribe, () => auth.state);
  useEffect(() => void auth.init(), [auth]);
  // an import the app was closed in is removed completely, so no half collection is ever searched
  useEffect(() => void repos.library.dropUnfinished().catch(() => undefined), [repos]);
  // collections imported before ECO codes existed get theirs from their moves, once, in the background
  useEffect(() => {
    const stop = { aborted: false };
    void (async () => {
      if (await repos.settings.getRaw(ECO_BACKFILL_KEY)) return;
      await backfillEco(repos.library, catalog, { signal: stop });
      if (!stop.aborted) await repos.settings.setRaw(ECO_BACKFILL_KEY, true);
    })().catch(() => undefined);
    return () => {
      stop.aborted = true;
    };
  }, [repos, catalog]);
  const api = useMemo(() => new LichessApi(http, { token: () => auth.token, onUnauthorized: () => void auth.handleUnauthorized() }), [http, auth]);

  const engine = useMemo<Engine>(() => {
    const mock = testConfig()?.engineMock;
    if (mock) {
      return {
        analyse: async (fen, opts) => {
          const a = mock(fen, opts);
          opts?.onInfo?.(a.lines);
          return a;
        },
        stop: () => undefined,
        dispose: () => undefined,
      };
    }
    // started the first time something needs it, so the app opens as fast as before
    return { analyse: (fen, opts) => sharedEngine().analyse(fen, opts), stop: () => sharedEngine().stop(), dispose: () => undefined };
  }, []);
  const makeExplorer = useCallback<AppCtx['makeExplorer']>(
    (opts) => new ExplorerClient(api, repos.explorerCache, { signal: opts?.signal, onWait: opts?.onWait, cacheOnly: opts?.cacheOnly, ...(testConfig()?.explorerDelayMs !== undefined ? { delayMs: testConfig()!.explorerDelayMs, rateLimitWaitMs: testConfig()!.rateLimitWaitMs } : {}) }),
    [api, repos],
  );

  const route = stack.at(-1)!;
  // every page visited stays as it was left, for as long as the app is open
  const [pages, setPages] = useState<KeptPage<Route>[]>(() => showPage<Route>([], { name: 'home' }));
  const currentKey = pageKey(route);
  if (pages.reduce((a, b) => (b.seen > a.seen ? b : a)).key !== currentKey) setPages(showPage(pages, route));
  const scrolls = useRef(new Map<string, number>());
  const shownRef = useRef({ pages, key: currentKey });
  shownRef.current = { pages, key: currentKey };
  const leave = () => void scrolls.current.set(shownRef.current.key, window.scrollY);
  const go = useCallback((r: Route) => {
    leave();
    const next = resumeRoute(shownRef.current.pages, r);
    setStack((s) => (next.name === 'home' ? [next] : [...s, next]));
  }, []);
  const back = useCallback(() => {
    leave();
    setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
  }, []);
  const setPageDone = useCallback((key: string, done: boolean) => {
    if (done) scrolls.current.delete(key);
    setPages((all) => all.map((p) => (p.key === key ? { ...p, done } : p)));
  }, []);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const reindex = useCallback(() => setReindexKey((k) => k + 1), []);

  const setSetting = useCallback(
    async <K extends keyof Settings>(key: K, value: Settings[K]) => {
      setSettings((s) => ({ ...s, [key]: value }));
      await repos.settings.set(key, value);
    },
    [repos],
  );

  const t = useMemo(() => makeT(settings.language), [settings.language]);
  useEffect(() => {
    // test-only: open a screen directly (e.g. a long game) without playing it out by hand
    if (testConfig()) (window as unknown as { __chessbloom?: unknown }).__chessbloom = { repos, bump, go };
  }, [repos, bump, go]);
  setSoundEnabled(settings.sound);

  useEffect(() => {
    document.documentElement.lang = settings.language;
    document.title = APP_NAME;
  }, [settings.language]);

  // Background indexing: never blocks, resumes where it left off, stops when the app closes.
  useEffect(() => {
    const signal = { aborted: false };
    let bumpTimer: ReturnType<typeof setTimeout> | undefined;
    // New studies show up on the page as they are found, but at most a few times a second
    const bumpSoon = () => {
      if (bumpTimer || signal.aborted) return;
      bumpTimer = setTimeout(() => {
        bumpTimer = undefined;
        if (!signal.aborted) setVersion((v) => v + 1);
      }, 800);
    };
    setIndexPhase('waiting');
    const timer = setTimeout(async () => {
      setIndexPhase('running');
      try {
        // no network here: the list the user has (fetched on request, or the bundled one) is only synced into the database
        const list = await storedCuratedList(repos.settings, bundledCurated);
        await repos.authors.syncCurated(list.authors, Date.now());
        const names = await repos.authors.enabledUsernames(settingsRef.current.indexCurated);
        if (signal.aborted || names.length === 0) return;
        const indexer = new Indexer(api, repos.studies, catalog, {
          signal,
          onProgress: (p) => !signal.aborted && setIndexing(p),
          onStudyDone: bumpSoon,
          focus: () => focusRef.current,
          delayMs: testConfig()?.indexerDelayMs,
          rateLimitWaitMs: testConfig()?.rateLimitWaitMs,
        });
        await indexer.runAll(names);
      } catch {
        /* offline: try again next start */
      } finally {
        if (!signal.aborted) {
          setIndexing(null);
          setIndexPhase('settled');
          setVersion((v) => v + 1);
        }
      }
    }, testConfig()?.startDelayMs ?? (reindexKey === 0 ? 3000 : 200));
    return () => {
      signal.aborted = true;
      clearTimeout(timer);
      clearTimeout(bumpTimer);
    };
  }, [api, catalog, repos, reindexKey, settings.indexCurated]);

  const gameSync = useGameSync({
    repos,
    api,
    catalog,
    username: authState.phase === 'in' ? authState.username : undefined,
    enabled: settings.lichessSync === 'on',
    setEnabled: (value) => void setSetting('lichessSync', value),
    bump,
    startDelayMs: testConfig()?.startDelayMs ?? 4000,
    rateWaitMs: testConfig()?.rateLimitWaitMs,
  });

  const ctx: AppCtx = { gameSync, repos, catalog, settings, setSetting, t, api, http, engine, makeExplorer, auth, authState, route, go, back, version, bump, indexing, indexPhase, setIndexFocus, reindex };
  return (
    <AppContext.Provider value={ctx}>
      <div className={`app theme-${settings.boardTheme} pieces-${settings.pieceSet}`}>
        <header className="topbar">
          <button className="brand" onClick={() => go({ name: 'home' })} aria-label={APP_NAME}>
            <LogoMark size={54} /> {APP_NAME}
          </button>
          <TopNav />
          {stack.length > 1 && (
            <button className="btn ghost back" onClick={back} data-testid="back">
              ← {t('back')}
            </button>
          )}
          <button
            className={`btn ghost icon-btn ${route.name === 'settings' ? 'active' : ''}`}
            onClick={() => go({ name: 'settings' })}
            aria-label={t('navSettings')}
            title={t('navSettings')}
            aria-current={route.name === 'settings' ? 'page' : undefined}
            data-testid="nav-settings"
          >
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
            </svg>
          </button>
          {'__TAURI_INTERNALS__' in window && <FullscreenButton />}
          {'__TAURI_INTERNALS__' in window && (
            <button className="btn ghost window-close" onClick={() => void getCurrentWindow().minimize()} aria-label={t('minimizeWindow')} title={t('minimizeWindow')} data-testid="minimize-window">
              –
            </button>
          )}
          {'__TAURI_INTERNALS__' in window && (
            <button className="btn ghost window-close" onClick={() => void getCurrentWindow().close()} aria-label={t('closeWindow')} title={t('closeWindow')} data-testid="close-window">
              ✕
            </button>
          )}
        </header>
        <GameSyncPrompt />
        {pages.map((p) => (
          // each page sees its own address, also while another one is on screen
          <AppContext.Provider key={p.key} value={{ ...ctx, route: p.route }}>
            <PageSlot shown={p.key === currentKey} scroll={scrolls.current.get(p.key) ?? 0} onDone={(done) => setPageDone(p.key, done)}>
              <Screen route={p.route} />
            </PageSlot>
          </AppContext.Provider>
        ))}
        <footer className="statusbar" aria-live="polite">
          {gameSync.running && (
            <span className="indexing" data-testid="syncing">
              <span className="spinner" aria-hidden /> {t('syncRunning', { n: gameSync.added })}
            </span>
          )}
          {indexing && indexing.total > 0 && (
            <span className="indexing" data-testid="indexing">
              <span className="spinner" aria-hidden /> {t('indexing', { a: indexing.done, b: indexing.total, author: indexing.author })}
            </span>
          )}
        </footer>
      </div>
    </AppContext.Provider>
  );
}
