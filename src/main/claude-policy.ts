/**
 * Lockdown rules (#4) for the claude.ai view the Peek embeds (ADR 0001): which links stay in the
 * Peek, which browser permissions claude.ai gets, and which claude.ai pages the Peek may open on or
 * remember (#8). Pure, so the rules are tested apart from Electron.
 */

/**
 * The one origin the Peek shows, matched exactly (#4; ADR 0001 lists no hosts): claude.ai serves both
 * the app and its own sign-in. Its subdomains (some run by third parties) and anthropic.com open in
 * the default browser, so nothing but claude.ai renders in the signed-in, address-bar-less Peek.
 */
const CLAUDE_ORIGIN = 'https://claude.ai';

/** Whether `parsed` is claude.ai itself: https, that host, the default port, no credentials. */
function isClaudeOrigin(parsed: URL | null): parsed is URL {
  return parsed?.origin === CLAUDE_ORIGIN && !parsed.username && !parsed.password;
}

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
  return isClaudeOrigin(parsed) || isGoogleSignIn(url) ? 'allow' : 'external';
}

/** claude.ai's Code session list (#8), the page of a Code session that has no page of its own (hook-adapter.ts). */
export const CODE_SESSIONS_PAGE = 'https://claude.ai/code';

/**
 * A Code session's Remote Control id (CLAUDE_CODE_BRIDGE_SESSION_ID, docs: env-vars), the last part
 * of its page `/code/<id>`: `session_` and then 1-120 letters, digits, `_` or `-`, 128 characters at
 * most like any other id below. The one rule for hook-adapter.ts (a header value is untrusted) and
 * for claudePage.
 */
export const CODE_SESSION_ID = /^session_[A-Za-z0-9_-]{1,120}$/;

/**
 * claude.ai pages the Peek may open on and remember across restarts (#8): its home, new Chat,
 * recents, the Projects and Code session lists, and one Chat or project by id or one Code session
 * by its Remote Control id. Sign-in, settings and anything else are left out, so a saved or targeted
 * page can only ever be a conversation view.
 */
const LIST_PAGES = new Set(['/', '/new', '/recents', '/projects', '/code']);
const ID_PAGE = /^\/(?:chat|project)\/[\w-]{1,128}$/;

/**
 * `url` as a page the Peek may open on, keeping only its origin and path (a query or fragment can
 * carry a sign-in token) minus one trailing slash, or null if it is anything else: another host,
 * http, a port or credentials, a path off the allowlist, or no string at all (a saved value is untrusted).
 */
export function claudePage(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const parsed = URL.parse(url);
  if (!isClaudeOrigin(parsed)) return null;
  const path = parsed.pathname.length > 2 && parsed.pathname.endsWith('/') ? parsed.pathname.slice(0, -1) : parsed.pathname;
  const codeId = path.startsWith('/code/') ? path.slice('/code/'.length) : null;
  const allowed = LIST_PAGES.has(path) || ID_PAGE.test(path) || (codeId !== null && CODE_SESSION_ID.test(codeId));
  return allowed ? `${parsed.origin}${path}` : null;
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
  return permission === 'clipboard-sanitized-write' && isClaudeOrigin(URL.parse(requester));
}
