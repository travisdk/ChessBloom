import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { pathOf } from '../core/catalog';
import { matchByMoves } from '../core/matching';
import { PuzzleRun, adjustLevel, pickPuzzle } from '../core/puzzle';
import type { Puzzle } from '../core/puzzleData';
import type { Color } from '../core/types';
import { playBoardMove } from '../core/chessutil';
import { loadFamily, puzzlesFor } from '../data/puzzleStore';
import type { PuzzleCardRow } from '../data/repositories';
import { useApp } from './app';
import { useCloseWhenLeft } from './keepAlive';
import { Board } from './Board';
import { ExternalLink, Page } from './components';
import { BoardBar, useFlip } from './color';
import { PositionActions } from './PositionActions';
import { useAsync } from './hooks';
import type { Route } from './routes';
import { setSoundEnabled, sounds } from './sound';

const OPPONENT_MS = 450;
const REPLY_MS = 380;
/** Below this many puzzles for a variant, the whole family is used. */
const MIN_POOL = 8;

const openingTitle = (path: string[]) => (path.length <= 1 ? (path[0] ?? '') : `${path[0]}: ${path.slice(1).join(', ')}`);

type Outcome = 'clean' | 'late';

/** One puzzle on a board: the opponent's first move, then the user finds the solution. */
function PuzzlePlayer({
  puzzle,
  kind,
  onResult,
  onNext,
  nextLabel,
}: {
  puzzle: Puzzle;
  kind: 'new' | 'review';
  onResult: (failed: boolean) => void;
  onNext: () => void;
  nextLabel: string;
}) {
  const { t, settings } = useApp();
  const run = useMemo(() => new PuzzleRun(puzzle), [puzzle]);
  const flip = useFlip(run.color);
  const [fen, setFen] = useState(puzzle.fen);
  const [lastMove, setLastMove] = useState<[string, string] | undefined>();
  const [phase, setPhase] = useState<'opponent' | 'user' | 'done'>('opponent');
  const [nonce, setNonce] = useState(0);
  const [arrow, setArrow] = useState<{ orig: string; dest: string } | undefined>();
  const [note, setNote] = useState<{ kind: 'ok' | 'bad' | 'info'; text: string } | undefined>();
  const [outcome, setOutcome] = useState<Outcome | undefined>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  setSoundEnabled(settings.sound);

  useEffect(() => {
    timer.current = setTimeout(() => {
      const step = run.start();
      (step.san.includes('x') ? sounds.capture : sounds.move)();
      setFen(step.fen);
      setLastMove([step.uci.slice(0, 2), step.uci.slice(2, 4)]);
      setPhase('user');
    }, OPPONENT_MS);
    return () => clearTimeout(timer.current);
  }, [run]);

  const handleMove = useCallback(
    (orig: string, dest: string) => {
      if (phase !== 'user') return;
      const played = playBoardMove(fen, orig, dest);
      if (!played) {
        setNonce((n) => n + 1);
        return;
      }
      const answer = run.answer(played.uci);
      if (answer.kind === 'wrong') {
        sounds.wrong();
        setNonce((n) => n + 1);
        setArrow(undefined);
        setNote({ kind: 'bad', text: t('puzzleWrong') });
        return;
      }
      (answer.played.san.includes('x') ? sounds.capture : sounds.correct)();
      setFen(answer.played.fen);
      setLastMove([answer.played.uci.slice(0, 2), answer.played.uci.slice(2, 4)]);
      setArrow(undefined);
      setNote(undefined);
      if (answer.kind === 'solved') {
        setPhase('done');
        setOutcome(run.failed ? 'late' : 'clean');
        sounds.done();
        onResult(run.failed);
        return;
      }
      setPhase('opponent');
      const reply = answer.reply!;
      timer.current = setTimeout(() => {
        (reply.san.includes('x') ? sounds.capture : sounds.move)();
        setFen(reply.fen);
        setLastMove([reply.uci.slice(0, 2), reply.uci.slice(2, 4)]);
        setPhase('user');
      }, REPLY_MS);
    },
    [phase, fen, run, t, onResult],
  );

  const showSolution = () => {
    const uci = run.reveal();
    if (uci) setArrow({ orig: uci.slice(0, 2), dest: uci.slice(2, 4) });
  };

  const interactive = useMemo(() => (phase === 'user' ? { color: run.color, onMove: handleMove } : null), [phase, run, handleMove]);
  const opening = openingTitle(puzzle.opening);
  const colorWord = t(run.color === 'white' ? 'whiteLc' : 'blackLc');

  return (
    <div className="two-col drill" data-testid="puzzle" data-puzzle-id={puzzle.id}>
      <div className="col-board">
        <div className={`board-frame ${phase === 'done' ? (outcome === 'clean' ? 'ok' : 'bad') : (note?.kind ?? '')}`}>
          <BoardBar color={run.color} flip={flip.button} />
          <Board fen={fen} orientation={flip.orientation} lastMove={lastMove} arrow={arrow} interactive={interactive} nonce={nonce} testId="puzzle-board" />
        </div>
        {phase === 'done' && <PositionActions fen={fen} />}
      </div>
      <div className="col-side">
        {phase !== 'done' ? (
          <div className="prompt" data-testid="puzzle-prompt" data-phase={phase}>
            <div className="lead">{phase === 'opponent' ? t('puzzleOpponent') : t('puzzleFind', { color: colorWord })}</div>
            {note && (
              <div className={`feedback ${note.kind}`} role="status" data-testid="puzzle-feedback">
                {note.text}
              </div>
            )}
            <div className="shortcuts">
              <button className="btn" onClick={showSolution} disabled={phase !== 'user' || !!arrow} data-testid="puzzle-solution">
                {t('showSolution')}
              </button>
            </div>
          </div>
        ) : (
          <div className="puzzle-result" data-testid="puzzle-result" data-outcome={outcome}>
            <div className={`feedback ${outcome === 'clean' ? 'ok' : 'bad'}`} role="status">
              {outcome === 'clean' ? t(kind === 'review' ? 'puzzleReviewed' : 'puzzleSolvedClean') : t('puzzleSolvedLate')}
            </div>
            <p className="muted" data-testid="puzzle-opening">
              {t('puzzleOpening', { opening })}
            </p>
            <p>
              <ExternalLink href={puzzle.gameUrl}>{t('viewGame')}</ExternalLink>
            </p>
            <button className="btn primary huge" onClick={onNext} data-testid="puzzle-next" autoFocus>
              {nextLabel}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Tactics from one opening and colour, picked to fit the user's level. */
export function TacticsPage({ route }: { route: Extract<Route, { name: 'tactics' }> }) {
  const { repos, catalog, settings, setSetting, t, go, bump } = useApp();
  const [level, setLevel] = useState(settings.tacticsLevel);
  const [current, setCurrent] = useState<Puzzle | undefined>();
  const [solved, setSolved] = useState(0);
  const [state, setState] = useState<'loading' | 'empty' | 'play' | 'exhausted'>('loading');
  const pool = useRef<Puzzle[]>([]);
  const seen = useRef<Set<string>>(new Set());
  const color = useRef<Color>('white');

  const { data: scope } = useAsync(async () => {
    if (route.openingId !== undefined) {
      const row = await repos.openings.get(route.openingId);
      if (!row) return undefined;
      const tree = await repos.openings.getTree(row.id, row.color);
      const op = (row.catalogOpeningId ? catalog.byId.get(row.catalogOpeningId) : undefined) ?? (tree ? matchByMoves(catalog, tree) : undefined);
      const path = op ? pathOf(op).slice(0, 2) : [];
      return { title: row.name, path, color: row.color };
    }
    const path = route.path ?? [];
    return { title: openingTitle(path), path, color: route.color ?? 'white' };
  }, []);

  const nextPuzzle = useCallback(
    (lvl: number) => {
      const p = pickPuzzle(pool.current, lvl, seen.current);
      if (!p) {
        setCurrent(undefined);
        setState('exhausted');
        return;
      }
      seen.current.add(p.id);
      setCurrent(p);
      setState('play');
    },
    [],
  );

  useEffect(() => {
    if (!scope) return;
    let alive = true;
    void (async () => {
      color.current = scope.color;
      let list = scope.path.length ? await puzzlesFor(scope.path, scope.color) : [];
      if (list.length < MIN_POOL && scope.path.length > 0) {
        const family = await loadFamily(scope.path[0]!);
        list = family.filter((p) => (p.fen.split(' ')[1] === 'w' ? 'black' : 'white') === scope.color);
      }
      const known = await repos.puzzles.knownIds();
      if (!alive) return;
      pool.current = list;
      seen.current = new Set(known);
      if (list.length === 0) setState('empty');
      else nextPuzzle(level);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  const onResult = useCallback(
    (failed: boolean) => {
      const p = current;
      if (!p) return;
      void repos.puzzles.recordNew(p, color.current, !failed, Date.now(), settings.retention).then(() => bump());
      if (!failed) setSolved((n) => n + 1);
      const next = adjustLevel(level, p.rating, !failed);
      setLevel(next);
      void setSetting('tacticsLevel', next);
    },
    [current, repos, settings.retention, level, setSetting, bump],
  );

  const title = scope ? t('tacticsTitle', { opening: scope.title }) : t('tactics');
  useCloseWhenLeft(state === 'empty' || state === 'exhausted');
  return (
    <Page
      title={title}
      subtitle={
        <span className="level-pill" data-testid="tactics-level">
          {t('tacticsLevel', { n: Math.round(level / 10) * 10 })} · {t(color.current === 'white' ? 'white' : 'black')}
          {solved > 0 && ` · ${solved} ✓`}
        </span>
      }
      actions={
        <button className="btn ghost" onClick={() => go({ name: 'home' })} data-testid="tactics-stop">
          {t('stop')}
        </button>
      }
    >
      {state === 'empty' && (
        <p className="empty" data-testid="tactics-none">
          {t('tacticsNone')}
        </p>
      )}
      {state === 'exhausted' && (
        <div className="panel narrow" data-testid="tactics-done">
          <p className="lead">{t('tacticsAllDone')}</p>
          <button className="btn primary huge" onClick={() => go({ name: 'home' })}>
            {t('backHome')}
          </button>
        </div>
      )}
      {state === 'play' && current && (
        <PuzzlePlayer key={current.id} puzzle={current} kind="new" onResult={onResult} onNext={() => nextPuzzle(level)} nextLabel={t('nextPuzzle')} />
      )}
      <p className="muted small">{t('creditPuzzles')}</p>
    </Page>
  );
}

/** The failed puzzles that are due today (a few a day), played one after the other as part of "Train now". */
export function DueTactics({ rows, onFinish }: { rows: PuzzleCardRow[]; onFinish: () => void }) {
  const { repos, settings, t } = useApp();
  const [idx, setIdx] = useState(0);
  const [clean, setClean] = useState(0);
  const row = rows[idx];
  useCloseWhenLeft(!row);

  const onResult = useCallback(
    (failed: boolean) => {
      if (!row) return;
      if (!failed) setClean((n) => n + 1);
      void repos.puzzles.recordReview(row.puzzle.id, !failed, Date.now(), settings.retention);
    },
    [row, repos, settings.retention],
  );

  if (!row) {
    return (
      <Page title={t('summaryTitle')}>
        <div className="panel narrow" data-testid="tactics-summary">
          <p className="lead">{t('tacticsSummary', { a: clean, b: rows.length })}</p>
          <button className="btn primary huge" onClick={onFinish} data-testid="summary-done">
            {t('done')}
          </button>
        </div>
      </Page>
    );
  }
  return (
    <Page
      title={t('tacticsDueTitle')}
      subtitle={<span data-testid="tactics-progress">{t('puzzleOf', { a: idx + 1, b: rows.length })}</span>}
      actions={
        <button className="btn ghost" onClick={onFinish} data-testid="drill-quit">
          {t('stop')}
        </button>
      }
    >
      <PuzzlePlayer
        key={row.puzzle.id}
        puzzle={row.puzzle}
        kind="review"
        onResult={onResult}
        onNext={() => setIdx((i) => i + 1)}
        nextLabel={idx + 1 < rows.length ? t('nextPuzzle') : t('done')}
      />
    </Page>
  );
}
