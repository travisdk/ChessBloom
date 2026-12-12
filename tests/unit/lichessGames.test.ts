import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LICHESS_SYNC_KEY, SYNC_OVERLAP_MS, SYNC_WINDOW_MS, SyncCollectionRemoved, parseGameLines, syncLichessGames } from '../../src/core/lichessGames';
import type { LichessGame, LichessSyncState } from '../../src/core/lichessGames';
import { LichessApi, LichessError } from '../../src/core/lichess';
import { positionKey } from '../../src/core/explorer';
import { Repos } from '../../src/data/repositories';
import { memoryDb } from './nodeDriver';

const NOW = 1_700_000_000_000;
/** The fake account is a little over three spans old. */
const CREATED = NOW - 3 * SYNC_WINDOW_MS - 1000;
let repos: Repos;
beforeEach(async () => {
  repos = new Repos(await memoryDb());
});

const game = (n: number, over: Partial<LichessGame> = {}): LichessGame => ({
  id: `game${String(n).padStart(4, '0')}`,
  createdAt: CREATED + n * 1000,
  variant: 'standard',
  pgn: `[Event "Rated blitz game"]\n[White "Me"]\n[Black "Other ${n}"]\n[Date "2026.01.01"]\n[Result "1-0"]\n\n1. d4 d5 2. Bf4 1-0`,
  ...over,
});

type Query = { perfs: readonly string[]; since?: number; until?: number };
/** Lichess as the sync sees it: the games of a span of time. Correspondence is the ids that start with "c". */
function fakeApi(games: LichessGame[]) {
  const calls: Query[] = [];
  const userGames = async (_u: string, q: Query) => {
    calls.push(q);
    return games
      .filter((g) => g.createdAt >= (q.since ?? 0) && g.createdAt <= (q.until ?? Infinity) && (q.perfs.length > 1 || g.id.startsWith('c')))
      .map((g) => JSON.stringify(g))
      .reverse()
      .join('\n');
  };
  return { calls, api: { userGames, accountCreatedAt: async () => CREATED } };
}

const state = async () => (await repos.settings.getRaw(LICHESS_SYNC_KEY)) as LichessSyncState | undefined;
const run = async (api: Parameters<typeof syncLichessGames>[0]['api'], more: Partial<Parameters<typeof syncLichessGames>[0]> = {}) =>
  syncLichessGames({ api, store: repos.library, username: 'Me', state: await state(), saveState: (s) => repos.settings.setRaw(LICHESS_SYNC_KEY, s), now: () => NOW, ...more });

describe('syncing the user\'s Lichess games', () => {
  it('saves them as a collection that is searched by position', async () => {
    expect(await run(fakeApi([game(1), game(2)]).api)).toBe(2);
    expect(await repos.library.imports()).toMatchObject([{ name: 'Lichess: Me', games: 2 }]);
    const found = await repos.library.gamesAtPosition(positionKey('rnbqkbnr/ppp1pppp/8/3p4/3P1B2/8/PPP1PPPP/RN1QKBNR b KQkq - 1 2'));
    expect(found).toHaveLength(2);
    expect((await state())?.lastSyncAt).toBe(NOW);
  });

  it('asks span by span from the day the account was made, and only for what is new the next time', async () => {
    const games = [game(1), game(2, { createdAt: CREATED + 2 * SYNC_WINDOW_MS }), game(3, { createdAt: NOW - 5 })];
    const first = fakeApi(games);
    expect(await run(first.api)).toBe(3);
    expect(first.calls).toHaveLength(4);
    expect(first.calls[0]).toMatchObject({ since: CREATED, until: CREATED + SYNC_WINDOW_MS - 1 });
    expect(first.calls[1]!.since).toBe(CREATED + SYNC_WINDOW_MS);
    expect(first.calls[3]!.until).toBe(NOW);
    expect((await repos.library.search({})).map((g) => g.black)).toEqual(['Other 3', 'Other 2', 'Other 1']);

    games.push(game(4, { createdAt: NOW + 5 }));
    const second = fakeApi(games);
    expect(await run(second.api, { now: () => NOW + 10 })).toBe(1);
    expect(second.calls[0]!.since).toBe(NOW - SYNC_OVERLAP_MS);
    expect((await repos.library.imports())[0]!.games).toBe(4);
  });

  it('goes through everything again when the state says nothing about how far it got, without doubling', async () => {
    await run(fakeApi([game(1)]).api);
    const s = (await state())!;
    await repos.settings.setRaw(LICHESS_SYNC_KEY, { username: s.username, importId: s.importId, newest: NOW });
    expect(await run(fakeApi([game(1), game(2)]).api)).toBe(1);
    expect((await repos.library.imports())[0]!.games).toBe(2);
  });

  it('finds a correspondence game that ended long after it started', async () => {
    const games = [game(1)];
    await run(fakeApi(games).api);
    games.push(game(0, { id: 'corr0001' }));
    expect(await run(fakeApi(games).api)).toBe(1);
  });

  it('leaves out variants', async () => {
    expect(await run(fakeApi([game(1), game(2, { variant: 'fromPosition' })]).api)).toBe(1);
  });

  it('does not bring back a game the user deleted', async () => {
    const api = fakeApi([game(1)]).api;
    await run(api);
    const [g] = await repos.library.search({});
    await repos.library.removeGame(g!.id);
    expect(await run(api)).toBe(0);
    expect(await repos.library.imports()).toMatchObject([{ games: 0 }]);
  });

  it('waits and tries again when Lichess says slow down, and gives up after three times', async () => {
    const ok = fakeApi([game(1)]).api;
    let limited = 1;
    const wait = vi.fn(async () => undefined);
    const api = { ...ok, userGames: async (u: string, q: Query) => (limited-- > 0 ? Promise.reject(new LichessError('slow', 429)) : ok.userGames(u, q)) };
    expect(await run(api, { wait })).toBe(1);
    expect(wait).toHaveBeenCalledTimes(1);

    await repos.settings.deleteRaw(LICHESS_SYNC_KEY);
    const never = { ...ok, userGames: async () => Promise.reject(new LichessError('slow', 429)) };
    await expect(run(never, { wait })).rejects.toThrow('slow');
    expect(wait).toHaveBeenCalledTimes(3);
  });

  it('keeps what it has when it is stopped, and continues from there', async () => {
    const games = [game(1), game(2, { createdAt: CREATED + SYNC_WINDOW_MS + 5 })];
    const signal = { aborted: false };
    await run(fakeApi(games).api, { signal, onProgress: (n) => void (signal.aborted = n >= 1) });
    expect((await state())?.lastSyncAt).toBeUndefined();
    expect(await run(fakeApi(games).api)).toBe(1);
  });

  it('stops when the collection is removed during the download', async () => {
    const api = fakeApi([game(1)]).api;
    const removing = {
      ...api,
      userGames: async (u: string, q: Query) => {
        for (const i of await repos.library.imports()) await repos.library.removeImport(i.id);
        return api.userGames(u, q);
      },
    };
    await expect(run(removing)).rejects.toBeInstanceOf(SyncCollectionRemoved);
    expect(await repos.library.search({})).toEqual([]);
  });

  it('starts a new collection for another account', async () => {
    await run(fakeApi([game(1)]).api);
    expect(await run(fakeApi([game(1)]).api, { username: 'Other' })).toBe(1);
    expect((await repos.library.imports()).map((i) => i.name).sort()).toEqual(['Lichess: Me', 'Lichess: Other']);
  });
});

describe('the request for the games', () => {
  it('asks for a span of time without bullet and without a limit, and sends the login', async () => {
    const request = vi.fn(async (_m: string, _u: string, _h?: Record<string, string>) => ({ status: 200, headers: new Headers(), text: async () => '' }));
    await new LichessApi({ request }, { token: () => 'tok' }).userGames('Me', { perfs: ['blitz', 'rapid'], since: 5, until: 9 });
    const [, url, headers] = request.mock.calls[0]!;
    const u = new URL(url);
    expect(u.pathname).toBe('/api/games/user/Me');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ perfType: 'blitz,rapid', since: '5', until: '9', pgnInJson: 'true' });
    expect(u.searchParams.has('max')).toBe(false);
    expect(headers).toMatchObject({ Authorization: 'Bearer tok', Accept: 'application/x-ndjson' });
  });

  it('leaves out a broken line', () => {
    expect(parseGameLines(`${JSON.stringify(game(1))}\n{"id":"cut`)).toHaveLength(1);
  });
});
