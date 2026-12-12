import type { Catalog } from './catalog';
import type { CatalogOpening } from './types';
import { recognize } from './catalog';

/** An ECO code (A00 to E99) typed by the user: the whole code, or its first letter and digit for a range ("B1" is B10 to B19). */
export interface EcoQuery {
  /** Upper case, "B12" or "B1". */
  prefix: string;
  /** The whole code was typed. */
  exact: boolean;
}

/** Is the text an ECO code? "B12", "b12" and "B1" are; "e4", "caro" and "B" are not treated as one only when too short. */
export function ecoQuery(text: string): EcoQuery | undefined {
  const m = /^([A-Ea-e])(\d)(\d)?$/.exec(text.trim());
  if (!m) return undefined;
  return { prefix: `${m[1]!.toUpperCase()}${m[2]}${m[3] ?? ''}`, exact: m[3] !== undefined };
}

/** Does a code (or any of several) fall under what was typed? */
export function ecoMatches(codes: string | readonly string[], q: EcoQuery): boolean {
  return (typeof codes === 'string' ? [codes] : codes).some((c) => c.toUpperCase().startsWith(q.prefix));
}

/** A code written in a PGN header, if it is a real one. */
export function headerEco(value: string | undefined): string {
  const v = (value ?? '').trim().toUpperCase();
  return /^[A-E]\d\d$/.test(v) ? v : '';
}

/** The deepest catalog opening the positions of a game pass through (positions are FENs, in the order played). */
export function openingOfLine(catalog: Catalog, fens: readonly string[]): CatalogOpening | undefined {
  let found: CatalogOpening | undefined;
  for (const fen of fens) found = recognize(catalog, fen) ?? found;
  return found;
}
