import { useEffect, useRef, useState } from 'react';
import { lineText } from '../core/extend';
import { isAuthRequired, isRateLimited, parseStudyUrl } from '../core/lichess';
import { parseChapters } from '../core/pgn';
import { COLLECTION_GAME_LIMIT, isCollection, looksLikeCollection } from '../core/importChoice';
import type { ImportKind } from '../core/importChoice';
import { PackedNotSupported, readPgnParts } from '../core/libraryImport';
import { buildLines } from '../core/tree';
import type { OpeningTree } from '../core/types';
import type { UserOpeningRow } from '../data/repositories';
import { canImport, chapterEndFen, importCandidates, prepareCandidates } from '../data/importer';
import type { ImportCandidate } from '../data/importer';
import { useApp } from './app';
import { useClosePage } from './keepAlive';
import { Page } from './components';
import { ImportNotice } from './ImportNotice';
import { SideChoice } from './color';
import { ExtensionBox, loadSuggestion, useSuggestion } from './extendUi';
import { LibraryImport } from './Library';
import type { ImportSource } from './Library';

interface Loaded {
  candidates: ImportCandidate[];
  kind: 'study' | 'chapter' | 'pgn';
  studyId?: string;
  studyTitle?: string;
  author?: string;
}

export function AddPage({ prefill, kind: kindFromRoute }: { prefill?: string; kind?: ImportKind }) {
  const app = useApp();
  const closePage = useClosePage();
  const { catalog, repos, api, t, go, bump, reindex, authState } = app;
  const [kind, setKind] = useState<ImportKind>(prefill ? 'repertoire' : (kindFromRoute ?? 'repertoire'));
  const [text, setText] = useState(prefill ?? '');
  // a PGN with many games that was chosen or pasted under "Lines for my repertoire": offered to the game collection instead
  const [bigPgn, setBigPgn] = useState<ImportSource | undefined>();
  const [handoff, setHandoff] = useState<ImportSource | undefined>();
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState('');
  const keepAsLines = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState<Loaded | undefined>();
  const [name, setName] = useState('');
  const [followAsk, setFollowAsk] = useState<{ author: string; next: number } | undefined>();
  const [receipt, setReceipt] = useState<{ next: number; row: UserOpeningRow; tree: OpeningTree; nodeId: number } | undefined>();
  const [notice, setNotice] = useState<{ next: number; count: number } | undefined>();
  const seq = useRef(0);

  useEffect(() => {
    const value = text.trim();
    const my = ++seq.current;
    setLoaded(undefined);
    setError('');
    if (!value) {
      setStatus('idle');
      return;
    }
    const ref = parseStudyUrl(value);
    const looksLikePgn = /(^|\s)1\.\s?\S/.test(value) || /^\[\w+\s+"/.test(value);
    if (!ref && !looksLikePgn) {
      setStatus('idle');
      return;
    }
    setStatus('loading');
    const timer = setTimeout(async () => {
      try {
        let pgn = value;
        let kind: Loaded['kind'] = 'pgn';
        if (ref) {
          kind = ref.chapterId ? 'chapter' : 'study';
          pgn = ref.chapterId ? await api.exportChapter(ref.studyId, ref.chapterId) : (await api.exportStudy(ref.studyId)).pgn;
        }
        const chapters = parseChapters(pgn);
        if (chapters.length === 0) throw new Error('empty');
        if (my !== seq.current) return;
        // many games in pasted PGN: probably a collection (a study with many chapters is still lines)
        if (!ref && !keepAsLines.current && looksLikeCollection(chapters.length)) {
          setBigPgn({ text: value });
          setStatus('idle');
          return;
        }
        const candidates = prepareCandidates(catalog, chapters);
        const first = chapters[0]!.meta;
        setLoaded({
          candidates,
          kind,
          studyId: ref?.studyId ?? first.studyId,
          studyTitle: first.studyName,
          author: first.annotator,
        });
        setName('');
        setStatus('idle');
      } catch (e) {
        if (my !== seq.current) return;
        console.error('Could not read the pasted text or link', e);
        setStatus('error');
        setError(isRateLimited(e) ? t('errRate') : isAuthRequired(e) ? t('errPrivate') : ref ? t('errStudy') : t('errPgn'));
      }
    }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  /** Runs a file handler so that nothing fails silently: the user sees that the file is being read, and what went wrong. */
  async function guarded(work: () => Promise<void>) {
    setFileError('');
    setReading(true);
    try {
      await work();
    } catch (e) {
      console.error('Could not read the chosen PGN file', e);
      setFileError(e instanceof PackedNotSupported ? t('libraryPackedUnsupported') : t('addReadFailed'));
    } finally {
      setReading(false);
    }
  }

  /** A PGN file under "Lines for my repertoire": a file with many games is offered to the collection instead. */
  async function pickRepertoireFile(file: File) {
    setBigPgn(undefined);
    await guarded(async () => {
      if (await isCollection(readPgnParts(file))) {
        setBigPgn({ file });
        return;
      }
      await readIntoText(file);
    });
  }

  async function readIntoText(file: File) {
    let all = '';
    for await (const part of readPgnParts(file)) all += part;
    setText(all);
  }

  const update = (i: number, patch: Partial<ImportCandidate>) =>
    setLoaded((l) => l && { ...l, candidates: l.candidates.map((c, j) => (j === i ? { ...c, ...patch } : c)) });

  const chosen = loaded?.candidates.filter((c) => c.include) ?? [];

  async function add() {
    if (!loaded || chosen.length === 0) return;
    const { ids, alternatives } = await importCandidates(
      repos,
      loaded.candidates,
      { kind: loaded.kind, studyId: loaded.studyId, studyTitle: loaded.studyTitle, author: loaded.author, name: name || undefined },
      Date.now(),
    );
    bump();
    const next = ids[0];
    if (next === undefined) return;
    if (alternatives > 0) {
      setNotice({ next, count: alternatives });
      return;
    }
    await afterImport(next);
  }

  /** A short line, or one that ends where real games go on, gets an offer to build on before the user moves on. */
  async function afterImport(next: number) {
    const offer = await offerFor(next);
    if (offer) setReceipt({ next, ...offer });
    else await proceed(next);
  }

  async function proceed(next: number) {
    if (loaded?.author && !(await repos.authors.isFollowed(loaded.author))) {
      setFollowAsk({ author: loaded.author, next });
    } else {
      closePage();
      go({ name: 'learn', id: next });
    }
  }

  /** Looks for an offer in the background of the import, but never keeps the user waiting for long. */
  async function offerFor(id: number) {
    try {
      const row = await repos.openings.get(id);
      const tree = row ? await repos.openings.getTree(id, row.color) : undefined;
      const nodeId = tree ? buildLines(tree)[0]?.nodes.at(-1) : undefined;
      if (!row || !tree || nodeId === undefined) return undefined;
      const signal = { aborted: false };
      const found = await Promise.race([
        loadSuggestion(app, authState.phase === 'in', row, tree, nodeId, signal),
        new Promise<{ kind: 'idle' }>((r) => setTimeout(() => r({ kind: 'idle' }), 1500)),
      ]);
      signal.aborted = true;
      return found.kind === 'suggest' || found.kind === 'login' ? { row, tree, nodeId } : undefined;
    } catch {
      return undefined;
    }
  }

  if (notice) {
    return (
      <Page title={t('receiptTitle')}>
        <ImportNotice
          count={notice.count}
          onContinue={() => {
            const next = notice.next;
            setNotice(undefined);
            void afterImport(next);
          }}
          onCleanUp={() => {
            closePage();
            go({ name: 'cleanup', id: notice.next });
          }}
        />
      </Page>
    );
  }

  if (receipt) {
    return <Receipt receipt={receipt} onContinue={() => void proceed(receipt.next)} />;
  }

  if (followAsk) {
    return (
      <Page title={t('followTitle')}>
        <div className="panel narrow" data-testid="follow-ask">
          <p className="lead">{t('followQuestion', { author: followAsk.author })}</p>
          <p className="muted">{t('followExplain')}</p>
          <div className="row">
            <button
              className="btn primary huge"
              onClick={async () => {
                await repos.authors.follow(followAsk.author, Date.now());
                reindex();
                closePage();
                go({ name: 'learn', id: followAsk.next });
              }}
              data-testid="follow-yes"
            >
              {t('followYes')}
            </button>
            <button className="btn huge" onClick={() => {
              closePage();
              go({ name: 'learn', id: followAsk.next });
            }} data-testid="follow-no">
              {t('followNo')}
            </button>
          </div>
        </div>
      </Page>
    );
  }

  const cards = (
    <div className="kind-cards" role="group" aria-label={t('addKindLabel')}>
      {(['repertoire', 'collection'] as ImportKind[]).map((k) => (
        <button key={k} className={`kind-card ${kind === k ? 'on' : ''}`} aria-pressed={kind === k} onClick={() => setKind(k)} data-testid={`add-kind-${k}`}>
          <strong>{t(k === 'repertoire' ? 'addKindRepertoire' : 'addKindCollection')}</strong>
          <span className="muted">{t(k === 'repertoire' ? 'addKindRepertoireHint' : 'addKindCollectionHint')}</span>
        </button>
      ))}
    </div>
  );

  if (kind === 'collection') {
    return (
      <Page title={t('addTitle')}>
        {cards}
        <LibraryImport start={handoff} />
      </Page>
    );
  }

  return (
    <Page title={t('addTitle')} subtitle={t('addSubtitle')}>
      {cards}
      <div className="panel">
        <textarea
          className="paste"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('addPlaceholder')}
          aria-label={t('addPlaceholder')}
          rows={6}
          data-testid="add-input"
          autoFocus
        />
        {status === 'loading' && <p className="muted" data-testid="add-loading">{t('loading')}</p>}
        {status === 'error' && (
          <p className="error" role="alert" data-testid="add-error">
            {error}
          </p>
        )}
        {status === 'idle' && !loaded && !bigPgn && text.trim() && <p className="muted">{t('addNotRecognised')}</p>}
        <p>
          <label className="btn ghost small">
            {t('addPickFile')}
            <input
              ref={fileRef}
              type="file"
              accept=".pgn,.gz,application/x-chess-pgn,application/gzip,text/plain"
              className="sr-only"
              data-testid="add-file"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void pickRepertoireFile(f).finally(() => { if (fileRef.current) fileRef.current.value = ''; });
              }}
            />
          </label>
        </p>
        {reading && (
          <p className="muted" role="status" data-testid="add-reading">
            {t('addReading')}
          </p>
        )}
        {fileError && (
          <p className="error" role="alert" data-testid="add-file-error">
            {fileError}
          </p>
        )}
        {bigPgn && (
          <div className="login-card" role="status" data-testid="add-collection-hint">
            <p>{t('addCollectionLooks', { n: COLLECTION_GAME_LIMIT })}</p>
            <div className="row-actions">
              <button
                className="btn primary"
                onClick={() => {
                  setHandoff(bigPgn);
                  setKind('collection');
                }}
                data-testid="add-to-collection"
              >
                {t('addToCollection')}
              </button>
              <button
                className="btn ghost"
                onClick={() => {
                  const chosen = bigPgn;
                  keepAsLines.current = true;
                  setBigPgn(undefined);
                  if ('file' in chosen) void guarded(() => readIntoText(chosen.file));
                  else setText((v) => v + ' '); // asks the reader again, now as lines
                }}
                data-testid="add-keep-repertoire"
              >
                {t('addKeepRepertoire')}
              </button>
            </div>
          </div>
        )}
      </div>

      {loaded && (
        <section className="panel" data-testid="add-preview" aria-labelledby="chapters-h">
          <h2 id="chapters-h">{loaded.studyTitle ?? t('chaptersFound')}</h2>
          {loaded.author && <p className="muted">{t('by', { author: loaded.author })}</p>}
          {loaded.candidates.filter((c) => c.include).length <= 1 && <h3 className="side-heading">{t('sideQuestion')}</h3>}
          <ul className="import-list">
            {loaded.candidates.map((c, i) => (
              <li key={i} className={`import-row ${c.include ? '' : 'off'}`}>
                <label className="check">
                  <input type="checkbox" checked={c.include} onChange={(e) => update(i, { include: e.target.checked })} />
                  <span>
                    <span className="chapter-title">{c.chapter.meta.name}</span>
                    {c.matched && <span className="muted small"> · {c.matched.name}</span>}
                  </span>
                </label>
                {c.include && (
                  <>
                    {loaded.candidates.length > 1 && <h3 className="side-heading">{t('sideQuestion')}</h3>}
                    <SideChoice value={c.color} suggested={c.suggested} why={c.why} fen={chapterEndFen(c)} compact={loaded.candidates.length > 1} onChange={(color) => update(i, { color })} />
                  </>
                )}
              </li>
            ))}
          </ul>
          {chosen.length > 0 && (
            <label className="field">
              <span>{t('nameOptional')}</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder={chosen.length === 1 ? (chosen[0]!.matched?.name ?? chosen[0]!.chapter.meta.name) : (loaded.studyTitle ?? '')} />
            </label>
          )}
          <button className="btn primary huge" disabled={!canImport(loaded.candidates)} onClick={() => void add()} data-testid="add-confirm">
            {t('addToMine')}
          </button>
          {chosen.length > 0 && !canImport(loaded.candidates) && (
            <p className="muted small" role="status" data-testid="side-needed">
              {t('sideChooseFirst')}
            </p>
          )}
        </section>
      )}
    </Page>
  );
}

/** What the user sees right after an import when the line is short or ends where real games go on. */
function Receipt({ receipt, onContinue }: { receipt: { next: number; row: UserOpeningRow; tree: OpeningTree; nodeId: number }; onContinue: () => void }) {
  const { t, go } = useApp();
  const { row, tree, nodeId, next } = receipt;
  const ext = useSuggestion(row, tree, nodeId);
  return (
    <Page title={t('receiptTitle')} subtitle={row.name}>
      <div className="panel narrow" data-testid="receipt">
        <p className="lead" data-testid="receipt-line">
          {lineText(tree, nodeId)}
        </p>
        <ExtensionBox
          state={ext.state}
          row={row}
          tree={tree}
          onBuild={(n) => go({ name: 'extend', id: next, node: n })}
          onDismiss={() => {
            ext.dismiss();
            onContinue();
          }}
          onStop={() => void ext.stop()}
        />
        <p className="actions">
          <button className="btn primary huge" onClick={onContinue} data-testid="receipt-continue">
            {t('receiptContinue')}
          </button>
        </p>
      </div>
    </Page>
  );
}
