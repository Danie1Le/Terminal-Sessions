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
