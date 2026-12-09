/**
 * The Themes (spec #54, #59): one set of colours and type each, over the one Framed-sheet layout.
 * renderer/themes.css holds each Theme's tokens, keyed by these ids on `<html data-theme>`.
 */
export const THEMES = ['ink-ledger', 'framed-sheet', 'terminal-dark'] as const;

export type Theme = (typeof THEMES)[number];
