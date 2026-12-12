import { useEffect, useMemo, useRef, useState } from 'react';
import { pairMoves } from '../core/moveRows';
import { SanText } from './SanText';
import { moverOf } from '../core/figurines';
import { MoveList, useBoardHeight } from './MoveList';
import { suggestColor } from '../core/catalog';
import { playBoardMove, sanToSquares } from '../core/chessutil';
import { meetsOpening } from '../core/colors';
import { LEARN_AUTO_MS, LEARN_ROUND_PAUSE_MS, arrowVisible, attempt, autoStep, back, isLearned, nextRound, pending, show, startLine } from '../core/learnFlow';
import type { FlowMove } from '../core/learnFlow';
import { matchByMoves } from '../core/matching';
import { buildLines, fensAlong } from '../core/tree';
import { isGentle, judgeMove } from '../core/moveJudge';
import type { MoveVerdict } from '../core/moveJudge';
import { trainableNodeIds } from '../core/repertoireChoice';
import type { OpeningTree } from '../core/types';
import type { UserOpeningRow } from '../data/repositories';
import { userMoveIds } from '../data/importer';
import { useApp } from './app';
import { Board } from './Board';
import { Page, ProgressBar, YouAreIn } from './components';
import { BoardBar, useFlip } from './color';
import { AboutPosition } from './AboutPosition';
import { PositionActions } from './PositionActions';
import { EvalBar } from './EvalBar';
import { ExtensionBox, useSuggestion } from './extendUi';
import { SOURCE_KEY } from './sourceText';
import { useAsync, useKeys } from './hooks';
import { sounds, setSoundEnabled } from './sound';
import { introForLine, whyForMove } from '../core/explain';
import { loadWikiIndex } from '../data/wikibooks';
import type { WikiIndex } from '../core/wikibooks';
import { teaser } from '../core/sentences';
import { modelLineOf } from '../core/modelGames';
import { ModelGamesPanel } from './ModelGames';
import { OwnGamesButton } from './OwnGames';

interface LearnData {
  row: UserOpeningRow;
  tree: OpeningTree;
  learned: Set<number>;
}

export function LearnPage({ id, focusNode }: { id: number; focusNode?: number }) {
  const { repos, go, bump } = useApp();
  const { data } = useAsync<LearnData | undefined>(async () => {
    const row = await repos.openings.get(id);
    if (!row) return undefined;
    const tree = await repos.openings.getTree(id, row.color);
    const learned = await repos.openings.learnedLines(id);
    return tree ? { row, tree, learned } : undefined;
  }, [id]); // not reloaded on data changes: that would reset the position mid-lesson
  if (!data) return <main className="page" />;
  return (
    <LearnBody
      key={id}
      id={id}
      data={data}
      focusNode={focusNode}
      onDone={() => {
        bump();
        go({ name: 'opening', id });
      }}
    />
  );
}

/** Timing of the walk-through; the tests make it quick. */
function timing() {
  const t = (window as unknown as { __CHESSBLOOM_TEST__?: { learnAutoMs?: number; learnRoundMs?: number } }).__CHESSBLOOM_TEST__;
  return { autoMs: t?.learnAutoMs ?? LEARN_AUTO_MS, roundMs: t?.learnRoundMs ?? LEARN_ROUND_PAUSE_MS };
}

function LearnBody({ id, data, focusNode, onDone }: { id: number; data: LearnData; focusNode?: number; onDone: () => void }) {
  const { repos, t, bump, settings, go, catalog, engine } = useApp();
  const { row, tree } = data;
  const colRef = useRef<HTMLDivElement>(null);
  const boardH = useBoardHeight(colRef);
  // lines that hang below a move set aside are not learned
  const lines = useMemo(() => buildLines(tree, trainableNodeIds(tree)), [tree]);
  const { autoMs, roundMs } = timing();
  const initialLine = useMemo(() => {
    if (focusNode !== undefined) {
      const i = lines.findIndex((l) => l.nodes.includes(focusNode));
      if (i >= 0) return i;
    }
    const firstNew = lines.findIndex((l) => !data.learned.has(l.nodes.at(-1)!));
    return firstNew >= 0 ? firstNew : 0;
  }, [lines, focusNode, data.learned]);

  const movesOf = (li: number): FlowMove[] => (lines[li]?.nodes ?? []).map((n) => ({ san: tree.nodes[n]!.san, isUser: tree.nodes[n]!.isUserMove }));
  /** Where a line starts: the beginning it shares with the line before was already gone through. */
  const startStep = (li: number) => {
    const line = lines[li]!;
    if (focusNode !== undefined && li === initialLine) {
      const at = line.nodes.indexOf(focusNode);
      if (at >= 0) return at; // the position before the move in question
    }
    return line.newFrom;
  };

  const [lineIdx, setLineIdx] = useState(initialLine);
  const [flow, setFlow] = useState(() => (lines.length ? startLine(movesOf(initialLine), { from: startStep(initialLine), passes: settings.learnPasses }) : startLine([])));
  const [msg, setMsg] = useState<'wrong' | 'gentle' | undefined>();
  /** True while the engine judges a move that is neither the chosen one nor set aside. */
  const judging = useRef(false);
  const [nonce, setNonce] = useState(0);
  const [addedNow, setAddedNow] = useState<number | null>(null);
  const [learnedLines, setLearnedLines] = useState(data.learned);
  const [meetNote, setMeetNote] = useState(false);
  const [showModel, setShowModel] = useState(false);
  const marking = useRef(false);
  const flip = useFlip(row.color);
  const [wiki, setWiki] = useState<WikiIndex | undefined>();
  useEffect(() => {
    let alive = true;
    void loadWikiIndex().then((idx) => alive && setWiki(idx));
    return () => {
      alive = false;
    };
  }, []);

  setSoundEnabled(settings.sound);
  const line = lines[lineIdx];
  const nodes = useMemo(() => line?.nodes ?? [], [line]);
  // the model games are looked up only when asked for, for the line that is open
  useEffect(() => setShowModel(false), [lineIdx]);
  const moves = useMemo(() => nodes.map((n) => ({ san: tree.nodes[n]!.san, isUser: tree.nodes[n]!.isUserMove })), [nodes, tree]);
  const flowRef = useRef(flow);
  flowRef.current = flow;
  const movesRef = useRef(moves);
  movesRef.current = moves;
  // the idea of the line, shown before its first move; and the "why" of the move just played
  const intro = useMemo(() => (wiki && line ? introForLine(tree, nodes, wiki) : undefined), [wiki, tree, nodes, line]);
  const firstUserAt = nodes.findIndex((n, i) => i >= flow.from && tree.nodes[n]!.isUserMove);
  const introShown = !!intro && flow.pass === 1 && firstUserAt >= 0 && flow.step <= firstUserAt;

  const next = pending(moves, flow);
  const waiting = flow.status === 'playing' && next === 'user';
  const arrowOn = arrowVisible(flow);
  const pendingNode = flow.step < nodes.length ? tree.nodes[nodes[flow.step]!]! : undefined;
  // while waiting without the arrow, the comment of the move still to be played would give it away
  const curNode = waiting && arrowOn && pendingNode ? pendingNode : flow.step > 0 ? tree.nodes[nodes[flow.step - 1]!]! : tree.nodes[0]!;
  const fens = useMemo(() => fensAlong(tree, nodes.slice(0, flow.step)), [tree, nodes, flow.step]);
  const fen = fens.at(-1)!;
  const lastNode = flow.step > 0 ? tree.nodes[nodes[flow.step - 1]!]! : undefined;
  const lastMove: [string, string] | undefined = lastNode ? [lastNode.uci.slice(0, 2), lastNode.uci.slice(2, 4)] : undefined;
  const why = wiki && lastNode ? whyForMove(lastNode, wiki) : undefined;
  const expected = waiting && pendingNode ? sanToSquares(pendingNode.fenBefore, pendingNode.san) : undefined;
  const arrow = expected && arrowOn ? expected : undefined;

  // the opponent's moves are played by the app, with a pause; a finished round starts again after a short while
  useEffect(() => {
    if (flow.status === 'playing' && pending(moves, flow) === 'opponent') {
      const timer = setTimeout(() => {
        const n = tree.nodes[nodes[flowRef.current.step]!];
        if (n) (n.san.includes('x') ? sounds.capture : sounds.move)();
        setFlow((f) => autoStep(movesRef.current, f));
      }, autoMs);
      return () => clearTimeout(timer);
    }
    if (flow.status === 'roundEnd') {
      const timer = setTimeout(() => setFlow((f) => nextRound(movesRef.current, f)), roundMs);
      return () => clearTimeout(timer);
    }
  }, [flow, moves, nodes, tree, autoMs, roundMs]);

  // a line played right through from memory: its moves become practice cards
  useEffect(() => {
    if (!line || !isLearned(flow) || marking.current) return;
    const leaf = nodes.at(-1)!;
    marking.current = true;
    (async () => {
      const created = await repos.cards.ensureCards(id, userMoveIds(tree, nodes), Date.now());
      await repos.openings.markLineLearned(id, leaf, Date.now());
      setLearnedLines((s) => new Set(s).add(leaf));
      setAddedNow(created);
      if (created > 0) sounds.done();
      bump();
      marking.current = false;
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow.status, lineIdx]);

  // the first time an opening is learned from the side that usually meets it
  useEffect(() => {
    let alive = true;
    void (async () => {
      const seen = await repos.settings.getRaw(`meetNote:${id}`);
      const opening = (row.catalogOpeningId ? catalog.byId.get(row.catalogOpeningId) : undefined) ?? matchByMoves(catalog, tree);
      if (!alive || seen || !opening || !meetsOpening(suggestColor(opening), row.color)) return;
      setMeetNote(true);
      await repos.settings.setRaw(`meetNote:${id}`, true);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function handleMove(orig: string, dest: string) {
    const f = flowRef.current;
    const node = f.step < nodes.length ? tree.nodes[nodes[f.step]!] : undefined;
    if (!node || !node.isUserMove || judging.current) return;
    const played = playBoardMove(node.fenBefore, orig, dest);
    const san = played && played.fen === node.fen ? node.san : (played?.san ?? '?');
    // the engine is asked only about a move that is neither the chosen one nor set aside
    let verdict: MoveVerdict = 'miss';
    if (played) {
      judging.current = true;
      try {
        verdict = await judgeMove(engine, tree, node.id, played);
      } finally {
        judging.current = false;
      }
      if (flowRef.current.step !== f.step) return; // the user went on meanwhile
    }
    if (isGentle(verdict)) {
      setNonce((n) => n + 1); // the piece goes back; the same question stays
      setMsg('gentle');
      return;
    }
    const r = attempt(movesRef.current, f, san);
    if (r.result === 'correct') {
      (node.san.includes('x') ? sounds.capture : sounds.correct)();
      setMsg(undefined);
      setFlow(r.state);
    } else {
      sounds.wrong();
      setMsg('wrong');
      setNonce((n) => n + 1); // the piece goes back and the selection is forgotten
      setFlow(r.state);
    }
  }

  const showMove = () => {
    const f = flowRef.current;
    const node = f.step < nodes.length ? tree.nodes[nodes[f.step]!] : undefined;
    if (!node?.isUserMove) return;
    (node.san.includes('x') ? sounds.capture : sounds.move)();
    setMsg(undefined);
    setFlow(show(movesRef.current, f));
  };
  const goBack = () => {
    setMsg(undefined);
    setFlow((f) => back(movesRef.current, f));
  };
  const nextLine = () => {
    if (lineIdx < lines.length - 1) {
      const n = lineIdx + 1;
      setLineIdx(n);
      setFlow(startLine(movesOf(n), { from: lines[n]!.newFrom, passes: settings.learnPasses }));
      setAddedNow(null);
      setMsg(undefined);
    } else {
      onDone();
    }
  };
  const done = flow.status === 'done';

  useKeys({ ArrowLeft: goBack, Escape: onDone, ArrowRight: () => done && nextLine(), Enter: () => done && nextLine(), ' ': () => done && nextLine() }, [flow, lineIdx]);

  // at the end of a line that real games go on from: offer to build on (in the background, never in the way)
  const ext = useSuggestion(row, tree, nodes.at(-1), done);

  if (!line) return <Page title={row.name}>{<p className="muted">{t('emptyOpening')}</p>}</Page>;

  const isLast = lineIdx === lines.length - 1;
  const lineNo = lineIdx + 1;
  const mine = curNode.isUserMove;
  const sanList = nodes.slice(0, flow.step).map((nid, i) => ({ i, n: tree.nodes[nid]! }));
  const prompt =
    flow.status === 'roundEnd'
      ? t(flow.outcome === 'repeat' ? 'learnRoundRepeat' : flow.passes === 3 && flow.pass === 2 ? 'learnRoundLast' : 'learnRoundNext')
      : msg === 'wrong'
        ? t('learnWrong')
        : msg === 'gentle' && pendingNode
          ? t('gentleChoice', { move: pendingNode.san })
          : waiting
          ? t(arrowOn ? 'learnYourMoveArrow' : 'learnYourMoveMemory')
          : flow.status === 'playing' && next === 'opponent'
            ? t('learnOpponentPlays')
            : '';
  const interactive = waiting ? { color: row.color, onMove: handleMove } : null;

  return (
    <Page
      title={row.name}
      subtitle={t('lineOf', { a: lineNo, b: lines.length })}
      actions={
        <button className="btn ghost" onClick={onDone}>
          {t('close')} <kbd>Esc</kbd>
        </button>
      }
    >
      <div className="two-col learn">
        <div className="col-board" ref={colRef}>
          <BoardBar color={row.color} onChangeSide={row.sourceKind === 'built' ? undefined : () => go({ name: 'opening', id, switchColor: true })} flip={flip.button} />
          <div className={settings.showEvalBar ? 'board-with-eval' : undefined}>
            {settings.showEvalBar && <EvalBar fen={fen} orientation={flip.orientation} />}
            <Board fen={fen} orientation={flip.orientation} lastMove={lastMove} shapes={arrow ? undefined : curNode.shapes} arrow={arrow} interactive={interactive} nonce={nonce} testId="learn-board" />
          </div>
          <YouAreIn fens={fens} />
          {why && (
            <div className="explain-box" data-testid="why-box" data-source={why.source}>
              <div className="explain-head">{t('whyHeading')}</div>
              {teaser(why.text).head.map((p, i) => (
                <p key={i}>{p}</p>
              ))}
              {why.source === 'wikibooks' && <p className="muted small">{t('wikiCredit')}</p>}
            </div>
          )}
          <PositionActions fen={fen} startFen={tree.startFen} ucis={nodes.slice(0, flow.step).map((i) => tree.nodes[i]!.uci)} />
          <ProgressBar value={lineNo / lines.length} label={t('progress')} />
        </div>
        <div className="col-side">
          {meetNote && (
            <p className="extend-box" role="status" data-testid="meet-note">
              {t('meetNote', { side: t(row.color === 'white' ? 'whiteLc' : 'blackLc') })}
            </p>
          )}
          {introShown && intro && (
            <div className="explain-box" data-testid="line-intro" data-source={intro.source}>
              <div className="explain-head">{t('introHeading')}</div>
              {teaser(intro.text).head.map((p, i) => (
                <p key={i}>{p}</p>
              ))}
              {intro.source === 'wikibooks' && <p className="muted small">{t('wikiCredit')}</p>}
            </div>
          )}
          <div
            className={`learn-prompt ${msg === 'wrong' ? 'bad' : ''}`}
            role="status"
            data-testid="learn-prompt"
            data-phase={flow.status === 'done' ? 'done' : flow.status === 'roundEnd' ? 'roundEnd' : waiting ? 'waiting' : 'auto'}
            data-arrow={waiting && arrowOn ? 'true' : 'false'}
            data-expected={waiting && expected ? `${expected.orig}${expected.dest}` : ''}
            data-round={flow.pass}
          >
            {flow.passes > 1 && <span className="muted small">{t('learnRound', { a: flow.pass, b: flow.passes })} · </span>}
            {prompt}
          </div>
          <div className="comment-card" data-testid="comment">
            {(flow.step > 0 || (waiting && arrowOn)) && (
              <div className="comment-head">
                <span className="move-label">{curNode.san}</span>
                <span className={`pill ${mine ? 'mine' : 'theirs'}`}>{mine ? t('yourMove') : t('opponentMove')}</span>
              </div>
            )}
            <div className="comment-text">{curNode.comment || <span className="muted">{flow.step === 0 && !waiting ? t('learnStart') : t('noComment')}</span>}</div>
            {flow.step > 0 && curNode.source && SOURCE_KEY[curNode.source] && (
              <div className="muted small move-source" data-testid="move-source" data-source={curNode.source}>
                {t(SOURCE_KEY[curNode.source]!)}
              </div>
            )}
          </div>
          <AboutPosition fen={fen} />

          <MoveList
            testId="learn-moves"
            label={t('moves')}
            height={boardH}
            rows={pairMoves(
              sanList.map(({ i, n }) => (
                <span
                  key={n.id}
                  className={`san ${i + 1 === flow.step ? 'current' : ''} ${n.isUserMove ? 'mine' : ''}`}
                  data-testid="learn-move"
                  data-current={i + 1 === flow.step ? 'true' : undefined}
                >
                  <SanText san={n.san} notation={settings.moveNotation} by={moverOf(n.fen)} />
                </span>
              )),
              tree.startFen,
            )}
          />

          {done && (
            <div className="line-done" data-testid="line-done">
              <strong>{t('lineDone')}</strong>
              {addedNow !== null && addedNow > 0 && <span> {t('cardsAdded', { n: addedNow })}</span>}
              {learnedLines.size >= lines.length && ext.state.kind === 'idle' && !ext.loading && <div>{t('allLinesDone')}</div>}
              <div className="row-actions">
                <button className="btn ghost small" onClick={() => setShowModel((v) => !v)} aria-expanded={showModel} data-testid="learn-masters">
                  {t('learnMasters')}
                </button>
                <OwnGamesButton fen={tree.nodes[nodes.at(-1)!]!.fen} />
              </div>
              {showModel && <ModelGamesPanel line={modelLineOf(tree, nodes)} color={row.color} />}
            </div>
          )}
          {done && <ExtensionBox state={ext.state} row={row} tree={tree} onBuild={(n) => go({ name: 'extend', id, node: n })} onDismiss={ext.dismiss} onStop={() => void ext.stop()} />}

          <div className="nav-buttons">
            <button className="btn huge" onClick={goBack} disabled={flow.status === 'done' || (flow.step <= flow.from && flow.status === 'playing')} aria-label={t('back')} data-testid="learn-back">
              ← <kbd>←</kbd>
            </button>
            {done ? (
              <button className="btn primary huge grow" onClick={nextLine} data-testid="learn-next">
                {isLast ? t('finish') : t('nextLine')} <kbd>→</kbd>
              </button>
            ) : (
              <button className="btn huge grow" onClick={showMove} disabled={!waiting} data-testid="learn-show">
                {t('learnShow')}
              </button>
            )}
          </div>
          {!done && (
            <button className="link-button" onClick={nextLine} data-testid="learn-skip">
              {t('learnSkip')}
            </button>
          )}
          {done && isLast && (
            <button className="btn ghost" onClick={() => go({ name: 'drill', ids: [id] })} data-testid="start-drill">
              {t('startDrill')}
            </button>
          )}
        </div>
      </div>
    </Page>
  );
}
