import { describe, expect, it } from 'vitest';
import { introForLine, whyForMove } from '../../src/core/explain';
import { treeFromPgn } from '../../src/core/pgn';
import { buildWikiIndex } from '../../src/core/wikibooks';
import type { WikiPosition } from '../../src/core/wikibooks';
import type { OpeningTree } from '../../src/core/types';

// Study comments on 1.e4 and 2.Nf3 only; 1...e5 has none.
const PGN = `[Event "t"]
[Result "*"]

1. e4 { Take the centre. } e5 2. Nf3 { Develop with tempo. } Nc6 *
`;

const tree = treeFromPgn(PGN, 'white') as OpeningTree;
const node = (san: string) => tree.nodes.find((n) => n.san === san)!;

function wikiFor(...sans: string[]) {
  const entries: WikiPosition[] = sans.map((san) => ({ fen: node(san).fen, path: san, text: `About ${san}.`, title: san, url: 'u', rev: 1 }));
  return buildWikiIndex(entries);
}
const NONE = buildWikiIndex([]);

describe('whyForMove: a short reason under the board, or nothing', () => {
  it('uses the Study comment when there is one', () => {
    expect(whyForMove(node('e4'), NONE)).toEqual({ text: 'Take the centre.', source: 'study' });
  });

  it('uses the Wikibooks text for the position when the move has no comment', () => {
    expect(whyForMove(node('e5'), wikiFor('e5'))).toEqual({ text: 'About e5.', source: 'wikibooks' });
  });

  it('prefers the Study comment over Wikibooks', () => {
    expect(whyForMove(node('Nf3'), wikiFor('Nf3'))).toEqual({ text: 'Develop with tempo.', source: 'study' });
  });

  it('returns nothing when neither source has a text', () => {
    expect(whyForMove(node('Nc6'), NONE)).toBeUndefined();
  });

  it('a blank comment or a blank Wikibooks text counts as no text', () => {
    expect(whyForMove({ comment: '   ', fen: node('e5').fen }, NONE)).toBeUndefined();
    expect(whyForMove({ comment: '', fen: node('e5').fen }, buildWikiIndex([{ fen: node('e5').fen, path: '', text: '  ', title: '', url: '', rev: 1 }]))).toBeUndefined();
  });
});

describe('introForLine: the idea of a line, from its first explanation', () => {
  const ids = [node('e4').id, node('e5').id, node('Nf3').id, node('Nc6').id];

  it('takes the first explanation of the line in order', () => {
    expect(introForLine(tree, ids, NONE)).toEqual({ text: 'Take the centre.', source: 'study' });
  });

  it('a Study comment only (no Wikibooks entry) is used as it is', () => {
    const onlyLater = [node('e5').id, node('Nf3').id];
    expect(introForLine(tree, onlyLater, NONE)).toEqual({ text: 'Develop with tempo.', source: 'study' });
  });

  it('falls back to Wikibooks where the Studies say nothing', () => {
    expect(introForLine(tree, [node('e5').id, node('Nc6').id], wikiFor('Nc6'))).toEqual({ text: 'About Nc6.', source: 'wikibooks' });
  });

  it('returns nothing when no move of the line has an explanation', () => {
    expect(introForLine(tree, [node('e5').id, node('Nc6').id], NONE)).toBeUndefined();
  });
});
