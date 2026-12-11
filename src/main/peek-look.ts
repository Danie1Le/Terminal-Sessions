import { THEME_SCHEMES, type Theme } from '../shared/themes';

/** Window opacity: spec #1 asks for 85-90% opaque when idle, fully opaque while hovered or typed in. */
const OPACITY = { idle: 0.88, active: 1 } as const;

/**
 * The macOS material for each Theme scheme. Every material Electron 45 offers follows the app's
 * appearance (the fixed dark/light ones are deprecated in AppKit and gone from Electron), so the
 * scheme also pins that appearance (appAppearance). The HUD material is the darker of the two.
 */
const MATERIAL = { dark: 'hud', light: 'popover' } as const;

/**
 * The Peek's window options for a blur of what is behind it (#160): on macOS a vibrancy material
 * that matches the Theme's scheme, kept on while another app is active, as the system's own panels
 * do. Electron then makes the page's background clear, and peek.css lets the blur through the
 * Theme's colours. Reduce transparency makes macOS draw the material opaque. Windows and Linux get none.
 */
export function peekVibrancy(platform: NodeJS.Platform, theme: Theme) {
  return platform === 'darwin' ? ({ vibrancy: MATERIAL[THEME_SCHEMES[theme]], visualEffectState: 'active' } as const) : {};
}

/**
 * `nativeTheme.themeSource` for `theme` (#160): on macOS the Theme's scheme, so the blur is dark
 * under a dark Theme and light under a light one whatever the system's mode; peek.css's tint is
 * only AA over the backdrop that gives. It is app-wide: menus, dialogs and the Settings and consent
 * windows' title bars follow the Theme too (no page reads `prefers-color-scheme`). Elsewhere, the system.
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
