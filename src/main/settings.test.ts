import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSettings, writeSettings } from './settings';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ts-settings-'));
  file = join(dir, 'settings.json');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('reading settings', () => {
  it('puts a fresh install, with no settings file yet, on the right edge', () => {
    expect(readSettings(file)).toEqual({ edge: 'right' });
  });

  it('reads back the edge it saved, across restarts', () => {
    writeSettings(file, { edge: 'left' });
    expect(readSettings(file)).toEqual({ edge: 'left' });

    writeSettings(file, { edge: 'right' });
    expect(readSettings(file)).toEqual({ edge: 'right' });
  });

  it.each([
    ['a corrupt file', '{"edge": "le'],
    ['an empty file', ''],
    ['an unknown edge', '{"edge": "top"}'],
    ['an edge of the wrong type', '{"edge": 1}'],
    ['no edge', '{}'],
    ['JSON null', 'null'],
    ['a bare string', '"left"'],
    ['an array', '["left"]'],
  ])('falls back to the right edge on %s', (_case, contents) => {
    writeFileSync(file, contents);
    expect(readSettings(file)).toEqual({ edge: 'right' });
  });

  it('falls back to the right edge when the path is not a readable file', () => {
    expect(readSettings(dir)).toEqual({ edge: 'right' });
  });
});

describe('writing settings', () => {
  it('replaces the file whole, leaving no temporary file behind', () => {
    writeSettings(file, { edge: 'left' });
    writeSettings(file, { edge: 'right' });

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ edge: 'right' });
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });

  it('creates the folder if it is missing', () => {
    const nested = join(dir, 'missing', 'settings.json');
    writeSettings(nested, { edge: 'left' });
    expect(readSettings(nested)).toEqual({ edge: 'left' });
  });

  it('warns instead of throwing when the file cannot be written, keeping what was saved', () => {
    writeSettings(file, { edge: 'left' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // A file where the folder should be: nothing can be written under it.
    const blocked = join(file, 'settings.json');

    expect(() => writeSettings(blocked, { edge: 'right' })).not.toThrow();
    expect(warn).toHaveBeenCalledOnce();
    expect(readSettings(file)).toEqual({ edge: 'left' });
  });
});
