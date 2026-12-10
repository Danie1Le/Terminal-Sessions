import { describe, expect, it } from 'vitest';
import { alwaysRule, approvalOutput, isApprovalChoice, plainText, ruleText, toolInputText, INPUT_MAX } from './approval';

describe('alwaysRule: the one rule "Always in this project" adds (#63)', () => {
  it('is the exact command for Bash, so only that command is allowed from now on', () => {
    expect(alwaysRule('Bash', { command: 'npm test', description: 'Run tests' })).toEqual({ toolName: 'Bash', ruleContent: 'npm test' });
  });

  it('is none for any other tool: its rule would be the bare tool name, allowing every call of it (#63 ruling)', () => {
    expect(alwaysRule('Write', { file_path: 'C:\\x\\a.txt', content: 'hi' })).toBeNull();
    expect(alwaysRule('Edit', { file_path: 'a.ts' })).toBeNull();
    expect(alwaysRule('mcp__github__create_issue', {})).toBeNull();
  });

  it('offers none for a Bash command a rule could read wider than shown, or for odd tool names', () => {
    for (const command of ['rm -rf *', 'echo (hi)', 'echo a\nrm b', 'x'.repeat(201), '  ', 'echo \u001b[31m', 'a\u202Eb']) {
      expect(alwaysRule('Bash', { command }), JSON.stringify(command)).toBeNull();
    }
    expect(alwaysRule('Bash', {})).toBeNull();
    expect(alwaysRule('Bash', { command: 42 })).toBeNull();
    expect(alwaysRule('Bash(npm *)', {})).toBeNull();
    expect(alwaysRule('', {})).toBeNull();
    expect(alwaysRule('W'.repeat(129), {})).toBeNull();
  });

  it('reads as Claude Code writes it in the settings file', () => {
    expect(ruleText({ toolName: 'Bash', ruleContent: 'npm test' })).toBe('Bash(npm test)');
    expect(ruleText({ toolName: 'Write' })).toBe('Write');
  });
});

describe('approvalOutput: what the PermissionRequest hook prints (spike #55)', () => {
  const parsed = (text: string) => JSON.parse(text);

  it('Allow lets the tool run', () => {
    expect(parsed(approvalOutput('allow', null))).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
  });

  it('Deny stops it with a message the Agent reads', () => {
    const { decision } = parsed(approvalOutput('deny', null)).hookSpecificOutput;
    expect(decision.behavior).toBe('deny');
    expect(decision.message).toMatch(/denied/i);
  });

  it('Always allows it and adds exactly the rule shown, to the project\'s local settings', () => {
    expect(parsed(approvalOutput('always', { toolName: 'Bash', ruleContent: 'npm test' })).hookSpecificOutput.decision).toEqual({
      behavior: 'allow',
      updatedPermissions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'localSettings' }],
    });
  });

  it('Always with no rule to add is no decision, never a wider one', () => {
    expect(approvalOutput('always', null)).toBe('{}');
  });

  it('no answer is no decision: Claude Code asks as it would without us', () => {
    expect(approvalOutput(null, null)).toBe('{}');
  });
});

describe('toolInputText: what the panel shows the Agent wants to run', () => {
  it('never cuts an emoji in half', () => {
    const text = toolInputText('Bash', { command: `${'x'.repeat(INPUT_MAX - 2)}\u{1F600}tail` });
    expect(text.endsWith('x…')).toBe(true);
    expect(text.length).toBeLessThanOrEqual(INPUT_MAX);
  });

  it('is the command for Bash and the input as JSON otherwise', () => {
    expect(toolInputText('Bash', { command: 'npm test' })).toBe('npm test');
    expect(toolInputText('Write', { file_path: 'a.txt', content: 'hi' })).toBe('{\n  "file_path": "a.txt",\n  "content": "hi"\n}');
    expect(toolInputText('Write', undefined)).toBe('');
  });

  it('is cut to INPUT_MAX characters, saying so', () => {
    const text = toolInputText('Write', { content: 'x'.repeat(INPUT_MAX * 2) });
    expect(text).toHaveLength(INPUT_MAX);
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('plainText: hook text made safe to read', () => {
  it('shows control and direction characters as visible marks, keeping lines and tabs', () => {
    expect(plainText('a\u001b[31mb')).toBe('a\u241b[31mb');
    expect(plainText('a\rb\u0000')).toBe('a\u240db\u2400');
    expect(plainText('evil\u202Etxt.exe')).toBe('evil\ufffdtxt.exe');
    expect(plainText('line 1\n\tline 2')).toBe('line 1\n\tline 2');
    expect(plainText('<b>bold</b> &amp;')).toBe('<b>bold</b> &amp;'); // Drawn as text, never markup.
  });
});

describe('isApprovalChoice: what the Peek may send', () => {
  it('takes an id and one of the three answers, and nothing else', () => {
    expect(isApprovalChoice({ id: 'a'.repeat(32), answer: 'allow' })).toBe(true);
    expect(isApprovalChoice({ id: 'a'.repeat(32), answer: 'always' })).toBe(true);
    expect(isApprovalChoice({ id: 'a'.repeat(32), answer: 'deny' })).toBe(true);
    for (const bad of [null, {}, { id: 'x', answer: 'allow' }, { id: 'a'.repeat(32), answer: 'yes' }, { id: 'a'.repeat(32), answer: 'allow', rule: 'Bash' }]) {
      expect(isApprovalChoice(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});
