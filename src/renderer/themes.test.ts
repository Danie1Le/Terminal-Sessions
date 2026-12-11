import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { THEMES, THEME_SCHEMES } from '../shared/themes';

// Every Theme's text and controls meet WCAG 2.2 AA (#59): 4.5:1 for text (1.4.3), 3:1 for the
// edges of controls and the keyboard focus ring (1.4.11). The ratios are computed from themes.css
// itself, so a token changed there is checked here; the pairs say which token is drawn on which.
// Each pair is checked in both contrast modes: as is, and with the `prefers-contrast: more` overrides.
const css = readFileSync(join(import.meta.dirname, 'themes.css'), 'utf8');
const settingsCss = readFileSync(join(import.meta.dirname, 'settings.css'), 'utf8');

const MORE_CONTRAST = /@media \(prefers-contrast: more\) \{([\s\S]*?)\n\}/g;

/** `--<prefix><name>: <value>;` declarations in `text`, by name. */
function declarations(text: string, prefix: string): Record<string, string> {
  const pattern = new RegExp(`--${prefix}([a-z-]+):\\s*([^;]+);`, 'g');
  return Object.fromEntries([...text.matchAll(pattern)].map(([, name, value]) => [name!, value!.trim()]));
}

/** The declarations inside a stylesheet's `@media (prefers-contrast: more)` blocks. */
const moreContrast = (text: string, prefix: string) => declarations([...text.matchAll(MORE_CONTRAST)].map(([, body]) => body).join('\n'), prefix);

/** Each Theme's `--ts-theme-*` tokens, from its `[data-theme='…']` block. */
function themeTokens(): Map<string, Record<string, string>> {
  const themes = new Map<string, Record<string, string>>();
  for (const [, selectors, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const id = /\[data-theme='([a-z-]+)'\]/.exec(selectors!)?.[1];
    if (!id) continue;
    themes.set(id, declarations(body!, 'ts-theme-'));
  }
  return themes;
}

/** A value that names another Theme token, `var(--ts-theme-x)`, as that token's colour. */
const resolve = (value: string, tokens: Record<string, string>) => {
  const name = /^var\(--ts-theme-([a-z-]+)\)$/.exec(value)?.[1];
  return name ? tokens[name]! : value;
};

/**
 * A Theme's colours as drawn in one contrast mode: its tokens, the `prefers-contrast: more`
 * overrides when `more`, and the fill Settings puts behind the hotkey field under the pointer
 * (`field-hover`, settings.css).
 */
function drawn(tokens: Record<string, string>, more: boolean): Record<string, string> {
  const colours = { ...tokens };
  if (more) for (const [name, value] of Object.entries(moreContrast(css, 'ts-theme-'))) colours[name] = resolve(value, tokens);
  const fieldHover = (more ? moreContrast(settingsCss, 'ts-')['field-hover'] : undefined) ?? declarations(settingsCss.replace(MORE_CONTRAST, ''), 'ts-')['field-hover']!;
  colours['field-hover'] = resolve(fieldHover, colours);
  return colours;
}

/** Relative luminance of a `#rrggbb` colour (WCAG 2.2 definition). */
function luminance(hex: string): number {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) throw new Error(`not an opaque #rrggbb colour: ${hex}`);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(match[1]!.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG contrast ratio of two `#rrggbb` colours, 1 to 21. */
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

const TEXT = 4.5;
const CONTROL = 3;

/** [foreground token, background token, minimum ratio, where it is drawn]. */
const PAIRS: [string, string, number, string][] = [
  ['text', 'surface', TEXT, 'titles, messages and Status words on the sheet; Settings'],
  ['text', 'ground', TEXT, 'the brand name on the frame'],
  ['muted', 'surface', TEXT, 'ages, counts, places, placeholders and help on the sheet'],
  ['muted', 'ground', TEXT, 'the scope on the frame'],
  ['text', 'raised', TEXT, 'a tool step’s name; the hotkey field'],
  ['muted', 'raised', TEXT, 'the hidden note, tool steps, Provider marks'],
  ['text', 'hover', TEXT, 'a row under the pointer'],
  ['muted', 'hover', TEXT, 'a row’s ages and places under the pointer'],
  ['approval', 'surface', TEXT, 'Needs approval in words'],
  ['approval', 'hover', TEXT, 'Needs approval in words under the pointer'],
  ['on-approval-mark', 'approval-mark', TEXT, 'the Provider mark of a session that Needs approval'],
  ['on-primary', 'primary', TEXT, 'the filled button'],
  ['on-primary', 'primary-hover', TEXT, 'the filled button under the pointer'],
  ['text', 'border', TEXT, 'keycaps in Settings'],
  ['card-text', 'card', TEXT, 'the Done card’s name and reply'],
  ['card-action', 'card', TEXT, 'the Done card’s Open'],
  ['control-border', 'surface', CONTROL, 'the edge of the search box and the hotkey field'],
  ['text', 'surface', CONTROL, 'the Settings switch, on'],
  ['accent', 'surface', CONTROL, 'the focus ring and the open tab’s rule on the sheet'],
  ['accent', 'ground', CONTROL, 'the focus ring on the frame'],
  ['accent', 'hover', CONTROL, 'the focus ring on a row under the pointer'],
  ['accent', 'raised', CONTROL, 'the focus ring on the hotkey field'],
  ['muted', 'field-hover', TEXT, 'the hotkey field’s text under the pointer'],
  ['accent', 'field-hover', CONTROL, 'the focus and recording ring on the hotkey field under the pointer'],
];

const themes = themeTokens();
const cases = [...themes].flatMap(([id, tokens]) => [
  [id, 'as set', drawn(tokens, false)] as const,
  [id, 'more contrast', drawn(tokens, true)] as const,
]);

describe('Themes (#59)', () => {
  it('has one token block for every Theme, and none for anything else', () => {
    expect([...themes.keys()].sort()).toEqual([...THEMES].sort());
  });

  it('sets the same tokens in every Theme, so no Theme falls back to another’s colours', () => {
    const [first, ...rest] = [...themes.values()].map((tokens) => Object.keys(tokens).sort());
    for (const names of rest) expect(names).toEqual(first);
  });

  it('gives main the scheme each Theme sets here, for the macOS blur (#160)', () => {
    expect(Object.fromEntries([...themes].map(([id, tokens]) => [id, tokens.scheme]))).toEqual(THEME_SCHEMES);
  });

  it('offers every Theme in Settings, in order, and nothing else', () => {
    const settings = readFileSync(join(import.meta.dirname, 'settings.html'), 'utf8');
    const offered = [...settings.matchAll(/name="theme" value="([^"]+)"/g)].map(([, id]) => id);
    expect(offered).toEqual([...THEMES]);
  });

  it('reads the increased-contrast overrides, so the second mode is a real one', () => {
    expect(Object.keys(moreContrast(css, 'ts-theme-'))).toEqual(expect.arrayContaining(['border', 'muted']));
  });

  describe.each(cases)('%s, %s', (_id, _mode, colours) => {
    it.each(PAIRS)('%s on %s meets %s:1 (%s)', (fg, bg, minimum) => {
      expect(colours[fg], `--ts-theme-${fg}`).toBeDefined();
      expect(colours[bg], `--ts-theme-${bg}`).toBeDefined();
      expect(contrast(colours[fg]!, colours[bg]!)).toBeGreaterThanOrEqual(minimum);
    });
  });
});

// macOS blurs what is behind the Peek (#160) in a material matched to the Theme's scheme
// (main/peek-look.ts), and peek.css draws the frame and the sheet at --ts-vibrant of their colour
// over it. Text on them must stay AA over the darkest and the lightest the material can be. The
// search field's edge is drawn round an opaque field, so its contrast doesn't change.
const peekCss = readFileSync(join(import.meta.dirname, 'peek.css'), 'utf8');

/**
 * The darkest and lightest the blur can be behind the page, by Theme scheme: the dark material
 * (pinned dark appearance) over anything from a black to a white window, and the light one likewise.
 * ASSUMPTIONS, not measurements: confirm on a Mac by sampling the blur's pixels over a black and a
 * white window in each Theme (docs/checklist.md D7), and widen these if a sample falls outside.
 */
const DARK_MATERIAL: readonly [string, string] = ['#000000', '#606060'];
const LIGHT_MATERIAL: readonly [string, string] = ['#b0b0b0', '#ffffff'];
const BLUR_RANGE = { dark: DARK_MATERIAL, light: LIGHT_MATERIAL } as const;

/** `hex` drawn at `share` (0 to 1) over `backdrop`, as the page composites it. */
function over(hex: string, share: number, backdrop: string): string {
  const channel = (colour: string, i: number) => parseInt(colour.slice(1 + i, 3 + i), 16);
  return `#${[0, 2, 4].map((i) => Math.round(channel(hex, i) * share + channel(backdrop, i) * (1 - share)).toString(16).padStart(2, '0')).join('')}`;
}

describe('Themes over the macOS blur (#160)', () => {
  const share = Number(/--ts-vibrant:\s*(\d+)%;/.exec(peekCss)?.[1]) / 100;
  const onBlur = PAIRS.filter(([fg, bg]) => (bg === 'surface' || bg === 'ground') && fg !== 'control-border');

  it('lets enough of the blur through to see it', () => {
    expect(share).toBeGreaterThanOrEqual(0.6);
    expect(share).toBeLessThanOrEqual(0.75);
  });

  describe.each([...themes])('%s', (_id, tokens) => {
    const backdrops = BLUR_RANGE[tokens.scheme as keyof typeof BLUR_RANGE];
    it.each(onBlur.flatMap((pair) => backdrops.map((backdrop) => [...pair, backdrop] as const)))('%s on %s meets %s:1 (%s) over %s', (fg, bg, minimum, _where, backdrop) => {
      expect(contrast(tokens[fg]!, over(tokens[bg]!, share, backdrop))).toBeGreaterThanOrEqual(minimum);
    });
  });
});

describe('the contrast arithmetic', () => {
  it('matches known WCAG ratios', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#ffffff', '#ffffff')).toBe(1);
    // #767676 on white is the classic lightest grey that passes 4.5:1; #777777 fails.
    expect(contrast('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
    expect(contrast('#777777', '#ffffff')).toBeLessThan(4.5);
  });

  it('refuses a colour it cannot read, rather than passing it', () => {
    expect(() => contrast('rgb(0 0 0)', '#ffffff')).toThrow();
    expect(() => contrast('#fff', '#ffffff')).toThrow();
  });
});
