/**
 * Study-author coverage survey: a one-off research script, not app code.
 *
 *   pnpm exec tsx scripts/author-survey.ts                  # fetch (cached) and print the coverage tables
 *   pnpm exec tsx scripts/author-survey.ts --offline        # only analyse what is already cached
 *
 * "Before" = curated-authors.json as committed (git HEAD); "after" = the working-tree file.
 *
 * Public endpoints only (no token):
 *   GET /api/study/by/{user}    public studies of a user, ndjson (the same call the indexer makes)
 *   GET /api/study/{id}.pgn     one study as PGN, with ECO/Opening tags (the same call the indexer makes)
 *
 * Everything is cached in scripts/.cache/author-survey, so a rerun only asks Lichess for what is missing.
 * Matching is the app's own: Indexer.toChapters (parseChapters -> buildTree -> matchChapter).
 * A chapter counts as a "tag match" when its Opening tag names a catalog opening (matchVia === 'tags');
 * moves-based matches are reported separately.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCatalog, isUnder, parseTsv, pathOf } from '../src/core/catalog.ts';
import type { Catalog } from '../src/core/catalog.ts';
import type { CatalogOpening } from '../src/core/types.ts';
import { parseCuratedAuthors } from '../src/core/authors.ts';
import { INDEXER_DELAY_MS, INDEXER_MAX_STUDIES_PER_AUTHOR, LICHESS_BASE } from '../src/core/config.ts';
import { Indexer } from '../src/core/indexer.ts';
import type { ChapterRow, IndexStore } from '../src/core/indexer.ts';
import { parseStudyList } from '../src/core/lichess.ts';
import type { LichessApi, StudyMeta } from '../src/core/lichess.ts';

const UA = 'ChessBloom-author-survey/0.1 (chess opening trainer; one-off coverage research script)';
const RATE_WAIT_MS = 65_000;
const RATE_ROUNDS = 3;
const RECENT_MS = 730 * 86_400_000; // "current" = updated within the last 24 months

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'scripts/.cache/author-survey');
const CURATED = join(ROOT, 'src/data/curated-authors.json');
const FEATURED = join(ROOT, 'src/data/featured-families.json');
const OPENINGS = join(ROOT, 'src/assets/openings');

/** Candidates from CyberShredders' public Lichess blog post (names only). Phil224 is already on the list. */
const CANDIDATES = [
  'CkickyCheck', 'pd159', 'TonyRo', 'jomega', 'GingerGM', 'Gordima', 'Vlad_G92', 'turbojerboa', 'Best8meme',
  'RebeccaHarris', 'Zig_Zag_Zug_Zwang', 'Craze', 'JJPL03', 'Derrick1Rose', 'PArnaudov', 'febloh', 'JoshSG',
  'CoachDog', 'Remilia-Suika', 'JThybo', 'NoseKnowsAll', 'BrandonKlarke', 'LukicaBrk', 'CheckRaiseMate',
  'delta_horsey', 'eltenedor', 'TheForkPower', 'Aurghnost', 'Hierophantc4', 'LittleSoapBubble', 'Plavit',
  'ZantaWB', 'Northern05', 'ProjectNaoki', 'Molt7n', 'LucienJaccon', 'Rjw69', 'Poubelle', 'Guy99',
  'professormonte', 'MonkeyKing', 'Timur_Guriev_chess', 'The_Inverse_Tangent', 'GrittyWillis', 'abotofabot',
  'mysterie', 'Aric', 'TheLastStyleBender', 'Phil224',
];

/* ---------- variant taxonomy: first matching row wins inside a group ---------- */

interface VariantRow {
  group: string;
  label: string;
  test: (name: string) => boolean;
}

const VARIANTS: VariantRow[] = [
  { group: 'Sicilian Defense', label: 'Najdorf', test: (n) => /^Sicilian Defense: Najdorf/.test(n) },
  { group: 'Sicilian Defense', label: 'Dragon', test: (n) => /^Sicilian Defense: (Hyperaccelerated |Accelerated )?Dragon/.test(n) },
  { group: 'Sicilian Defense', label: 'Sveshnikov', test: (n) => /^Sicilian Defense: .*Sveshnikov/.test(n) && !/Anti-Sveshnikov/.test(n) },
  { group: 'Sicilian Defense', label: 'Taimanov', test: (n) => /^Sicilian Defense: Taimanov/.test(n) },
  { group: 'Sicilian Defense', label: 'Kan', test: (n) => /^Sicilian Defense: Kan\b/.test(n) },
  { group: 'Sicilian Defense', label: 'Alapin', test: (n) => /^Sicilian Defense: (Delayed )?Alapin/.test(n) },
  { group: 'Sicilian Defense', label: 'Rossolimo', test: (n) => /^Sicilian Defense: .*Rossolimo/.test(n) },
  { group: 'Sicilian Defense', label: 'Lukket siciliansk', test: (n) => /^Sicilian Defense: Closed/.test(n) },

  { group: 'Italiensk', label: 'Evans Gambit', test: (n) => /^Italian Game: Evans Gambit/.test(n) },
  { group: 'Italiensk', label: 'Giuoco Pianissimo', test: (n) => /^Italian Game: .*Giuoco Pianissimo/.test(n) },
  { group: 'Italiensk', label: 'To springere', test: (n) => /^Italian Game: Two Knights/.test(n) },
  { group: 'Italiensk', label: 'Giuoco Piano', test: (n) => /^Italian Game: (Giuoco Piano|Classical Variation)/.test(n) },

  { group: 'Spansk', label: 'Berlin', test: (n) => /^Ruy Lopez: (Open |Closed )?Berlin/.test(n) },
  { group: 'Spansk', label: 'Marshall', test: (n) => /^Ruy Lopez: .*Marshall/.test(n) },
  { group: 'Spansk', label: 'Lukket', test: (n) => /^Ruy Lopez: Closed/.test(n) },
  { group: 'Spansk', label: 'Udveksling', test: (n) => /^Ruy Lopez: Exchange/.test(n) },

  { group: 'London', label: 'Klassisk London', test: (n) => /^Queen's Pawn Game: London System/.test(n) },
  { group: 'London', label: 'Accelerated London', test: (n) => /^Queen's Pawn Game: Accelerated London/.test(n) },
  { group: 'London', label: 'Jobava London', test: (n) => /^Rapport-Jobava System/.test(n) },
  { group: 'London', label: 'Anti-London (sort)', test: (n) => /anti-?london/i.test(n) },
];

const variantOf = (o: CatalogOpening): VariantRow | undefined => VARIANTS.find((v) => v.test(o.name));

interface Row {
  section: string;
  label: string;
  pred: (o: CatalogOpening) => boolean;
}

const FAMILY_ROWS: Row[] = (JSON.parse(readFileSync(FEATURED, 'utf8')) as { title: string; path: string[] }[]).map((f) => ({
  section: 'Familie (featured)',
  label: f.title,
  pred: (o) => isUnder(pathOf(o), f.path),
}));

const VARIANT_ROWS: Row[] = VARIANTS.map((v) => ({
  section: v.group,
  label: v.label,
  pred: (o) => variantOf(o) === v,
}));

/* ---------- Lichess access, polite and cached ---------- */

class GaveUp extends Error {}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let lastCallAt = 0;

async function lichess(url: string, accept: string): Promise<{ status: number; body: string; lastModified: string | null }> {
  for (let round = 0; ; round++) {
    const wait = lastCallAt + INDEXER_DELAY_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastCallAt = Date.now();
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: accept } });
    if (res.status !== 429) {
      return {
        status: res.status,
        body: res.status === 200 ? await res.text() : '',
        lastModified: res.headers.get('last-modified'),
      };
    }
    if (round >= RATE_ROUNDS) throw new GaveUp(`rate limited: ${url}`);
    console.error(`  429 from Lichess, waiting ${RATE_WAIT_MS / 1000}s and retrying`);
    await sleep(RATE_WAIT_MS);
  }
}

interface ListCache {
  status: number;
  studies: StudyMeta[];
}
interface StudyCache {
  status: number;
  lastModified: string | null;
  pgn: string;
}

const listFile = (user: string) => join(CACHE, 'lists', `${user.toLowerCase()}.json`);
const studyFile = (id: string) => join(CACHE, 'studies', `${id}.json`);

function readJson<T>(file: string): T | undefined {
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : undefined;
}

function writeJson(file: string, data: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data));
}

/** Fetch (or read from cache) the public study list of a user. 404 is cached too; other errors are not. */
async function fetchList(user: string): Promise<void> {
  if (existsSync(listFile(user))) return;
  const res = await lichess(`${LICHESS_BASE}/api/study/by/${encodeURIComponent(user)}`, 'application/x-ndjson');
  if (res.status !== 200 && res.status !== 404) throw new Error(`list of ${user}: HTTP ${res.status}`);
  const data: ListCache = { status: res.status, studies: res.status === 200 ? parseStudyList(res.body) : [] };
  writeJson(listFile(user), data);
}

/**
 * Fetch (or read from cache) one study as PGN. 404 and 403 are cached: 403 means the study is not public
 * (private or unlisted), so it is skipped and not asked for again. Other errors are not cached.
 */
async function fetchStudy(id: string): Promise<void> {
  if (existsSync(studyFile(id))) return;
  const res = await lichess(`${LICHESS_BASE}/api/study/${id}.pgn?clocks=false&source=false`, 'application/x-chess-pgn');
  if (res.status !== 200 && res.status !== 404 && res.status !== 403) throw new Error(`study ${id}: HTTP ${res.status}`);
  const data: StudyCache = { status: res.status, lastModified: res.lastModified, pgn: res.body };
  writeJson(studyFile(id), data);
}

/* ---------- analysis from the cache ---------- */

interface Hit {
  studyId: string;
  via: 'tags' | 'moves' | 'none';
  opening: CatalogOpening;
}

interface Survey {
  user: string;
  listed: boolean;
  total: number;
  wanted: number;
  exported: number;
  newest: number;
  recent: number;
  tagStudies: number;
  hits: Hit[];
}

function surveyOf(user: string, catalog: Catalog, indexer: Indexer): Survey {
  const empty: Survey = { user, listed: false, total: 0, wanted: 0, exported: 0, newest: 0, recent: 0, tagStudies: 0, hits: [] };
  const list = readJson<ListCache>(listFile(user));
  if (!list || list.status !== 200) return empty;
  const wanted = list.studies.slice(0, INDEXER_MAX_STUDIES_PER_AUTHOR);
  const out: Survey = { ...empty, listed: true, total: list.studies.length, wanted: wanted.length };
  const tagged = new Set<string>();
  for (const s of wanted) {
    out.newest = Math.max(out.newest, s.updatedAt);
    if (Date.now() - s.updatedAt <= RECENT_MS) out.recent++;
    const study = readJson<StudyCache>(studyFile(s.id));
    if (!study || study.status !== 200) continue;
    out.exported++;
    for (const ch of indexer.toChapters(s.id, study.pgn) as ChapterRow[]) {
      if (!ch.matchedOpeningId) continue;
      const opening = catalog.byId.get(ch.matchedOpeningId);
      if (!opening) continue;
      out.hits.push({ studyId: s.id, via: ch.matchVia, opening });
      if (ch.matchVia === 'tags') tagged.add(s.id);
    }
  }
  out.tagStudies = tagged.size;
  return out;
}

interface Cover {
  authors: string[];
  anyAuthors: number;
  studies: number;
}

/** Authors (with at least one Opening-tag match) and studies covering the rows' predicate, over a set of surveys. */
function cover(surveys: Survey[], pred: (o: CatalogOpening) => boolean): Cover {
  const authors: string[] = [];
  let anyAuthors = 0;
  let studies = 0;
  for (const s of surveys) {
    const tagged = new Set<string>();
    let any = false;
    for (const h of s.hits) {
      if (!pred(h.opening)) continue;
      any = true;
      if (h.via === 'tags') tagged.add(h.studyId);
    }
    if (any) anyAuthors++;
    if (tagged.size) {
      authors.push(s.user);
      studies += tagged.size;
    }
  }
  return { authors, anyAuthors, studies };
}

/* ---------- report ---------- */

const md = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`;
const date = (ms: number) => (ms ? new Date(ms).toISOString().slice(0, 10) : '–');
const lower = (s: string) => s.toLowerCase();

function coverageTable(rows: Row[], before: Survey[], after: Survey[]): string[] {
  const out = [
    md(['Område', 'Før: forfattere (tags)', 'Før: Studies (tags)', 'Før: forfattere (alle)', 'Efter: forfattere (tags)', 'Efter: Studies (tags)']),
    md(['---', '---:', '---:', '---:', '---:', '---:']),
  ];
  for (const r of rows) {
    const b = cover(before, r.pred);
    const a = cover(after, r.pred);
    const flag = b.authors.length === 0 ? ' **⚠ 0**' : b.authors.length === 1 ? ' **⚠ 1**' : '';
    out.push(md([`${r.section}: ${r.label}${flag}`, b.authors.length, b.studies, b.anyAuthors, a.authors.length, a.studies]));
  }
  return out;
}

async function main() {
  const offline = process.argv.slice(2).includes('--offline');

  // "Before" is the committed list (git HEAD); "after" is the working-tree list. Accepted = the difference.
  const committed = parseCuratedAuthors(execFileSync('git', ['show', 'HEAD:src/data/curated-authors.json'], { cwd: ROOT, encoding: 'utf8' }))!;
  const current = committed.authors.map((a) => a.username);
  const currentKeys = new Set(current.map(lower));
  const working = parseCuratedAuthors(readFileSync(CURATED, 'utf8'))!.authors.map((a) => a.username);
  const accepted = working.filter((u) => !currentKeys.has(lower(u)));
  const candidates = CANDIDATES.filter((c) => !currentKeys.has(lower(c)));
  const alreadyListed = CANDIDATES.filter((c) => currentKeys.has(lower(c)));
  const everyone = [...new Set([...current, ...candidates, ...accepted])];

  mkdirSync(CACHE, { recursive: true });

  // Fetch phase: sequential, polite, resumable. Stops (and keeps the cache) if Lichess keeps rate limiting.
  const errors: string[] = [];
  let gaveUp = false;
  if (!offline) {
    for (const user of everyone) {
      try {
        await fetchList(user);
        const list = readJson<ListCache>(listFile(user));
        if (list?.status !== 200) continue;
        for (const s of list.studies.slice(0, INDEXER_MAX_STUDIES_PER_AUTHOR)) {
          try {
            await fetchStudy(s.id);
          } catch (e) {
            if (e instanceof GaveUp) throw e;
            errors.push(`${user} / ${s.id}: ${(e as Error).message}`); // one bad study does not stop the author
          }
        }
        console.error(`done ${user}`);
      } catch (e) {
        if (e instanceof GaveUp) {
          gaveUp = true;
          console.error(`Stopping: ${e.message}. Cache is kept; rerun later to continue.`);
          break;
        }
        errors.push(`${user}: ${(e as Error).message}`);
      }
    }
  }

  // Catalog: the same five TSV files the app loads (src/main.tsx).
  const catalog = buildCatalog(['a', 'b', 'c', 'd', 'e'].flatMap((f) => parseTsv(readFileSync(join(OPENINGS, `${f}.tsv`), 'utf8'))));
  const indexer = new Indexer({} as LichessApi, {} as IndexStore, catalog); // only toChapters is used, it needs no api/store

  const surveys = new Map(everyone.map((u) => [u, surveyOf(u, catalog, indexer)]));
  const cur = current.map((u) => surveys.get(u)!);
  const acc = accepted.map((u) => surveys.get(u)!);
  const afterSet = [...cur, ...acc];
  const candSurveys = candidates.map((u) => surveys.get(u)!);

  const lines: string[] = [];
  lines.push(`# Author survey (${new Date().toISOString().slice(0, 10)})`, '');
  lines.push(`Fetch stopped by rate limit: ${gaveUp}. Other errors: ${errors.length ? errors.join('; ') : 'none'}.`, '');

  lines.push('## Current authors (curated-authors.json)', '');
  lines.push(md(['Bruger', 'Lichess-status', 'Offentlige Studies', 'Analyseret', 'Studies med Opening-tag', 'Opdateret inden for 24 mdr.', 'Nyeste']));
  lines.push(md(['---', '---', '---:', '---:', '---:', '---:', '---']));
  for (const u of current) {
    const s = surveys.get(u)!;
    lines.push(md([u, s.listed ? 'ok' : 'ikke fundet', s.total, s.exported, s.tagStudies, s.recent, date(s.newest)]));
  }
  lines.push('');

  lines.push('## Coverage: families (featured)', '');
  lines.push(...coverageTable(FAMILY_ROWS, cur, afterSet), '');

  lines.push('## Coverage: variants', '');
  lines.push(...coverageTable(VARIANT_ROWS, cur, afterSet), '');

  lines.push('## Candidates', '');
  lines.push(md(['Bruger', 'Status', 'Offentlige', 'Analyseret', 'Studies med Opening-tag', 'Opdateret inden for 24 mdr.', 'Nyeste', 'Hul-varianter (tags, før ≤1 forfatter)', 'Featured-familier (tags)']));
  lines.push(md(['---', '---', '---:', '---:', '---:', '---:', '---', '---', '---']));
  // Current authors per catalog family›variant key, memoised: the gap test covers the whole catalog, not only the rows above.
  const curAuthorsFor = new Map<string, number>();
  const currentCount = (k: string[]) => {
    const label = k.join(' › ');
    let n = curAuthorsFor.get(label);
    if (n === undefined) {
      n = cover(cur, (o) => isUnder(pathOf(o), k)).authors.length;
      curAuthorsFor.set(label, n);
    }
    return n;
  };
  const candidateMetrics: unknown[] = [];
  for (const u of candidates) {
    const s = surveys.get(u)!;
    const gapLabels = new Set<string>();
    for (const h of s.hits) {
      if (h.via !== 'tags') continue;
      const k = pathOf(h.opening).slice(0, 2);
      if (currentCount(k) <= 1) gapLabels.add(k.join(' › '));
    }
    const gaps = [...gapLabels];
    const fams = FAMILY_ROWS.filter((r) => cover([s], r.pred).studies > 0).map((r) => r.label);
    const status = !s.listed ? 'ikke fundet' : s.exported === 0 ? 'ingen Studies' : 'ok';
    candidateMetrics.push({ username: u, status, total: s.total, exported: s.exported, tagStudies: s.tagStudies, recent: s.recent, newest: s.newest, gaps, families: fams });
    lines.push(md([u, status, s.total, s.exported, s.tagStudies, s.recent, date(s.newest), gaps.join(', ') || '–', fams.join(', ') || '–']));
  }
  lines.push('');
  lines.push(`Already on the list (not a candidate): ${alreadyListed.join(', ') || 'none'}.`);
  lines.push(`Candidates without a list on Lichess: ${candSurveys.filter((s) => !s.listed).map((s) => s.user).join(', ') || 'none'}.`);

  const outFile = join(CACHE, 'tables.md');
  writeFileSync(outFile, lines.join('\n') + '\n');
  writeFileSync(join(CACHE, 'candidates.json'), JSON.stringify(candidateMetrics, null, 1));
  console.log(lines.join('\n'));
  console.error(`\nWritten: ${outFile}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
