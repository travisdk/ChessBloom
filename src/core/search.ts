import type { Catalog, CatalogGroup } from './catalog';
import { ecoMatches, ecoQuery } from './eco';
import { approxSubstringDistance, levenshtein, normalizeText } from './text';

export interface SearchHit {
  group: CatalogGroup;
  score: number;
}

interface Indexed {
  group: CatalogGroup;
  text: string;
  tokens: string[];
  collapsed: string;
}

const indexCache = new WeakMap<Catalog, Indexed[]>();

function indexOf(catalog: Catalog): Indexed[] {
  let idx = indexCache.get(catalog);
  if (!idx) {
    idx = [...catalog.groups.values()]
      .filter((g) => g.path.length <= 3)
      .map((group) => {
        const text = normalizeText(group.title);
        return { group, text, tokens: text.split(' '), collapsed: text.replace(/ /g, '') };
      });
    indexCache.set(catalog, idx);
  }
  return idx;
}

function allowedEdits(len: number): number {
  if (len <= 3) return 0;
  if (len <= 6) return 1;
  return 2;
}

/** Score one query token against a candidate's tokens: 0 (no match) .. 1. */
function tokenScore(qt: string, tokens: string[]): number {
  let best = 0;
  for (const t of tokens) {
    if (t === qt) return 1;
    if (t.startsWith(qt)) best = Math.max(best, 0.9);
    else if (t.includes(qt) && qt.length >= 3) best = Math.max(best, 0.6);
    else {
      const edits = allowedEdits(qt.length);
      if (edits > 0) {
        // compare against the token prefix of the same length, so "carro" still finds "caro kann"
        const d = Math.min(levenshtein(qt, t, edits), levenshtein(qt, t.slice(0, qt.length), edits));
        if (d <= edits) best = Math.max(best, 0.55 - 0.1 * d);
      }
    }
  }
  return best;
}

/**
 * Search catalog groups (families, variants, sub-variants) by name.
 * Tolerates typos and partial words: "caro" finds Caro-Kann, "cario kan" too.
 */
export function searchCatalog(
  catalog: Catalog,
  query: string,
  limit = 12,
  boostKeys: ReadonlySet<string> = new Set(),
): SearchHit[] {
  const q = normalizeText(query);
  if (q.length < 2) return [];
  const eco = ecoQuery(query);
  const qTokens = q.split(' ');
  const qCollapsed = q.replace(/ /g, '');
  const hits: SearchHit[] = [];

  for (const it of indexOf(catalog)) {
    let score = 0;
    const scores = qTokens.map((qt) => tokenScore(qt, it.tokens));
    if (scores.every((s) => s > 0)) {
      score = scores.reduce((a, b) => a + b, 0) / scores.length;
      if (it.text.startsWith(q)) score += 0.3;
    } else if (qCollapsed.length >= 4) {
      // "carokann", "kingsindian": fuzzy substring on the collapsed name
      if (it.collapsed.includes(qCollapsed)) score = 0.7;
      else {
        const d = approxSubstringDistance(qCollapsed, it.collapsed);
        if (d <= allowedEdits(qCollapsed.length)) score = 0.45 - 0.1 * d;
      }
    }
    if (score > 0) {
      // Prefer shallow groups, then popular (bigger) ones.
      score += (4 - it.group.path.length) * 0.05 + Math.min(it.group.count, 200) / 10000;
      if (boostKeys.has(it.group.key)) score += 0.5;
      hits.push({ group: it.group, score });
    }
  }
  if (eco) {
    // an ECO code: every group with a line under that code, the groups named by the code itself first; the name
    // search above stays, so "e4" or "c5" still find openings by name
    const byKey = new Map(hits.map((h) => [h.group.key, h]));
    for (const it of indexOf(catalog)) {
      if (!ecoMatches(it.group.ecos, eco)) continue;
      const own = ecoMatches(it.group.opening.eco, eco);
      const score = 2 + (own ? 0.5 : 0) + (eco.exact && it.group.opening.eco.toUpperCase() === eco.prefix ? 0.3 : 0) + (4 - it.group.path.length) * 0.05 + Math.min(it.group.count, 200) / 10000;
      const prev = byKey.get(it.group.key);
      if (prev) prev.score = Math.max(prev.score, score);
      else {
        const hit = { group: it.group, score };
        byKey.set(it.group.key, hit);
        hits.push(hit);
      }
    }
  }
  hits.sort((a, b) => b.score - a.score || a.group.title.length - b.group.title.length);
  return hits.slice(0, limit);
}
