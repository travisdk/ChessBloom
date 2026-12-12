import { useEffect, useRef, useState } from 'react';
import { Cancelled } from '../core/explorer';
import { SUGGEST_MIN_PROBABILITY, addedUserMoves, branchGain, extendParams, lineText, reachProbability } from '../core/extend';
import { COVERAGES, LEVELS } from '../core/levels';
import type { CoverageId, LevelId } from '../core/levels';
import { isAuthRequired } from '../core/lichess';
import { RepertoireBuilder, removeBranch } from '../core/repertoireBuilder';
import type { BuildParams, BuiltTree, Candidate } from '../core/repertoireBuilder';
import { lookupWiki } from '../core/wikibooks';
import { extendOpening } from '../data/builtRepertoire';
import { loadWikiIndex } from '../data/wikibooks';
import { useApp } from './app';
import { useClosePage } from './keepAlive';
import { COVERAGE_KEY, TreeView } from './BuildGuide';
import { Page, ProgressBar } from './components';
import { levelFor } from './extendUi';
import { useAsync } from './hooks';
import { LEVEL_KEY } from './levelText';

type Phase = 'idle' | 'running' | 'preview' | 'cancelled' | 'empty' | 'error';

/**
 * "Build on from here": the repertoire builder, started from the end of one of the user's lines, with the
 * user's own opening as the starting point. A preview first; "Add and learn" puts the new moves into the same opening.
 */
export function ExtendPage({ id, node }: { id: number; node: number }) {
  const { repos, settings, setSetting, t, go, bump, engine, makeExplorer, auth, authState } = useApp();
  const closePage = useClosePage();
  const { data } = useAsync(async () => {
    const row = await repos.openings.get(id);
    const tree = row ? await repos.openings.getTree(id, row.color) : undefined;
    return row && tree ? { row, tree } : undefined;
  }, [id]);
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState({ done: 0, pending: 1 });
  const [waiting, setWaiting] = useState(false);
  const [branch, setBranch] = useState<BuiltTree | undefined>();
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const signal = useRef({ aborted: false });
  const started = useRef(false);
  const builderRef = useRef<RepertoireBuilder | undefined>(undefined);
  const paramsRef = useRef<BuildParams | undefined>(undefined);
  const probRef = useRef(0);
  const signedIn = authState.phase === 'in';
  const asked = settings.levelChosen;

  async function run() {
    if (!data) return;
    const { row, tree } = data;
    signal.current = { aborted: false };
    setPhase('running');
    setProgress({ done: 0, pending: 1 });
    try {
      const lv = levelFor(row, settings);
      const explorer = makeExplorer({ signal: signal.current, onWait: (ms) => setWaiting(ms > 0) });
      const prob = (await reachProbability(tree, node, explorer, { ratings: lv.ratings, speeds: lv.speeds, signal: signal.current })) ?? SUGGEST_MIN_PROBABILITY;
      const wiki = await loadWikiIndex();
      const builder = new RepertoireBuilder({ explorer, engine, wiki: (fen) => lookupWiki(wiki, fen)?.text, signal: signal.current, onProgress: setProgress });
      const params = extendParams(tree, node, prob, { color: row.color, coverage: lv.coverage, ratings: lv.ratings, speeds: lv.speeds });
      const built = await builder.build(params);
      builderRef.current = builder;
      paramsRef.current = params;
      probRef.current = prob;
      if (addedUserMoves(built) === 0) {
        setPhase('empty');
        return;
      }
      setBranch(built);
      setPhase('preview');
    } catch (e) {
      if (e instanceof Cancelled) setPhase('cancelled');
      else if (isAuthRequired(e)) setPhase('idle');
      else setPhase('error');
    }
  }

  // go straight on once everything needed is known: no extra step for the user
  useEffect(() => {
    if (data && asked && signedIn && phase === 'idle' && !started.current) {
      started.current = true;
      void run();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, asked, signedIn, phase]);
  useEffect(() => () => void (signal.current.aborted = true), []);

  async function swap(nodeId: number, cand: Candidate) {
    if (!branch || !builderRef.current || !paramsRef.current) return;
    setBusy(true);
    try {
      setBranch(await builderRef.current.switchMove(branch, nodeId, cand, paramsRef.current));
    } catch {
      /* keep the tree as it was */
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    if (!data || !branch) return;
    setAdding(true);
    const added = await extendOpening(repos, id, data.tree, node, branch, Date.now());
    bump();
    closePage();
    go({ name: 'learn', id, focusNode: added[0]?.id });
  }

  if (!data) return <main className="page" />;
  const { row, tree } = data;
  const title = t('extendTitle');
  const subtitle = row.name;
  const from = <p className="muted" data-testid="extend-from">{t('extendFrom', { line: lineText(tree, node) })}</p>;

  // ------------------------------------------------------------ first time: level and thoroughness
  if (!asked) {
    return (
      <Page title={title} subtitle={subtitle}>
        <div className="panel narrow" data-testid="extend-ask">
          <h2>{t('extendAskTitle')}</h2>
          <p className="muted">{t('extendAskText')}</p>
          <h3>{t('buildStepLevel')}</h3>
          <div className="choice-list" role="radiogroup" aria-label={t('buildStepLevel')}>
            {LEVELS.map((l) => (
              <label key={l.id} className={`choice ${settings.playerLevel === l.id ? 'on' : ''}`}>
                <input type="radio" name="level" checked={settings.playerLevel === l.id} onChange={() => void setSetting('playerLevel', l.id as LevelId)} data-testid={`ask-level-${l.id}`} />
                <span>
                  <strong>{t(LEVEL_KEY[l.id])}</strong> <span className="muted">({l.range})</span>
                </span>
              </label>
            ))}
          </div>
          <h3>{t('buildStepCoverage')}</h3>
          <div className="choice-list" role="radiogroup" aria-label={t('buildStepCoverage')}>
            {COVERAGES.map((c) => (
              <label key={c.id} className={`choice ${settings.buildCoverage === c.id ? 'on' : ''}`}>
                <input type="radio" name="coverage" checked={settings.buildCoverage === c.id} onChange={() => void setSetting('buildCoverage', c.id as CoverageId)} data-testid={`ask-coverage-${c.id}`} />
                <span>
                  <strong>{t(COVERAGE_KEY[c.id].name)}</strong>
                  <small className="muted block">{t(COVERAGE_KEY[c.id].hint)}</small>
                </span>
              </label>
            ))}
          </div>
          <p className="actions">
            <button className="btn primary huge" onClick={() => void setSetting('levelChosen', true)} data-testid="ask-go">
              {t('extendAskGo')}
            </button>
            <button className="btn ghost" onClick={() => go({ name: 'opening', id })}>
              {t('cancel')}
            </button>
          </p>
        </div>
      </Page>
    );
  }

  // ------------------------------------------------------------ sign in
  if (!signedIn) {
    return (
      <Page title={title} subtitle={subtitle}>
        <div className="panel narrow login-card" data-testid="extend-login">
          {from}
          <p>{t('buildNeedLogin')}</p>
          {authState.phase === 'signing-in' ? (
            <p className="muted small">{t('loginWaiting')}</p>
          ) : (
            <button className="btn primary" onClick={() => void auth.login()} data-testid="extend-login-btn">
              {t('loginButton')}
            </button>
          )}
        </div>
      </Page>
    );
  }

  if (phase === 'idle' || phase === 'running') {
    return (
      <Page title={title} subtitle={subtitle}>
        <div className="panel narrow" data-testid="extend-running">
          {from}
          <p className="lead" role="status">
            <span className="spinner" aria-hidden /> <span data-testid="extend-progress">{t('buildProgress', { a: progress.done, b: progress.done + progress.pending })}</span>
          </p>
          <ProgressBar value={progress.done / Math.max(1, progress.done + progress.pending)} />
          {waiting && (
            <p className="muted" role="status">
              {t('buildWaiting')}
            </p>
          )}
          <button className="btn" onClick={() => void (signal.current.aborted = true)} data-testid="extend-cancel">
            {t('cancel')}
          </button>
        </div>
      </Page>
    );
  }

  if (phase === 'cancelled' || phase === 'empty' || phase === 'error') {
    return (
      <Page title={title} subtitle={subtitle}>
        <div className="panel narrow" data-testid={`extend-${phase}`}>
          <p className="lead">{t(phase === 'cancelled' ? 'buildCancelled' : phase === 'empty' ? 'extendNothing' : 'buildFailed')}</p>
          <button className="btn primary" onClick={() => go({ name: 'opening', id })}>
            {t('back')}
          </button>
        </div>
      </Page>
    );
  }

  // ------------------------------------------------------------ preview
  const moves = branch ? addedUserMoves(branch) : 0;
  const pct = branch ? Math.max(1, Math.round(branchGain(branch, probRef.current) * 100)) : 0;
  return (
    <Page title={title} subtitle={subtitle}>
      <div className="panel" data-testid="extend-preview">
        {from}
        <p className="lead" data-testid="extend-summary">
          {t('extendSummary', { n: moves, pct })}
        </p>
        <p className="muted">{t('previewHint')}</p>
        {branch && <TreeView tree={branch} id={0} busy={busy} onRemove={(nid) => setBranch(removeBranch(branch, nid))} onSwap={(nid, c) => void swap(nid, c)} />}
        {busy && (
          <p className="muted" role="status">
            <span className="spinner" aria-hidden /> {t('previewRebuilding')}
          </p>
        )}
        <p className="actions">
          <button className="btn primary huge" disabled={busy || adding || moves === 0} onClick={() => void add()} data-testid="extend-add">
            {t('extendAdd')}
          </button>
          <button className="btn ghost" onClick={() => go({ name: 'opening', id })}>
            {t('cancel')}
          </button>
        </p>
      </div>
    </Page>
  );
}
