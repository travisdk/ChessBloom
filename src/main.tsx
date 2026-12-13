import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import './styles.css';
import { App } from './App';
import { APP_NAME } from './core/config';
import { buildCatalog, parseTsv } from './core/catalog';
import { openDriver } from './data/drivers';
import { runEngineSelftestIfRequested } from './data/selftest';
import { Repos } from './data/repositories';
import { EXPLORER_CACHE_DAYS } from './core/explorer';
import { migrate } from './data/schema';
import { LogoMark } from './ui/LogoMark';
import a from './assets/openings/a.tsv?raw';
import b from './assets/openings/b.tsv?raw';
import c from './assets/openings/c.tsv?raw';
import d from './assets/openings/d.tsv?raw';
import e from './assets/openings/e.tsv?raw';

const root = createRoot(document.getElementById('root')!);
root.render(
  <div className="splash" data-testid="splash">
    <LogoMark size={203} />
    <span>{APP_NAME}</span>
  </div>,
);

async function boot() {
  if (await runEngineSelftestIfRequested()) return;
  const db = await openDriver();
  await migrate(db);
  const repos = new Repos(db);
  // old explorer answers are never read again after 30 days; drop them so the file does not grow for ever
  void repos.explorerCache.purgeOlderThan(Date.now() - EXPLORER_CACHE_DAYS * 86_400_000).catch(() => undefined);
  const settings = await repos.settings.load();
  const catalog = buildCatalog([a, b, c, d, e].flatMap(parseTsv));
  root.render(
    <StrictMode>
      <App repos={repos} catalog={catalog} initial={settings} />
    </StrictMode>,
  );
}

boot().catch((err) => {
  console.error(err);
  root.render(<pre className="fatal">{String(err instanceof Error ? err.stack : err)}</pre>);
});
