import { describe, expect, it } from 'vitest';
import { NAV_DROP_ORDER, NAV_ORDER, fitNav } from '../../src/core/navLayout';

const widths = Object.fromEntries(NAV_ORDER.map((n) => [n, 100])) as Record<(typeof NAV_ORDER)[number], number>;
// seven items of 100 and six gaps of 10 = 760; the More button is 80

describe('which items fit in the top bar', () => {
  it('everything stays when there is room, and there is no More menu', () => {
    expect(fitNav(widths, 760, 80, 10)).toEqual({ visible: [...NAV_ORDER], overflow: [] });
    expect(fitNav(widths, 2000, 80, 10).overflow).toEqual([]);
  });

  it('one pixel short: the least used item moves into More, and More takes its own room', () => {
    // problems out: six items 600 + five gaps 50 + More 80 + gap 10 = 740
    expect(fitNav(widths, 759, 80, 10)).toEqual({ visible: ['home', 'repertoire', 'analysis', 'play', 'games', 'add'], overflow: ['problems'] });
    expect(fitNav(widths, 739, 80, 10).overflow).toEqual(['analysis', 'problems']);
  });

  it('items leave in the fixed order, least used first, and the rest keep their order', () => {
    const r = fitNav(widths, 450, 80, 10);
    expect(r.overflow).toEqual(NAV_ORDER.filter((n) => NAV_DROP_ORDER.slice(0, r.overflow.length).includes(n)));
    expect(r.visible).toEqual(NAV_ORDER.filter((n) => !r.overflow.includes(n)));
    expect(r.visible.length * 100 + 80 + r.visible.length * 10).toBeLessThanOrEqual(450 + 10);
    expect(r.visible).toContain('home');
  });

  it('a very narrow window keeps at least the most used item that fits, and the order of dropping is complete', () => {
    expect(new Set(NAV_DROP_ORDER)).toEqual(new Set(NAV_ORDER));
    const r = fitNav(widths, 10, 80, 10);
    expect(r.visible).toEqual([]);
    expect(r.overflow).toEqual([...NAV_ORDER]);
    expect(fitNav(widths, 200, 80, 10).visible).toEqual(['home']);
  });

  it('the visible and hidden items together are always all the items, with no repeats', () => {
    for (let w = 0; w <= 800; w += 13) {
      const r = fitNav(widths, w, 80, 10);
      expect([...r.visible, ...r.overflow].sort()).toEqual([...NAV_ORDER].sort());
    }
  });
});
