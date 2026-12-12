import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildCatalog, parseTsv } from '../../src/core/catalog';

let cached: ReturnType<typeof buildCatalog> | undefined;

/** The real bundled dataset (CC0), built once per test worker. */
export function realCatalog() {
  if (!cached) {
    const dir = join(__dirname, '../../src/assets/openings');
    const raw = ['a', 'b', 'c', 'd', 'e'].flatMap((f) => parseTsv(readFileSync(join(dir, `${f}.tsv`), 'utf8')));
    cached = buildCatalog(raw);
  }
  return cached;
}

export const SMALL_TSV = [
  'eco\tname\tpgn',
  'B10\tCaro-Kann Defense\t1. e4 c6',
  'B12\tCaro-Kann Defense: Advance Variation\t1. e4 c6 2. d4 d5 3. e5',
  'B12\tCaro-Kann Defense: Advance Variation, Short Variation\t1. e4 c6 2. d4 d5 3. e5 Bf5 4. Nf3 e6 5. Be2 c5 6. Be3 Qb6 7. Nc3',
  'B13\tCaro-Kann Defense: Exchange Variation\t1. e4 c6 2. d4 d5 3. exd5 cxd5',
  'C50\tItalian Game\t1. e4 e5 2. Nf3 Nc6 3. Bc4',
  'C50\tItalian Game: Giuoco Piano\t1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5',
].join('\n');
