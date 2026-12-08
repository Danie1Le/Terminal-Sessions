import type { IndicatorApi } from '../shared/ipc';

declare global {
  interface Window {
    indicator: IndicatorApi;
  }
}

// Draws the OverlayView it is sent and reports where the Indicator is; the main process watches the
// pointer and makes all decisions.
const indicator = document.getElementById('indicator')!;

window.indicator.onView((view) => {
  indicator.dataset.state = view.indicator;
});

function reportRect() {
  const { x, y, width, height } = indicator.getBoundingClientRect();
  window.indicator.setIndicatorRect({ x, y, width, height });
}
// Its size follows its contents; its position follows the window's height (it is centred).
new ResizeObserver(reportRect).observe(indicator);
window.addEventListener('resize', reportRect);
