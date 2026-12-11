import { THEME_SCHEMES, type Theme } from '../shared/themes';

/** Window opacity: spec #1 asks for 85-90% opaque when idle, fully opaque while hovered or typed in. */
const OPACITY = { idle: 0.88, active: 1 } as const;

/**
 * The Peek's window options for a blur of what is behind it (#160): on macOS the HUD material, the
 * one that let the most colour through on a Mac, kept on while another app is active, as the
 * system's own panels do. Like every material Electron 45 offers it follows the app's appearance
 * (appAppearance). Electron then makes the page's background clear, and peek.css lets the blur
 * through the Theme's colours. Reduce transparency makes macOS draw the material opaque. Windows
 * and Linux get none.
 */
export function peekVibrancy(platform: NodeJS.Platform) {
  return platform === 'darwin' ? ({ vibrancy: 'hud', visualEffectState: 'active' } as const) : {};
}

/**
 * `nativeTheme.themeSource` for `theme` (#160): on macOS the Theme's scheme, so the HUD material
 * is dark under a dark Theme and light under a light one whatever the system's mode; peek.css's
 * tints keep their contrast only over the backdrop that gives. On a Mac, Settings follows it too; the tray menu
 * and the consent window were seen not to. No page reads `prefers-color-scheme`. Elsewhere, the system.
 */
export function appAppearance(platform: NodeJS.Platform, theme: Theme) {
  return platform === 'darwin' ? THEME_SCHEMES[theme] : 'system';
}

/**
 * The Peek window's opacity for the view's `wanted` one. Reduce transparency keeps it opaque. So
 * does macOS, where the blur shows through the page instead: the two at once would hurt reading.
 */
export function peekOpacity(platform: NodeJS.Platform, reducedTransparency: boolean, wanted: keyof typeof OPACITY) {
  return reducedTransparency || platform === 'darwin' ? OPACITY.active : OPACITY[wanted];
}
