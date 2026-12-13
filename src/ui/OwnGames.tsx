import { useState } from 'react';
import { positionKey } from '../core/explorer';
import { useApp } from './app';
import { useAsync } from './hooks';

/** How many of the games are listed. */
const SHOWN = 10;
const ASKED = 50;

/** Does the user have an imported collection at all? The panels below only appear then. */
function useHasCollection() {
  const { repos, version } = useApp();
  const imports = useAsync(() => repos.library.imports(), [version]);
  return imports.data !== undefined && imports.data.length > 0;
}

/** The user's own imported games that reached a position, to open at that position. Nothing at all without a collection. */
export function OwnGamesHere({ fen, always }: { fen: string; always?: boolean }) {
  const { repos, t, go, version, settings } = useApp();
  const has = useHasCollection();
  const excludedKey = settings.excludedCollections.join(',');
  const found = useAsync(
    () => (has ? repos.library.gamesAtPosition(positionKey(fen), ASKED, settings.excludedCollections) : Promise.resolve([])),
    [fen, has, version, excludedKey],
  );
  if (!has && !always) return null;
  const games = found.data ?? [];
  return (
    <section className="model-games own-games" aria-label={t('ownGamesTitle')} data-testid="own-games">
      <h3>{t('ownGamesTitle')}</h3>
      {found.data === undefined ? (
        <p className="muted" role="status">
          {t('loading')}
        </p>
      ) : games.length === 0 ? (
        <p className="muted" data-testid="own-games-none">
          {t('ownGamesNone')}
        </p>
      ) : (
        <>
          <p className="muted" data-testid="own-games-count">
            {t('ownGamesCount', { n: games.length >= ASKED ? `${ASKED}+` : String(games.length) })}
          </p>
          <ul className="masters-list" data-testid="own-games-list">
            {games.slice(0, SHOWN).map((g) => (
              <li key={g.id} className="masters-row">
                <button type="button" className="masters-open" onClick={() => go({ name: 'libraryGame', id: g.id, fen })} data-testid="own-game">
                  <span>
                    {g.white} – {g.black}
                  </span>
                  <span className="muted small">{[g.year, g.result, g.eco, g.opening].filter(Boolean).join(' · ')}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** A button that opens the user's games from a position. It is not there at all without an imported collection. */
export function OwnGamesButton({ fen }: { fen: string }) {
  const { t } = useApp();
  const has = useHasCollection();
  const [open, setOpen] = useState(false);
  if (!has) return null;
  return (
    <>
      <button className="link-button" onClick={() => setOpen((v) => !v)} aria-expanded={open} data-testid="own-games-open">
        {t('ownGamesTitle')}
      </button>
      {open && <OwnGamesHere fen={fen} always />}
    </>
  );
}
