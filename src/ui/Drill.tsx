import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { playBoardMove, sanToSquares } from '../core/chessutil';
import { DrillSession, planDrill } from '../core/drill';
import type { MoveVerdict } from '../core/moveJudge';
import type { DrillOpening, SessionSummary } from '../core/drill';
import { useApp } from './app';
import { useCloseWhenLeft } from './keepAlive';
import { Board } from './Board';
import { Page, ProgressBar, YouAreIn } from './components';
import { isLowCoverage } from './extendUi';
import { BoardBar, useFlip } from './color';
import { PositionActions } from './PositionActions';
import { useAsync, useKeys } from './hooks';
import { DueTactics } from './Tactics';
import { tacticsQuota } from '../core/puzzle';
import type { PuzzleCardRow } from '../data/repositories';
import { setSoundEnabled, sounds } from './sound';
import { WhyPanel } from './Why';
import type { WhyMove } from './Why';
import { isGentle, judgeMove } from '../core/moveJudge';
import { blendPlan, seededRandom } from '../core/blend';

const AUTO_MOVE_MS = 260;

type Phase = 'auto' | 'ask' | 'revealed' | 'done';

interface Loaded {
  session: DrillSession;
  openings: Map<number, DrillOpening>;
  /** Failed tactics puzzles due today, within the daily limit (only when training everything). */
  tactics: PuzzleCardRow[];
}

export function DrillPage({ ids, free = false, practice = false }: { ids?: number[]; free?: boolean; practice?: boolean }) {
  const { repos, settings, go, bump } = useApp();
  const [stage, setStage] = useState<'openings' | 'tactics'>('openings');
  const [gen, setGen] = useState(0);
  const { data } = useAsync<(Loaded & { gen: number }) | undefined>(async () => {
    const now = Date.now();
    const rows = await repos.openings.list();
    const pool = ids ? rows.filter((r) => ids.includes(r.id)) : rows;
    const trees = new Map<number, NonNullable<Awaited<ReturnType<typeof repos.openings.getTree>>>>();
    for (const r of pool) {
      const tree = await repos.openings.getTree(r.id, r.color);
      if (tree) trees.set(r.id, tree);
    }
    const openings = await repos.cards.loadAll(pool, trees);
    // lines are mixed, and some start in the middle: a new mix each time the session is opened
    const plan = blendPlan(planDrill(openings, { now, newPerDay: free ? Infinity : settings.newPerDay, newDoneToday: await repos.cards.newStartedToday(now), practice }), seededRandom(Math.floor(Math.random() * 2 ** 32)));
    let tactics: PuzzleCardRow[] = [];
    if (!ids && !free && !practice) {
      const due = await repos.puzzles.due(now);
      tactics = due.slice(0, tacticsQuota(due.length, await repos.puzzles.reviewsToday(now), settings.tacticsPerDay));
    }
    return { session: new DrillSession(plan, new Map(openings.map((o) => [o.id, o])), settings.retention), openings: new Map(openings.map((o) => [o.id, o])), tactics, gen };
  }, [gen]);

  if (!data || data.gen !== gen) return <main className="page" />;
  const finishTactics = () => {
    bump();
    go({ name: 'home' });
  };
  if (data.tactics.length > 0 && (stage === 'tactics' || data.session.plan.items.length === 0)) return <DueTactics rows={data.tactics} onFinish={finishTactics} />;
  if (data.session.plan.items.length === 0) return <NothingToDo onHome={() => go({ name: 'home' })} onPractise={!practice && [...data.openings.values()].some((o) => o.cards.size > 0) ? () => go({ name: 'drill', ids, practice: true }) : undefined} />;
  return <DrillBody key={gen} loaded={data} onTactics={data.tactics.length > 0 ? () => setStage('tactics') : undefined} onReload={() => setGen((g) => g + 1)} />;
}

function NothingToDo({ onHome, onPractise }: { onHome: () => void; onPractise?: () => void }) {
  const { t } = useApp();
  return (
    <Page title={t('nothingDueTitle')}>
      <div className="panel narrow">
        <p className="lead">{t('nothingDue')}</p>
        {onPractise && (
          <button className="btn huge" onClick={onPractise} data-testid="practise-anyway">
            {t('practiseAnyway')}
          </button>
        )}
        <button className="btn primary huge" onClick={onHome}>
          {t('backHome')}
        </button>
      </div>
    </Page>
  );
}

function DrillBody({ loaded, onTactics, onReload }: { loaded: Loaded; onTactics?: () => void; onReload: () => void }) {
  const { session, openings } = loaded;
  const { repos, t, go, bump, settings, engine } = useApp();
  const [tick, setTick] = useState(0);
  const [phase, setPhase] = useState<Phase>('auto');
  const [fen, setFen] = useState(() => openings.get(session.plan.items[0]!.openingId)!.tree.startFen);
  const [lastMove, setLastMove] = useState<[string, string] | undefined>();
  const [path, setPath] = useState<string[]>([]);
  const [nonce, setNonce] = useState(0);
  const [arrow, setArrow] = useState<{ orig: string; dest: string } | undefined>();
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'bad' | 'info'; text: string } | undefined>();
  /** True while the engine judges a move that is neither the chosen one nor set aside. */
  const judging = useRef(false);
  /** The move the app expects in the question asked (for tests and screen readers). */
  const [expectedSan, setExpectedSan] = useState('');
  const [comment, setComment] = useState('');
  const [orientation, setOrientation] = useState<'white' | 'black'>(openings.get(session.plan.items[0]!.openingId)!.color);
  const flip = useFlip(orientation);
  const [openingName, setOpeningName] = useState('');
  const [summary, setSummary] = useState<SessionSummary | undefined>();
  /** The move the user got wrong in the current question, for "Why is my move bad?". */
  const [wrong, setWrong] = useState<{ mine: WhyMove; nodeId: number; openingId: number; fenBefore: string; repertoire: { san: string; uci: string } } | undefined>();
  const [explaining, setExplaining] = useState(false);
  const shownAt = useRef(0);
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  setSoundEnabled(settings.sound);

  // Drive the session: play automatic moves, stop at questions.
  useEffect(() => {
    const s = session.current();
    if (s.kind === 'done') {
      setPhase('done');
      const sum = session.summary();
      setSummary(sum);
      if (sum.total > 0) sounds.done();
      void saveQueue.current.then(() => bump());
      return;
    }
    const o = openings.get(s.openingId)!;
    if (session.atLineStart) {
      const startFen = session.lineStartFen ?? o.tree.startFen;
      setFen(startFen);
      setPath([startFen]);
      setLastMove(undefined);
      setOrientation(o.color);
      setOpeningName(o.name);
      setComment('');
      // the feedback of the last answer stays until the next question, so "Right, also in your repertoire" is seen
    }
    if (s.kind === 'auto') {
      setPhase('auto');
      const timer = setTimeout(() => {
        (s.node.san.includes('x') ? sounds.capture : sounds.move)();
        setFen(s.node.fen);
        setLastMove([s.node.uci.slice(0, 2), s.node.uci.slice(2, 4)]);
        setPath((p) => [...p, s.node.fen]);
        session.advanceAuto();
        setTick((x) => x + 1);
      }, AUTO_MOVE_MS);
      return () => clearTimeout(timer);
    }
    setFen(s.node.fenBefore);
    setArrow(undefined);
    setFeedback(undefined);
    setExpectedSan(s.node.san);
    setLastMove(undefined);
    if (!s.revealed) {
      setWrong(undefined);
      setExplaining(false);
    }
    setPhase(s.revealed ? 'revealed' : 'ask');
    shownAt.current = performance.now();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  const handleMove = useCallback(
    async (orig: string, dest: string) => {
      const s = session.current();
      if (s.kind !== 'ask' || judging.current) return;
      const played = playBoardMove(s.node.fenBefore, orig, dest);
      if (!played) {
        setNonce((n) => n + 1);
        return;
      }
      const elapsed = performance.now() - shownAt.current;
      // the engine is asked only about a move that is neither the chosen one nor set aside
      let verdict: MoveVerdict = 'miss';
      if (!s.revealed) {
        judging.current = true;
        try {
          verdict = await judgeMove(engine, openings.get(s.openingId)!.tree, s.node.id, played);
        } finally {
          judging.current = false;
        }
      }
      const out = session.answer(played.san, elapsed, Date.now(), isGentle(verdict));
      if (out.record) {
        const rec = out.record;
        saveQueue.current = saveQueue.current.then(() => repos.cards.saveReview(rec)).catch(() => undefined);
      }
      setComment(s.node.comment);
      if (out.correct) {
        (played.san.includes('x') ? sounds.capture : sounds.correct)();
        setFen(played.fen);
        setLastMove([orig, dest]);
        setPath((p) => [...p, played.fen]);
        setArrow(undefined);
        setFeedback({ kind: 'ok', text: t('correct') });
        setPhase('auto'); // lock the board right away so no move can slip in before the next step is computed
        setTick((x) => x + 1);
      } else if (out.gentle) {
        // not the chosen move, but no miss: the same question again, with the chosen move named
        setNonce((n) => n + 1);
        setFen(s.node.fenBefore);
        setFeedback({ kind: 'info', text: t('gentleChoice', { move: out.expected }) });
      } else {
        sounds.wrong();
        setNonce((n) => n + 1);
        setFen(s.node.fenBefore);
        const sq = sanToSquares(s.node.fenBefore, out.expected);
        if (sq) setArrow(sq);
        setFeedback({ kind: 'bad', text: out.released ? t('relearnReleased', { move: out.expected }) : t('notQuite', { move: out.expected }) });
        setPhase('revealed');
        setWrong((w) => w ?? { mine: { san: played.san, uci: played.uci, fen: played.fen }, nodeId: s.node.id, openingId: s.openingId, fenBefore: s.node.fenBefore, repertoire: { san: s.node.san, uci: s.node.uci } });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const hint = useCallback(() => {
    const s = session.current();
    if (s.kind !== 'ask' || s.revealed) return;
    session.useHint();
    const sq = sanToSquares(s.node.fenBefore, s.node.san);
    if (sq) setArrow(sq);
    setFeedback({ kind: 'info', text: t('hintUsed') });
  }, [session, t]);

  /** After a miss: let the app play the revealed move so the learner can keep going. */
  const showMe = useCallback(() => {
    const s = session.current();
    if (s.kind !== 'ask' || !s.revealed) return;
    const sq = sanToSquares(s.node.fenBefore, s.node.san);
    if (sq) handleMove(sq.orig, sq.dest);
  }, [session, handleMove]);

  const quit = useCallback(() => {
    bump();
    go({ name: 'home' });
  }, [bump, go]);

  useKeys(
    {
      h: hint,
      Enter: () => (phase === 'revealed' && !explaining ? showMe() : phase === 'done' ? quit() : undefined),
      ' ': () => (phase === 'revealed' && !explaining ? showMe() : phase === 'done' ? quit() : undefined),
      Escape: quit,
    },
    [hint, showMe, quit, phase, explaining],
  );

  // a finished session is not kept: the next "Train now" is a new one. With puzzles still to come, it stays.
  useCloseWhenLeft(phase === 'done' && !onTactics);
  const progress = session.progress;
  const interactive = useMemo(
    () => (!explaining && (phase === 'ask' || phase === 'revealed') ? { color: orientation, onMove: (orig: string, dest: string) => handleMove(orig, dest) } : null),
    [phase, orientation, handleMove, explaining],
  );

  if (phase === 'done' && summary) {
    return <Summary summary={summary} openings={openings} onHome={quit} tactics={loaded.tactics.length} onTactics={onTactics} />;
  }

  return (
    <Page
      title={openingName}
      subtitle={
        <span data-testid="drill-progress">
          {t('progressOf', { a: progress.done, b: progress.total })}
        </span>
      }
      actions={
        <button className="btn ghost" onClick={quit} data-testid="drill-quit">
          {t('stop')} <kbd>Esc</kbd>
        </button>
      }
    >
      <div className="two-col drill">
        <div className="col-board">
          <BoardBar color={orientation} flip={flip.button} />
          <div className={`board-frame ${feedback?.kind ?? ''}`}>
            <Board fen={fen} orientation={flip.orientation} lastMove={lastMove} arrow={arrow} interactive={interactive} nonce={nonce} testId="drill-board" />
          </div>
          <YouAreIn fens={path} />
          {session.contextText && (
            <p className="muted small drill-context" data-testid="drill-context">
              {t('drillContext', { moves: session.contextText })}
            </p>
          )}
          {phase !== 'ask' && phase !== 'auto' && <PositionActions fen={fen} />}
          <ProgressBar value={progress.total ? progress.done / progress.total : 0} label={t('progress')} />
        </div>
        <div className="col-side">
          <div className="prompt" data-testid="drill-prompt" data-phase={phase} data-expected={phase === 'ask' ? expectedSan : ''}>
            {phase === 'ask' && <div className="lead">{t('yourTurn')}</div>}
            {phase === 'auto' && <div className="lead muted">{t('playingLine')}</div>}
            {feedback && (
              <div className={`feedback ${feedback.kind}`} role="status" data-testid="feedback">
                {feedback.text}
              </div>
            )}
            {comment && phase !== 'ask' && <div className="comment-card compact" data-testid="drill-comment">{comment}</div>}
            {phase !== 'ask' && (
              <div className="row-actions">
                <button className="btn ghost small" onClick={() => go({ name: 'masters', fen })} data-testid="drill-masters">
                  {t('mastersHere')}
                </button>
              </div>
            )}
          </div>
          <div className="shortcuts">
            <button className="btn" onClick={hint} disabled={phase !== 'ask'} data-testid="hint">
              {t('hint')} <kbd>H</kbd>
            </button>
            <button className="btn" onClick={showMe} disabled={phase !== 'revealed' || explaining} data-testid="show-me">
              {t('showMe')} <kbd>Enter</kbd>
            </button>
            {phase === 'revealed' && wrong && !explaining && (
              <button className="btn" onClick={() => setExplaining(true)} data-testid="why-btn">
                {t('whyButton')}
              </button>
            )}
          </div>
          {explaining && wrong && (
            <WhyPanel
              key={`${wrong.nodeId}-${wrong.mine.uci}`}
              openingId={wrong.openingId}
              nodeId={wrong.nodeId}
              fenBefore={wrong.fenBefore}
              mine={wrong.mine}
              repertoire={wrong.repertoire}
              show={(f, lm) => {
                setArrow(undefined);
                setFen(f);
                setLastMove(lm);
              }}
              close={() => {
                setExplaining(false);
                setFen(wrong.fenBefore);
                setLastMove(undefined);
                const sq = sanToSquares(wrong.fenBefore, wrong.repertoire.san);
                if (sq) setArrow(sq);
                setNonce((n) => n + 1);
              }}
              accepted={() => {
                bump();
                setTimeout(onReload, 1200);
              }}
            />
          )}
        </div>
      </div>
    </Page>
  );
}

function Summary({ summary, openings, onHome, tactics, onTactics }: { summary: SessionSummary; openings: Map<number, DrillOpening>; onHome: () => void; tactics: number; onTactics?: () => void }) {
  const { t, go, repos } = useApp();
  const { data: coverages } = useAsync(() => repos.extend.coverages(), []);
  // one friendly line when an opening that was just practised covers little of the user's games
  const thin = [...openings.entries()]
    .map(([id, o]) => ({ id, name: o.name, coverage: coverages?.get(id)?.coverage }))
    .filter((o) => isLowCoverage(o.coverage))
    .sort((a, b) => a.coverage! - b.coverage!)[0];
  const pct = summary.total ? Math.round((summary.correct / summary.total) * 100) : 0;
  return (
    <Page title={t('summaryTitle')}>
      <div className="panel narrow" data-testid="summary">
        <div className="big-number">{pct}%</div>
        <p className="lead">{t('summaryLine', { a: summary.correct, b: summary.total })}</p>
        <div className="rating-row">
          {(['easy', 'good', 'hard', 'again'] as const).map((r) => (
            <div key={r} className={`rating ${r}`}>
              <strong>{summary.byRating[r]}</strong> <span>{t(r)}</span>
            </div>
          ))}
        </div>
        {summary.failedNodes.length > 0 && (
          <>
            <h3>{t('missed')}</h3>
            <ul className="missed">
              {summary.failedNodes.map((f) => {
                const o = openings.get(f.openingId)!;
                const n = o.tree.nodes[f.nodeId]!;
                return (
                  <li key={`${f.openingId}-${f.nodeId}`}>
                    <span>
                      {o.name}: <strong>{n.san}</strong>
                    </span>
                    <button className="link-button" onClick={() => go({ name: 'learn', id: f.openingId, focusNode: f.nodeId })}>
                      {t('reviewInLearn')}
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {thin && (
          <p className="muted" data-testid="drill-extend">
            {t('drillExtend', { name: thin.name, pct: Math.round(thin.coverage! * 100) })}{' '}
            <button className="link-button" onClick={() => go({ name: 'opening', id: thin.id })} data-testid="drill-extend-link">
              {t('coverBuildMore')}
            </button>
          </p>
        )}
        {onTactics && (
          <button className="btn primary huge" onClick={onTactics} data-testid="continue-tactics">
            {t('continueTactics', { n: tactics })}
          </button>
        )}
        <button className={`btn huge ${onTactics ? '' : 'primary'}`} onClick={onHome} data-testid="summary-done">
          {t('done')} <kbd>Enter</kbd>
        </button>
      </div>
    </Page>
  );
}
