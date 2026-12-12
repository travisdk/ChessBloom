import { useEffect, useMemo, useRef, useState } from 'react';
import { pairMoves } from '../core/moveRows';
import { SanText } from './SanText';
import { recognizeAlong } from '../core/catalog';
import { playBoardMove, START_FEN } from '../core/chessutil';
import { validateFen } from '../core/analysisTree';
import { acceptsDraw, HUMAN_MAX_PLY, humanOpeningMove } from '../core/opponent';
import { bookMove, openingCheck, randomLine } from '../core/openingCheck';
import type { RepertoireEntry } from '../core/openingCheck';
import { DEFAULT_LEVEL, LEVELS, levelParams, pickMove, ratingGroupsFor, searchOptions, thinkDelay } from '../core/strength';
import {
  CLOCKS,
  afterMoveMs,
  agreeDraw,
  clockLabel,
  clockStartMs,
  currentFen,
  formatClock,
  gamePgn,
  newGame,
  playMove,
  resign,
  sideToMove,
  takeBack,
  timeout,
} from '../core/game';
import type { ClockSetting, EndReason, GameState } from '../core/game';
import { playUci } from '../core/engine';
import type { Color } from '../core/types';
import type { PlayedGameInput, PlayedGameRow } from '../data/repositories';
import type { Key } from '../i18n';
import { useApp } from './app';
import { usePageShown } from './keepAlive';
import { Board } from './Board';
import { copyText } from './clipboard';
import { BoardBar, useFlip } from './color';
import { Page, YouAreIn } from './components';
import { useAsync } from './hooks';
import { MoveList, useBoardHeight } from './MoveList';
import { OpeningCheckPanel } from './OpeningCheckPanel';
import type { Route } from './routes';
import { sounds } from './sound';

type PlayRoute = Extract<Route, { name: 'play' }>;

interface Prefs {
  color: Color | 'random';
  level: number;
  /** Index into CLOCKS, or -1 for no clock. */
  clock: number;
  human: boolean;
  takebacks: boolean;
  start: 'normal' | 'here' | 'opening';
  openingId?: number;
}

const DEFAULT_PREFS: Prefs = { color: 'white', level: DEFAULT_LEVEL, clock: -1, human: true, takebacks: true, start: 'normal' };
const PREFS_KEY = 'play:prefs';

/** Everything a game needs once it has started. */
interface Setup {
  userColor: Color;
  level: number;
  clock?: ClockSetting;
  human: boolean;
  takebacks: boolean;
  startFen: string;
  /** Moves already played when the game begins ("from this position"). */
  startUcis: string[];
  /** A line of the repertoire the opponent follows as long as the user does (practising an opening). */
  bookLine?: string[];
  openingId?: number;
  openingName?: string;
  prefs: Prefs;
  /** An unfinished game being continued: its saved row (the moves it already has are replayed). */
  resume?: { id: number; ucis: string[]; hints: number; startedAt: number };
}

const LEVEL_GROUP_KEY: Record<string, Key> = { beginner: 'lvlBeginner', club: 'lvlClub', strong: 'lvlStrong', master: 'lvlMaster' };
const REASON_KEY: Record<EndReason, Key> = {
  checkmate: 'endCheckmate',
  stalemate: 'endStalemate',
  resigned: 'endResigned',
  agreed: 'endAgreed',
  insufficient: 'endInsufficient',
  fifty: 'endFifty',
  repetition: 'endRepetition',
  timeout: 'endTimeout',
};

export function PlayPage({ route }: { route: PlayRoute }) {
  const { repos, t } = useApp();
  const [setup, setSetup] = useState<Setup | undefined>();
  const [prefs, setPrefs] = useState<Prefs | undefined>();
  const [round, setRound] = useState(0); // a new game is a new component, so nothing is left over from the last one
  // continuing an unfinished game: undefined while loading, null when it is no longer there (or already finished)
  const [resumed, setResumed] = useState<Setup | null | undefined>();
  /** A new game was asked for from a continued one: the setup is shown from then on. */
  const [leftResumed, setLeftResumed] = useState(false);
  useEffect(() => {
    if (route.resumeId === undefined) return;
    setResumed(undefined);
    void repos.games.get(route.resumeId).then((r) => setResumed(r && r.status === 'ongoing' ? setupFromRecord(r) : null));
  }, [repos, route.resumeId]);
  useEffect(() => {
    void repos.settings.getRaw(PREFS_KEY).then((raw) => {
      const saved = { ...DEFAULT_PREFS, ...(raw as Partial<Prefs> | undefined) };
      // arriving from a position or an opening decides what to start from; the other choices are remembered
      const start: Prefs['start'] = route.openingId !== undefined ? 'opening' : route.fen ? 'here' : saved.start === 'here' ? 'normal' : saved.start;
      setPrefs({ ...saved, start, openingId: route.openingId ?? saved.openingId });
    });
  }, [repos, route.fen, route.openingId]);
  if (route.resumeId !== undefined && !leftResumed) {
    if (resumed === undefined) return <main className="page" />;
    if (resumed === null) return <Page title={t('playTitle')}><p className="muted" data-testid="game-missing">{t('gameNotFound')}</p></Page>;
    return <PlayGame key={`resume-${route.resumeId}`} setup={resumed} onNew={() => setLeftResumed(true)} onAgain={() => setLeftResumed(true)} />;
  }
  if (!prefs) return <main className="page" />;
  const start = (s: Setup) => {
    setRound((r) => r + 1);
    setSetup(s);
  };
  if (setup) return <PlayGame key={round} setup={setup} onNew={() => setSetup(undefined)} onAgain={start} />;
  return <SetupScreen route={route} prefs={prefs} onPrefs={setPrefs} onStart={start} />;
}

// ---------------------------------------------------------------- setup

/** The setup that continues a saved, unfinished game: the same colour and level, the moves it already has. */
export function setupFromRecord(r: PlayedGameRow): Setup {
  return {
    userColor: r.color,
    level: r.level,
    human: false,
    takebacks: true,
    startFen: r.startFen,
    startUcis: [],
    openingName: r.opening || undefined,
    prefs: { ...DEFAULT_PREFS, color: r.color, level: r.level, human: false },
    resume: { id: r.id, ucis: r.ucis, hints: r.hints, startedAt: r.playedAt },
  };
}

/** Turn the choices into a game: the colour drawn if random, a line picked if practising an opening. */
export async function makeSetup(repos: ReturnType<typeof useApp>['repos'], route: PlayRoute, p: Prefs): Promise<Setup | undefined> {
  let userColor: Color = p.color === 'random' ? (Math.random() < 0.5 ? 'white' : 'black') : p.color;
  let startFen = START_FEN;
  let startUcis: string[] = [];
  let bookLine: string[] | undefined;
  let openingName: string | undefined;
  let openingId: number | undefined;
  if (p.start === 'here' && route.fen) {
    const f = validateFen(route.fen);
    if (!f.ok) return undefined;
    startFen = f.fen;
    startUcis = route.ucis ?? [];
  } else if (p.start === 'opening' && p.openingId !== undefined) {
    const row = await repos.openings.get(p.openingId);
    const tree = row ? await repos.openings.getTree(row.id, row.color) : undefined;
    if (!row || !tree) return undefined;
    userColor = row.color;
    startFen = tree.startFen;
    bookLine = randomLine(tree).ucis;
    openingName = row.name;
    openingId = row.id;
  }
  return {
    userColor,
    level: p.level,
    clock: p.clock >= 0 ? CLOCKS[p.clock] : undefined,
    human: p.human,
    takebacks: p.takebacks,
    startFen,
    startUcis,
    bookLine,
    openingId,
    openingName,
    prefs: p,
  };
}

function SetupScreen({ route, prefs, onPrefs, onStart }: { route: PlayRoute; prefs: Prefs; onPrefs: (p: Prefs) => void; onStart: (s: Setup) => void }) {
  const { repos, t, go, version, authState } = useApp();
  const openings = useAsync(() => repos.openings.list(), [version]);
  const games = useAsync(() => repos.games.list(), [version]);
  const unfinished = (games.data ?? []).filter((g) => g.status === 'ongoing');
  const [error, setError] = useState(false);
  const idx = LEVELS.findIndex((l) => l.elo === levelParams(prefs.level).elo);
  const lv = LEVELS[idx]!;
  const set = (patch: Partial<Prefs>) => onPrefs({ ...prefs, ...patch });
  const chosenOpening = openings.data?.find((o) => o.id === prefs.openingId);
  const forcedColor = prefs.start === 'opening' && chosenOpening ? chosenOpening.color : undefined;

  async function start() {
    const p = { ...prefs, openingId: prefs.start === 'opening' ? (prefs.openingId ?? openings.data?.[0]?.id) : prefs.openingId };
    const s = await makeSetup(repos, route, p);
    if (!s) return setError(true);
    await repos.settings.setRaw(PREFS_KEY, { ...p, start: p.start === 'here' ? 'normal' : p.start });
    onStart(s);
  }

  return (
    <Page title={t('playTitle')} subtitle={t('playSub')}>
      <div className="play-setup" data-testid="play-setup">
        <section aria-labelledby="pc-h">
          <h2 id="pc-h">{t('playColor')}</h2>
          <div className="segmented" role="radiogroup" aria-label={t('playColor')}>
            {(['white', 'black', 'random'] as const).map((c) => {
              const on = (forcedColor ?? prefs.color) === c;
              return (
                <button key={c} role="radio" aria-checked={on} className={on ? 'on' : ''} disabled={forcedColor !== undefined} onClick={() => set({ color: c })} data-testid={`play-color-${c}`}>
                  {c !== 'random' && <span className={`dot ${c}`} aria-hidden />} {t(c === 'random' ? 'colorRandom' : c)}
                </button>
              );
            })}
          </div>
          {forcedColor && <p className="muted small">{t('playColorFixed', { side: t(forcedColor === 'white' ? 'whiteLc' : 'blackLc') })}</p>}
        </section>

        <section aria-labelledby="pl-h">
          <h2 id="pl-h">{t('playLevel')}</h2>
          <p className="level-big" data-testid="play-level-label" data-elo={lv.elo}>
            <b>{lv.elo}</b> · {t(LEVEL_GROUP_KEY[lv.group]!)}
          </p>
          <input type="range" min={0} max={LEVELS.length - 1} step={1} value={idx} onChange={(e) => set({ level: LEVELS[Number(e.target.value)]!.elo })} aria-label={t('playLevel')} data-testid="play-level" className="level-range" />
          <div className="level-ends muted small">
            <span>{t('lvlBeginner')}</span>
            <span>{t('lvlMaster')}</span>
          </div>
        </section>

        <section aria-labelledby="ps-h">
          <h2 id="ps-h">{t('playStart')}</h2>
          <div className="radio-list" role="radiogroup" aria-label={t('playStart')}>
            <label className="radio">
              <input type="radio" name="start" checked={prefs.start === 'normal'} onChange={() => set({ start: 'normal' })} data-testid="play-start-normal" /> {t('startNormal')}
            </label>
            {route.fen && (
              <label className="radio">
                <input type="radio" name="start" checked={prefs.start === 'here'} onChange={() => set({ start: 'here' })} data-testid="play-start-here" /> {t('startHere')}
              </label>
            )}
            {(openings.data?.length ?? 0) > 0 && (
              <label className="radio">
                <input type="radio" name="start" checked={prefs.start === 'opening'} onChange={() => set({ start: 'opening', openingId: prefs.openingId ?? openings.data![0]!.id })} data-testid="play-start-opening" /> {t('startOpening')}
              </label>
            )}
          </div>
          {prefs.start === 'opening' && (
            <>
              <select value={prefs.openingId ?? openings.data?.[0]?.id ?? ''} onChange={(e) => set({ openingId: Number(e.target.value) })} aria-label={t('startOpening')} data-testid="play-opening">
                {openings.data?.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} · {t(o.color)}
                  </option>
                ))}
              </select>
              <p className="muted small">{t('startOpeningHint')}</p>
            </>
          )}
        </section>

        <section aria-labelledby="pk-h">
          <h2 id="pk-h">{t('playClock')}</h2>
          <select value={prefs.clock} onChange={(e) => set({ clock: Number(e.target.value) })} aria-label={t('playClock')} data-testid="play-clock">
            <option value={-1}>{t('clockNone')}</option>
            {CLOCKS.map((c, i) => (
              <option key={clockLabel(c)} value={i}>
                {clockLabel(c)}
              </option>
            ))}
          </select>
        </section>

        <section className="play-options">
          <label className="check">
            <input type="checkbox" checked={prefs.human} onChange={(e) => set({ human: e.target.checked })} data-testid="play-human" /> {t('humanOpening')}
          </label>
          <p className="muted small">{authState.phase === 'in' ? t('humanOpeningHint') : t('humanOpeningNeedsLogin')}</p>
          <label className="check">
            <input type="checkbox" checked={prefs.takebacks} onChange={(e) => set({ takebacks: e.target.checked })} data-testid="play-takebacks" /> {t('allowUndo')}
          </label>
        </section>

        {error && <p className="error-text" role="alert">{t('playCannotStart')}</p>}
        <p>
          <button className="btn primary big" onClick={() => void start()} data-testid="play-start">
            {t('startGame')}
          </button>
        </p>
      </div>

      <section aria-labelledby="mg-h" className="my-games">
        <h2 id="mg-h">{t('myGames')}</h2>
        {unfinished.length > 0 && (
          <>
            <h3 className="small-heading">{t('gamesUnfinished')}</h3>
            <ul className="saved-list" data-testid="unfinished-list">
              {unfinished.map((g) => (
                <li key={g.id} data-testid="unfinished-row" className="game-row">
                  <span>
                    {new Date(g.playedAt).toLocaleDateString()} · {t('levelShort', { n: g.level })} · {t(g.color)}
                    {g.opening ? ` · ${g.opening}` : ''}
                  </span>{' '}
                  <button className="btn ghost small" onClick={() => go({ name: 'play', resumeId: g.id })} data-testid="unfinished-continue">
                    {t('gameResume')}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {(games.data?.length ?? 0) === 0 ? <p className="muted">{t('noGames')}</p> : null}
        <p>
          <button className="btn ghost" onClick={() => go({ name: 'games' })} data-testid="games-open">
            {t('gamesOpenAll')}
          </button>
        </p>
      </section>
    </Page>
  );
}

// ---------------------------------------------------------------- the game

function PlayGame({ setup, onNew, onAgain }: { setup: Setup; onNew: () => void; onAgain: (s: Setup) => void }) {
  const { t, go, repos, engine, catalog, makeExplorer, authState, bump, settings, version } = useApp();
  const me = setup.userColor;
  const colRef = useRef<HTMLDivElement>(null);
  const boardH = useBoardHeight(colRef);
  const [game, setGame] = useState<GameState>(() => {
    let g = newGame(setup.startFen);
    for (const u of [...setup.startUcis, ...(setup.resume?.ucis ?? [])]) g = playMove(g, u) ?? g;
    return g;
  });
  // the moves a game starts with ("from this position") cannot be taken back; a continued game's moves can
  const baseLen = useRef(setup.startUcis.length).current;
  const [thinking, setThinking] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [hint, setHint] = useState<{ fen: string; orig: string; dest: string } | undefined>();
  const [hints, setHints] = useState(setup.resume?.hints ?? 0);
  const [msg, setMsg] = useState<Key | undefined>();
  const [confirmResign, setConfirmResign] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [copied, setCopied] = useState(false);
  const flip = useFlip(me);
  const [left, setLeft] = useState<Record<Color, number> | undefined>(setup.clock ? { white: clockStartMs(setup.clock), black: clockStartMs(setup.clock) } : undefined);
  const humanDone = useRef(false);
  const fen = currentFen(game);
  const turn = sideToMove(game);
  const over = !!game.end;
  const myTurn = !over && turn === me;
  const last = game.moves.at(-1);

  // ---- the opponent
  const shown = usePageShown();
  useEffect(() => {
    if (over || turn === me || !shown) return;
    let alive = true;
    setThinking(true);
    setFailed(false);
    void (async () => {
      const level = levelParams(setup.level);
      const started = Date.now();
      const delay = thinkDelay(level, Math.random, left?.[turn]);
      const played = game.moves.map((m) => m.uci);
      let uci: string | undefined = setup.bookLine ? bookMove(setup.bookLine, played) : undefined;
      if (!uci && setup.human && authState.phase === 'in' && game.moves.length < HUMAN_MAX_PLY && !humanDone.current) {
        try {
          const res = await makeExplorer().query({ source: 'lichess', fen, ratings: ratingGroupsFor(level.elo), speeds: ['blitz', 'rapid', 'classical'], moves: 10 });
          const m = humanOpeningMove(res.moves);
          if (m) uci = m.uci;
          else humanDone.current = true; // too little data here: the computer plays on its own from now
        } catch {
          humanDone.current = true;
        }
      }
      if (!uci || !playUci(fen, uci)) {
        const a = await engine.analyse(fen, searchOptions(level));
        uci = pickMove(a.lines, level)?.move;
      }
      const wait = delay - (Date.now() - started);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (!alive || !uci) return;
      setGame((g) => (g.moves.length === game.moves.length ? (playMove(g, uci!) ?? g) : g));
      setThinking(false);
    })().catch(() => {
      if (!alive) return;
      setThinking(false);
      setFailed(true);
    });
    return () => {
      alive = false;
      setThinking(false);
      engine.stop();
    };
    // the opponent moves when the game changes (a move, an undo, the end)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game.moves.length, over, retry, shown]);

  // sounds, and the clock gets its increment when a move is made
  const lenRef = useRef(game.moves.length);
  useEffect(() => {
    if (game.moves.length > lenRef.current && last) {
      (last.san.includes('x') ? sounds.capture : sounds.move)();
      if (setup.clock) setLeft((l) => l && { ...l, [last.by]: afterMoveMs(l[last.by], setup.clock!) });
    }
    lenRef.current = game.moves.length;
    setHint(undefined);
    setMsg(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game.moves.length]);
  useEffect(() => {
    if (over) sounds.done();
  }, [over]);

  // ---- the clock
  useEffect(() => {
    if (!setup.clock || over || !shown) return; // the clocks stand while the game is not on screen
    let prev = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const dt = now - prev;
      prev = now;
      setLeft((l) => {
        if (!l) return l;
        const next = { ...l, [turn]: l[turn] - dt };
        return next;
      });
    }, 250);
    return () => clearInterval(timer);
  }, [turn, over, setup.clock, shown]);
  useEffect(() => {
    if (left && !over && left[turn] <= 0) setGame((g) => timeout(g, turn));
  }, [left, turn, over]);

  // ---- the user's move
  function onMove(orig: string, dest: string) {
    if (!myTurn || thinking) return;
    const m = playBoardMove(fen, orig, dest);
    const next = m ? playMove(game, m.uci, { hinted: hint?.fen === fen }) : undefined;
    if (!next) return setNonce((n) => n + 1);
    setGame(next);
  }
  const interactive = useMemo(() => (myTurn && !thinking ? { color: me, onMove } : null), [myTurn, thinking, me, game]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- buttons
  async function giveHint() {
    if (!myTurn) return;
    const a = await engine.analyse(fen, { depth: 12, multipv: 1 });
    const m = a.lines[0]?.move;
    if (!m) return;
    setHint({ fen, orig: m.slice(0, 2), dest: m.slice(2, 4) });
    setHints((h) => h + 1);
    setMsg('hintNoted');
  }
  async function offerDraw() {
    if (!myTurn) return;
    const a = await engine.analyse(fen, { depth: 10, multipv: 1 });
    const s = a.lines[0]?.score;
    // the engine's score is for the side to move (the user): from the opponent's side it is the opposite
    const cp = s?.cp === undefined ? undefined : -s.cp;
    if (acceptsDraw(cp, game.moves.length, s?.mate)) setGame((g) => agreeDraw(g));
    else setMsg('drawDeclined');
  }
  function undo() {
    const plies = turn === me ? 2 : 1;
    if (game.moves.length - plies < baseLen) return;
    setGame((g) => takeBack(g, plies));
  }
  const canUndo = setup.takebacks && !over && game.moves.length - (turn === me ? 2 : 1) >= baseLen && game.moves.length > baseLen;

  // ---- the opening, the game as PGN, and the repertoire
  const fens = useMemo(() => [game.startFen, ...game.moves.map((m) => m.fen)], [game]);
  const opening = useMemo(() => recognizeAlong(catalog, fens), [catalog, fens]);
  const startedAt = useRef(setup.resume?.startedAt ?? Date.now()).current;
  const pgn = useMemo(
    () =>
      gamePgn(game, {
        white: me === 'white' ? t('pgnYou') : t('pgnComputer', { n: setup.level }),
        black: me === 'black' ? t('pgnYou') : t('pgnComputer', { n: setup.level }),
        opening: opening?.name,
        date: new Date(startedAt),
      }),
    [game, me, opening, setup.level, startedAt, t],
  );

  // ---- leaving the repertoire, while playing
  const trees = useAsync(async (): Promise<RepertoireEntry[]> => {
    const rows = (await repos.openings.list()).filter((r) => r.color === me);
    const out: RepertoireEntry[] = [];
    for (const r of rows) {
      const tree = await repos.openings.getTree(r.id, r.color);
      if (tree) out.push({ id: r.id, name: r.name, tree });
    }
    return out;
  }, [me, version]);
  // where the game left the repertoire (kept after the game ends too: it is marked when the game is replayed)
  const check = useMemo(() => (trees.data ? openingCheck(me, game.moves, trees.data, setup.openingId) : undefined), [trees.data, game.moves, me, setup.openingId]);
  const deviationPly = check && (check.kind === 'user' || check.kind === 'opponent') ? check.ply : null;
  const departed = !over && deviationPly !== null;

  // ---- saved while it is played (so it can be continued) and when it ends; saves run one after the other
  const recordId = useRef<number | undefined>(setup.resume?.id);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    if (game.moves.length === 0 && !game.end) return;
    const input: PlayedGameInput = {
      playedAt: startedAt,
      level: setup.level,
      color: me,
      result: game.end?.result ?? '*',
      reason: game.end?.reason ?? '',
      opening: opening?.name ?? '',
      eco: opening?.eco ?? '',
      hints,
      pgn,
      status: game.end ? 'finished' : 'ongoing',
      gameType: 'free',
      startFen: game.startFen,
      ucis: game.moves.map((m) => m.uci),
      deviationPly,
    };
    saveQueue.current = saveQueue.current
      .then(async () => {
        recordId.current = await repos.games.save({ ...input, id: recordId.current }, Date.now());
        bump();
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game, hints, deviationPly]);

  const hintShape = hint && hint.fen === fen ? [{ orig: hint.orig, dest: hint.dest, color: 'green' as const }] : undefined;
  const status = over ? 'over' : myTurn ? 'mine' : 'thinking';
  const won = game.end?.winner === me;
  const checkNow = !!last && /[+#]/.test(last.san);

  return (
    <Page title={t('playGameTitle', { n: setup.level })} subtitle={setup.openingName ? t('playOpeningSub', { name: setup.openingName }) : undefined}>
      <div className="two-col play">
        <div className="col-board" ref={colRef}>
          <BoardBar color={me} flip={flip.button} />
          {setup.clock && left && <Clock ms={left[me === 'white' ? 'black' : 'white']} active={!over && turn !== me} who="opponent" />}
          <Board
            fen={fen}
            orientation={flip.orientation}
            lastMove={last ? [last.uci.slice(0, 2), last.uci.slice(2, 4)] : undefined}
            shapes={hintShape}
            interactive={interactive}
            nonce={nonce}
            check={checkNow}
            testId="play-board"
          />
          {setup.clock && left && <Clock ms={left[me]} active={!over && turn === me} who="me" />}
          {opening && <YouAreIn opening={opening} />}
          {departed && (
            <p className="muted small" data-testid="left-repertoire">
              {t('leftRepertoire')}
            </p>
          )}
        </div>
        <div className="col-side">
          <p className="play-status" role="status" data-testid="play-status" data-phase={status} data-turn={turn}>
            {over ? t('gameOver') : myTurn ? t('yourMove') : t('opponentThinking')}
            {thinking && !over && <span className="spinner" aria-hidden />}
          </p>
          {failed && !over && (
            <p className="error-text" role="alert" data-testid="engine-failed">
              {t('engineFailed')}{' '}
              <button className="btn ghost small" onClick={() => setRetry((r) => r + 1)} data-testid="engine-retry">
                {t('tryAgain')}
              </button>
            </p>
          )}
          {msg && (
            <p className="muted" role="status" data-testid="play-msg">
              {t(msg)}
            </p>
          )}
          {!over && (
            <div className="row-actions play-buttons">
              {setup.takebacks && (
                <button className="btn ghost" onClick={undo} disabled={!canUndo} data-testid="play-undo">
                  {t('undoMove')}
                </button>
              )}
              {/* the game is kept among the unfinished ones */}
              <button className="btn ghost" onClick={onNew} data-testid="play-new">
                {t('newGame')}
              </button>
              <button className="btn ghost" onClick={() => void giveHint()} disabled={!myTurn} data-testid="play-hint">
                {t('hint')}
              </button>
              <button className="btn ghost" onClick={() => void offerDraw()} disabled={!myTurn} data-testid="play-draw">
                {t('offerDraw')}
              </button>
              {!confirmResign ? (
                <button className="btn ghost" onClick={() => setConfirmResign(true)} data-testid="play-resign">
                  {t('resign')}
                </button>
              ) : (
                <span className="confirm-inline" role="alert">
                  {t('resignSure')}{' '}
                  <button className="btn primary" onClick={() => { setGame((g) => resign(g, me)); setConfirmResign(false); }} data-testid="play-resign-yes">
                    {t('resignYes')}
                  </button>{' '}
                  <button className="btn ghost" onClick={() => setConfirmResign(false)}>
                    {t('cancel')}
                  </button>
                </span>
              )}
            </div>
          )}
          <MoveList
            testId="game-moves"
            label={t('moves')}
            height={boardH}
            rows={pairMoves(
              game.moves.map((m, i) => (
                <span key={i} className={`mv plain ${i === game.moves.length - 1 ? 'on' : ''}`} data-current={i === game.moves.length - 1 ? 'true' : undefined}>
                  <SanText san={m.san} notation={settings.moveNotation} by={m.by} />
                </span>
              )),
              game.startFen,
            )}
            empty={<span className="muted">{t('noMovesYet')}</span>}
          />

          {game.end && (
            <section className="result-panel" data-testid="result-panel" data-result={game.end.result} data-reason={game.end.reason} aria-labelledby="res-h">
              <h2 id="res-h">{game.end.winner === undefined ? t('resultDraw') : won ? t('resultWin') : t('resultLoss')}</h2>
              <p data-testid="result-reason">{t(REASON_KEY[game.end.reason])}</p>
              <div className="row-actions">
                <button className="btn primary" onClick={() => go({ name: 'analysis', pgn, review: me })} data-testid="analyse-game">
                  {t('analyseGame')}
                </button>
                {recordId.current !== undefined && (
                  <button className="btn ghost" onClick={() => go({ name: 'game', id: recordId.current! })} data-testid="replay-game">
                    {t('gameOpen')}
                  </button>
                )}
                <button className="btn ghost" onClick={async () => { void (await copyText(pgn)); setCopied(true); }} data-testid="copy-game">
                  {copied ? t('copiedPgn') : t('copyPgn')}
                </button>
                <button
                  className="btn ghost"
                  onClick={() => void makeSetup(repos, { name: 'play', fen: setup.startFen, ucis: setup.startUcis }, setup.prefs.start === 'here' ? { ...setup.prefs, start: 'here' } : setup.prefs).then((s) => s && onAgain(s))}
                  data-testid="play-again"
                >
                  {t('playAgain')}
                </button>
                <button className="btn ghost" onClick={onNew} data-testid="play-new">
                  {t('newGame')}
                </button>
              </div>
              <OpeningCheckPanel userColor={me} moves={game.moves} preferred={setup.openingId} />
            </section>
          )}
        </div>
      </div>
    </Page>
  );
}

function Clock({ ms, active, who }: { ms: number; active: boolean; who: 'me' | 'opponent' }) {
  return (
    <div className={`game-clock ${active ? 'active' : ''} ${ms < 20_000 ? 'low' : ''}`} data-testid={`clock-${who}`} aria-label={formatClock(ms)}>
      {formatClock(ms)}
    </div>
  );
}
