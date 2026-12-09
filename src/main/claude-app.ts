/**
 * Open Claude (#58). Claude's link scheme (support.claude.com, "Open Claude desktop with a link")
 * has no link to an existing Code session, nor a bare one that only opens the app;
 * `claude://code/new` is the most neutral it documents: Claude Code on an empty composer, nothing
 * sent. The link is fixed here, never built from page or transcript text, so no session picks what
 * the OS opens.
 */
const CLAUDE_APP_LINK = 'claude://code/new';

/**
 * Asks the OS to open CLAUDE_APP_LINK through `openExternal` (Electron's shell.openExternal).
 * False when it can't, for example when the Claude desktop app isn't installed.
 */
export function openClaudeApp(openExternal: (url: string) => Promise<void>): Promise<boolean> {
  return openExternal(CLAUDE_APP_LINK).then(
    () => true,
    () => false,
  );
}
