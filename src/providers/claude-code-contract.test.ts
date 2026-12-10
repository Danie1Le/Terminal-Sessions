import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe } from 'vitest';
import { createClaudeCodeProvider } from './claude-code';
import { providerContract } from './provider-contract';
import { createProviderSet } from './provider-set';

// Claude Code against the Provider contract (#132), on a copy of the fixture Claude config folder,
// alone and inside the Provider set as main runs it.
const FIXTURE = join(import.meta.dirname, '..', '..', 'test', 'fixtures', 'claude-config');
/** No `claude` at all: whatever the contract sends can never run the real one. */
const NO_CLAUDE = { claude: () => null };
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh copy of the fixture, and a change that adds one new session file to it. */
function fixture() {
  const configDir = mkdtempSync(join(tmpdir(), 'ts-contract-'));
  made.push(configDir);
  cpSync(FIXTURE, configDir, { recursive: true });
  let added = 0;
  const change = () => writeFileSync(join(configDir, 'projects', '-home-dan-dotfiles', `added-${++added}.jsonl`), `${JSON.stringify({ type: 'ai-title', aiTitle: 'Added' })}\n`);
  return { configDir, change };
}

describe('Provider contract: Claude Code', () => {
  providerContract(() => {
    const { configDir, change } = fixture();
    return { provider: createClaudeCodeProvider(configDir, NO_CLAUDE), change };
  });
});

describe('Provider contract: the Provider set with Claude Code only (main)', () => {
  providerContract(() => {
    const { configDir, change } = fixture();
    return { provider: createProviderSet([createClaudeCodeProvider(configDir, NO_CLAUDE)]), change };
  });
});
