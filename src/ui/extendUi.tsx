import { useEffect, useState } from 'react';
import { otherColor } from '../core/colors';
import { NotCached, positionKey } from '../core/explorer';
import { COVERAGE_STALE_DAYS, LOW_COVERAGE, SHORT_LINE_PLIES, computeCoverage, lineText, sessionDismissals, suggestExtension } from '../core/extend';
import type { Coverage, Suggestion } from '../core/extend';
import { COVERAGES, DEFAULT_SPEEDS, levelOf } from '../core/levels';
import type { OpeningTree } from '../core/types';
import { parseBuildChoices } from '../data/builtRepertoire';
import type { Settings, UserOpeningRow } from '../data/repositories';
import { useApp } from './app';
import { usePageShown } from './keepAlive';
import type { AppCtx } from './app';
import { useAsync } from './hooks';

/** The level, game speeds and thoroughness to use for one opening: what it was built with, else the user's defaults. */
export function levelFor(row: UserOpeningRow, settings: Settings) {
  const choices = parseBuildChoices(row.buildOpts);
  const level = levelOf(settings.playerLevel);
  return {
    ratings: choices?.ratings ?? level.ratings,
    speeds: choices?.speeds ?? DEFAULT_SPEEDS,
    coverage: choices?.coverage ?? COVERAGES.find((c) => c.id === settings.buildCoverage)!.share,
    range: choices ? `${Math.min(...choices.ratings)}+` : level.range,
  };
}

export type SuggestState = { kind: 'idle' } | { kind: 'suggest'; s: Suggestion } | { kind: 'login' } | { kind: 'stopped' };

type Ctx = Pick<AppCtx, 'repos' | 'makeExplorer' | 'settings'>;

/**
 * Is there something to suggest at the end of a line? Never throws: with no net, or no answer to be had, there is no suggestion.
 * Not signed in, only stored answers are used; a short line then gets a hint to sign in instead.
 */
export async function loadSuggestion(ctx: Ctx, signedIn: boolean, row: UserOpeningRow, tree: OpeningTree, nodeId: number, signal: { aborted: boolean }): Promise<SuggestState> {
  const idle: SuggestState = { kind: 'idle' };
  const node = tree.nodes[nodeId];
  if (!node || node.children.length > 0) return idle;
  const key = positionKey(node.fen);
  const stops = await ctx.repos.extend.stops(row.id);
  if (stops.has(key) || sessionDismissals.has(row.id, key)) return idle;
  const lv = levelFor(row, ctx.settings);
  try {
    const explorer = ctx.makeExplorer({ signal, cacheOnly: !signedIn });
    const s = await suggestExtension(tree, nodeId, explorer, { ratings: lv.ratings, speeds: lv.speeds, stops, signal });
    return s ? { kind: 'suggest', s } : idle;
  } catch (e) {
    if (e instanceof NotCached && node.ply < SHORT_LINE_PLIES) return { kind: 'login' };
    return idle; // no net, a busy service: no suggestion and no error
  }
}

/** The suggestion for the end of a line, looked up in the background, and what the user can do about it. */
export function useSuggestion(row: UserOpeningRow, tree: OpeningTree, nodeId: number | undefined, enabled = true) {
  const app = useApp();
  const { repos, authState, bump } = app;
  const signedIn = authState.phase === 'in';
  const [state, setState] = useState<SuggestState>({ kind: 'idle' });
  const [loading, setLoading] = useState(false);
  const level = app.settings.playerLevel;
  // looked up again on coming back to the page: a mark may have been removed elsewhere
  const shown = usePageShown();
  useEffect(() => {
    if (!shown) return;
    setState({ kind: 'idle' });
    setLoading(false);
    if (!enabled || nodeId === undefined) return;
    const signal = { aborted: false };
    setLoading(true);
    void loadSuggestion(app, signedIn, row, tree, nodeId, signal).then((s) => {
      if (signal.aborted) return;
      setState(s);
      setLoading(false);
    });
    return () => {
      signal.aborted = true;
    };
    // the lookup depends on which line ends where and on being signed in, not on object identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.id, tree.nodes.length, nodeId, enabled, signedIn, level, shown]);

  const key = nodeId !== undefined ? positionKey(tree.nodes[nodeId]!.fen) : '';
  return {
    state,
    /** Still looking. */
    loading,
    /** "Not now": hidden for this position until the app is restarted. */
    dismiss() {
      sessionDismissals.add(row.id, key);
      setState({ kind: 'idle' });
    },
    /** "My line should stop here": remembered for good. */
    async stop() {
      await repos.extend.addStop(row.id, key);
      setState({ kind: 'stopped' });
      bump();
    },
    /** Hide the box without a trace (the user moved on). */
    hide() {
      setState({ kind: 'idle' });
    },
  };
}

/** "2.dxe5" or "2...e5" for the move that follows a node. */
function nextMoveLabel(tree: OpeningTree, nodeId: number, san: string): string {
  const ply = tree.nodes[nodeId]!.ply + 1;
  return ply % 2 === 1 ? `${(ply + 1) / 2}.${san}` : `${ply / 2}...${san}`;
}

export function ExtensionBox({
  state,
  row,
  tree,
  onBuild,
  onDismiss,
  onStop,
}: {
  state: SuggestState;
  row: UserOpeningRow;
  tree: OpeningTree;
  onBuild: (nodeId: number) => void;
  onDismiss: () => void;
  onStop: () => void;
}) {
  const { t, auth, authState } = useApp();
  if (state.kind === 'idle') return null;
  if (state.kind === 'stopped') {
    return (
      <p className="muted" role="status" data-testid="ext-stopped">
        {t('extStopped')}
      </p>
    );
  }
  if (state.kind === 'login') {
    return (
      <div className="extend-box" data-testid="ext-login">
        <p>{t('extLogin')}</p>
        <p className="actions">
          {authState.phase === 'signing-in' ? (
            <span className="muted small">{t('loginWaiting')}</span>
          ) : (
            <button className="btn primary" onClick={() => void auth.login()} data-testid="ext-login-btn">
              {t('loginButton')}
            </button>
          )}
          <button className="btn ghost" onClick={onDismiss} data-testid="ext-later">
            {t('extNotNow')}
          </button>
        </p>
      </div>
    );
  }
  const { s } = state;
  const moves = s.moves.map((m) => `${nextMoveLabel(tree, s.nodeId, m.san)} (${Math.max(1, Math.round(m.share * 100))}\u00a0%)`).join(', ');
  const side = t(otherColor(row.color));
  return (
    <div className="extend-box" role="region" aria-label={t('extTitle')} data-testid="extend-box" data-turn={s.turn}>
      <strong>{t('extTitle')}</strong>
      <p data-testid="ext-moves">{s.turn === 'opponent' ? t('extOpponentPlays', { side, moves }) : t('extYouNeed', { moves })}</p>
      <p className="muted small">{t('extHow', { pct: Math.max(1, Math.round(s.probability * 100)) })}</p>
      <p className="actions">
        <button className="btn primary" onClick={() => onBuild(s.nodeId)} data-testid="ext-build">
          {t('extBuild')}
        </button>
        <button className="btn ghost" onClick={onDismiss} data-testid="ext-later">
          {t('extNotNow')}
        </button>
        <button className="link-button" onClick={onStop} data-testid="ext-stop">
          {t('extStop')}
        </button>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- coverage

/** How much of the user's games an opening covers, worked out in the background (from stored answers when not signed in). */
export function useCoverage(row: UserOpeningRow, tree: OpeningTree, stopCount: number): Coverage | undefined {
  const app = useApp();
  const { repos, authState } = app;
  const signedIn = authState.phase === 'in';
  const [result, setResult] = useState<Coverage | undefined>();
  const level = app.settings.playerLevel;
  useEffect(() => {
    const signal = { aborted: false };
    void (async () => {
      const stops = await repos.extend.stops(row.id);
      const lv = levelFor(row, app.settings);
      try {
        const c = await computeCoverage(tree, app.makeExplorer({ signal, cacheOnly: !signedIn }), { ratings: lv.ratings, speeds: lv.speeds, stops, signal });
        if (signal.aborted) return;
        setResult(c);
        await repos.extend.setCoverage(row.id, c.coverage, Date.now());
      } catch {
        /* no net, nothing stored: no figure */
      }
    })();
    return () => {
      signal.aborted = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.id, tree.nodes.length, stopCount, signedIn, level]);
  return result;
}

/**
 * Works out the coverage of openings that have no fresh figure, one after the other, in the background
 * (only when signed in). Stops when the page is left; the figures are stored, so lists show them next time.
 */
export function useCoverageJob(rows: UserOpeningRow[] | undefined, coverages: Map<number, { coverage: number; computedAt: number }> | undefined) {
  const app = useApp();
  const { repos, authState, bump } = app;
  const signedIn = authState.phase === 'in';
  const stale = (id: number) => {
    const c = coverages?.get(id);
    return !c || Date.now() - c.computedAt > COVERAGE_STALE_DAYS * 86_400_000;
  };
  const todo = rows && coverages ? rows.filter((r) => stale(r.id)).map((r) => r.id) : [];
  const todoKey = todo.join(',');
  useEffect(() => {
    if (!signedIn || !rows || todo.length === 0) return;
    const signal = { aborted: false };
    void (async () => {
      let any = false;
      for (const id of todo) {
        if (signal.aborted) return;
        const row = rows.find((r) => r.id === id)!;
        try {
          const tree = await repos.openings.getTree(id, row.color);
          if (!tree) continue;
          const stops = await repos.extend.stops(id);
          const lv = levelFor(row, app.settings);
          const c = await computeCoverage(tree, app.makeExplorer({ signal }), { ratings: lv.ratings, speeds: lv.speeds, stops, signal });
          if (signal.aborted) return;
          await repos.extend.setCoverage(id, c.coverage, Date.now());
          any = true;
        } catch {
          if (signal.aborted) return; // no net or a busy service: try again another time
        }
      }
      if (any && !signal.aborted) bump();
    })();
    return () => {
      signal.aborted = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, todoKey]);
}

export const isLowCoverage = (c: number | undefined) => c !== undefined && c < LOW_COVERAGE;


/** On an opening's page: how much of the user's games it covers when that is little, and the lines the user ended on purpose. */
export function CoverageSection({ row, tree }: { row: UserOpeningRow; tree: OpeningTree }) {
  const { repos, t, go, version, bump } = useApp();
  const { data: stops } = useAsync(() => repos.extend.stops(row.id), [row.id, version]);
  const cov = useCoverage(row, tree, stops?.size ?? 0);
  const marked = [...(stops ?? [])].flatMap((key) => {
    const node = tree.nodes.find((n) => positionKey(n.fen) === key);
    return node ? [{ key, line: node.id === 0 ? '' : lineText(tree, node.id) }] : [];
  });
  return (
    <>
      {cov && isLowCoverage(cov.coverage) && (
        <div className="extend-box" data-testid="cover-note">
          <p>{t('coverNote', { pct: Math.round(cov.coverage * 100) })}</p>
          {cov.best && (
            <button className="btn primary" onClick={() => go({ name: 'extend', id: row.id, node: cov.best!.nodeId })} data-testid="cover-build">
              {t('coverBuildMore')}
            </button>
          )}
        </div>
      )}
      {marked.length > 0 && (
        <section data-testid="stops" aria-labelledby="stops-h">
          <h2 id="stops-h">{t('stopsTitle')}</h2>
          <p className="muted">{t('stopsIntro')}</p>
          <ul className="gap-list">
            {marked.map((m) => (
              <li key={m.key} className="gap-item" data-testid="stop-item">
                <span>{m.line}</span>
                <button
                  className="link-button"
                  onClick={async () => {
                    await repos.extend.removeStop(row.id, m.key);
                    bump();
                  }}
                  data-testid="stop-remove"
                >
                  {t('stopRemove')}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
