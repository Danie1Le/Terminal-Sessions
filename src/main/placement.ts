/**
 * Where the overlay sits on screen (#18): the Indicator window, its hot zone and the Peek, all
 * worked out from one edge and one work area. The windows are placed from it and the pointer is
 * hit-tested against it, so they can never disagree. Pure, so it is tested apart from Electron, and
 * callable again whenever the display changes (#10).
 */

/** Which edge of the primary display the Indicator lives on. */
export type Edge = 'left' | 'right';

/** A screen rectangle in DIP; `x`/`y` is its top-left corner. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** `#indicator` in renderer/indicator.css: 12 px strip of dots plus 6 px hit padding on each side. */
const INDICATOR_HIT_AREA_WIDTH = 24;
/** `#card` in renderer/indicator.css: the Done card beside the Indicator, toward the screen centre (#6). */
const CARD_GAP = 8;
const CARD_WIDTH = 272;
/** Room past the card for its drop shadow (`--ts-shadow`). */
const SHADOW_ALLOWANCE = 16;
/**
 * Width of the transparent, click-through Indicator window; the drawn Indicator sits against its
 * screen-edge side, the Done card beside it. Must contain both plus their shadow: widen it if
 * renderer/indicator.css grows.
 */
const INDICATOR_WINDOW_WIDTH = INDICATOR_HIT_AREA_WIDTH + CARD_GAP + CARD_WIDTH + SHADOW_ALLOWANCE;
/** Width of the strip along the edge that brings the hidden Indicator back. */
const EDGE_STRIP_WIDTH = 4;
/** Spec #1: about 360 x 480. */
const PEEK_WIDTH = 360;
const PEEK_HEIGHT = 480;

/** The overlay's screen rectangles for one edge. */
export interface Placement {
  edge: Edge;
  /** The full-height, click-through window the Indicator is drawn in. */
  indicatorWindow: Rect;
  /** The thin strip along the edge that brings the hidden Indicator back. */
  hotZone: Rect;
  /** The Peek window, just past the Indicator toward the screen centre and vertically centred. */
  peek: Rect;
}

/** Places the overlay against `edge` of `workArea` (the primary display's, in DIP). */
export function placement(edge: Edge, workArea: Rect): Placement {
  const { x, y, width, height } = workArea;
  /** The x of a box `boxWidth` wide that sits `inset` px in from the chosen edge. */
  const fromEdge = (boxWidth: number, inset = 0) => (edge === 'left' ? x + inset : x + width - inset - boxWidth);
  return {
    edge,
    indicatorWindow: { x: fromEdge(INDICATOR_WINDOW_WIDTH), y, width: INDICATOR_WINDOW_WIDTH, height },
    hotZone: { x: fromEdge(EDGE_STRIP_WIDTH), y, width: EDGE_STRIP_WIDTH, height },
    peek: {
      x: fromEdge(PEEK_WIDTH, INDICATOR_HIT_AREA_WIDTH),
      y: Math.round(y + (height - PEEK_HEIGHT) / 2),
      width: PEEK_WIDTH,
      height: PEEK_HEIGHT,
    },
  };
}
