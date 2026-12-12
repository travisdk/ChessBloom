import { LICHESS_BASE, LICHESS_EXPLORER } from './config';

/** Minimal HTTP surface so tests can mock Lichess and the app can use Tauri's HTTP plugin. */
export interface HttpResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}
export interface HttpClient {
  request(method: 'GET' | 'HEAD' | 'POST' | 'DELETE', url: string, headers?: Record<string, string>, body?: string): Promise<HttpResponse>;
}

export class LichessError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export const isRateLimited = (e: unknown) => e instanceof LichessError && e.status === 429;
export const isAuthRequired = (e: unknown) => e instanceof LichessError && (e.status === 401 || e.status === 403);

export interface StudyRef {
  studyId: string;
  chapterId?: string;
}

/** Recognise Lichess study or chapter links (including /embed/ and trailing parts). */
export function parseStudyUrl(input: string): StudyRef | undefined {
  const m = input
    .trim()
    .match(/^(?:https?:\/\/)?(?:www\.)?lichess\.org\/study\/(?:embed\/)?([A-Za-z0-9]{8})(?:\/([A-Za-z0-9]{8}))?(?:[/?#.].*)?$/);
  if (!m) return undefined;
  return { studyId: m[1]!, chapterId: m[2] };
}

export interface StudyMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export function parseStudyList(ndjson: string): StudyMeta[] {
  const out: StudyMeta[] = [];
  for (const line of ndjson.split('\n')) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line) as Partial<StudyMeta>;
      if (typeof j.id === 'string' && typeof j.name === 'string') {
        out.push({ id: j.id, name: j.name, createdAt: j.createdAt ?? 0, updatedAt: j.updatedAt ?? 0 });
      }
    } catch {
      /* ignore partial line */
    }
  }
  return out;
}

export const studyUrl = (studyId: string, chapterId?: string) =>
  `${LICHESS_BASE}/study/${studyId}${chapterId ? '/' + chapterId : ''}`;

export const authorUrl = (username: string) => `${LICHESS_BASE}/@/${username}`;

export const studySearchUrl = (query: string) => `${LICHESS_BASE}/study/search?q=${encodeURIComponent(query)}`;

export interface ExplorerMove {
  san: string;
  uci: string;
  white: number;
  draws: number;
  black: number;
  total: number;
}

/** A master game that reached a position (the masters explorer's `topGames`). */
export interface MasterGameRef {
  id: string;
  white: string;
  whiteRating?: number;
  black: string;
  blackRating?: number;
  winner: 'white' | 'black' | null;
  year?: number;
  month?: string;
}

export interface ExplorerResult {
  total: number;
  /** The games of the position by result (white wins, draws, black wins); they add up to `total`. */
  white: number;
  draws: number;
  black: number;
  moves: ExplorerMove[];
  topGames: MasterGameRef[];
}

export class LichessApi {
  constructor(
    private readonly http: HttpClient,
    private readonly opts: { token?: () => string | undefined; onUnauthorized?: () => void } = {},
  ) {}

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const h = { ...extra };
    const t = this.opts.token?.();
    if (t) h.Authorization = `Bearer ${t}`;
    return h;
  }

  private async fetchOk(method: 'GET' | 'HEAD', url: string, extra?: Record<string, string>): Promise<HttpResponse> {
    const sent = this.opts.token?.();
    let res = await this.http.request(method, url, this.headers(extra));
    if (res.status === 401 && sent) {
      // The token is dead (revoked or expired): sign the user out and try once more anonymously,
      // since most endpoints work without a login.
      this.opts.onUnauthorized?.();
      if (!this.opts.token?.()) res = await this.http.request(method, url, this.headers(extra));
    }
    if (res.status === 403 && sent) {
      // A login without the right scope gets 403 on public data, which Lichess serves to anyone.
      // Ask again without the token; the user stays signed in.
      res = await this.http.request(method, url, { ...extra });
    }
    if (res.status === 200) return res;
    throw new LichessError(`Lichess answered ${res.status} for ${url}`, res.status);
  }

  /** All public studies of a user, newest first (ndjson endpoint). */
  async listStudies(username: string): Promise<StudyMeta[]> {
    const res = await this.fetchOk('GET', `${LICHESS_BASE}/api/study/by/${encodeURIComponent(username)}`, {
      Accept: 'application/x-ndjson',
    });
    return parseStudyList(await res.text());
  }

  /** When an account was made (ms): there are no games of it before that. */
  async accountCreatedAt(username: string): Promise<number> {
    const res = await this.fetchOk('GET', `${LICHESS_BASE}/api/user/${encodeURIComponent(username)}`, { Accept: 'application/json' });
    const createdAt = (JSON.parse(await res.text()) as { createdAt?: unknown }).createdAt;
    if (typeof createdAt !== 'number') throw new LichessError('Lichess gave no creation date for the account', res.status);
    return createdAt;
  }

  /**
   * All games of the user that started in a span of time, one JSON object per line with the PGN inside. No `max`: with
   * it Lichess leaves out games in the middle of the span, so a list cannot be read page by page.
   */
  async userGames(username: string, q: { perfs: readonly string[]; since?: number; until?: number }): Promise<string> {
    const params = new URLSearchParams({ perfType: q.perfs.join(','), pgnInJson: 'true', clocks: 'false', evals: 'false', opening: 'true' });
    if (q.since !== undefined) params.set('since', String(q.since));
    if (q.until !== undefined) params.set('until', String(q.until));
    const res = await this.fetchOk('GET', `${LICHESS_BASE}/api/games/user/${encodeURIComponent(username)}?${params}`, {
      Accept: 'application/x-ndjson',
    });
    return res.text();
  }

  /** Cheap change check: the Last-Modified header of the study export. */
  async studyLastModified(studyId: string): Promise<string | null> {
    const res = await this.fetchOk('HEAD', `${LICHESS_BASE}/api/study/${studyId}.pgn`);
    return res.headers.get('last-modified');
  }

  async exportStudy(studyId: string): Promise<{ pgn: string; lastModified: string | null }> {
    const res = await this.fetchOk('GET', `${LICHESS_BASE}/api/study/${studyId}.pgn?clocks=false&source=false`);
    return { pgn: await res.text(), lastModified: res.headers.get('last-modified') };
  }

  async exportChapter(studyId: string, chapterId: string): Promise<string> {
    const res = await this.fetchOk('GET', `${LICHESS_BASE}/api/study/${studyId}/${chapterId}.pgn?clocks=false&source=false`);
    return res.text();
  }

  /** Raw explorer answer (JSON text) for the masters database or Lichess players with a rating and speed filter. */
  async explorerRaw(q: ExplorerQuery): Promise<string> {
    const params = new URLSearchParams({ fen: q.fen, moves: String(q.moves ?? 12), topGames: String(q.topGames ?? 0), recentGames: '0' });
    if (q.source === 'lichess') {
      params.set('variant', 'standard');
      if (q.ratings?.length) params.set('ratings', q.ratings.join(','));
      if (q.speeds?.length) params.set('speeds', q.speeds.join(','));
    }
    const res = await this.fetchOk('GET', `${LICHESS_EXPLORER}/${q.source}?${params}`, { Accept: 'application/json' });
    return res.text();
  }

  /** The PGN of one public game (a master game from the masters explorer). */
  async gamePgn(id: string): Promise<string> {
    const res = await this.fetchOk('GET', `${LICHESS_BASE}/game/export/${encodeURIComponent(id)}.pgn?clocks=false&evals=false`, {
      Accept: 'application/x-chess-pgn',
    });
    return res.text();
  }

  /** Opening explorer (Lichess players). Needs a logged-in user on current Lichess. */
  async explorer(fen: string, moves = 6): Promise<ExplorerResult> {
    const url = `${LICHESS_EXPLORER}/lichess?variant=standard&fen=${encodeURIComponent(fen)}&moves=${moves}&topGames=0&recentGames=0`;
    const res = await this.fetchOk('GET', url, { Accept: 'application/json' });
    return parseExplorer(await res.text());
  }
}

export type ExplorerSource = 'masters' | 'lichess';

export interface ExplorerQuery {
  source: ExplorerSource;
  fen: string;
  /** Lichess rating groups (0, 1000, 1200, ... 2500); only for `lichess`. */
  ratings?: number[];
  /** blitz, rapid, classical ...; only for `lichess`. */
  speeds?: string[];
  /** Number of moves to list (default 12). */
  moves?: number;
  /** Masters only: how many master games to list (the explorer allows at most 15). */
  topGames?: number;
}

/**
 * White wins, draws and black wins of a move as whole percentages that always add up to 100
 * (largest-remainder rounding). A move with no games gives 0, 0, 0.
 */
export function outcomeShares(m: { white: number; draws: number; black: number }): [number, number, number] {
  const parts = [m.white, m.draws, m.black].map((n) => Math.max(0, n));
  const total = parts[0]! + parts[1]! + parts[2]!;
  if (total === 0) return [0, 0, 0];
  const exact = parts.map((n) => (n / total) * 100);
  const floor = exact.map(Math.floor);
  let left = 100 - floor.reduce((a, b) => a + b, 0);
  const order = [0, 1, 2].sort((i, j) => exact[j]! - floor[j]! - (exact[i]! - floor[i]!));
  for (const i of order) {
    if (left <= 0) break;
    floor[i]!++;
    left--;
  }
  return [floor[0]!, floor[1]!, floor[2]!];
}

/** Bar length in percent: the most played move fills the row, others in proportion (never thinner than a sliver you can see). */
export function barScale(total: number, maxTotal: number): number {
  if (maxTotal <= 0 || total <= 0) return 0;
  return Math.min(100, Math.max(6, Math.round((total / maxTotal) * 100)));
}

export function parseExplorer(json: string): ExplorerResult {
  const j = JSON.parse(json) as {
    white?: number;
    draws?: number;
    black?: number;
    moves?: { san: string; uci: string; white: number; draws: number; black: number }[];
    topGames?: {
      id: string;
      uci: string;
      winner?: 'white' | 'black' | null;
      white: { name: string; rating?: number };
      black: { name: string; rating?: number };
      year?: number;
      month?: string;
    }[];
  };
  const topGames: MasterGameRef[] = (j.topGames ?? []).map((g) => ({
    id: g.id,
    white: g.white.name,
    whiteRating: g.white.rating,
    black: g.black.name,
    blackRating: g.black.rating,
    winner: g.winner ?? null,
    year: g.year,
    month: g.month,
  }));
  const moves = (j.moves ?? []).map((m) => ({
    san: m.san,
    uci: m.uci,
    white: m.white,
    draws: m.draws,
    black: m.black,
    total: m.white + m.draws + m.black,
  }));
  const [white, draws, black] = [j.white ?? 0, j.draws ?? 0, j.black ?? 0];
  return { total: white + draws + black, white, draws, black, moves, topGames };
}
