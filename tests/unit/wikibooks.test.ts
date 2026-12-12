import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildWikiIndex, lookupWiki, stripCounters, wikiPathToPosition, wikiUrl } from '../../src/core/wikibooks';
import type { WikiPosition } from '../../src/core/wikibooks';
import { cleanWikiHtml, shorten, splitSentences } from '../../scripts/lib/clean';

describe('Wikibooks path to position', () => {
  it('plays the moves of the page title', () => {
    const p = wikiPathToPosition('Chess Opening Theory/1. e4/1...c6/2. d4')!;
    expect(p.fen).toBe('rnbqkbnr/pp1ppppp/2p5/8/3PP3/8/PPP2PPP/RNBQKBNR b KQkq -');
    expect(p.path).toBe('1. e4 c6 2. d4');
    expect(wikiPathToPosition('Chess Opening Theory/1. e4')!.fen).toBe('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -');
  });
  it('accepts titles without a space after the dot and annotations', () => {
    expect(wikiPathToPosition('Chess Opening Theory/1. Nc3/1...c6/2.b3')!.path).toBe('1. Nc3 c6 2. b3');
    expect(wikiPathToPosition('Chess Opening Theory/1. e4/1...c6/2. d4/2...Na6!?')!.path).toBe('1. e4 c6 2. d4 Na6');
  });
  it('rejects pages that are not a legal move path', () => {
    expect(wikiPathToPosition('Chess Opening Theory/Local manual of style')).toBeUndefined();
    expect(wikiPathToPosition('Chess Opening Theory')).toBeUndefined();
    expect(wikiPathToPosition('Chess Opening Theory/1. e5')).toBeUndefined(); // illegal
    expect(wikiPathToPosition('Chess Opening Theory/1. e4/1. c6')).toBeUndefined(); // numbering of the wrong side
    expect(wikiPathToPosition('Chess Opening Theory/1. e4/2...c6')).toBeUndefined(); // wrong move number
    expect(wikiPathToPosition('Other Book/1. e4')).toBeUndefined();
  });
  it('builds page URLs', () => {
    expect(wikiUrl('Chess Opening Theory/1. e4/1...c6')).toBe('https://en.wikibooks.org/wiki/Chess_Opening_Theory/1._e4/1...c6');
  });
  it('finds a text by position, so a transposition hits too', () => {
    const viaQueens = wikiPathToPosition('Chess Opening Theory/1. d4/1...Nf6/2. c4/2...e6')!;
    const viaEnglish = wikiPathToPosition('Chess Opening Theory/1. c4/1...e6/2. d4/2...Nf6')!;
    expect(viaQueens.fen).toBe(viaEnglish.fen);
    const entry: WikiPosition = { fen: viaQueens.fen, path: viaQueens.path, text: 'Text', title: 'T', url: 'u', rev: 1 };
    const index = buildWikiIndex([entry]);
    expect(lookupWiki(index, viaEnglish.fen)).toBe(entry);
    // a full FEN with counters from the app finds it as well
    expect(lookupWiki(index, viaEnglish.fen + ' 0 3')).toBe(entry);
    expect(lookupWiki(index, wikiPathToPosition('Chess Opening Theory/1. e4')!.fen)).toBeUndefined();
    expect(stripCounters('a b c d 1 2')).toBe('a b c d');
  });
});

const PAGE = `<div class="mw-content-ltr mw-parser-output" lang="en" dir="ltr"><table class="infobox"><tbody><tr><th>Caro-Kann defence</th></tr><tr><td>diagram here</td></tr></tbody></table>
<p>The Caro-Kann is a solid reply to 1. e4.<sup class="reference"><a href="#cite_note-1">[1]</a></sup> Black prepares ...d5 with 1...c6 and keeps a sound pawn structure. <span class="mw-editsection">[edit]</span></p>
<div class="mw-heading mw-heading2"><h2 id="2._d4">2. d4</h2></div>
<style data-mw-deduplicate="TemplateStyles:r1">.x{color:red}</style>
<p>White plays the principled move. Black answers <a href="/wiki/x"><b>2...d5</b></a>, threatening to take on e4. After 3. e5 the position is closed. Both sides have plans to follow.
</p><ul><li><a href="/wiki/y"><b>2...g6</b></a> has been played, preparing a fianchetto.</li></ul>
<div role="note" class="hatnote">Interested in contributing to this Wikibook? Check the manual of style!</div>
<div class="mw-heading mw-heading2"><h2 id="Theory_table">Theory table</h2></div>
<table class="wikitable"><tr><td>1.e4 c6 2.d4 d5 3.e5 Bf5</td></tr></table>
<p>This paragraph after the theory table must not appear in the text at all, ever.</p>
<div class="mw-heading mw-heading2"><h2 id="References">References</h2></div>
<ol class="references"><li>Some book</li></ol>
<div class="navbox"><table><tr><td>Navigation</td></tr></table></div></div>`;

describe('cleaning Wikibooks HTML', () => {
  const text = cleanWikiHtml(PAGE)!;
  it('keeps the prose about the position', () => {
    expect(text).toContain('The Caro-Kann is a solid reply to 1. e4.');
    expect(text).toContain('White plays the principled move.');
    expect(text).toContain('2...g6 has been played');
  });
  it('removes infoboxes, tables, templates, references, edit links, navigation and anything after the theory table', () => {
    for (const bad of ['diagram', 'Caro-Kann defence', '[1]', '[edit]', 'edit', '{{', 'color:red', 'Interested in contributing', 'theory table', 'must not appear', 'Some book', 'Navigation', '1.e4 c6 2.d4 d5 3.e5 Bf5', '<']) {
      expect(text, bad).not.toContain(bad);
    }
  });
  it('is short: at most about 1200 characters, cut at a sentence end', () => {
    const long = `<div class="mw-parser-output">${Array.from({ length: 30 }, (_, i) => `<p>Sentence number ${i} says something sensible about the plan. It goes on a little longer than that, to make it count.</p>`).join('')}</div>`;
    const t = cleanWikiHtml(long)!;
    expect(t.length).toBeLessThanOrEqual(1200);
    expect(t.length).toBeGreaterThan(900);
    expect(t.endsWith('.')).toBe(true);
  });
  it('skips stubs and pages without real text', () => {
    expect(cleanWikiHtml('<div class="mw-parser-output"><p>Too short.</p></div>')).toBeUndefined();
    expect(cleanWikiHtml('<div class="mw-parser-output"><table><tr><td>only a table</td></tr></table></div>')).toBeUndefined();
  });
  it('drops pages marked for deletion and paragraphs with unrendered template code', () => {
    const filler = '<p>' + 'A perfectly fine sentence about the plans of this position. '.repeat(5) + '</p>';
    expect(cleanWikiHtml(`<div class="mw-parser-output"><p>{{speedy|not chess opening theory}</p>${filler}</div>`)).toBeUndefined();
    const t = cleanWikiHtml(`<div class="mw-parser-output"><p>{{broken template}}</p>${filler}</div>`)!;
    expect(t).not.toContain('{{');
    expect(t).toContain('perfectly fine');
  });
  it('does not split sentences at move numbers', () => {
    expect(splitSentences('After 4. Nxd4 Black is fine. Then comes 5. Nc3, which is solid.')).toEqual(['After 4. Nxd4 Black is fine.', 'Then comes 5. Nc3, which is solid.']);
    expect(shorten(['A. B.'], 3)).toBe('A.');
  });
});

describe('the generated data file', () => {
  const file = join(__dirname, '../../src/data/wikibooks/positions.json');
  const positions = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as WikiPosition[]) : [];
  it('has positions that match their page title and text within limits', () => {
    expect(positions.length).toBeGreaterThan(50);
    for (const p of positions) {
      expect(wikiPathToPosition(p.title)?.fen, p.title).toBe(p.fen);
      expect(p.text.length).toBeLessThanOrEqual(1200);
      expect(p.text.length).toBeGreaterThanOrEqual(150);
      expect(p.url).toBe(wikiUrl(p.title));
      expect(p.rev).toBeGreaterThan(0);
      expect(p.text).not.toMatch(/\{\{|<\/?\w+|\[edit\]/);
    }
    expect(new Set(positions.map((p) => p.fen)).size).toBe(positions.length);
  });
});
