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
/**
 * #29: the Peek is about as big as a normal claude.ai window: half the work area wide, clamped,
 * and nearly full height, so a Chat or Code session reads comfortably. It hides as soon as the
 * pointer leaves it, so its size doesn't get in the way.
 */
const PEEK_WIDTH_SHARE = 0.5;
const PEEK_MIN_WIDTH = 420;
const PEEK_MAX_WIDTH = 960;
/** Space left above and below the Peek. */
const PEEK_MARGIN = 16;

/**
 * The Peek's size in `workArea`: the #29 rule, shrunk to fit beside the Indicator on a small work
 * area (the 420 minimum gives way rather than spill off screen or cover the Indicator).
 */
function peekSize(workArea: Rect): { width: number; height: number } {
  const wanted = Math.min(PEEK_MAX_WIDTH, Math.max(PEEK_MIN_WIDTH, Math.round(workArea.width * PEEK_WIDTH_SHARE)));
  return {
    width: Math.min(wanted, workArea.width - INDICATOR_HIT_AREA_WIDTH),
    height: workArea.height - 2 * PEEK_MARGIN,
  };
}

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

/** Space kept between one of the app's own windows and each edge of the work area. */
const WINDOW_MARGIN = 16;

/**
 * The size for one of the app's own windows (Settings, hooks consent): `wanted`, shrunk to fit
 * `workArea` with a margin each side, so on a small display (1366x768) its page scrolls inside a
 * window that is all on screen rather than running off the bottom.
 */
export function fitWindow(wanted: { width: number; height: number }, workArea: Rect): { width: number; height: number } {
  return {
    width: Math.min(wanted.width, workArea.width - 2 * WINDOW_MARGIN),
    height: Math.min(wanted.height, workArea.height - 2 * WINDOW_MARGIN),
  };
}

/** Places the overlay against `edge` of `workArea` (the primary display's, in DIP). */
export function placement(edge: Edge, workArea: Rect): Placement {
  const { x, y, width, height } = workArea;
  const peek = peekSize(workArea);
  /** The x of a box `boxWidth` wide that sits `inset` px in from the chosen edge. */
  const fromEdge = (boxWidth: number, inset = 0) => (edge === 'left' ? x + inset : x + width - inset - boxWidth);
  return {
    edge,
    indicatorWindow: { x: fromEdge(INDICATOR_WINDOW_WIDTH), y, width: INDICATOR_WINDOW_WIDTH, height },
    hotZone: { x: fromEdge(EDGE_STRIP_WIDTH), y, width: EDGE_STRIP_WIDTH, height },
    peek: {
      x: fromEdge(peek.width, INDICATOR_HIT_AREA_WIDTH),
      y: Math.round(y + (height - peek.height) / 2),
      ...peek,
    },
  };
}
