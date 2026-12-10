/**
 * The hook payload fields the forwarder passes on to the app (#65, ADR 0003), as one list: the
 * forwarder builds its message against these names, and the app reads an Approval request by them
 * (approvals.ts), so the two can't drift (#65 review ruling). The Status adapter (hook-adapter.ts)
 * predates the list and reads its own few keys. Everything else in a payload (the prompt, tool
 * output, the transcript path) stays behind.
 */

/** What every hook event may carry to the app: what Status needs. */
export const STATUS_FIELDS = [
  'session_id',
  'hook_event_name',
  'notification_type',
  'source',
  'session_title',
  /** The folder's name only, never its path. */
  'cwd',
  /** The reply's first sentences, 240 characters at most. */
  'last_assistant_message',
  /** Which tool a PostToolUse ran, so it settles only an Approval for that tool (#63). */
  'tool_name',
  /**
   * 16 hex digits of SHA-256 over the tool's name and input, never the input itself: a PostToolUse
   * settles only the Approval for that same call, not another call of the tool running alongside (#63).
   */
  'tool_call',
  /** From the forwarder's own environment, never the payload (#62). */
  'reply_marker',
  /** The key of the Provider whose hook entry ran the forwarder, from its command line (#149). */
  'provider',
] as const;
export type StatusField = (typeof STATUS_FIELDS)[number];

/**
 * What a PermissionRequest carries on top, while its forwarder waits for the Peek's answer (#63):
 * what the Agent wants to run, why, the rule Always would add, who runs the session, and the
 * request's one-time nonce.
 */
export const APPROVAL_FIELDS = [
  /** The tool input as text, cut to INPUT_MAX characters (shared/approval.ts). */
  'tool_input',
  'reason',
  /** The rule "Always in this project" adds, as the settings file will hold it; absent when none is offered. */
  'rule',
  /** CLAUDE_CODE_ENTRYPOINT from the forwarder's environment: `cli` or `sdk-cli` in a terminal. */
  'entrypoint',
  'nonce',
] as const;
export type ApprovalField = (typeof APPROVAL_FIELDS)[number];
