import { beforeEach, describe, expect, it } from 'vitest';
import { ExplorerClient } from '../../src/core/explorer';
import { isAuthRequired, isRateLimited, LichessApi, LichessError } from '../../src/core/lichess';
import { mastersQuery, startNodeFor } from '../../src/core/masters';
import { parseViewGame } from '../../src/core/gameViewer';
import { Repos } from '../../src/data/repositories';
import { MASTERS_E4_JSON, MASTER_GAME_PGN } from '../fixtures/masters';
import { MockHttp, res } from './mocks';
import { memoryDb } from './nodeDriver';

const FEN_E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';

let repos: Repos;
beforeEach(async () => {
  repos = new Repos(await memoryDb());
});

function httpWith(route: (url: string) => ReturnType<typeof res> | undefined) {
  const http = new MockHttp();
  http.routes.push((_m, url) => route(url));
  return http;
}
const offline = { request: async () => Promise.reject(new Error('offline')) };
const noSleep = async () => undefined;

describe('the masters list from the explorer', () => {
  it('a signed-in user gets the master games for the position', async () => {
    const api = new LichessApi(httpWith((url) => (url.includes('/masters?') ? res(200, MASTERS_E4_JSON) : undefined)), { token: () => 'lio_T' });
    const client = new ExplorerClient(api, repos.explorerCache, { delayMs: 0, sleep: noSleep });
    const r = await client.query(mastersQuery(FEN_E4));
    expect(r.topGames).toHaveLength(3);
  });

  it('the list is kept in the cache, so a second look does not ask Lichess again', async () => {
    let calls = 0;
    const api = new LichessApi(httpWith((url) => (url.includes('/masters?') ? (calls++, res(200, MASTERS_E4_JSON)) : undefined)));
    const client = new ExplorerClient(api, repos.explorerCache, { delayMs: 0, sleep: noSleep });
    await client.query(mastersQuery(FEN_E4));
    await client.query(mastersQuery(FEN_E4));
    expect(calls).toBe(1);
  });

  it('a position with no master games gives an empty list', async () => {
    const api = new LichessApi(httpWith(() => res(200, '{"white":0,"draws":0,"black":0,"moves":[],"topGames":[]}')));
    const client = new ExplorerClient(api, repos.explorerCache, { delayMs: 0, sleep: noSleep });
    expect((await client.query(mastersQuery(FEN_E4))).topGames).toEqual([]);
  });

  it('"too many requests" is waited out a few times, then given up as rate limited', async () => {
    let calls = 0;
    const api = new LichessApi(httpWith(() => (calls++, res(429))));
    const waits: number[] = [];
    const client = new ExplorerClient(api, repos.explorerCache, { delayMs: 0, rateLimitWaitMs: 5, sleep: async (ms) => void waits.push(ms) });
    const err = await client.query(mastersQuery(FEN_E4)).catch((e) => e);
    expect(isRateLimited(err)).toBe(true);
    expect(calls).toBeGreaterThan(1);
    expect(calls).toBeLessThanOrEqual(11); // no endless loop
  });

  it('a rate limit that passes is followed by the answer', async () => {
    let calls = 0;
    const api = new LichessApi(httpWith(() => (calls++ === 0 ? res(429) : res(200, MASTERS_E4_JSON))));
    const client = new ExplorerClient(api, repos.explorerCache, { delayMs: 0, rateLimitWaitMs: 5, sleep: noSleep });
    expect((await client.query(mastersQuery(FEN_E4))).topGames).toHaveLength(3);
  });

  it('a refused request (not allowed) is reported as such, and nothing is cached', async () => {
    const api = new LichessApi(httpWith(() => res(401)));
    const client = new ExplorerClient(api, repos.explorerCache, { delayMs: 0, sleep: noSleep });
    const err = await client.query(mastersQuery(FEN_E4)).catch((e) => e);
    expect(isAuthRequired(err)).toBe(true);
    expect(await repos.explorerCache.get?.(FEN_E4)).toBeUndefined();
  });

  it('a network error is an error, not an empty list', async () => {
    const api = new LichessApi(offline);
    const client = new ExplorerClient(api, repos.explorerCache, { delayMs: 0, sleep: noSleep });
    await expect(client.query(mastersQuery(FEN_E4))).rejects.toThrow();
  });
});

describe('one master game as PGN', () => {
  it('is read from the game export, and is readable as a replay', async () => {
    const http = httpWith((url) => (url === 'https://lichess.org/game/export/zEaZZlau.pgn?clocks=false&evals=false' ? res(200, MASTER_GAME_PGN) : undefined));
    const pgn = await new LichessApi(http).gamePgn('zEaZZlau');
    const game = parseViewGame(pgn)!;
    expect(game.headers.White).toBe('Nakamura, Hi');
    // the position as the app itself writes it (the same reader as the replay)
    expect(startNodeFor(game, game.nodes[1]!.fen)).toBe(1);
  });

  it('a game that is gone (404) is an error the screen can show as friendly text', async () => {
    const err = await new LichessApi(httpWith(() => res(404))).gamePgn('nope1234').catch((e) => e);
    expect(err).toBeInstanceOf(LichessError);
  });
});

describe('starred master games', () => {
  const game = { id: 'zEaZZlau', pgn: MASTER_GAME_PGN, white: 'Nakamura, Hi', black: 'Carlsen, M.', whiteRating: 2816, blackRating: 2839, year: 2025, result: '0-1' };

  it('a starred game is kept with its PGN and listed', async () => {
    await repos.starredMasters.star(game, 1000);
    const list = await repos.starredMasters.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'zEaZZlau', pgn: MASTER_GAME_PGN, whiteRating: 2816, savedAt: 1000 });
  });

  it('starring again keeps one copy', async () => {
    await repos.starredMasters.star(game, 1000);
    await repos.starredMasters.star(game, 2000);
    expect(await repos.starredMasters.list()).toHaveLength(1);
  });

  it('unstarring removes it; the PGN is not kept after that', async () => {
    await repos.starredMasters.star(game, 1000);
    await repos.starredMasters.unstar('zEaZZlau');
    expect(await repos.starredMasters.get('zEaZZlau')).toBeUndefined();
  });
});
