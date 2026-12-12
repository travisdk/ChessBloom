/**
 * Build src/data/puzzles/ from the Lichess puzzle database (CC0), keeping only puzzles whose
 * OpeningTags match an opening in the catalog.
 *
 *   pnpm data:puzzles                  # downloads the .zst once into scripts/.cache, then streams it
 *   pnpm data:puzzles -- --file x.zst  # use a file you already have
 *
 * The file is decompressed and read line by line, never held in memory as a whole.
 * Per opening group (family / variant / sub-variant) the most popular puzzles with a fair number of
 * plays are kept, spread over rating bands and both colours: at most 60 per variant, 300 per family.
 */
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { buildCatalog, parseTsv } from '../src/core/catalog.ts';
import type { CatalogGroup } from '../src/core/catalog.ts';
import { normalizeText } from '../src/core/text.ts';
import { familySlug } from '../src/core/puzzleData.ts';
import type { PuzzleFile, PuzzleTuple } from '../src/core/puzzleData.ts';
import { band, selectPuzzles } from './lib/select.ts';
import type { Candidate } from './lib/select.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src/data/puzzles');
const CACHE = join(ROOT, 'scripts/.cache');
const URL_ZST = 'https://database.lichess.org/lichess_db_puzzle.csv.zst';
const MAX_BYTES = 8 * 1024 * 1024;
const fileArg = process.argv.indexOf('--file');

async function download(dest: string) {
  console.log(`downloading ${URL_ZST} …`);
  const res = await fetch(URL_ZST, { headers: { 'User-Agent': 'ChessBloom-data-build/0.1 (opening trainer; offline data build)' } });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(dest + '.part'));
  await rename(dest + '.part', dest); // a half-finished download is never mistaken for the file
}

/**
 * Stream the decompressed CSV. Node's built-in zstd decoder stops at the extra frames Lichess' file
 * contains, so the `zstd` command line tool does the decompression (apt/brew/winget install zstd).
 */
function decompress(file: string): Readable {
  const child = spawn('zstd', ['-dc', file], { stdio: ['ignore', 'pipe', 'inherit'] });
  child.on('error', (e) => {
    console.error(`could not run zstd (${e.message}). Install the zstd tool and run again.`);
    process.exit(1);
  });
  child.on('close', (code) => {
    if (code) {
      console.error(`zstd failed with code ${code}`);
      process.exit(1);
    }
  });
  return child.stdout;
}

async function main() {
  await mkdir(CACHE, { recursive: true });
  const file = fileArg > 0 ? process.argv[fileArg + 1]! : join(CACHE, 'lichess_db_puzzle.csv.zst');
  if (!existsSync(file)) await download(file);
  console.log(`reading ${file} (${Math.round((await stat(file)).size / 1e6)} MB)`);

  const dir = join(ROOT, 'src/assets/openings');
  const raw = (await Promise.all((await readdir(dir)).filter((f) => f.endsWith('.tsv')).sort().map((f) => readFile(join(dir, f), 'utf8')))).flatMap(parseTsv);
  const catalog = buildCatalog(raw);
  // Lichess tags are "Sicilian_Defense_Najdorf_Variation"; the catalog path joined the same way
  const byTag = new Map<string, CatalogGroup>();
  for (const g of [...catalog.groups.values()].sort((a, b) => a.path.length - b.path.length)) {
    const k = normalizeText(g.path.join(' '));
    if (!byTag.has(k)) byTag.set(k, g);
  }

  /** Lichess' puzzle tags still use a few older names than the opening list. */
  const ALIASES: Record<string, string> = { 'russian game': "Petrov's Defense" };
  const groupForTag = (tag: string): CatalogGroup | undefined => {
    const words = normalizeText(tag.replace(/_/g, ' ')).split(' ');
    // exact name first, then the longest beginning that is a known opening ("… Other variations" and
    // variations the list calls something else still belong to their family)
    for (let n = words.length; n >= 1; n--) {
      const key = words.slice(0, n).join(' ');
      const alias = ALIASES[key];
      const g = byTag.get(key) ?? (alias ? byTag.get(normalizeText(alias)) : undefined);
      if (g) return g;
    }
    return undefined;
  };

  const cands = new Map<string, Candidate[]>(); // group key -> candidates (bounded)
  const unmatched = new Map<string, number>();
  let rows = 0;
  let kept = 0;
  const rl = createInterface({ input: decompress(file), crlfDelay: Infinity });
  let header: string[] | undefined;
  for await (const line of rl) {
    if (!header) {
      header = line.split(',');
      continue;
    }
    rows++;
    const f = line.split(',');
    const tags = f[header.indexOf('OpeningTags')];
    if (!tags) continue;
    const nbPlays = Number(f[header.indexOf('NbPlays')]);
    const popularity = Number(f[header.indexOf('Popularity')]);
    const dev = Number(f[header.indexOf('RatingDeviation')]);
    if (nbPlays < 500 || popularity < 85 || dev > 110) continue;
    // the deepest catalog group among the puzzle's tags
    let best: CatalogGroup | undefined;
    for (const tag of tags.split(' ')) {
      const g = groupForTag(tag);
      if (g) {
        if (!best || g.path.length > best.path.length) best = g;
      } else unmatched.set(tag, (unmatched.get(tag) ?? 0) + 1);
    }
    if (!best) continue;
    const fen = f[header.indexOf('FEN')]!;
    const c: Candidate = {
      id: f[header.indexOf('PuzzleId')]!,
      fen,
      moves: f[header.indexOf('Moves')]!,
      rating: Number(f[header.indexOf('Rating')]),
      game: f[header.indexOf('GameUrl')]!.replace('https://lichess.org/', ''),
      popularity,
      plays: nbPlays,
      // the solver plays the colour that is NOT to move in the given FEN
      color: fen.split(' ')[1] === 'w' ? 'black' : 'white',
      group: best.key,
      path: best.path,
    };
    let list = cands.get(best.key);
    if (!list) cands.set(best.key, (list = []));
    list.push(c);
    kept++;
    if (list.length > 3000) trim(list);
  }
  console.log(`${rows} puzzles read, ${kept} candidates with an opening in the catalog`);
  const top = [...unmatched.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  console.log(`unmatched tags (top): ${top.map(([t, n]) => `${t}×${n}`).join(', ')}`);

  let perVariant = 60;
  let perFamily = 300;
  for (;;) {
    const files = selectPuzzles([...cands.values()].flat(), { perVariant, perFamily });
    const out = new Map<string, PuzzleFile>();
    for (const [family, picks] of files) {
      const groups: string[][] = [];
      const idx = new Map<string, number>();
      const puzzles: PuzzleTuple[] = picks.map((p) => {
        let gi = idx.get(p.group);
        if (gi === undefined) {
          gi = groups.length;
          idx.set(p.group, gi);
          groups.push(p.path);
        }
        return [p.id, p.fen, p.moves, p.rating, p.game, gi];
      });
      out.set(family, { family, groups, puzzles });
    }
    const bodies = [...out.values()].map((f) => JSON.stringify(f));
    const size = bodies.reduce((n, b) => n + Buffer.byteLength(b), 0);
    console.log(`caps ${perVariant}/${perFamily}: ${out.size} families, ${[...out.values()].reduce((n, f) => n + f.puzzles.length, 0)} puzzles, ${(size / 1e6).toFixed(2)} MB`);
    if (size > MAX_BYTES * 0.95) {
      perVariant = Math.max(10, Math.floor(perVariant * 0.8));
      perFamily = Math.max(40, Math.floor(perFamily * 0.8));
      continue;
    }
    await rm(OUT, { recursive: true, force: true });
    await mkdir(OUT, { recursive: true });
    const manifest: { family: string; slug: string; count: number }[] = [];
    let i = 0;
    for (const f of out.values()) {
      const slug = familySlug(f.family);
      await writeFile(join(OUT, `fam-${slug}.json`), bodies[i++]!);
      manifest.push({ family: f.family, slug, count: f.puzzles.length });
    }
    manifest.sort((a, b) => a.family.localeCompare(b.family));
    await writeFile(join(OUT, 'manifest.json'), JSON.stringify(manifest));
    await writeFile(join(OUT, 'LICENSE'), 'Puzzles are from the Lichess puzzle database, https://database.lichess.org/#puzzles\nReleased under Creative Commons CC0 (public domain): https://creativecommons.org/publicdomain/zero/1.0/\nThe selection (by opening, popularity and rating) and the compact file format are ChessBloom\'s.\n');
    console.log(`wrote ${out.size} files to ${OUT}`);
    return;
  }
}

/** Keep the most popular, most played candidates while reading, so memory stays bounded. */
function trim(list: Candidate[]) {
  list.sort((a, b) => b.popularity - a.popularity || b.plays - a.plays);
  const seen = new Map<string, number>();
  const keep = list.filter((c) => {
    const k = `${band(c.rating)}-${c.color}`;
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    return n < 100;
  });
  list.splice(0, list.length, ...keep);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
