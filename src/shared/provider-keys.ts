/** Claude Code's Provider key (provider.ts `key`): also the tag of every hook entry without `--provider` (#149). */
export const CLAUDE_CODE = 'claude-code';
/** Codex's Provider key, the tag its hook entries pass with `--provider` (#149). */
export const CODEX = 'codex';
/** A Provider whose hooks the app adds. */
export type HookProviderKey = typeof CLAUDE_CODE | typeof CODEX;
