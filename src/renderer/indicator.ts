import type { IndicatorApi } from '../shared/ipc';

declare global {
  interface Window {
    indicator: IndicatorApi;
  }
}

// Draws the OverlayView it is sent and reports the pointer; all decisions live in the main process.
const hotZone = document.getElementById('hot-zone')!;
const indicator = document.getElementById('indicator')!;

window.indicator.onView((view) => {
  indicator.dataset.state = view.indicator;
});

// The hot zone contains the visible Indicator, so moving from the edge onto the dots is not a leave.
hotZone.addEventListener('mouseenter', () => window.indicator.setPointerInHotZone(true));
hotZone.addEventListener('mouseleave', () => window.indicator.setPointerInHotZone(false));
