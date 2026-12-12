import { MASTERS_E4_JSON, MASTER_GAME_PGN } from '../fixtures/masters';
import { expect } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import { CARO_STUDY_PGN } from '../fixtures/pgn';

export const TEST_CONFIG = { startDelayMs: 100, indexerDelayMs: 0, rateLimitWaitMs: 300, explorerDelayMs: 0, learnAutoMs: 20, learnRoundMs: 60, fakeLogin: true };

export interface Mocks {
  /** auth: always 401. ok: always data. login: 401 until a Bearer token is sent (like real Lichess). */
  explorer: 'auth' | 'ok' | 'down' | 'login';
  requests: string[];
  /** 'two-slow': a second study whose export takes 3 s, so the page can be seen filling up. */
  studies?: 'one' | 'two-slow';
  /** What study exports do: fine, always fail with 500, or answer 429 this many times first. */
  exports?: 'ok' | 'fail' | { rateLimited: number };
  /** The user's own games on Lichess, one JSON line each; none when left out. */
  userGames?: string;
}

const STUDY_LIST = '{"id":"AAAAAAAA","name":"Mini Caro-Kann","createdAt":1,"updatedAt":7}\n';
const STUDY_LIST_TWO = STUDY_LIST + '{"id":"CCCCCCCC","name":"Slow Caro-Kann","createdAt":1,"updatedAt":3}\n';
const SLOW_EXPORT_MS = 3000;
const EXPLORER_JSON = JSON.stringify({
  white: 600,
  draws: 100,
  black: 300,
  moves: [
    { san: 'e5', uci: 'e4e5', white: 300, draws: 50, black: 150 },
    { san: 'Nc3', uci: 'b1c3', white: 200, draws: 30, black: 100 },
  ],
});

/** Mock everything that would leave the machine: Lichess API, explorer, GitHub raw. */
export async function mockNetwork(page: Page, mocks: Mocks = { explorer: 'auth', requests: [] }) {
  await page.addInitScript((cfg) => {
    (window as unknown as { __CHESSBLOOM_TEST__: unknown }).__CHESSBLOOM_TEST__ = cfg;
  }, TEST_CONFIG);
  const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'last-modified' };
  const preflight = { 'access-control-allow-headers': 'authorization,content-type,accept', 'access-control-allow-methods': 'GET,HEAD,POST,DELETE' };
  const fulfill = (route: Route, status: number, body = '', headers: Record<string, string> = {}) =>
    route.fulfill({ status, body, headers: { ...cors, ...headers } });

  await page.route('**/raw.githubusercontent.com/**', (r) => fulfill(r, 404));
  await page.route('**/explorer.lichess.ovh/**', (r) => {
    if (r.request().method() === 'OPTIONS') return fulfill(r, 204, '', preflight);
    mocks.requests.push(r.request().url());
    if (mocks.explorer === 'login') {
      return r.request().headers().authorization === 'Bearer lio_TEST'
        ? fulfill(r, 200, EXPLORER_JSON, { 'content-type': 'application/json' })
        : fulfill(r, 401);
    }
    // the master games list for a position (fifteen games asked for); other masters answers stay as before
    if (r.request().url().includes('topGames=15')) return fulfill(r, 200, MASTERS_E4_JSON, { 'content-type': 'application/json' });
    if (mocks.explorer === 'ok') return fulfill(r, 200, EXPLORER_JSON, { 'content-type': 'application/json' });
    return fulfill(r, mocks.explorer === 'auth' ? 401 : 500);
  });
  let limited = typeof mocks.exports === 'object' ? mocks.exports.rateLimited : 0;
  await page.route('**/lichess.org/**', async (r) => {
    const req = r.request();
    const url = req.url();
    mocks.requests.push(`${req.method()} ${url}`);
    if (req.method() === 'OPTIONS') return fulfill(r, 204, '', preflight);
    if (url.endsWith('/api/token') && req.method() === 'POST') {
      return fulfill(r, 200, JSON.stringify({ token_type: 'Bearer', access_token: 'lio_TEST', expires_in: 31536000 }), { 'content-type': 'application/json' });
    }
    if (url.endsWith('/api/token') && req.method() === 'DELETE') return fulfill(r, 204);
    if (url.endsWith('/api/account')) {
      return req.headers().authorization === 'Bearer lio_TEST'
        ? fulfill(r, 200, '{"id":"testuser","username":"TestUser"}', { 'content-type': 'application/json' })
        : fulfill(r, 401);
    }
    if (url.endsWith('/api/user/TestUser')) {
      return fulfill(r, 200, JSON.stringify({ createdAt: Date.now() - 86_400_000 }), { 'content-type': 'application/json' });
    }
    if (url.includes('/api/games/user/')) {
      return fulfill(r, 200, mocks.userGames ?? '', { 'content-type': 'application/x-ndjson' });
    }
    if (url.includes('/game/export/')) {
      return url.includes('/game/export/zEaZZlau.pgn') ? fulfill(r, 200, MASTER_GAME_PGN, { 'content-type': 'application/x-chess-pgn' }) : fulfill(r, 404);
    }
    if (url.includes('/api/study/by/')) {
      return fulfill(r, 200, mocks.studies === 'two-slow' ? STUDY_LIST_TWO : STUDY_LIST, { 'content-type': 'application/x-ndjson' });
    }
    const exportMatch = url.match(/\/api\/study\/([A-Za-z0-9]{8})\.pgn/);
    if (exportMatch && req.method() === 'GET') {
      if (mocks.exports === 'fail') return fulfill(r, 500);
      if (limited > 0) {
        limited--;
        return fulfill(r, 429);
      }
      if (exportMatch[1] === 'CCCCCCCC') await new Promise((res) => setTimeout(res, SLOW_EXPORT_MS));
    }
    if (url.includes('/api/study/CCCCCCCC.pgn')) {
      return req.method() === 'HEAD'
        ? fulfill(r, 200, '', { 'last-modified': 'Mon, 01 Jan 2026 00:00:00 GMT' })
        : fulfill(r, 200, CARO_STUDY_PGN, { 'last-modified': 'Mon, 01 Jan 2026 00:00:00 GMT', 'content-type': 'application/x-chess-pgn' });
    }
    if (url.includes('/api/study/AAAAAAAA/BBBBBBBB.pgn')) return fulfill(r, 200, CARO_STUDY_PGN.split('\n\n[Event "Mini Caro-Kann: Exchange"]')[0]!);
    if (url.includes('/api/study/AAAAAAAA.pgn')) {
      return req.method() === 'HEAD'
        ? fulfill(r, 200, '', { 'last-modified': 'Mon, 01 Jan 2026 00:00:00 GMT' })
        : fulfill(r, 200, CARO_STUDY_PGN, { 'last-modified': 'Mon, 01 Jan 2026 00:00:00 GMT', 'content-type': 'application/x-chess-pgn' });
    }
    return fulfill(r, 404);
  });
}

const FILES = 'abcdefgh';
/** Click-click a move on the board (chessground supports click to select, click to move). */
export async function playMove(page: Page, testId: string, from: string, to: string, orientation: 'white' | 'black' = 'white') {
  const box = (await page.getByTestId(testId).boundingBox())!;
  const sq = box.width / 8;
  const pos = (s: string) => {
    const f = FILES.indexOf(s[0]!);
    const r = Number(s[1]) - 1;
    const x = orientation === 'white' ? f : 7 - f;
    const y = orientation === 'white' ? 7 - r : r;
    return { x: box.x + (x + 0.5) * sq, y: box.y + (y + 0.5) * sq };
  };
  const a = pos(from);
  const b = pos(to);
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(b.x, b.y);
}

export const SAN_SQUARES: Record<string, [string, string]> = {
  e4: ['e2', 'e4'],
  Nf3: ['g1', 'f3'],
  Bc4: ['f1', 'c4'],
  a6: ['a7', 'a6'],
  c3: ['c2', 'c3'],
  d4: ['d2', 'd4'],
  Ng5: ['f3', 'g5'],
  exd5: ['e4', 'd5'],
  c6: ['c7', 'c6'],
  d5: ['d7', 'd5'],
  Bf5: ['c8', 'f5'],
  e6: ['e7', 'e6'],
  c5: ['c6', 'c5'],
  cxd5: ['c6', 'd5'],
  Bb5: ['f1', 'b5'],
  Ba4: ['b5', 'a4'],
  Nxe5: ['f3', 'e5'],
};

/** Positions where the (scripted) engine says something specific, keyed by the first four FEN fields; every other position is level. */
export interface EngineScript {
  byFen: Record<string, { cp?: number; mate?: number; pv: string[] }>;
  fallbackCp?: number;
}

/** Replace the chess engine in the page with a scripted one, so end-to-end tests do not depend on engine strength. */
export async function mockEngine(page: Page, script: EngineScript) {
  await page.addInitScript((cfg) => {
    const w = window as unknown as { __CHESSBLOOM_TEST__: Record<string, unknown> };
    w.__CHESSBLOOM_TEST__.engineMock = (fen: string, opts?: { searchMoves?: string[] }) => {
      const c = cfg.byFen[fen.split(' ').slice(0, 4).join(' ')];
      const pv = c ? c.pv : [(opts && opts.searchMoves && opts.searchMoves[0]) || 'a2a3'];
      const score = c && c.mate !== undefined ? { mate: c.mate } : { cp: c ? (c.cp ?? 0) : (cfg.fallbackCp ?? 20) };
      return { lines: pv.length ? [{ move: pv[0], score, pv, depth: 12, rank: 1 }] : [] };
    };
  }, script);
}

/** Answer the Lichess explorer from a table of positions (see tests/mockExplorer.ts); the user is "signed in" for it. */
export async function mockExplorerTable(page: Page, answer: (q: { source: 'masters' | 'lichess'; fen: string }) => string, requests: string[] = []) {
  await page.route('**/explorer.lichess.ovh/**', (route) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type,accept', 'access-control-allow-methods': 'GET' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const url = new URL(route.request().url());
    const source = url.pathname.endsWith('/masters') ? 'masters' : 'lichess';
    requests.push(`${source} ${url.searchParams.get('fen')}`);
    return route.fulfill({ status: 200, body: answer({ source, fen: url.searchParams.get('fen')! }), headers: { ...headers, 'content-type': 'application/json' } });
  });
}

/** After "Add to my openings": a short line shows a receipt first (an offer to build on); carry on to Learn. */
export async function continueAfterImport(page: Page) {
  const receipt = page.getByTestId('receipt-continue');
  const notice = page.getByTestId('import-notice-continue');
  await page.getByTestId('learn-board').or(receipt).or(notice).first().waitFor({ timeout: 15_000 });
  if (await notice.isVisible()) {
    // a study with several moves for the user in one position: the notice comes first
    await notice.click();
    await page.getByTestId('learn-board').or(receipt).first().waitFor({ timeout: 15_000 });
  }
  if (await receipt.isVisible()) await receipt.click();
}

/** Choose the side in the import question ("Which side do you want to play?"); the first question when there are several chapters. */
export async function chooseSide(page: Page, color: 'white' | 'black') {
  await page.getByTestId(`side-${color}`).first().click();
}

/** In Learn: wait until it is the user's turn and play the move the app asks for (read from the page, so the test needs no move lists). */
export async function playExpected(page: Page, orientation: 'white' | 'black' = 'white') {
  const prompt = page.getByTestId('learn-prompt');
  await expect(prompt).toHaveAttribute('data-phase', 'waiting', { timeout: 15_000 });
  const e = (await prompt.getAttribute('data-expected'))!;
  await playMove(page, 'learn-board', e.slice(0, 2), e.slice(2, 4), orientation);
  await page.waitForFunction(([x]) => document.querySelector('[data-testid="learn-prompt"]')?.getAttribute('data-expected') !== x, [e]);
}

/** In Learn: play a line through, round after round, until it is done ("Line complete"). */
export async function playLearnLine(page: Page, orientation: 'white' | 'black' = 'white') {
  const prompt = page.getByTestId('learn-prompt');
  // three rounds by default: a line takes a few hundred polls
  for (let guard = 0; guard < 600; guard++) {
    const phase = await prompt.getAttribute('data-phase');
    if (phase === 'done') return;
    if (phase === 'waiting') await playExpected(page, orientation);
    else await page.waitForTimeout(30);
  }
  throw new Error('The line did not finish');
}

/** Drag a piece from one square to another (the other way to move a piece than click, click). */
export async function dragMove(page: Page, testId: string, from: string, to: string, orientation: 'white' | 'black' = 'white') {
  const box = (await page.getByTestId(testId).boundingBox())!;
  const sq = box.width / 8;
  const pos = (s: string) => {
    const f = FILES.indexOf(s[0]!);
    const r = Number(s[1]) - 1;
    return { x: box.x + ((orientation === 'white' ? f : 7 - f) + 0.5) * sq, y: box.y + ((orientation === 'white' ? 7 - r : r) + 0.5) * sq };
  };
  const a = pos(from);
  const b = pos(to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}
