import type { Theme } from '../shared/themes';

/** Draws the whole page in `theme` at once: themes.css keys each Theme's tokens on `<html data-theme>` (#59). */
export function drawTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
}
