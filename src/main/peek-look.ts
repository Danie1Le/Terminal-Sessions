/** Window opacity: spec #1 asks for 85-90% opaque when idle, fully opaque while hovered or typed in. */
const OPACITY = { idle: 0.88, active: 1 } as const;

/**
 * The Peek's window options for a blur of what is behind it (#160): on macOS a vibrancy material,
 * kept on while another app is active, as the system's own panels do. Electron then makes the
 * page's background clear, and peek.css lets the blur through the Theme's colours. Reduce
 * transparency makes macOS draw the material opaque. Windows and Linux get none.
 */
export function peekVibrancy(platform: NodeJS.Platform) {
  return platform === 'darwin' ? ({ vibrancy: 'popover', visualEffectState: 'active' } as const) : {};
}

/**
 * The Peek window's opacity for the view's `wanted` one. Reduce transparency keeps it opaque. So
 * does macOS, where the blur shows through the page instead: the two at once would hurt reading.
 */
export function peekOpacity(platform: NodeJS.Platform, reducedTransparency: boolean, wanted: keyof typeof OPACITY) {
  return reducedTransparency || platform === 'darwin' ? OPACITY.active : OPACITY[wanted];
}
