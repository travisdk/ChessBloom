import { useEffect, useMemo, useRef, useState } from 'react';
import { getGroup, isUnder, pathOf, suggestColor } from '../core/catalog';
import type { CatalogGroup } from '../core/catalog';
import { Cancelled } from '../core/explorer';
import { COVERAGES, DEFAULT_SPEEDS, LEVELS, levelOf } from '../core/levels';
import type { CoverageId, LevelId } from '../core/levels';
import { isAuthRequired } from '../core/lichess';
import { buildTree, parseChapters } from '../core/pgn';
import { RepertoireBuilder, countUserMoves, preparedness, removeBranch } from '../core/repertoireBuilder';
import type { BuildParams, BuiltNode, BuiltTree, Candidate } from '../core/repertoireBuilder';
import { searchCatalog } from '../core/search';
import type { Color, OpeningTree } from '../core/types';
import { lookupWiki } from '../core/wikibooks';
import { saveBuilt } from '../data/builtRepertoire';
import type { BuildChoices } from '../data/builtRepertoire';
import type { StoredChapter, UserOpeningRow } from '../data/repositories';
import { loadWikiIndex } from '../data/wikibooks';
import type { Key } from '../i18n';
import { useApp } from './app';
import { useClosePage } from './keepAlive';
import { Page, ProgressBar, TrashIcon } from './components';
import { ColorPicker } from './color';
import { useAsync } from './hooks';
import { LEVEL_KEY } from './levelText';
import { SOURCE_KEY } from './sourceText';

const STEPS = 4;
export const COVERAGE_KEY: Record<CoverageId, { name: Key; hint: Key }> = {
  light: { name: 'coverageLight', hint: 'coverageLightHint' },
  normal: { name: 'coverageNormal', hint: 'coverageNormalHint' },
  thorough: { name: 'coverageThorough', hint: 'coverageThoroughHint' },
};
const SPEED_KEY: Record<string, Key> = { blitz: 'speedBlitz', rapid: 'speedRapid', classical: 'speedClassical' };

type Base = { kind: 'chapter'; chapter: StoredChapter } | { kind: 'opening'; row: UserOpeningRow };
type Phase = 'steps' | 'running' | 'preview' | 'cancelled' | 'empty' | 'error';

export function BuildPage({ path: initialPath, color: initialColor }: { path?: string[]; color?: Color }) {
  const { catalog, repos, settings, setSetting, t, go, bump, engine, makeExplorer, auth, authState } = useApp();
  const closePage = useClosePage();
  const [path, setPath] = useState<string[] | undefined>(initialPath);
  const group: CatalogGroup | undefined = path ? getGroup(catalog, path) : undefined;
  const [color, setColor] = useState<Color>(initialColor ?? (group ? suggestColor(group.opening) : 'white'));
  const [step, setStep] = useState(1);
  const [coverage, setCoverage] = useState<CoverageId>(settings.buildCoverage);
  const [speeds, setSpeeds] = useState<string[]>(DEFAULT_SPEEDS);
  const [base, setBase] = useState<Base | undefined>();
  const [phase, setPhase] = useState<Phase>('steps');
  const [progress, setProgress] = useState({ done: 0, pending: 0 });
  const [waiting, setWaiting] = useState(false);
  const [tree, setTree] = useState<BuiltTree | undefined>();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const signal = useRef({ aborted: false });
  const paramsRef = useRef<BuildParams | undefined>(undefined);
  const builderRef = useRef<RepertoireBuilder | undefined>(undefined);
  const level = levelOf(settings.playerLevel);
  const signedIn = authState.phase === 'in';

  const [query, setQuery] = useState('');
  const hits = useMemo(() => searchCatalog(catalog, query, 6), [catalog, query]);

  async function run() {
    if (!group) return;
    signal.current = { aborted: false };
    setPhase('running');
    setProgress({ done: 0, pending: 1 });
    setWaiting(false);
    try {
      const wiki = await loadWikiIndex();
      let baseTree: OpeningTree | undefined;
      if (base?.kind === 'chapter') {
        const game = parseChapters(base.chapter.pgn)[0]?.game;
        baseTree = game ? buildTree(game, color) : undefined;
      } else if (base?.kind === 'opening') {
        baseTree = await repos.openings.getTree(base.row.id, color);
      }
      const explorer = makeExplorer({ signal: signal.current, onWait: (ms) => setWaiting(ms > 0) });
      const builder = new RepertoireBuilder({
        explorer,
        engine,
        wiki: (fen) => lookupWiki(wiki, fen)?.text,
        signal: signal.current,
        onProgress: (p) => setProgress(p),
      });
      const params: BuildParams = {
        color,
        startFen: group.opening.fen,
        prefix: group.opening.moves,
        coverage: COVERAGES.find((c) => c.id === coverage)!.share,
        ratings: level.ratings,
        speeds,
        base: baseTree,
      };
      const built = await builder.build(params);
      builderRef.current = builder;
      paramsRef.current = params;
      if (built.nodes.length <= group.opening.moves.length + 1) {
        setPhase('empty');
        return;
      }
      setTree(built);
      setName(group.title);
      setPhase('preview');
    } catch (e) {
      if (e instanceof Cancelled) setPhase('cancelled');
      else if (isAuthRequired(e)) setPhase('steps');
      else setPhase('error');
    }
  }

  async function swap(nodeId: number, cand: Candidate) {
    if (!tree || !builderRef.current || !paramsRef.current) return;
    setBusy(true);
    try {
      setTree(await builderRef.current.switchMove(tree, nodeId, cand, paramsRef.current));
    } catch {
      /* keep the tree as it was */
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!tree || !group) return;
    const choices: BuildChoices = {
      path: group.path,
      coverage: COVERAGES.find((c) => c.id === coverage)!.share,
      ratings: level.ratings,
      speeds,
      base: base?.kind === 'chapter' ? { kind: 'chapter', id: base.chapter.id, name: base.chapter.name } : base?.kind === 'opening' ? { kind: 'opening', id: String(base.row.id), name: base.row.name } : undefined,
    };
    const id = await saveBuilt(repos, tree, { name: name.trim() || group.title, catalogOpeningId: group.opening.id, choices }, Date.now());
    bump();
    closePage();
    go({ name: 'learn', id });
  }

  useEffect(() => () => void (signal.current.aborted = true), []);

  // ------------------------------------------------------------ running
  if (phase === 'running') {
    return (
      <Page title={t('buildTitle')}>
        <div className="panel narrow" data-testid="build-running">
          <p className="lead" role="status">
            <span className="spinner" aria-hidden /> <span data-testid="build-progress">{t('buildProgress', { a: progress.done, b: progress.done + progress.pending })}</span>
          </p>
          <ProgressBar value={progress.done / Math.max(1, progress.done + progress.pending)} />
          {waiting && (
            <p className="muted" role="status" data-testid="build-waiting">
              {t('buildWaiting')}
            </p>
          )}
          <button className="btn" onClick={() => void (signal.current.aborted = true)} data-testid="build-cancel">
            {t('cancel')}
          </button>
        </div>
      </Page>
    );
  }

  // ------------------------------------------------------------ outcomes without a result
  if (phase === 'cancelled' || phase === 'empty' || phase === 'error') {
    return (
      <Page title={t('buildTitle')}>
        <div className="panel narrow" data-testid={`build-${phase}`}>
          <p className="lead">{t(phase === 'cancelled' ? 'buildCancelled' : phase === 'empty' ? 'buildEmpty' : 'buildFailed')}</p>
          <button className="btn primary" onClick={() => setPhase('steps')} data-testid="build-again">
            {t('buildBack')}
          </button>
        </div>
      </Page>
    );
  }

  // ------------------------------------------------------------ preview
  if (phase === 'preview' && tree && group) {
    const moves = countUserMoves(tree);
    const pct = Math.round(preparedness(tree) * 100);
    const startId = [...tree.nodes].reverse().find((n) => n.source === 'opening')?.id ?? 0;
    return (
      <Page title={t('previewTitle')} subtitle={group.title}>
        <div className="panel" data-testid="build-preview">
          <p className="lead" data-testid="preview-summary">
            {t('previewSummary', { n: moves, pct })}
          </p>
          <p className="muted">{t('previewHint')}</p>
          {tree.nodes[startId]!.children.length === 0 ? (
            <p className="muted">{t('previewEmptyTree')}</p>
          ) : (
            <TreeView tree={tree} id={startId} busy={busy} onRemove={(id) => setTree(removeBranch(tree, id))} onSwap={(id, c) => void swap(id, c)} />
          )}
          {busy && (
            <p className="muted" role="status">
              <span className="spinner" aria-hidden /> {t('previewRebuilding')}
            </p>
          )}
          <label className="field-row">
            <span>{t('previewName')}</span>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} data-testid="build-name" />
          </label>
          <p className="actions">
            <button className="btn primary huge" disabled={busy || moves === 0} onClick={() => void save()} data-testid="build-save">
              {t('previewSave')}
            </button>
            <button className="btn ghost" onClick={() => setPhase('steps')}>
              {t('buildBack')}
            </button>
          </p>
        </div>
      </Page>
    );
  }

  // ------------------------------------------------------------ steps
  const levelStep = (
    <>
      <h2>{t('buildStepLevel')}</h2>
      <p className="muted">{t('buildLevelHint')}</p>
      <div className="choice-list" role="radiogroup" aria-label={t('buildStepLevel')}>
        {LEVELS.map((l) => (
          <label key={l.id} className={`choice ${settings.playerLevel === l.id ? 'on' : ''}`}>
            <input type="radio" name="level" checked={settings.playerLevel === l.id} onChange={() => void setSetting('playerLevel', l.id as LevelId)} data-testid={`level-${l.id}`} />
            <span>
              <strong>{t(LEVEL_KEY[l.id])}</strong> <span className="muted">({l.range})</span>
            </span>
          </label>
        ))}
      </div>
      <h3>{t('buildSpeeds')}</h3>
      <div className="choice-row">
        {DEFAULT_SPEEDS.map((s) => (
          <label key={s} className="check">
            <input
              type="checkbox"
              checked={speeds.includes(s)}
              onChange={(e) => setSpeeds((cur) => (e.target.checked ? [...cur, s] : cur.length > 1 ? cur.filter((x) => x !== s) : cur))}
              data-testid={`speed-${s}`}
            />{' '}
            {t(SPEED_KEY[s]!)}
          </label>
        ))}
      </div>
    </>
  );

  const coverageStep = (
    <>
      <h2>{t('buildStepCoverage')}</h2>
      <div className="choice-list" role="radiogroup" aria-label={t('buildStepCoverage')}>
        {COVERAGES.map((c) => (
          <label key={c.id} className={`choice ${coverage === c.id ? 'on' : ''}`}>
            <input type="radio" name="coverage" checked={coverage === c.id} onChange={() => setCoverage(c.id)} data-testid={`coverage-${c.id}`} />
            <span>
              <strong>{t(COVERAGE_KEY[c.id].name)}</strong> <span className="muted">({Math.round(c.share * 100)} %)</span>
              <small className="muted block">{t(COVERAGE_KEY[c.id].hint)}</small>
            </span>
          </label>
        ))}
      </div>
    </>
  );

  return (
    <Page title={t('buildTitle')} subtitle={t('buildStep', { a: step, b: STEPS })}>
      <div className="panel narrow build-step" data-testid="build-guide" data-step={step}>
        {step === 1 && (
          <>
            <p className="lead">{t('buildIntro')}</p>
            <h2>{t('buildStepOpening')}</h2>
            {group ? (
              <p data-testid="build-opening">
                <span className="muted">{t('buildChosenOpening')}: </span>
                <strong>{group.title}</strong>{' '}
                {!initialPath && (
                  <button className="link-button" onClick={() => setPath(undefined)}>
                    ×
                  </button>
                )}
              </p>
            ) : (
              <div>
                <input type="search" value={query} placeholder={t('buildSearchOpening')} onChange={(e) => setQuery(e.target.value)} data-testid="build-search" />
                <ul className="pick-list">
                  {hits.map((h) => (
                    <li key={h.group.key}>
                      <button
                        className="link-button"
                        onClick={() => {
                          setPath(h.group.path);
                          setColor(suggestColor(h.group.opening));
                        }}
                        data-testid="build-pick"
                      >
                        {h.group.title}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <ColorPicker value={color} onChange={setColor} suggested={group ? suggestColor(group.opening) : undefined} name={group ? pathOf(group.opening)[0] : undefined} />
          </>
        )}
        {step === 2 && levelStep}
        {step === 3 && coverageStep}
        {step === 4 && <StartStep path={group?.path ?? []} color={color} base={base} onChange={setBase} />}

        {!signedIn && step === STEPS && (
          <div className="login-card" data-testid="build-login">
            <p>{t('buildNeedLogin')}</p>
            {authState.phase === 'signing-in' ? (
              <p className="muted small">{t('loginWaiting')}</p>
            ) : (
              <button className="btn primary" onClick={() => void auth.login()} data-testid="build-login-btn">
                {t('loginButton')}
              </button>
            )}
          </div>
        )}

        <p className="actions">
          {step > 1 && (
            <button className="btn" onClick={() => setStep(step - 1)} data-testid="build-prev">
              {t('buildBack')}
            </button>
          )}
          {step < STEPS ? (
            <button className="btn primary" disabled={step === 1 && !group} onClick={() => setStep(step + 1)} data-testid="build-next">
              {t('buildNext')}
            </button>
          ) : (
            <button className="btn primary huge" disabled={!signedIn || !group} onClick={() => void run()} data-testid="build-go">
              {t('buildGo')}
            </button>
          )}
        </p>
      </div>
    </Page>
  );
}

// ---------------------------------------------------------------- step 4: starting point

function StartStep({ path, color, base, onChange }: { path: string[]; color: Color; base?: Base; onChange: (b: Base | undefined) => void }) {
  const { catalog, repos, t } = useApp();
  const { data } = useAsync(async () => {
    const ids = catalog.openings.filter((o) => isUnder(pathOf(o), path)).map((o) => o.id);
    const chapters = (await repos.studies.chaptersForOpenings(ids, 30)).filter((c) => !c.orientation || c.orientation === color);
    const mine = (await repos.openings.list()).filter((r) => r.color === color && r.sourceKind !== 'built');
    return { chapters, mine };
  }, [path.join('|'), color]);
  const none = !base;
  return (
    <>
      <h2>{t('buildStepStart')}</h2>
      <p className="muted">{t('buildStartHint')}</p>
      <div className="choice-list" role="radiogroup">
        <label className={`choice ${none ? 'on' : ''}`}>
          <input type="radio" name="start" checked={none} onChange={() => onChange(undefined)} data-testid="start-none" />
          <span>{t('buildStartNone')}</span>
        </label>
        {data && data.chapters.length > 0 && <h3>{t('buildStartStudies')}</h3>}
        {data?.chapters.map((c) => (
          <label key={c.id} className={`choice ${base?.kind === 'chapter' && base.chapter.id === c.id ? 'on' : ''}`}>
            <input type="radio" name="start" checked={base?.kind === 'chapter' && base.chapter.id === c.id} onChange={() => onChange({ kind: 'chapter', chapter: c })} data-testid="start-chapter" />
            <span>
              {c.name} <span className="muted small">· {c.author}</span>
            </span>
          </label>
        ))}
        {data && data.mine.length > 0 && <h3>{t('buildStartMine')}</h3>}
        {data?.mine.map((r) => (
          <label key={r.id} className={`choice ${base?.kind === 'opening' && base.row.id === r.id ? 'on' : ''}`}>
            <input type="radio" name="start" checked={base?.kind === 'opening' && base.row.id === r.id} onChange={() => onChange({ kind: 'opening', row: r })} data-testid="start-mine" />
            <span>{r.name}</span>
          </label>
        ))}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- preview tree

const moveLabel = (n: BuiltNode) => (n.ply % 2 === 1 ? `${(n.ply + 1) / 2}. ${n.san}` : `${n.ply / 2}…${n.san}`);

export function TreeView({ tree, id, busy, onRemove, onSwap }: { tree: BuiltTree; id: number; busy: boolean; onRemove: (id: number) => void; onSwap: (id: number, c: Candidate) => void }) {
  const { t } = useApp();
  const node = tree.nodes[id]!;
  if (node.children.length === 0) return null;
  return (
    <ul className="build-tree">
      {node.children.map((cid) => {
        const c = tree.nodes[cid]!;
        return (
          <li key={c.id} data-testid="tree-node" data-user={c.isUserMove} data-san={c.san}>
            <div className="tree-row">
              <span className={`tree-move ${c.isUserMove ? 'mine' : ''}`}>{moveLabel(c)}</span>
              {c.isUserMove ? (
                <>
                  {c.source && SOURCE_KEY[c.source] && <span className="muted small">{t(SOURCE_KEY[c.source]!)}</span>}
                  {c.alts && c.alts.length > 0 && (
                    <select
                      aria-label={t('previewOther')}
                      value=""
                      disabled={busy}
                      onChange={(e) => {
                        const cand = c.alts!.find((a) => a.san === e.target.value);
                        if (cand) onSwap(c.id, cand);
                      }}
                      data-testid="tree-swap"
                    >
                      <option value="">{t('previewOther')}…</option>
                      {c.alts.map((a) => (
                        <option key={a.san} value={a.san}>
                          {a.san}
                        </option>
                      ))}
                    </select>
                  )}
                </>
              ) : (
                <>
                  <span className="muted small">{t('previewShare', { pct: Math.max(1, Math.round(c.prob * 100)) })}</span>
                  <button className="link-button danger" disabled={busy} onClick={() => onRemove(c.id)} aria-label={t('previewRemoveLabel', { move: c.san })} title={t('previewRemoveLabel', { move: c.san })} data-testid="tree-remove">
                    <TrashIcon />
                  </button>
                </>
              )}
            </div>
            <TreeView tree={tree} id={c.id} busy={busy} onRemove={onRemove} onSwap={onSwap} />
          </li>
        );
      })}
    </ul>
  );
}
