import { useState } from 'react';
import { pathOf, recognizeAlong } from '../core/catalog';
import { matchByMoves } from '../core/matching';
import { otherColor } from '../core/colors';
import { hasPuzzles } from '../data/puzzleStore';
import { fensAlong } from '../core/tree';
import { useApp } from './app';
import { Board } from './Board';
import { ExternalLink, Page, ProgressBar, YouAreIn } from './components';
import { useAsync } from './hooks';
import { lineStatuses } from '../core/dailyPlan';
import type { LineStatus } from '../core/dailyPlan';

const LINE_STATUS_KEY: Record<LineStatus, 'lineNew' | 'lineLearning' | 'lineStuck' | 'lineKnown'> = {
  new: 'lineNew',
  learning: 'lineLearning',
  stuck: 'lineStuck',
  known: 'lineKnown',
};
import { authorUrl } from '../core/lichess';
import { GapsSection } from './Gaps';
import { BoardBar, useFlip } from './color';
import { CoverageSection } from './extendUi';
import { OpeningConflicts } from './CleanUp';
import { PositionActions } from './PositionActions';
import { modelLineOf } from '../core/modelGames';
import { ModelGamesPanel } from './ModelGames';
import { OwnGamesButton } from './OwnGames';
import { RemoveOpening } from './RemoveOpening';

/** One opening with its three phases: Learn, Drill, Play (later). */
export function OpeningPage({ id, switchColor }: { id: number; switchColor?: boolean }) {
  const { repos, catalog, t, go, bump, version, settings } = useApp();
  const [switching, setSwitching] = useState(switchColor ?? false);
  const [duplicate, setDuplicate] = useState(false);
  // the line whose model games are open (looked up only when opened)
  const [modelOpen, setModelOpen] = useState<number | undefined>();
  const { data } = useAsync(async () => {
    const row = await repos.openings.get(id);
    if (!row) return undefined;
    const tree = await repos.openings.getTree(id, row.color);
    const stats = (await repos.openings.stats(Date.now())).get(id);
    const newToday = await repos.cards.newStartedToday(Date.now());
    const [drillOpening] = tree ? await repos.cards.loadAll([row], new Map([[id, tree]])) : [];
    return { row, tree, stats, newToday, lines: drillOpening ? lineStatuses(drillOpening) : [] };
  }, [id, version]);

  const flip = useFlip(data?.row.color ?? 'white');
  if (!data) return <main className="page" />;
  const { row, tree, stats } = data;
  if (!tree) return <Page title={t('notFound')}>{null}</Page>;

  // show the main line a few moves in, so the board is not just the start position
  let node = 0;
  const mainLine: number[] = [];
  while (tree.nodes[node]!.children[0] !== undefined) {
    node = tree.nodes[node]!.children[0]!;
    mainLine.push(node);
  }
  const shown = mainLine.slice(0, 8);
  const fens = fensAlong(tree, shown);
  const opening = recognizeAlong(catalog, fens);
  const lastNode = shown.at(-1);
  const catalogOpening = (row.catalogOpeningId ? catalog.byId.get(row.catalogOpeningId) : undefined) ?? matchByMoves(catalog, tree);
  const family = catalogOpening ? pathOf(catalogOpening)[0] : undefined;
  const newColor = otherColor(row.color);
  const colorWord = (c: 'white' | 'black') => t(c === 'white' ? 'whiteLc' : 'blackLc');
  const trainable = (stats?.dueToday ?? 0) + Math.min(stats?.newCards ?? 0, Math.max(0, settings.newPerDay - data.newToday));

  return (
    <Page
      title={row.name}
      actions={<RemoveOpening id={id} onRemoved={() => go({ name: 'home' })} />}
      subtitle={
        <>
          {row.author && (
            <>
              {t('by', { author: '' })}
              <ExternalLink href={authorUrl(row.author)}>{row.author}</ExternalLink>
              {' · '}
            </>
          )}
          {row.sourceUrl && <ExternalLink href={row.sourceUrl}>{t('viewOnLichess')}</ExternalLink>}
        </>
      }
    >
      <div className="two-col">
        <div className="col-board">
          <BoardBar color={row.color} onChangeSide={row.sourceKind === 'built' ? undefined : () => { setSwitching(true); setDuplicate(false); document.querySelector('[data-testid="colour-section"]')?.scrollIntoView?.({ block: 'center' }); }} flip={flip.button} />
          <Board fen={fens.at(-1)!} orientation={flip.orientation} animate={false} lastMove={lastNode ? [tree.nodes[lastNode]!.uci.slice(0, 2), tree.nodes[lastNode]!.uci.slice(2, 4)] : undefined} />
          <YouAreIn opening={opening} />
          <PositionActions fen={fens.at(-1)!} startFen={tree.startFen} ucis={shown.map((id) => tree.nodes[id]!.uci)} />
        </div>
        <div className="col-side">
          <div className="phases" data-testid="phases">
            <button className="btn primary huge" onClick={() => go({ name: 'learn', id })} data-testid="phase-learn">
              <span>{t('phaseLearn')}</span>
              <small>{t('phaseLearnHint')}</small>
            </button>
            <button className="btn primary huge" disabled={trainable === 0 && !stats?.learned} onClick={() => go({ name: 'drill', ids: [id], practice: trainable === 0 })} data-testid="phase-drill">
              <span>{t('phaseDrill')}</span>
              <small>{trainable > 0 ? t('dueCount', { n: trainable }) : stats?.learned ? t('practiseAnytime') : t('nothingDueShort')}</small>
            </button>
            {family && hasPuzzles(family) && (
              <button className="btn huge" onClick={() => go({ name: 'tactics', openingId: id })} data-testid="phase-tactics">
                <span>{t('tactics')}</span>
                <small>{t('tacticsFromOpening')}</small>
              </button>
            )}
            <button className="btn huge" disabled title={t('comingSoon')} data-testid="phase-play">
              <span>{t('phasePlay')}</span>
              <small>{t('comingSoon')}</small>
            </button>
          </div>
          <section>
            <ProgressBar value={stats && stats.totalMoves ? stats.memorised / stats.totalMoves : 0} label={t('progress')} />
            <p className="muted">
              {t('movesLearned', { a: stats?.learned ?? 0, b: stats?.totalMoves ?? 0 })} · {t('memorised', { n: stats?.memorised ?? 0 })}
            </p>
          </section>
          <section data-testid="line-statuses">
            <h3>{t('linesHeading')}</h3>
            <ul className="line-status-list">
              {data.lines.map((l, i) => (
                <li key={i} data-testid="line-item">
                  <span>{t('lineOf', { a: i + 1, b: data.lines.length })}</span>
                  <span className={`pill line-${l.status}`} data-status={l.status}>
                    {t(LINE_STATUS_KEY[l.status])}
                  </span>
                  <button className="link-button" onClick={() => setModelOpen(modelOpen === i ? undefined : i)} aria-expanded={modelOpen === i} data-testid="line-model">
                    {t('modelTitle')}
                  </button>
                  <OwnGamesButton fen={tree.nodes[l.nodes.at(-1)!]!.fen} />
                  {modelOpen === i && <ModelGamesPanel line={modelLineOf(tree, l.nodes)} color={row.color} />}
                </li>
              ))}
            </ul>
          </section>
          <CoverageSection row={row} tree={tree} />
          <OpeningConflicts id={row.id} tree={tree} />
          <GapsSection row={row} tree={tree} />
          {row.sourceKind === 'built' && (
            <p className="muted" data-testid="built-badge">
              {t('builtBadge')}
            </p>
          )}
          {row.sourceKind !== 'built' && (
          <section data-testid="colour-section">
            <p className="muted">
              <span className={`dot ${row.color}`} aria-hidden /> {row.color === 'white' ? t('asWhite') : t('asBlack')}
            </p>
            {!switching ? (
              <button className="btn ghost" onClick={() => { setSwitching(true); setDuplicate(false); }} data-testid="switch-colour">
                {t('switchColor')}
              </button>
            ) : (
              <div className="confirm" data-testid="switch-confirm">
                <span>{t('switchColorWarn', { color: colorWord(newColor) })}</span>
                <button
                  className="btn danger"
                  onClick={async () => {
                    const res = await repos.openings.switchColor(id, newColor);
                    if (res === 'duplicate') {
                      setDuplicate(true);
                      setSwitching(false);
                      return;
                    }
                    setSwitching(false);
                    bump();
                  }}
                  data-testid="confirm-switch"
                >
                  {t('switchColorYes', { color: colorWord(newColor) })}
                </button>
                <button className="btn ghost" onClick={() => setSwitching(false)}>
                  {t('cancel')}
                </button>
              </div>
            )}
            {duplicate && (
              <p className="muted" role="status" data-testid="switch-duplicate">
                {t('switchColorDuplicate', { color: colorWord(newColor) })}
              </p>
            )}
          </section>
          )}
        </div>
      </div>
    </Page>
  );
}
