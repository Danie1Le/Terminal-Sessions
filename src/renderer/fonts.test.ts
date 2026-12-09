import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The bundled fonts must be upstream's own files with upstream's licence beside them (#59): IBM Plex
// reserves the name "Plex", so a subset made by anyone but IBM may not ship under that name.
const fontsDir = new URL('../../assets/fonts/', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, fontsDir));
const sources = read('SOURCES.md').toString('utf8');
const families = readdirSync(fontsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
const filesIn = (family: string) => readdirSync(new URL(`${family}/`, fontsDir));
const fontsCss = readFileSync(new URL('fonts.css', import.meta.url), 'utf8');

describe('bundled fonts (#59)', () => {
  it('ships every font as a woff2 whose SHA-256 SOURCES.md records, so each is the release file unchanged', () => {
    const fonts = families.flatMap((family) => filesIn(family).filter((name) => name.endsWith('.woff2')).map((name) => `${family}/${name}`));

    expect(fonts.length).toBeGreaterThan(0);
    for (const font of fonts) {
      const bytes = read(font);
      expect(bytes.subarray(0, 4).toString('latin1'), font).toBe('wOF2');
      expect(sources, font).toContain(`${createHash('sha256').update(bytes).digest('hex')}  ${font}`);
    }
  });

  it("ships each family's licence verbatim, IBM Plex's with its Reserved Font Name", () => {
    for (const family of families) {
      const licences = filesIn(family).filter((name) => /^(OFL|LICENSE)\./.test(name));
      expect(licences, family).not.toEqual([]);
      for (const licence of licences) {
        const hash = createHash('sha256').update(read(`${family}/${licence}`)).digest('hex');
        expect(sources, `${family}/${licence}`).toMatch(new RegExp(`${hash}  [^\\n]*${family}/${licence}`));
        expect(read(`${family}/${licence}`).toString('utf8'), `${family}/${licence}`).toContain('SIL Open Font License, Version 1.1');
      }
    }
    for (const family of ['ibm-plex-sans', 'ibm-plex-mono']) {
      expect(read(`${family}/LICENSE.txt`).toString('utf8')).toContain('with Reserved Font Name "Plex"');
    }
  });

  it('points every @font-face at a bundled file, and gives each static file its one weight', () => {
    const faces = [...fontsCss.matchAll(/@font-face \{([^}]*)\}/g)].map(([, body]) => ({
      url: /url\('\.\.\/assets\/fonts\/([^']+)'\)/.exec(body)?.[1],
      weight: /font-weight: ([^;]+);/.exec(body)?.[1],
    }));

    expect(faces.length).toBeGreaterThan(0);
    for (const { url, weight } of faces) {
      expect(url && read(url).length, url).toBeGreaterThan(0);
      // Only a variable file ([wght]) may claim a range; a static one claims the weight it draws.
      if (!url?.includes('[wght]')) expect(weight, url).toMatch(/^\d00$/);
    }
  });
});
