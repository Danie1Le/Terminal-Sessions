import type { IndicatorApi } from '../shared/ipc';
import { byId } from './element';
import { STATUS_LABEL } from './list-state';
import { drawTheme } from './theme';

declare global {
  interface Window {
    indicator: IndicatorApi;
  }
}

// Draws the OverlayView it is sent and reports where the Indicator is; the main process watches the
// pointer and makes all decisions.
const indicator = byId('indicator');
const card = byId('card');
const cardName = card.querySelector('.card-name')!;
const cardLine = card.querySelector('.card-line')!;
card.querySelector('.card-status')!.append(STATUS_LABEL.done);
// The Done card draws in the Theme; the dots' strip and Status colours are the same in every Theme (#59).
window.indicator.onTheme(drawTheme);

// Clicking the card opens its session in the Peek at once (#60); hovering it does after a moment.
card.addEventListener('click', () => {
  if (card.dataset.state === 'visible') window.indicator.cardClicked();
});

window.indicator.onView((view) => {
  indicator.dataset.state = view.indicator;
  indicator.dataset.status = view.status;
  const cardState = view.card ? 'visible' : 'hidden';
  const cardChanged = card.dataset.state !== cardState;
  card.dataset.state = cardState;
  // On hide, the old text stays so the card fades out as it was. textContent: hook text is never markup.
  if (view.card) {
    cardName.textContent = view.card.name;
    cardLine.textContent = view.card.preview ?? '';
  }
  if (cardChanged) reportRect(); // The card comes and goes by opacity, which no observer sees.
});

/**
 * Reports the hit area: the Indicator, and the Done card while it is up, so hovering the card opens
 * the Peek on its Code session's thread (#60), and the card takes clicks. The gap between them
 * counts too, so moving from one to the other never leaves.
 */
function reportRect() {
  const parts = [indicator, ...(card.dataset.state === 'visible' ? [card] : [])].map((part) => part.getBoundingClientRect());
  const x = Math.min(...parts.map((r) => r.left));
  const y = Math.min(...parts.map((r) => r.top));
  const width = Math.max(...parts.map((r) => r.right)) - x;
  const height = Math.max(...parts.map((r) => r.bottom)) - y;
  window.indicator.setIndicatorRect({ x, y, width, height });
}

// indicator.css draws the Indicator against this side of the window and mirrors its slide (#18).
window.indicator.onEdge((edge) => {
  document.body.dataset.edge = edge;
  // Switching sides moves the Indicator without resizing it, so no observer below fires.
  reportRect();
});
// Its size follows its contents; its position follows the window's height (it is centred).
const resized = new ResizeObserver(reportRect);
resized.observe(indicator);
resized.observe(card); // A longer reply line makes the card taller.
window.addEventListener('resize', reportRect);
