/**
 * Build src/data/wikibooks/positions.json from Wikibooks' "Chess Opening Theory" (CC BY-SA 4.0).
 *
 *   pnpm data:wikibooks            # whole book, resumable (raw pages are cached in scripts/.cache)
 *   pnpm data:wikibooks -- --limit 30
 *
 * Follows the Wikimedia API etiquette: descriptive User-Agent with contact, one request at a time
 * with a pause, `maxlag`, and waits when told to (Retry-After). Set CHESSBLOOM_CONTACT to the project's
 * repository URL.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WIKIBOOKS_BOOK, wikiPathToPosition, wikiUrl } from '../src/core/wikibooks.ts';
import type { WikiPosition } from '../src/core/wikibooks.ts';
import { cleanWikiHtml } from './lib/clean.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src/data/wikibooks/positions.json');
const CACHE = join(ROOT, 'scripts/.cache/wikibooks');
const API = 'https://en.wikibooks.org/w/api.php';
const CONTACT = process.env.CHESSBLOOM_CONTACT ?? 'https://github.com/travisdk/ChessBloom';
const USER_AGENT = `ChessBloom-data-build/1.0 (${CONTACT}; chess opening trainer, offline data build) node/${process.versions.node}`;
const PAUSE_MS = Number(process.env.WIKI_PAUSE_MS ?? 700);
const limitArg = process.argv.indexOf('--limit');
const LIMIT = limitArg > 0 ? Number(process.argv[limitArg + 1]) : Infinity;

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type ApiJson = any;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api(params: Record<string, string>, tries = 6): Promise<ApiJson> {
  const url = `${API}?${new URLSearchParams({ format: 'json', formatversion: '2', maxlag: '5', ...params })}`;
  for (let attempt = 1; ; attempt++) {
    let res: Response | undefined;
    try {
      res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, 'Accept-Encoding': 'gzip' } });
    } catch (e) {
      if (attempt >= tries) throw e;
      await sleep(5000 * attempt);
      continue;
    }
    if (res.status === 429 || res.status === 503 || res.status >= 500) {
      if (attempt >= tries) throw new Error(`HTTP ${res.status}`);
      const wait = Number(res.headers.get('retry-after') ?? 10) * 1000;
      console.warn(`  HTTP ${res.status}, waiting ${wait / 1000}s`);
      await sleep(Math.max(wait, 3000));
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const json = await res.json();
    if (json.error?.code === 'maxlag') {
      console.warn('  server lagged, waiting');
      await sleep(10_000);
      continue;
    }
    if (json.error) throw new Error(JSON.stringify(json.error));
    return json;
  }
}

async function listTitles(): Promise<string[]> {
  const titles: string[] = [];
  let cont: Record<string, string> = {};
  for (;;) {
    const j = await api({ action: 'query', list: 'allpages', apprefix: `${WIKIBOOKS_BOOK}/`, apnamespace: '0', apfilterredir: 'nonredirects', aplimit: '500', ...cont });
    titles.push(...j.query.allpages.map((p: { title: string }) => p.title));
    if (!j.continue) return titles;
    cont = j.continue;
    await sleep(PAUSE_MS);
  }
}

interface Raw {
  title: string;
  revid: number;
  html: string;
}

async function fetchPage(title: string): Promise<Raw | undefined> {
  const file = join(CACHE, createHash('sha1').update(title).digest('hex') + '.json');
  try {
    return JSON.parse(await readFile(file, 'utf8')) as Raw;
  } catch {
    /* not cached */
  }
  await sleep(PAUSE_MS);
  let j;
  try {
    j = await api({ action: 'parse', page: title, prop: 'text|revid', disablelimitreport: '1', disableeditsection: '1', redirects: '1' });
  } catch (e) {
    console.warn(`  skip ${title}: ${(e as Error).message}`);
    return undefined;
  }
  const raw: Raw = { title: j.parse.title, revid: j.parse.revid, html: j.parse.text };
  await writeFile(file, JSON.stringify(raw));
  return raw;
}

async function main() {
  await mkdir(CACHE, { recursive: true });
  console.log(`User-Agent: ${USER_AGENT}`);
  const all = await listTitles();
  console.log(`${all.length} pages under ${WIKIBOOKS_BOOK}/`);
  const movePages = all.map((t) => ({ t, pos: wikiPathToPosition(t) })).filter((x): x is { t: string; pos: NonNullable<typeof x.pos> } => !!x.pos);
  console.log(`${movePages.length} of them are legal move paths (${all.length - movePages.length} skipped: not a move path or illegal)`);

  const byFen = new Map<string, WikiPosition>();
  let stubs = 0;
  let done = 0;
  for (const { t, pos } of movePages.slice(0, LIMIT)) {
    const raw = await fetchPage(t);
    if (++done % 100 === 0) console.log(`  ${done}/${Math.min(LIMIT, movePages.length)}`);
    if (!raw) continue;
    const text = cleanWikiHtml(raw.html);
    if (!text) {
      stubs++;
      continue;
    }
    const entry: WikiPosition = { fen: pos.fen, path: pos.path, text, title: t, url: wikiUrl(t), rev: raw.revid };
    const prev = byFen.get(pos.fen);
    // transpositions: keep the page with the most to say, then the shorter path
    if (!prev || entry.text.length > prev.text.length || (entry.text.length === prev.text.length && entry.path.length < prev.path.length)) byFen.set(pos.fen, entry);
  }
  const out = [...byFen.values()].sort((a, b) => a.title.localeCompare(b.title));
  await writeFile(OUT, JSON.stringify(out, null, 0).replace(/\},\{/g, '},\n{') + '\n');
  console.log(`wrote ${out.length} positions (${stubs} stub/empty pages skipped) to ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
