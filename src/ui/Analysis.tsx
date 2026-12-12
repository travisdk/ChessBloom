import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { addBoardMove, addLine, deleteNode, fensTo, isMainLine, mainLineFrom, newTree, promoteToMain, sansTo, treeFromPgn, treeToPgn, ucisTo, validateFen } from '../core/analysisTree';
import type { AnalysisTree } from '../core/analysisTree';
import { START_FEN, destsOf, turnOf } from '../core/chessutil';
import { whiteScore, whiteShare } from '../core/engine';
import { describeEval, scoreNumber } from '../core/evalText';
import { reviewGame } from '../core/gameReview';
import type { MoveKind, ReviewEntry } from '../core/gameReview';
import { mergeLine } from '../core/mergeLine';
import { pairMoves } from '../core/moveRows';
import { SanText } from './SanText';
import { moverOf } from '../core/figurines';
import { MoveList, useBoardHeight } from './MoveList';
import { playUci } from '../core/engine';
import type { Color } from '../core/types';
import type { Key } from '../i18n';
import { useApp } from './app';
import { Board } from './Board';
import { copyText } from './clipboard';
import { BoardBar, useFlip } from './color';
import { Page, TrashIcon, YouAreIn } from './components';
import { EvalBarView } from './EvalBar';
import { ExplorerSection } from './Group';
import { AboutPosition } from './AboutPosition';
import { useAsync, useKeys } from './hooks';
import { useLiveAnalysis } from './live';
import { OpeningCheckPanel } from './OpeningCheckPanel';
import { PositionActions } from './PositionActions';
import { OwnGamesHere } from './OwnGames';
import type { Route } from './routes';
import { sounds } from './sound';

type AnalysisRoute = Extract<Route, { name: 'analysis' }>;

const MARK: Record<MoveKind, string> = { good: '', inaccuracy: '?!', mistake: '?', blunder: '??' };
const KIND_KEY: Record<MoveKind, Key> = { good: 'kindGood', inaccuracy: 'kindInaccuracy', mistake: 'kindMistake', blunder: 'kindBlunder' };
/** How many moves of an engine line are put in when it is clicked. */
const LINE_PLIES = 8;

interface Where {
  tree: AnalysisTree;
  cur: number;
}

function initialOf(route: AnalysisRoute): Where {
  if (route.pgn) {
    const tree = treeFromPgn(route.pgn);
    if (tree) return { tree, cur: 0 };
  }
  const base = newTree(route.fen && validateFen(route.fen).ok ? (validateFen(route.fen) as { fen: string }).fen : START_FEN);
  if (route.ucis?.length) {
    const r = addLine(base, 0, route.ucis);
    return { tree: r.tree, cur: r.id };
  }
  return { tree: base, cur: 0 };
}

export function AnalysisPage({ route }: { route: AnalysisRoute }) {
  const { t, go, repos, engine, version, bump, settings } = useApp();
  const [w, setW] = useState<Where>(() => initialOf(route));
  const { tree, cur } = w;
  const [engineOn, setEngineOn] = useState(true);
  const [numbers, setNumbers] = useState(false);
  const [panel, setPanel] = useState<'none' | 'new' | 'save' | 'repertoire'>('none');
  const [savedId, setSavedId] = useState<number | undefined>(route.id);
  const [name, setName] = useState('');
  const [note, setNote] = useState<string | undefined>();
  const [newText, setNewText] = useState('');
  const [newError, setNewError] = useState<string | undefined>();
  const [target, setTarget] = useState<string>('');
  const [added, setAdded] = useState<{ id: number; name: string; count: number } | undefined>();
  const flip = useFlip(route.review ?? 'white');
  const colRef = useRef<HTMLDivElement>(null);
  const boardH = useBoardHeight(colRef);

  // a saved analysis is opened from the list
  useEffect(() => {
    if (route.id === undefined) return;
    void repos.analyses.get(route.id).then((a) => {
      const tr = a ? treeFromPgn(a.pgn) : undefined;
      if (a && tr) {
        setW({ tree: tr, cur: 0 });
        setName(a.name);
      }
    });
  }, [route.id, repos]);

  const node = tree.nodes[cur]!;
  const fen = node.fen;
  // no legal move: mate or stalemate, nothing to move and nothing to analyse
  const over = useMemo(() => destsCount(fen) === 0, [fen]);
  const [progress, setProgress] = useState<[number, number] | undefined>();
  // while the game is being reviewed the engine is the review's alone
  const live = useLiveAnalysis(fen, engineOn && !over && !progress);
  const best = live.lines[0];
  const share = best ? whiteShare(whiteScore(fen, best.score)) : undefined;
  const shapes = useMemo(
    () =>
      engineOn
        ? live.lines.flatMap((l, i) => {
            const m = l.move;
            return m.length >= 4 ? [{ orig: m.slice(0, 2), dest: m.slice(2, 4), color: (i === 0 ? 'green' : 'blue') as 'green' | 'blue' }] : [];
          })
        : [],
    [live.lines, engineOn],
  );

  // ---------------------------------------------------------------- review of a game
  const [review, setReview] = useState<ReviewEntry[] | undefined>();
  const reviewed = useRef(false);
  useEffect(() => {
    if (!route.review || reviewed.current) return;
    reviewed.current = true;
    const signal = { aborted: false };
    const line = mainLineFrom(tree, 0).slice(1);
    const moves = line.map((id) => ({ san: tree.nodes[id]!.san, uci: tree.nodes[id]!.uci, fen: tree.nodes[id]!.fen, by: turnOf(tree.nodes[tree.nodes[id]!.parent!]!.fen) }));
    setProgress([0, moves.length + 1]);
    void reviewGame(engine, tree.startFen, moves, { onProgress: (a, b) => !signal.aborted && setProgress([a, b]), signal }).then((r) => {
      if (signal.aborted) return;
      if (r) {
        setReview(r);
        // start where the first of the user's slips was made, with what was played and what was better on the board
        const first = r.find((e) => e.kind !== 'good' && e.by === route.review);
        if (first) setW((cur) => ({ ...cur, cur: tree.nodes[line[first.index]!]!.parent! }));
      }
      setProgress(undefined);
    });
    return () => {
      signal.aborted = true;
      reviewed.current = false; // a second mount (strict mode) starts again
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.review]);
  const mainIds = useMemo(() => mainLineFrom(tree, 0).slice(1), [tree]);
  const entryOf = (id: number): ReviewEntry | undefined => {
    const i = mainIds.indexOf(id);
    return i >= 0 ? review?.[i] : undefined;
  };
  // standing before a flagged move of the main line: show what was played and what was better
  const nextMain = node.children[0] !== undefined && isMainLine(tree, cur) ? node.children[0] : undefined;
  const flagged = nextMain !== undefined ? entryOf(nextMain) : undefined;
  const reviewShapes = flagged && flagged.kind !== 'good' && flagged.bestUci
    ? [
        { orig: tree.nodes[nextMain!]!.uci.slice(0, 2), dest: tree.nodes[nextMain!]!.uci.slice(2, 4), color: 'red' as const },
        { orig: flagged.bestUci.slice(0, 2), dest: flagged.bestUci.slice(2, 4), color: 'green' as const },
      ]
    : undefined;
  const mine = (e: ReviewEntry) => !route.review || e.by === route.review;
  const issues = (review ?? []).filter((e) => e.kind !== 'good' && mine(e));
  const count = (k: MoveKind) => issues.filter((e) => e.kind === k).length;

  // ---------------------------------------------------------------- moves
  const go1 = (next: Where) => setW(next);
  const withCur = (r: { tree: AnalysisTree; id: number }): Where => ({ tree: r.tree, cur: r.id });
  const playedMove = (orig: string, dest: string) => {
    const r = addBoardMove(tree, cur, orig, dest);
    if (!r) return;
    (sansTo(r.tree, r.id).at(-1)!.includes('x') ? sounds.capture : sounds.move)();
    go1({ tree: r.tree, cur: r.id });
  };
  const goTo = (id: number) => setW({ tree, cur: id });
  const parentId = node.parent ?? 0;
  useKeys(
    {
      ArrowLeft: () => goTo(parentId),
      ArrowRight: () => node.children[0] !== undefined && goTo(node.children[0]),
      Home: () => goTo(0),
      End: () => goTo(mainLineFrom(tree, cur).at(-1)!),
      Delete: () => cur !== 0 && go1(withCur(deleteNode(tree, cur))),
    },
    [tree, cur],
  );
  const playLine = (pv: string[]) => {
    const r = addLine(tree, cur, pv.slice(0, LINE_PLIES));
    const first = r.tree.nodes[cur]!.children.find((c) => r.tree.nodes[c]!.uci === pv[0]);
    go1({ tree: r.tree, cur: first ?? cur });
  };

  // ---------------------------------------------------------------- list of moves
  // The main line gives one row per move; the other moves from the same position are shown in the same cell, in brackets.
  const moveButton = (id: number): ReactNode => {
    const n = tree.nodes[id]!;
    const e = entryOf(id);
    return (
      <button
        key={id}
        className={`mv ${id === cur ? 'on' : ''} ${e && e.kind !== 'good' && mine(e) ? `kind-${e.kind}` : ''}`}
        onClick={() => goTo(id)}
        data-testid="an-move"
        data-node={id}
        data-kind={e?.kind ?? ''}
        data-current={id === cur ? 'true' : undefined}
      >
        <SanText san={n.san} notation={settings.moveNotation} by={moverOf(n.fen)} />
        {e && mine(e) && MARK[e.kind] && <span className="mark">{MARK[e.kind]}</span>}
      </button>
    );
  };
  /** The move number before a move, when it is shown: always before White's moves, and before a variation's first move. */
  const numberOf = (id: number, first: boolean): ReactNode => {
    const parent = tree.nodes[tree.nodes[id]!.parent!]!;
    const white = turnOf(parent.fen) === 'white';
    if (!white && !first) return null;
    const no = parent.fen.split(' ')[5] ?? '1';
    return <span className="move-no">{white ? `${no}.` : `${no}...`}</span>;
  };
  /** The other moves from the same position as `id` (not `id` itself). */
  const alternatives = (id: number): number[] => {
    const p = tree.nodes[id]!.parent;
    return p === null ? [] : tree.nodes[p]!.children.filter((c) => c !== id);
  };
  /** A variation written out from its first move on, with the variations of its own moves. The first move is shown by its caller. */
  const lineInline = (start: number): ReactNode[] => {
    const out: ReactNode[] = [];
    let c: number | undefined = start;
    for (let first = true; c !== undefined; first = false) {
      out.push(<span key={`n${c}`}>{numberOf(c, first)}</span>, <span key={`m${c}`}>{moveButton(c)}</span>, ' ');
      if (!first) out.push(...alternativesInline(c));
      c = tree.nodes[c]!.children[0];
    }
    return out;
  };
  const alternativesInline = (id: number): ReactNode[] =>
    alternatives(id).map((a) => (
      <span className="variation" key={`v${a}`}>
        ({lineInline(a)}){' '}
      </span>
    ));
  /** The cell of one main-line move: the move and the variations from the same position. */
  // the row already carries the move number, so the cell only shows the move
  const cellOf = (id: number): ReactNode => (
    <span key={id}>
      {moveButton(id)}
      {alternatives(id).length > 0 && ' '}
      {alternativesInline(id)}
    </span>
  );
  const mainLine: number[] = [];
  for (let c = tree.nodes[0]!.children[0]; c !== undefined; c = tree.nodes[c]!.children[0]) mainLine.push(c);
  const moveRows = pairMoves(
    mainLine.map((id) => cellOf(id)),
    tree.startFen,
  );

  // ---------------------------------------------------------------- actions
  const flash = (m: string) => {
    setNote(m);
    setTimeout(() => setNote((n) => (n === m ? undefined : n)), 2500);
  };
  async function copy(text: string, key: Key) {
    flash((await copyText(text)) ? t(key) : t('copyFailed'));
  }
  function loadNew() {
    const text = newText.trim();
    const f = validateFen(text);
    if (f.ok) {
      go1({ tree: newTree(f.fen), cur: 0 });
    } else if (/^[^\s/]+(\/[^\s/]+){7}(\s|$)/.test(text)) {
      return setNewError(t(f.reason === 'illegal' ? 'newFenIllegal' : 'newFenSyntax'));
    } else {
      const tr = treeFromPgn(text);
      if (!tr) return setNewError(t('newUnreadable'));
      go1({ tree: tr, cur: 0 });
    }
    setNewError(undefined);
    setNewText('');
    setPanel('none');
    setSavedId(undefined);
  }
  async function save() {
    const label = name.trim() || t('analysisDefaultName');
    const id = await repos.analyses.save(label, treeToPgn(tree), Date.now(), savedId);
    setSavedId(id);
    setName(label);
    setPanel('none');
    bump();
    flash(t('analysisSaved', { name: label }));
  }
  const openings = useAsync(() => repos.openings.list(), [version]);
  async function addToExisting() {
    const id = Number(target);
    const row = openings.data?.find((o) => o.id === id);
    const opTree = row ? await repos.openings.getTree(id, row.color) : undefined;
    if (!row || !opTree) return;
    if (opTree.startFen !== tree.startFen) return flash(t('repOtherStart'));
    const merged = mergeLine(opTree, ucisTo(tree, cur));
    if (!merged) return;
    if (merged.added.length) await repos.openings.appendNodes(id, merged.added);
    bump();
    setAdded({ id, name: row.name, count: merged.added.length });
  }

  const saved = useAsync(() => repos.analyses.list(), [version]);
  const ucis = ucisTo(tree, cur);
  const desc = best ? describeEval(fen, best.score) : undefined;
  const checkNow = useMemo(() => {
    try {
      return /\+|#/.test(node.san);
    } catch {
      return false;
    }
  }, [node.san]);

  return (
    <Page title={t('analysisTitle')} subtitle={t('analysisSub')}>
      <div className="two-col analysis">
        <div className="col-board" ref={colRef}>
          {route.review ? <BoardBar color={route.review} flip={flip.button} /> : <div className="board-bar">{flip.button}</div>}
          <div className="board-with-eval">
            {engineOn ? <EvalBarView share={share} orientation={flip.orientation} label={desc ? evalSentence(desc, t) : undefined} /> : <div className="eval-bar pending" aria-hidden />}
            <Board
              fen={fen}
              orientation={flip.orientation}
              lastMove={node.uci ? [node.uci.slice(0, 2), node.uci.slice(2, 4)] : undefined}
              shapes={reviewShapes ?? shapes}
              interactive={over ? null : { color: 'both', onMove: playedMove }}
              check={checkNow}
              testId="analysis-board"
            />
          </div>
          <YouAreIn fens={fensTo(tree, cur)} />
          <AboutPosition fen={fen} />
          <ExplorerSection fen={fen} />
        </div>
        <div className="col-side">
          <section className="engine-panel" aria-labelledby="eng-h" data-testid="engine-panel">
            <div className="row-between">
              <h2 id="eng-h">{t('bestMoves')}</h2>
              <label className="switch">
                <input type="checkbox" checked={engineOn} onChange={(e) => setEngineOn(e.target.checked)} data-testid="engine-toggle" />
                <span>{engineOn ? t('switchOn') : t('switchOff')}</span>
              </label>
            </div>
            {!engineOn && <p className="muted">{t('engineOffHint')}</p>}
            {engineOn && (
              <>
                {desc && (
                  <p className="eval-sentence" data-testid="eval-sentence" data-word={desc.word} data-side={desc.side ?? ''}>
                    {evalSentence(desc, t)}
                  </p>
                )}
                {over && <p className="muted">{t('gameOverHere')}</p>}
                {live.status === 'error' && <p className="error-text" role="alert" data-testid="engine-error">{t('engineFailed')}</p>}
                {!over && !progress && live.status === 'off' && <p className="muted" data-testid="engine-paused">{t('analysisPaused')}</p>}
                {!over && live.lines.length === 0 && !progress && live.status !== 'off' && <p className="muted" data-testid="engine-thinking"><span className="spinner" aria-hidden /> {t('thinking')}</p>}
                <ol className="engine-lines" data-testid="engine-lines">
                  {live.lines.map((l) => {
                    const d = describeEval(fen, l.score);
                    const sans = playLineSans(fen, l.pv.slice(0, 6));
                    return (
                      <li key={l.rank}>
                        <button className="engine-line" onClick={() => playLine(l.pv)} data-testid="engine-line" data-move={l.move} title={t('playLineHint')}>
                          <span className="line-eval">{numbers ? scoreNumber(fen, l.score) : evalShort(d, t)}</span>
                          <span className="line-moves">
                            <b>{sans[0]}</b> {sans.slice(1).join(' ')}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
                {live.depth > 0 && (
                  <p className="muted small" data-testid="engine-depth">
                    {t('depthReached', { n: live.depth })}
                  </p>
                )}
              </>
            )}
            <details className="advanced">
              <summary>{t('advanced')}</summary>
              <label className="check">
                <input type="checkbox" checked={numbers} onChange={(e) => setNumbers(e.target.checked)} data-testid="show-numbers" /> {t('showNumbers')}
              </label>
            </details>
          </section>

          {route.review && (
            <section className="review" data-testid="review" aria-labelledby="rv-h">
              <h2 id="rv-h">{t('reviewTitle')}</h2>
              {progress && (
                <p className="muted" data-testid="review-progress">
                  <span className="spinner" aria-hidden /> {t('reviewing', { a: progress[0], b: progress[1] })}
                </p>
              )}
              {review && (
                <>
                  <p data-testid="review-summary">
                    {issues.length === 0 ? t('reviewClean') : t('reviewSummary', { i: count('inaccuracy'), m: count('mistake'), b: count('blunder') })}
                  </p>
                  <ul className="issues">
                    {issues.map((e) => (
                      <li key={e.index}>
                        <button className="link-button" onClick={() => goTo(tree.nodes[mainIds[e.index]!]!.parent!)} data-testid="issue" data-kind={e.kind}>
                          {Math.floor(e.index / 2) + 1}
                          {e.by === 'white' ? '.' : '...'} {e.san}
                          {MARK[e.kind]} — {t(KIND_KEY[e.kind])}
                          {e.best ? ` · ${t('betterWas', { move: e.best })}` : ''}
                        </button>
                      </li>
                    ))}
                  </ul>
                  <OpeningCheckPanel userColor={route.review} moves={mainIds.map((id) => ({ san: tree.nodes[id]!.san, uci: tree.nodes[id]!.uci }))} />
                </>
              )}
            </section>
          )}

          <section aria-labelledby="mv-h">
            <h2 id="mv-h">{t('moves')}</h2>
            <MoveList testId="move-list" label={t('moves')} height={boardH} rows={moveRows} empty={<span className="muted">{t('noMovesYet')}</span>} />
            <div className="row-actions">
              <button className="btn ghost small" onClick={() => go({ name: 'masters', fen: node.fen })} data-testid="an-masters">
                {t('mastersHere')}
              </button>
              <button className="btn ghost small" onClick={() => goTo(parentId)} disabled={cur === 0} data-testid="an-back" aria-label={t('back')}>
                ← <kbd>←</kbd>
              </button>
              <button className="btn ghost small" onClick={() => node.children[0] !== undefined && goTo(node.children[0])} disabled={!node.children.length} data-testid="an-forward" aria-label={t('forward')}>
                → <kbd>→</kbd>
              </button>
              <button className="btn ghost small" onClick={() => go1(withCur(deleteNode(tree, cur)))} disabled={cur === 0} data-testid="delete-move" aria-label={t('deleteMove')} title={t('deleteMove')}>
                <TrashIcon />
              </button>
              <button className="btn ghost small" onClick={() => go1({ tree: promoteToMain(tree, cur), cur })} disabled={cur === 0 || isMainLine(tree, cur)} data-testid="make-main">
                {t('makeMain')}
              </button>
            </div>
          </section>

          <OwnGamesHere fen={fen} />

          <section className="an-actions" aria-label={t('analysisActions')}>
            <div className="row-actions">
              <button className="btn ghost" onClick={() => setPanel(panel === 'new' ? 'none' : 'new')} data-testid="new-position">
                {t('newPosition')}
              </button>
              <button className="btn ghost" onClick={() => void copy(fen, 'copiedFen')} data-testid="copy-fen">
                {t('copyFen')}
              </button>
              <button className="btn ghost" onClick={() => void copy(treeToPgn(tree), 'copiedPgn')} data-testid="copy-pgn">
                {t('copyPgn')}
              </button>
              <button className="btn ghost" onClick={() => setPanel(panel === 'save' ? 'none' : 'save')} data-testid="save-analysis">
                {t('saveAnalysis')}
              </button>
              <button className="btn ghost" onClick={() => { setPanel(panel === 'repertoire' ? 'none' : 'repertoire'); setAdded(undefined); }} data-testid="to-repertoire">
                {t('addToRepertoire')}
              </button>
            </div>
            {note && (
              <p className="muted" role="status" data-testid="an-note">
                {note}
              </p>
            )}
            {panel === 'new' && (
              <div className="panel" data-testid="new-panel">
                <label htmlFor="new-input">{t('newPrompt')}</label>
                <textarea id="new-input" rows={4} value={newText} onChange={(e) => setNewText(e.target.value)} data-testid="new-input" spellCheck={false} />
                {newError && <p className="error-text" role="alert" data-testid="new-error">{newError}</p>}
                <div className="row-actions">
                  <button className="btn primary" onClick={loadNew} disabled={!newText.trim()} data-testid="new-load">{t('newLoad')}</button>
                  <button className="btn ghost" onClick={() => { go1({ tree: newTree(), cur: 0 }); setPanel('none'); setSavedId(undefined); }} data-testid="new-start">{t('newStart')}</button>
                </div>
              </div>
            )}
            {panel === 'save' && (
              <div className="panel" data-testid="save-panel">
                <label htmlFor="save-name">{t('saveName')}</label>
                <input id="save-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('analysisDefaultName')} data-testid="save-name" />
                <button className="btn primary" onClick={() => void save()} data-testid="save-confirm">{t('save')}</button>
              </div>
            )}
            {panel === 'repertoire' && (
              <div className="panel" data-testid="rep-panel">
                <p>{t('repNew')}</p>
                <button className="btn primary" onClick={() => go({ name: 'add', prefill: treeToPgn(tree) })} data-testid="rep-new">
                  {t('repNewButton')}
                </button>
                {(openings.data?.length ?? 0) > 0 && (
                  <>
                    <p>{t('repExisting', { n: ucis.length })}</p>
                    <select value={target} onChange={(e) => setTarget(e.target.value)} data-testid="rep-existing" aria-label={t('repExistingLabel')}>
                      <option value="">{t('chooseOpening')}</option>
                      {openings.data!.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name} · {t(o.color)}
                        </option>
                      ))}
                    </select>
                    <button className="btn ghost" onClick={() => void addToExisting()} disabled={!target || ucis.length === 0} data-testid="rep-add">
                      {t('repAddButton')}
                    </button>
                  </>
                )}
                {added && (
                  <p role="status" data-testid="rep-added">
                    {added.count > 0 ? t('repAdded', { n: added.count, name: added.name }) : t('repAlready', { name: added.name })}{' '}
                    <button className="link-button" onClick={() => go({ name: 'learn', id: added.id })} data-testid="rep-learn">{t('learnNow')}</button>
                  </p>
                )}
              </div>
            )}
          </section>

          <PositionActions fen={fen} ucis={ucis} startFen={tree.startFen} />

          <section aria-labelledby="my-an-h">
            <h2 id="my-an-h">{t('myAnalyses')}</h2>
            {(saved.data?.length ?? 0) === 0 ? (
              <p className="muted">{t('noAnalyses')}</p>
            ) : (
              <ul className="saved-list" data-testid="saved-list">
                {saved.data!.map((a) => (
                  <li key={a.id}>
                    <button className="link-button" onClick={() => go({ name: 'analysis', id: a.id })} data-testid="saved-open">
                      {a.name}
                    </button>
                    <span className="muted small"> {new Date(a.updatedAt).toLocaleDateString()}</span>{' '}
                    <button className="link-button danger" onClick={() => void repos.analyses.remove(a.id).then(bump)} aria-label={t('deleteNamed', { name: a.name })} title={t('deleteNamed', { name: a.name })} data-testid="saved-delete">
                      <TrashIcon />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </Page>
  );
}

function destsCount(fen: string): number {
  let n = 0;
  for (const v of destsOf(fen).values()) n += v.length;
  return n;
}

function playLineSans(fen: string, ucis: string[]): string[] {
  const out: string[] = [];
  let cur = fen;
  for (const u of ucis) {
    const p = playUci(cur, u);
    if (!p) break;
    out.push(p.san);
    cur = p.fen;
  }
  return out;
}

type T = (key: Key, vars?: Record<string, string | number>) => string;
export function evalSentence(d: ReturnType<typeof describeEval>, t: T): string {
  return t(d.key, { n: d.mateIn ?? 0 });
}
function evalShort(d: ReturnType<typeof describeEval>, t: T): string {
  return evalSentence(d, t);
}

export type { Color };
