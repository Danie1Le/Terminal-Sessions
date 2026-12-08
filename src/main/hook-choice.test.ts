import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHookChoice } from './hook-choice';

// A temp Claude Code settings file stands in for the user's real one.
let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ts-choice-'));
  file = join(dir, 'settings.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const choice = (saved: boolean | null, port = 47615) => {
  const save = vi.fn();
  return { save, hooks: createHookChoice({ file, port, saved, save }) };
};
const ourUrls = () => JSON.stringify(JSON.parse(readFileSync(file, 'utf8'))).match(/http:\/\/127\.0\.0\.1:\d+\/hooks/g) ?? [];

describe('createHookChoice', () => {
  it('shows the file and the exact entries before anything is written', () => {
    const { hooks } = choice(null);

    const status = hooks.status();

    expect(status).toMatchObject({ on: null, file, problem: null });
    expect(JSON.parse(status.entries).hooks.Notification).toEqual([
      { matcher: 'permission_prompt', hooks: [{ type: 'http', url: 'http://127.0.0.1:47615/hooks', timeout: 5 }] },
    ]);
    expect(existsSync(file)).toBe(false);
  });

  it('adds the hooks on yes, and saves the choice', () => {
    const { hooks, save } = choice(null);

    expect(hooks.turn(true)).toMatchObject({ on: true, problem: null });

    expect(ourUrls()).toHaveLength(6);
    expect(save).toHaveBeenCalledWith({ claudeHooks: true });
  });

  it('declining saves the choice and writes nothing, not even over hooks already there', () => {
    const before = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:47615/hooks' }] }] } });
    writeFileSync(file, before);
    const { hooks, save } = choice(null);

    expect(hooks.decline()).toMatchObject({ on: false, problem: null });

    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(save).toHaveBeenCalledWith({ claudeHooks: false });
  });

  it('turning off removes exactly the added entries', () => {
    writeFileSync(file, '{"model":"opus"}');
    const { hooks } = choice(null);
    hooks.turn(true);

    expect(hooks.turn(false)).toMatchObject({ on: false, problem: null });

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ model: 'opus' });
  });

  it('keeps the choice as it was and says why when the file cannot be changed', () => {
    writeFileSync(file, '{ // mine\n}');
    const { hooks, save } = choice(null);

    const status = hooks.turn(true);

    expect(status.on).toBeNull();
    expect(status.problem).toMatch(/not plain JSON/);
    expect(save).not.toHaveBeenCalled();
  });

  it('on start, moves hooks that are on to the current port', () => {
    choice(null, 47615).hooks.turn(true);

    expect(choice(true, 50000).hooks.refresh()).toMatchObject({ on: true, problem: null });

    expect(new Set(ourUrls())).toEqual(new Set(['http://127.0.0.1:50000/hooks']));
  });

  it('on start, does not add back hooks the user took out by hand', () => {
    writeFileSync(file, '{"model":"opus"}');

    expect(choice(true).hooks.refresh()).toMatchObject({ on: true, problem: null });

    expect(readFileSync(file, 'utf8')).toBe('{"model":"opus"}');
  });

  it('on start, leaves the file alone when hooks are off or not chosen yet', () => {
    choice(false).hooks.refresh();
    choice(null).hooks.refresh();

    expect(existsSync(file)).toBe(false);
  });
});
