import { beforeEach, describe, expect, it } from 'vitest';
import { LichessError, parseExplorer } from '../../src/core/lichess';
import type { ExplorerQuery, ExplorerResult, MasterGameRef } from '../../src/core/lichess';
import { Cancelled, positionKey } from '../../src/core/explorer';
import {
  MODEL_GAMES_MAX_AGE_DAYS,
  findModelGames,
  loadModelGames,
  modelGamesKey,
  modelLineOf,
  pickModelGames,
} from '../../src/core/modelGames';
import type { ModelGamesResult, ModelLine } from '../../src/core/modelGames';
import { treeFromPgn } from '../../src/core/pgn';
import { chooseMove, findConflicts, trainableNodeIds } from '../../src/core/repertoireChoice';
import { buildLines } from '../../src/core/tree';
import { migrate } from '../../src/data/schema';
import { Repos } from '../../src/data/repositories';
import { fenAfter } from './mockExplorer';
import { playSanNode } from '../../src/core/repertoireBuilder';
import { MIGRATIONS } from '../../src/data/schema';
import { memoryDb } from './nodeDriver';

const DAY = 86_400_000;
const NOW = new Date('2026-03-10T10:00:00').getTime();

/** A line from SAN moves, as the app would hand it over. */
function lineOf(sans: string): ModelLine {
  const moves = sans.split(' ');
  const fens = [fenAfter('')];
  const ucis: string[] = [];
  for (const san of moves) {
    const m = playSanNode(fens.at(-1)!, san)!;
    fens.push(m.fen);
    ucis.push(m.uci);
  }
  return { fens, ucis };
}

const game = (id: string, winner: 'white' | 'black' | null, wr: number | undefined, br: number | undefined, year: number): MasterGameRef => ({
  id,
  white: `W-${id}`,
  whiteRating: wr,
  black: `B-${id}`,
  blackRating: br,
  winner,
  year,
});

/** An explorer with answers for some positions (by SAN path); every question is recorded. */
function explorerOf(table: Record<string, { white?: number; draws?: number; black?: number; games?: MasterGameRef[] }>) {
  const byKey = new Map(Object.entries(table).map(([path, v]) => [positionKey(fenAfter(path)), v]));
  const asked: string[] = [];
  const queries: ExplorerQuery[] = [];
  const fn = async (q: ExplorerQuery): Promise<ExplorerResult> => {
    queries.push(q);
    asked.push(positionKey(q.fen));
    const v = byKey.get(positionKey(q.fen));
    const [white, draws, black] = [v?.white ?? 0, v?.draws ?? 0, v?.black ?? 0];
    return { total: white + draws + black, white, draws, black, moves: [], topGames: v?.games ?? [] };
  };
  return { fn, asked, queries };
}

const G1 = game('g1', 'white', 2700, 2650, 2019);

describe('finding the deepest position masters played', () => {
  it('games at the last position of the line: the whole line was followed', async () => {
    const line = lineOf('e4 e5 Nf3 Nc6');
    const ex = explorerOf({ 'e4 e5 Nf3 Nc6': { white: 6, draws: 3, black: 1, games: [G1] } });
    const r = await findModelGames(line, 'white', ex.fn);
    expect(r).toMatchObject({ state: 'found', followedPlies: 4, linePlies: 4, whole: true, games: 10, wins: 6, draws: 3, losses: 1 });
    expect(ex.asked).toHaveLength(1);
  });

  it('games only some half-moves back: says where it stopped, and asks one position at a time from the end', async () => {
    const line = lineOf('e4 e5 Nf3 Nc6 Bb5 a6');
    const ex = explorerOf({ 'e4 e5 Nf3 Nc6': { white: 5, draws: 0, black: 0, games: [G1] }, 'e4': { white: 100 } });
    const r = await findModelGames(line, 'white', ex.fn);
    expect(r).toMatchObject({ state: 'found', followedPlies: 4, linePlies: 6, whole: false });
    expect(ex.asked).toEqual([positionKey(line.fens[6]!), positionKey(line.fens[5]!), positionKey(line.fens[4]!)]);
  });

  it('no games anywhere on the line gives "none"', async () => {
    const r = await findModelGames(lineOf('a3 a6 b3'), 'white', explorerOf({}).fn);
    expect(r).toEqual({ state: 'none' });
  });

  it('the result is counted for the colour of the user: Black sees the wins of Black', async () => {
    const ex = explorerOf({ 'e4 c5': { white: 7, draws: 2, black: 1, games: [G1] } });
    const r = await findModelGames(lineOf('e4 c5'), 'black', ex.fn);
    expect(r).toMatchObject({ wins: 1, draws: 2, losses: 7 });
    const w = await findModelGames(lineOf('e4 c5'), 'white', ex.fn);
    expect(w).toMatchObject({ wins: 7, draws: 2, losses: 1 });
  });

  it('asks the masters explorer for the games of the position', async () => {
    const ex = explorerOf({ e4: { white: 1, games: [G1] } });
    await findModelGames(lineOf('e4'), 'white', ex.fn);
    expect(ex.queries[0]).toMatchObject({ source: 'masters', topGames: 15 });
  });

  it('a position reached twice (same line positions) is asked once', async () => {
    // the position after 1.Nf3 comes back after five half-moves: it is asked for once
    const line = lineOf('Nf3 Nf6 Ng1 Ng8 Nf3');
    const ex = explorerOf({});
    await findModelGames(line, 'white', ex.fn);
    expect(ex.asked.length).toBe(new Set(ex.asked).size);
    expect(ex.asked).toHaveLength(4);
  });

  it('moves set aside are not part of any line, so they are never looked up', () => {
    const tree = treeFromPgn(`[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 ( 3. Bb5 a6 4. Ba4 ) 3... Bc5 *\n`, 'white')!;
    const conflict = findConflicts(tree)[0]!;
    const { tree: chosen } = chooseMove(tree, conflict.key, conflict.options.find((o) => o.chosen)!.uci);
    const lines = buildLines(chosen, trainableNodeIds(chosen)).map((l) => modelLineOf(chosen, l.nodes));
    expect(lines).toHaveLength(1);
    expect(lines[0]!.ucis).not.toContain('f1b5');
    expect(lines[0]!.ucis).toContain('f1c4');
    expect(lines[0]!.fens).toHaveLength(lines[0]!.ucis.length + 1);
  });
});

describe('choosing the model games', () => {
  const a = game('a', 'black', 2800, 2800, 2024); // lost for White
  const b = game('b', 'white', 2600, 2600, 2010);
  const c = game('c', null, 2790, 2790, 2023);
  const d = game('d', 'white', 2700, 2700, 2005);
  const e = game('e', 'white', 2700, 2700, 2022);
  const f = game('f', null, 2500, 2500, 2020);

  it('wins first, then draws, then losses; the best rating first, then the newest year', () => {
    expect(pickModelGames([a, b, c, d, e, f], 'white', 6).map((g) => g.id)).toEqual(['e', 'd', 'b', 'c', 'f', 'a']);
  });

  it('gives at most three, and Black’s wins are the wins for Black', () => {
    expect(pickModelGames([a, b, c, d, e, f], 'white').map((g) => g.id)).toEqual(['e', 'd', 'b']);
    expect(pickModelGames([a, b, c, d, e, f], 'black').map((g) => g.id)).toEqual(['a', 'c', 'f']);
  });

  it('never gives the same game twice, and copes with missing ratings', () => {
    const noRating = game('n', 'white', undefined, undefined, 2030);
    expect(pickModelGames([b, { ...b }, noRating, b], 'white').map((g) => g.id)).toEqual(['b', 'n']);
  });
});

describe('when there is no answer', () => {
  const failing = (e: unknown) => async (): Promise<ExplorerResult> => {
    throw e;
  };
  const line = lineOf('e4 e5');

  it('without a login: a "login" state, not an error', async () => {
    expect(await findModelGames(line, 'white', failing(new LichessError('no', 401)))).toEqual({ state: 'login' });
  });
  it('a network failure: "offline"', async () => {
    expect(await findModelGames(line, 'white', failing(new TypeError('Failed to fetch')))).toEqual({ state: 'offline' });
    expect(await findModelGames(line, 'white', failing(new LichessError('x', 500)))).toEqual({ state: 'offline' });
  });
  it('rate limit still standing after the client has waited: "busy", with one call and no loop', async () => {
    let calls = 0;
    const r = await findModelGames(line, 'white', async () => {
      calls++;
      throw new LichessError('slow down', 429);
    });
    expect(r).toEqual({ state: 'busy' });
    expect(calls).toBe(1);
  });
  it('a cancelled look-up is passed on', async () => {
    await expect(findModelGames(line, 'white', failing(new Cancelled()))).rejects.toBeInstanceOf(Cancelled);
  });
});

describe('the explorer answer keeps the result counts', () => {
  it('parseExplorer gives white, draws and black', () => {
    const r = parseExplorer('{"white":5,"draws":3,"black":2,"moves":[],"topGames":[]}');
    expect(r).toMatchObject({ total: 10, white: 5, draws: 3, black: 2 });
  });
});

describe('storage of the result', () => {
  let repos: Repos;
  beforeEach(async () => {
    repos = new Repos(await memoryDb());
  });
  const line = lineOf('e4 e5 Nf3');
  const found = { white: 4, draws: 1, black: 0, games: [G1] };

  it('saves and reads back the references and the counted result (no PGN)', async () => {
    const ex = explorerOf({ 'e4 e5 Nf3': found });
    const first = await loadModelGames(line, 'white', { explorer: ex.fn, store: repos.modelGames, now: () => NOW });
    expect(first).toMatchObject({ state: 'found', games: 5, wins: 4 });
    const key = modelGamesKey(line, 'white');
    const stored = await repos.modelGames.get(key);
    expect(stored!.fetchedAt).toBe(NOW);
    const result = stored!.result as Extract<ModelGamesResult, { state: 'found' }>;
    expect(result.picks[0]).toEqual(G1);
    expect(JSON.stringify(stored)).not.toContain('pgn');
    // the second time: from the store, Lichess is not asked
    const before = ex.asked.length;
    const second = await loadModelGames(line, 'white', { explorer: ex.fn, store: repos.modelGames, now: () => NOW + DAY });
    expect(second).toMatchObject({ state: 'found', games: 5 });
    expect(ex.asked.length).toBe(before);
  });

  it('a changed line, or the other colour, is a new look-up with a new key', async () => {
    expect(modelGamesKey(lineOf('e4 e5'), 'white')).not.toBe(modelGamesKey(lineOf('e4 e5 Nf3'), 'white'));
    expect(modelGamesKey(lineOf('e4 e5'), 'white')).not.toBe(modelGamesKey(lineOf('e4 e5'), 'black'));
    const ex = explorerOf({ 'e4 e5 Nf3': found, 'e4 e5': found });
    await loadModelGames(line, 'white', { explorer: ex.fn, store: repos.modelGames, now: () => NOW });
    const n = ex.asked.length;
    await loadModelGames(lineOf('e4 e5'), 'white', { explorer: ex.fn, store: repos.modelGames, now: () => NOW });
    expect(ex.asked.length).toBeGreaterThan(n);
  });

  it('a result older than 30 days is fetched again; a younger one is not', async () => {
    const ex = explorerOf({ 'e4 e5 Nf3': found });
    await loadModelGames(line, 'white', { explorer: ex.fn, store: repos.modelGames, now: () => NOW });
    const n = ex.asked.length;
    await loadModelGames(line, 'white', { explorer: ex.fn, store: repos.modelGames, now: () => NOW + (MODEL_GAMES_MAX_AGE_DAYS - 1) * DAY });
    expect(ex.asked.length).toBe(n);
    const again = await loadModelGames(line, 'white', { explorer: ex.fn, store: repos.modelGames, now: () => NOW + (MODEL_GAMES_MAX_AGE_DAYS + 1) * DAY });
    expect(ex.asked.length).toBeGreaterThan(n);
    expect((again as { fetchedAt: number }).fetchedAt).toBe(NOW + (MODEL_GAMES_MAX_AGE_DAYS + 1) * DAY);
  });

  it('"Find new model games" (force) asks again even when the result is fresh, and stores the new one', async () => {
    const ex = explorerOf({ 'e4 e5 Nf3': found });
    await loadModelGames(line, 'white', { explorer: ex.fn, store: repos.modelGames, now: () => NOW });
    const n = ex.asked.length;
    await loadModelGames(line, 'white', { explorer: ex.fn, store: repos.modelGames, now: () => NOW + DAY, force: true });
    expect(ex.asked.length).toBeGreaterThan(n);
    expect((await repos.modelGames.get(modelGamesKey(line, 'white')))!.fetchedAt).toBe(NOW + DAY);
  });

  it('a failed look-up is not stored, so the next opening tries again', async () => {
    const r = await loadModelGames(line, 'white', {
      explorer: async () => {
        throw new LichessError('no', 401);
      },
      store: repos.modelGames,
      now: () => NOW,
    });
    expect(r.state).toBe('login');
    expect(await repos.modelGames.get(modelGamesKey(line, 'white'))).toBeUndefined();
  });

  it('"none" is stored too', async () => {
    await loadModelGames(lineOf('a3'), 'white', { explorer: explorerOf({}).fn, store: repos.modelGames, now: () => NOW });
    expect((await repos.modelGames.get(modelGamesKey(lineOf('a3'), 'white')))!.result).toEqual({ state: 'none' });
  });
});

describe('the migration on a database with existing data', () => {
  it('adds the table and keeps what was there', async () => {
    const db = await memoryDb(); // migrated to the latest
    await db.execute(`DELETE FROM meta WHERE key = 'schema_version'`);
    await db.execute(`DROP TABLE model_games`);
    // back to the state before the ECO column and the synced games too: the three last migrations run on data that was already there
    await db.execute(`DROP TABLE lichess_game`);
    await db.execute(`DROP INDEX pgn_game_eco`);
    await db.execute(`ALTER TABLE pgn_game DROP COLUMN eco`);
    await db.execute(`INSERT INTO meta (key, value) VALUES ('schema_version', '${MIGRATIONS.length - 3}')`);
    await db.execute(`INSERT INTO settings (key, value) VALUES ('keep', '"me"')`);
    await migrate(db);
    expect((await db.select<{ value: string }>(`SELECT value FROM meta WHERE key = 'schema_version'`))[0]!.value).toBe(String(MIGRATIONS.length));
    expect((await db.select<{ value: string }>(`SELECT value FROM settings WHERE key = 'keep'`))[0]!.value).toBe('"me"');
    await db.execute(`INSERT INTO model_games (key, color, result, fetched_at) VALUES ('k', 'white', '{"state":"none"}', 1)`);
    expect(await db.select(`SELECT key FROM model_games`)).toHaveLength(1);
    expect(await db.select(`SELECT eco FROM pgn_game`)).toEqual([]); // the column is there
  });
});
