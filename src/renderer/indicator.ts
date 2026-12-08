import type { IndicatorApi } from '../shared/ipc';

declare global {
  interface Window {
    indicator: IndicatorApi;
  }
}

// Draws the OverlayView it is sent and reports where the Indicator is; the main process watches the
// pointer and makes all decisions.
const indicator = document.getElementById('indicator')!;
const card = document.getElementById('card')!;
const cardName = card.querySelector('.card-name')!;
const cardLine = card.querySelector('.card-line')!;

window.indicator.onView((view) => {
  indicator.dataset.state = view.indicator;
  indicator.dataset.status = view.status;
  card.dataset.state = view.card ? 'visible' : 'hidden';
  // On hide, the old text stays so the card fades out as it was. textContent: hook text is never markup.
  if (view.card) {
    cardName.textContent = view.card.name;
    cardLine.textContent = view.card.firstLine ?? '';
  }
});

function reportRect() {
  const { x, y, width, height } = indicator.getBoundingClientRect();
  window.indicator.setIndicatorRect({ x, y, width, height });
}

// indicator.css draws the Indicator against this side of the window and mirrors its slide (#18).
window.indicator.onEdge((edge) => {
  document.body.dataset.edge = edge;
  // Switching sides moves the Indicator without resizing it, so no observer below fires.
  reportRect();
});
// Its size follows its contents; its position follows the window's height (it is centred).
new ResizeObserver(reportRect).observe(indicator);
window.addEventListener('resize', reportRect);
