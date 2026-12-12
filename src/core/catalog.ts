import { Chess } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { parseSan } from 'chessops/san';
import type { Position } from 'chessops/chess';
import type { CatalogOpening } from './types';
import { epdOf } from './text';

export interface RawOpening {
  eco: string;
  name: string;
  pgn: string;
}

/** Parse one lichess-org/chess-openings TSV file (eco \t name \t pgn). */
export function parseTsv(text: string): RawOpening[] {
  const out: RawOpening[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [eco, name, pgn] = line.split('\t');
    if (!eco || !name || pgn === undefined) continue;
    if (eco === 'eco' && name === 'name') continue; // header
    out.push({ eco: eco.trim(), name: name.trim(), pgn: pgn.trim() });
  }
  return out;
}

export interface NameParts {
  family: string;
  variant?: string;
  subvariant?: string;
}

/**
 * "Caro-Kann Defense: Advance Variation, Short Variation" ->
 *   family "Caro-Kann Defense", variant "Advance Variation", subvariant "Short Variation".
 * Names without a colon but with a comma ("London System, with Bd3") split at the comma.
 */
export function splitName(name: string): NameParts {
  const colon = name.indexOf(':');
  let family: string;
  let rest: string;
  if (colon >= 0) {
    family = name.slice(0, colon).trim();
    rest = name.slice(colon + 1).trim();
  } else {
    const comma = name.indexOf(',');
    if (comma < 0) return { family: name.trim() };
    family = name.slice(0, comma).trim();
    rest = name.slice(comma + 1).trim();
  }
  if (!rest) return { family };
  const comma = rest.indexOf(',');
  if (comma < 0) return { family, variant: rest };
  return { family, variant: rest.slice(0, comma).trim(), subvariant: rest.slice(comma + 1).trim() };
}

export function pathOf(o: Pick<CatalogOpening, 'family' | 'variant' | 'subvariant'>): string[] {
  const p = [o.family];
  if (o.variant) p.push(o.variant);
  if (o.subvariant) p.push(o.subvariant);
  return p;
}

export function pathKey(path: readonly string[]): string {
  return path.join(' › ');
}

/** A node in the family -> variant -> sub-variant hierarchy. */
export interface CatalogGroup {
  path: string[];
  key: string;
  title: string;
  /** Best representative opening: the one named exactly like the group, else the shortest below it. */
  opening: CatalogOpening;
  children: CatalogGroup[];
  /** All openings at or below this group. */
  count: number;
  /** Every ECO code of the openings at or below this group, sorted. */
  ecos: string[];
}

export interface Catalog {
  openings: CatalogOpening[];
  byId: Map<string, CatalogOpening>;
  /** Deepest opening for each position key. */
  byEpd: Map<string, CatalogOpening>;
  groups: Map<string, CatalogGroup>;
  families: CatalogGroup[];
}

function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

function sanTokens(pgn: string): string[] {
  return pgn
    .replace(/\d+\.(\.\.)?/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

export function buildCatalog(raw: RawOpening[]): Catalog {
  // Share position computation between lines with common prefixes.
  const cache = new Map<string, Position>();
  const start = Chess.default();
  cache.set('', start);

  const openings: CatalogOpening[] = [];
  const sorted = raw.map((r, i) => ({ r, i, moves: sanTokens(r.pgn) }));
  sorted.sort((a, b) => a.moves.length - b.moves.length || a.i - b.i);

  const built = new Map<number, CatalogOpening>();
  for (const { r, i, moves } of sorted) {
    let pos: Position | undefined;
    // Find the longest cached prefix by walking back from the full line.
    for (let k = moves.length; k >= 0 && !pos; k--) {
      const cached = cache.get(moves.slice(0, k).join(' '));
      if (cached) {
        pos = cached.clone();
        for (let m = k; m < moves.length; m++) {
          const mv = parseSan(pos, moves[m]!);
          if (!mv) {
            pos = undefined;
            break;
          }
          pos.play(mv);
          cache.set(moves.slice(0, m + 1).join(' '), pos.clone());
        }
        break;
      }
    }
    if (!pos) continue; // illegal line in dataset; skip defensively
    const fen = makeFen(pos.toSetup());
    const parts = splitName(r.name);
    built.set(i, {
      id: `${r.eco}-${fnv(r.name + '|' + r.pgn)}`,
      eco: r.eco,
      name: r.name,
      ...parts,
      pgn: r.pgn,
      moves,
      fen,
      epd: epdOf(fen),
    });
  }
  // Keep dataset order for stable display.
  for (const [, o] of [...built.entries()].sort((a, b) => a[0] - b[0])) openings.push(o);

  const byId = new Map(openings.map((o) => [o.id, o]));
  const byEpd = new Map<string, CatalogOpening>();
  for (const o of openings) {
    const cur = byEpd.get(o.epd);
    if (!cur || o.moves.length > cur.moves.length) byEpd.set(o.epd, o);
  }

  // Hierarchy
  const groups = new Map<string, CatalogGroup>();
  const families: CatalogGroup[] = [];
  const members = new Map<string, CatalogOpening[]>();
  for (const o of openings) {
    const p = pathOf(o);
    for (let d = 1; d <= p.length; d++) {
      const k = pathKey(p.slice(0, d));
      let list = members.get(k);
      if (!list) members.set(k, (list = []));
      list.push(o);
    }
  }
  for (const [key, list] of members) {
    const path = key.split(' › ');
    const exact = list.filter((o) => pathKey(pathOf(o)) === key);
    const pool = exact.length ? exact : list;
    const rep = pool.reduce((a, b) => (b.moves.length < a.moves.length ? b : a));
    const title = path.length === 1 ? path[0]! : `${path[0]}: ${path.slice(1).join(', ')}`;
    groups.set(key, { path, key, title, opening: rep, children: [], count: list.length, ecos: [...new Set(list.map((o) => o.eco))].sort() });
  }
  for (const g of groups.values()) {
    if (g.path.length === 1) families.push(g);
    else groups.get(pathKey(g.path.slice(0, -1)))?.children.push(g);
  }
  const order = new Map(openings.map((o, i) => [o.id, i]));
  const byRep = (a: CatalogGroup, b: CatalogGroup) => (order.get(a.opening.id) ?? 0) - (order.get(b.opening.id) ?? 0);
  for (const g of groups.values()) g.children.sort(byRep);
  families.sort((a, b) => b.count - a.count);

  return { openings, byId, byEpd, groups, families };
}

export function getGroup(catalog: Catalog, path: readonly string[]): CatalogGroup | undefined {
  return catalog.groups.get(pathKey(path));
}

/** Opening whose final position equals the given position (deepest wins on transpositions). */
export function recognize(catalog: Catalog, fen: string): CatalogOpening | undefined {
  return catalog.byEpd.get(epdOf(fen));
}

/**
 * "You are in": the deepest catalog opening seen along a path of positions.
 * Walks back from the current position so a position just outside the catalog
 * still reports the last known opening.
 */
export function recognizeAlong(catalog: Catalog, fens: readonly string[]): CatalogOpening | undefined {
  for (let i = fens.length - 1; i >= 0; i--) {
    const o = recognize(catalog, fens[i]!);
    if (o) return o;
  }
  return undefined;
}

/** The catalog group (family/variant/subvariant) an opening belongs to, at a given depth. */
export function groupOfOpening(catalog: Catalog, o: CatalogOpening, depth?: number): CatalogGroup | undefined {
  const p = pathOf(o);
  return getGroup(catalog, p.slice(0, depth ?? p.length));
}

export function isUnder(path: readonly string[], ancestor: readonly string[]): boolean {
  return ancestor.length <= path.length && ancestor.every((p, i) => path[i] === p);
}

/** Suggest which colour a player of this opening takes. */
export function suggestColor(o: Pick<CatalogOpening, 'name' | 'family' | 'moves'>): 'white' | 'black' {
  const f = o.family;
  const black =
    /(Defen[cs]e|Indian|Benoni|Dutch|Pirc|Modern|Scandinavian|Caro|Sicilian|French|Alekhine|Slav|Tarrasch|Philidor|Petrov|Nimzowitsch|Pterodactyl|Rat|Czech|Hippopotamus)/i.test(
      f,
    ) && !/(Attack|Gambit$)/i.test(f);
  const queensGambit = /^Queen's Gambit (Declined|Accepted)/.test(f) || /^King's Gambit Declined/.test(f);
  if (/Gambit Accepted$/.test(f) && !queensGambit) return 'white';
  if (/^(Latvian|Englund|Elephant|Albin)/.test(f)) return 'black';
  if (black || queensGambit) return 'black';
  return 'white';
}
