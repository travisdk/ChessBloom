import type { GameSync } from './gameSync';
import { createContext, useContext } from 'react';
import type { Catalog } from '../core/catalog';
import type { AuthState, LichessAuth } from '../core/auth';
import type { Engine } from '../core/engine';
import type { HttpClient, LichessApi } from '../core/lichess';
import type { ExplorerClient } from '../core/explorer';
import type { IndexProgress } from '../core/indexer';
import type { IndexPhase } from '../core/priority';
import type { Repos, Settings } from '../data/repositories';
import type { TFunc } from '../i18n';
import type { Route } from './routes';

export interface AppCtx {
  gameSync: GameSync;
  repos: Repos;
  catalog: Catalog;
  settings: Settings;
  setSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => Promise<void>;
  t: TFunc;
  api: LichessApi;
  /** The HTTP client (used only where the user asks for something from the internet). */
  http: HttpClient;
  /** The built-in chess engine (analysis only; never talks to the user in engine terms). */
  engine: Engine;
  /** A fresh explorer client (cache in the database, one request at a time) for one piece of work; pass a signal to allow cancelling. */
  makeExplorer: (opts?: { signal?: { aborted: boolean }; onWait?: (ms: number) => void; cacheOnly?: boolean }) => ExplorerClient;
  /** Lichess login. `authState` re-renders on change; `auth` has the actions. */
  auth: LichessAuth;
  authState: AuthState;
  route: Route;
  go: (r: Route) => void;
  back: () => void;
  /** Increments whenever stored data changed; screens depend on it to reload. */
  version: number;
  bump: () => void;
  indexing: IndexProgress | null;
  /** waiting (not started), running, or settled (finished or given up this session). */
  indexPhase: IndexPhase;
  /** Tell the indexer which opening is on screen so its studies come first (undefined when none). */
  setIndexFocus: (path: string[] | undefined) => void;
  /** Start background indexing again (e.g. after following an author). */
  reindex: () => void;
}

export const AppContext = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('AppContext missing');
  return ctx;
}
