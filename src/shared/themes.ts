/**
 * The Themes (spec #54, #59): one set of colours and type each, over the one Framed-sheet layout.
 * renderer/themes.css holds each Theme's tokens, keyed by these ids on `<html data-theme>`.
 */
export const THEMES = ['ink-ledger', 'framed-sheet', 'terminal-dark'] as const;

export type Theme = (typeof THEMES)[number];

/** A fresh install's Theme, and what an unknown saved value reads as. */
export const DEFAULT_THEME: Theme = 'ink-ledger';

/** True for one of the THEMES ids, exactly: what a settings file or a page sends is checked with it. */
export const isTheme = (value: unknown): value is Theme => THEMES.includes(value as Theme);

/**
 * Command-line switch that hands a window's page its Theme before it first paints: the window is
 * created with it (themeArgs), and its preload reads it from process.argv (main/theme-bridge.ts).
 */
export const THEME_SWITCH = '--ts-theme=';

/** A themed window's `webPreferences.additionalArguments`: the Theme its page starts in. */
export const themeArgs = (theme: Theme) => [`${THEME_SWITCH}${theme}`];

/**
 * Each Theme's colour scheme, as themes.css's `--ts-theme-scheme` (themes.test.ts keeps the two the
 * same): main reads it to pick the macOS blur's material and appearance (main/peek-look.ts, #160).
 */
export const THEME_SCHEMES: Record<Theme, 'light' | 'dark'> = { 'ink-ledger': 'light', 'framed-sheet': 'light', 'terminal-dark': 'dark' };
