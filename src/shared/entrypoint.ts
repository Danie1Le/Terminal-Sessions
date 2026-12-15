/**
 * What a Claude Code process run in a terminal stamps its lines with, and hands its hooks in its
 * environment (CLAUDE_CODE_ENTRYPOINT): `cli` interactive, `sdk-cli` for `claude -p`, as a reply
 * from the Peek runs. The desktop app stamps `claude-desktop` (or `-3p`, `remote_desktop`), VS Code
 * `claude-vscode`, apps on the SDK `sdk-ts` or `sdk-py` (Claude Code 2.1.302).
 */
const TERMINAL = new Set(['cli', 'sdk-cli']);

/** Whether `entrypoint` (CLAUDE_CODE_ENTRYPOINT, a transcript line's stamp) names a terminal: `cli` or `sdk-cli`. */
export const isTerminalEntrypoint = (entrypoint: unknown): entrypoint is string => typeof entrypoint === 'string' && TERMINAL.has(entrypoint);

/** Whether at least one entrypoint is named and every one is a terminal: the rule canReply and canAnswer rest on (#62). */
export const allTerminal = (entrypoints: string[]) => entrypoints.length > 0 && entrypoints.every(isTerminalEntrypoint);

/** What the Claude desktop app stamps the lines of a Code session it runs with. */
export const APP_ENTRYPOINT = 'claude-desktop';
