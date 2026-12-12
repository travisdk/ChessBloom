/**
 * The top bar is one line, always. When the window is too narrow for every item, the items used least move into a
 * "More" menu, in a fixed order. Pure code: the widths are measured by the screen and handed in.
 */

/** The items of the bar, in the order they are shown. */
export const NAV_ORDER = ['home', 'repertoire', 'analysis', 'play', 'games', 'add', 'problems'] as const;
export type NavName = (typeof NAV_ORDER)[number];

/** Which item goes into "More" first, second, and so on: the least used first. */
export const NAV_DROP_ORDER: readonly NavName[] = ['problems', 'analysis', 'add', 'games', 'play', 'repertoire', 'home'];

export interface NavFit {
  /** The items that stay in the bar, in the order they are shown. */
  visible: NavName[];
  /** The items in the "More" menu, in the order they are shown. */
  overflow: NavName[];
}

/**
 * Which items fit in `available` pixels. `widths` are the natural widths of the items, `gap` the space between two
 * items, and `moreWidth` the width of the "More" button, which is only there when something moved into it.
 */
export function fitNav(widths: Partial<Record<NavName, number>>, available: number, moreWidth: number, gap: number, order: readonly NavName[] = NAV_ORDER): NavFit {
  const width = (names: readonly NavName[], withMore: boolean) => {
    const parts = names.map((n) => widths[n] ?? 0);
    if (withMore) parts.push(moreWidth);
    return parts.reduce((a, b) => a + b, 0) + Math.max(0, parts.length - 1) * gap;
  };
  const dropped = new Set<NavName>();
  const shown = () => order.filter((n) => !dropped.has(n));
  if (width(shown(), false) <= available) return { visible: shown(), overflow: [] };
  for (const name of NAV_DROP_ORDER) {
    if (!order.includes(name)) continue;
    dropped.add(name);
    if (width(shown(), true) <= available) break;
  }
  return { visible: shown(), overflow: order.filter((n) => dropped.has(n)) };
}
