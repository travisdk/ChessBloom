import { useEffect, useRef, useState } from 'react';
import { ImportCancelled, PackedNotSupported, importEstimate, importPgnFile, readPgnParts, sameNameImports, timeLeft } from '../core/libraryImport';
import type { ImportProgress } from '../core/libraryImport';
import type { LibraryGame, LibrarySearch } from '../data/repositories';
import { useApp } from './app';
import { TrashIcon } from './components';
import { useAsync } from './hooks';

/** What an import can start from: a file, or text that was pasted. */
export type ImportSource = { file: File } | { text: string };

/**
 * Import PGN games into the game collection: pick a file, give it a name, follow the progress, and cancel. It reads the
 * file in parts, so a big file (and a .pgn.gz) is fine. `start` begins an import at once (a file the user already picked).
 */
export function LibraryImport({ start }: { start?: ImportSource }) {
  const { repos, t, bump, go, setSetting, catalog } = useApp();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<ImportProgress | undefined>();
  const [message, setMessage] = useState('');
  const [imported, setImported] = useState(0);
  const cancel = useRef({ aborted: false });
  const fileRef = useRef<HTMLInputElement>(null);
  const started = useRef(false);
  const startedAt = useRef(0);
  const [ask, setAsk] = useState<{ source: ImportSource; name: string; ids: number[] } | undefined>();

  /** Starts an import, unless a collection with the same name is already there: then the user is asked first. */
  async function importSource(source: ImportSource) {
    const label = 'file' in source ? source.file.name.replace(/\.gz$/i, '').replace(/\.pgn$/i, '') : t('libraryPastedName');
    const chosen = name.trim() || label;
    const same = sameNameImports(await repos.library.imports(), chosen);
    if (same.length > 0) {
      setAsk({ source, name: chosen, ids: same.map((i) => i.id) });
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    await runImport(source, chosen, []);
  }

  /** The import itself. The collections it replaces are removed only after the new one is complete. */
  async function runImport(source: ImportSource, chosen: string, replace: number[]) {
    setAsk(undefined);
    cancel.current = { aborted: false };
    setMessage('');
    setImported(0);
    setBusy({ done: 0 });
    startedAt.current = Date.now();
    try {
      const parts = 'file' in source ? readPgnParts(source.file) : source.text;
      const report = await importPgnFile(repos.library, chosen, parts, {
        now: Date.now,
        onProgress: (p) => setBusy(p),
        signal: cancel.current,
        totalSize: 'file' in source ? source.file.size : source.text.length,
        catalog,
      });
      if (report.imported === 0) setMessage(t('libraryNoGames'));
      else {
        for (const id of replace) await repos.library.removeImport(id);
        setImported(report.imported);
        setMessage(report.skipped > 0 ? `${t('libraryImported', { n: report.imported })} ${t('librarySkipped', { n: report.skipped })}` : t('libraryImported', { n: report.imported }));
      }
    } catch (e) {
      if (!(e instanceof ImportCancelled)) console.error('Import of a PGN file failed', e);
      setMessage(e instanceof ImportCancelled ? t('libraryCancelled') : e instanceof PackedNotSupported ? t('libraryPackedUnsupported') : t('libraryFailed'));
    } finally {
      setBusy(undefined);
      if (fileRef.current) fileRef.current.value = '';
      bump();
    }
  }

  useEffect(() => {
    if (start && !started.current) {
      started.current = true;
      void importSource(start);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const seeGames = () => {
    void setSetting('gamesTab', 'collection');
    go({ name: 'games', tab: 'collection' });
  };

  return (
    <section className="library-import" aria-labelledby="library-h" data-testid="library-import">
      <h2 id="library-h">{t('libraryTitle')}</h2>
      <p className="muted">{t('libraryIntro')}</p>
      {busy ? (
        <div className="row-actions" role="status" data-testid="library-progress">
          <span>{busy.done === 0 ? t('libraryReading') : t('libraryImporting', { done: busy.done })}</span>
          <Speed progress={busy} since={startedAt.current} />
          <button className="btn ghost small" onClick={() => (cancel.current.aborted = true)} data-testid="library-cancel">
            {t('libraryCancel')}
          </button>
        </div>
      ) : (
        <div className="row-actions">
          <label>
            {t('libraryName')}
            <input value={name} onChange={(e) => setName(e.target.value)} data-testid="library-name" />
          </label>
          <label className="btn ghost small">
            {t('libraryPick')}
            <input
              ref={fileRef}
              type="file"
              accept=".pgn,.gz,application/x-chess-pgn,application/gzip,text/plain"
              className="sr-only"
              data-testid="library-file"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importSource({ file: f });
              }}
            />
          </label>
        </div>
      )}
      <p className="muted small" data-testid="library-help">
        {t('libraryHelp')}
      </p>
      {ask && (
        <div className="login-card" role="alert" data-testid="library-duplicate">
          <p>{t('libraryDuplicate', { name: ask.name })}</p>
          <div className="row-actions">
            <button className="btn primary" onClick={() => void runImport(ask.source, ask.name, ask.ids)} data-testid="library-replace">
              {t('libraryReplace')}
            </button>
            <button className="btn ghost" onClick={() => void runImport(ask.source, ask.name, [])} data-testid="library-add-again">
              {t('libraryAddAgain')}
            </button>
            <button className="btn ghost" onClick={() => setAsk(undefined)} data-testid="library-dup-cancel">
              {t('cancel')}
            </button>
          </div>
        </div>
      )}
      {message && (
        <p className="muted small" role="status" data-testid="library-message">
          {message}
        </p>
      )}
      {imported > 0 && !busy && (
        <p>
          <button className="btn primary" onClick={seeGames} data-testid="library-see">
            {t('librarySee')}
          </button>
        </p>
      )}
    </section>
  );
}

/** The game collection: search it, see what was imported and remove it, and a button to import more. */
export function LibrarySection() {
  const { repos, t, version, bump, go, settings, setSetting } = useApp();
  const imports = useAsync(() => repos.library.imports(), [version]);
  const [askRemove, setAskRemove] = useState<number | undefined>();
  const [removing, setRemoving] = useState(false);
  const excluded = settings.excludedCollections;
  // a collection is searched unless it is left out; the left-out ids of collections that are gone are dropped
  const include = (id: number, on: boolean) => {
    const present = (imports.data ?? []).map((i) => i.id);
    const next = on ? excluded.filter((x) => x !== id) : [...excluded, id];
    void setSetting('excludedCollections', next.filter((x) => present.includes(x)));
  };
  return (
    <section className="library" aria-label={t('gamesTabCollection')} data-testid="library">
      <p className="muted">{t('libraryIntro')}</p>
      <p>
        <button className="btn primary" onClick={() => go({ name: 'add', kind: 'collection' })} data-testid="library-import-open">
          {t('gamesImportButton')}
        </button>
      </p>
      {imports.data && imports.data.length === 0 && (
        <p className="muted small" data-testid="library-empty">
          {t('libraryNoneYet')}
        </p>
      )}
      {imports.data && imports.data.length > 0 && (
        <LibrarySearchBox excluded={excluded} allLeftOut={imports.data.every((i) => excluded.includes(i.id))} />
      )}
      {imports.data && imports.data.length > 0 && (
        <ul className="library-imports" data-testid="library-imports">
          {imports.data.map((i) => (
            <li key={i.id} className="row-actions">
              <label className="library-include">
                <input
                  type="checkbox"
                  checked={!excluded.includes(i.id)}
                  onChange={(e) => include(i.id, e.target.checked)}
                  data-testid="library-include"
                />{' '}
                {t('libraryInclude')}
              </label>
              <span>
                {i.name} · {t('libraryGames', { n: i.games })}
              </span>
              {askRemove !== i.id ? (
                <button className="btn ghost small danger" onClick={() => setAskRemove(i.id)} data-testid="library-remove" aria-label={t('libraryRemove')} title={t('libraryRemove')}>
                  <TrashIcon />
                </button>
              ) : (
                <span className="confirm-inline" role="alert" data-testid="library-remove-confirm">
                  {t('libraryRemoveAsk', { name: i.name, n: i.games })}{' '}
                  <button
                    className="btn primary small danger"
                    disabled={removing}
                    onClick={() => {
                      setRemoving(true);
                      void repos.library.removeImport(i.id).then(() => {
                        setRemoving(false);
                        setAskRemove(undefined);
                        bump();
                      });
                    }}
                    data-testid="library-remove-yes"
                  >
                    {removing ? t('libraryRemoving') : t('libraryRemoveYes')}
                  </button>{' '}
                  <button className="btn ghost small" disabled={removing} onClick={() => setAskRemove(undefined)}>
                    {t('cancel')}
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function LibrarySearchBox({ excluded, allLeftOut }: { excluded: number[]; allLeftOut: boolean }) {
  const { repos, t, go, version, bump } = useApp();
  const [q, setQ] = useState({ player: '', opening: '', year: '' });
  const [found, setFound] = useState<LibraryGame[] | undefined>();
  const [askDelete, setAskDelete] = useState<number | undefined>();
  const excludedKey = excluded.join(',');
  async function search() {
    const year = Number(q.year);
    const query: LibrarySearch = {
      player: q.player,
      opening: q.opening,
      year: Number.isInteger(year) && year > 0 ? year : undefined,
      excludeImports: excluded,
    };
    setFound(await repos.library.search(query));
  }
  const set = (patch: Partial<typeof q>) => setQ((s) => ({ ...s, ...patch }));
  // the newest games are shown at once, so the collection is never an empty page; Search narrows them down
  useEffect(() => {
    void search();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, excludedKey]);
  return (
    <div className="library-search" data-testid="library-search">
      <div className="row-actions">
        <label>
          {t('libraryPlayer')}
          <input value={q.player} onChange={(e) => set({ player: e.target.value })} data-testid="library-player" />
        </label>
        <label>
          {t('libraryOpening')}
          <input value={q.opening} onChange={(e) => set({ opening: e.target.value })} data-testid="library-opening" />
        </label>
        <label>
          {t('libraryYear')}
          <input inputMode="numeric" value={q.year} onChange={(e) => set({ year: e.target.value })} data-testid="library-year" />
        </label>
        <button className="btn small" onClick={() => void search()} data-testid="library-search-go">
          {t('librarySearch')}
        </button>
      </div>
      {found && found.length === 0 && (
        <p className="muted small" data-testid="library-nothing">
          {allLeftOut ? t('libraryAllLeftOut') : t('libraryEmpty')}
        </p>
      )}
      {found && found.length > 0 && (
        <p className="muted small" data-testid="library-hint">
          {t('libraryClickHint')}
        </p>
      )}
      {found && found.length > 0 && (
        <ul className="library-results" data-testid="library-results">
          {found.map((g) => (
            <li key={g.id} className="row-actions">
              <button className="btn ghost small" onClick={() => go({ name: 'libraryGame', id: g.id })} data-testid="library-game">
                {g.white} – {g.black}
                {g.year ? ` · ${g.year}` : ''} · {g.result}
                {g.eco ? ` · ${g.eco}` : ''}
                {g.opening ? ` · ${g.opening}` : ''}
              </button>
              {askDelete !== g.id ? (
                <button className="btn ghost small danger" onClick={() => setAskDelete(g.id)} data-testid="library-game-delete" aria-label={t('delete')} title={t('delete')}>
                  <TrashIcon />
                </button>
              ) : (
                <span className="confirm-inline" role="alert" data-testid="library-game-confirm">
                  {t('gameDeleteAsk')}{' '}
                  <button
                    className="btn primary small danger"
                    onClick={() =>
                      void repos.library.removeGame(g.id).then(() => {
                        setAskDelete(undefined);
                        bump();
                      })
                    }
                    data-testid="library-game-yes"
                  >
                    {t('gameDeleteYes')}
                  </button>{' '}
                  <button className="btn ghost small" onClick={() => setAskDelete(undefined)}>
                    {t('cancel')}
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Saved master games, listed apart from the user's own games. */
export function StarredMastersSection() {
  const { repos, t, go, version } = useApp();
  const starred = useAsync(() => repos.starredMasters.list(), [version]);
  return (
    <section className="starred-masters" aria-labelledby="starred-h" data-testid="starred-masters">
      <h2 id="starred-h" className="sr-only">{t('mastersStarredTitle')}</h2>
      {starred.data && starred.data.length === 0 && <p className="muted" data-testid="starred-empty">{t('mastersStarredNone')}</p>}
      {starred.data && starred.data.length > 0 && (
        <ul>
          {starred.data.map((s) => (
            <li key={s.id}>
              <button className="btn ghost small" onClick={() => go({ name: 'masterGame', id: s.id })} data-testid="starred-master">
                {s.white} ({s.whiteRating ?? '–'}) – {s.black} ({s.blackRating ?? '–'}) · {s.year ?? '–'} · {s.result}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** How fast the import goes and how long it probably takes still, once there is enough to tell. */
function Speed({ progress, since }: { progress: ImportProgress; since: number }) {
  const { t } = useApp();
  const est = importEstimate(progress.done, Date.now() - since, progress.fraction);
  if (!est) return null;
  const left = est.secondsLeft !== undefined ? timeLeft(est.secondsLeft) : undefined;
  return (
    <span className="muted small" data-testid="library-speed">
      {t('libraryRate', { n: est.perSecond })}
      {left && ` · ${t(left.unit === 'seconds' ? 'libraryLeftSeconds' : 'libraryLeftMinutes', { n: left.n })}`}
    </span>
  );
}
