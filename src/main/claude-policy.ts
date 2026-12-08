/**
 * Lockdown rules (#4) for the claude.ai view the Peek embeds (ADR 0001): which links stay in the
 * Peek and which browser permissions claude.ai gets. Pure, so the rules are tested apart from Electron.
 */

/**
 * Hosts the Peek shows, matched exactly (#4; ADR 0001 lists no hosts): claude.ai serves both the
 * app and its own sign-in. Its subdomains (some run by third parties) and anthropic.com open in the
 * default browser, so nothing but claude.ai renders in the signed-in, address-bar-less Peek.
 */
const PEEK_HOSTS = ['claude.ai'];

/**
 * Google's sign-in pages, so "Continue with Google" completes inside the Peek (#4). Exact hosts
 * only: Google's sign-in flow navigates on accounts.google.com; its other hosts are loaded as
 * subresources and frames, which the navigation rules don't touch.
 */
const GOOGLE_SIGN_IN_HOSTS = ['accounts.google.com'];

/**
 * Where a navigation inside the Peek's claude.ai view should go: stay in the Peek (`allow`), open in
 * the user's default browser (`external`, any other web link), or nowhere (`block`, anything that
 * isn't a web link, such as `file:` or `javascript:`).
 */
export function claudeNavigation(url: string): 'allow' | 'external' | 'block' {
  const parsed = URL.parse(url);
  if (parsed?.protocol !== 'https:' && parsed?.protocol !== 'http:') return 'block';
  const onPeekHost = PEEK_HOSTS.includes(parsed.hostname);
  return parsed.protocol === 'https:' && (onPeekHost || isGoogleSignIn(url)) ? 'allow' : 'external';
}

/**
 * claude.ai's Code session list (#8). A Code session reporting through hooks opens on its own page
 * below it, `/code/<Remote Control id>`, when its hook sent that id (hook-adapter.ts); else here, as
 * the payload's `session_id` is Claude Code's local id, not the one in the session's URL.
 */
export const CODE_SESSIONS_PAGE = 'https://claude.ai/code';

/**
 * claude.ai pages the Peek may open on and remember across restarts (#8): its home, new Chat,
 * recents, the Code session list, and one Chat, Code session or project by id. Sign-in, settings
 * and anything else are left out, so a saved or targeted page can only ever be a conversation view.
 */
const CONVERSATION_PATH = /^\/(?:new|recents|code|(?:chat|code|project)\/[\w-]{1,128})?$/;

/**
 * `url` as a page the Peek may open on, keeping only its origin and path (a query or fragment can
 * carry a sign-in token), or null if it is anything else: another host, http, a port or
 * credentials, a path off the allowlist, or no string at all (a saved value is untrusted).
 */
export function claudePage(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const parsed = URL.parse(url);
  const exact = parsed?.protocol === 'https:' && PEEK_HOSTS.includes(parsed.hostname) && parsed.port === '' && !parsed.username && !parsed.password;
  return exact && CONVERSATION_PATH.test(parsed.pathname) ? `${parsed.origin}${parsed.pathname}` : null;
}

/** Whether a URL is a page of Google's sign-in flow, which may also open as a popup inside the app. */
export function isGoogleSignIn(url: string): boolean {
  const parsed = URL.parse(url);
  return parsed?.protocol === 'https:' && GOOGLE_SIGN_IN_HOSTS.includes(parsed.hostname);
}

/**
 * Whether a page in the claude.ai view may use a browser permission. Denied by default; only
 * claude.ai's own copy-to-clipboard is allowed. Microphone (voice input) and notifications stay off:
 * Status comes from the overlay, not from claude.ai's notifications. `requester` is the asking
 * page's URL or origin, as Electron reports it.
 */
export function claudePermission(permission: string, requester: string): boolean {
  return permission === 'clipboard-sanitized-write' && URL.parse(requester)?.origin === 'https://claude.ai';
}
