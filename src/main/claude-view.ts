import path from 'node:path';
import { WebContentsView, session, shell, type BrowserWindow, type WebContents } from 'electron';
import { SANDBOXED } from './lock-down';
import { claudeNavigation, claudePage, claudePermission, isGoogleSignIn } from './claude-policy';

/** claude.ai's cookies and storage live here, on disk, apart from the app's own pages, so sign-in survives restarts. */
const CLAUDE_PARTITION = 'persist:claude';
const CLAUDE_URL = 'https://claude.ai/';
/** Locked-down page settings shared by the claude.ai view and its Google sign-in popup. */
const LOCKED_DOWN = { partition: CLAUDE_PARTITION, ...SANDBOXED, webviewTag: false };

/**
 * How long after a click or key press in the view a page may still open a link in the default
 * browser: Chromium's own user-activation span. Electron has no popup blocker, so without this any
 * frame, such as an artifact's iframe, could launch the default browser with no click at all.
 */
const USER_ACTIVATION_MS = 5_000;
/** Input that counts as the user acting on the page, as Chromium's user activation counts it. */
const ACTIVATING_INPUT = new Set(['mouseDown', 'mouseUp', 'rawKeyDown', 'keyDown', 'touchEnd']);

/** Where the claude.ai view starts, and who hears which page the user views (#8). */
export interface ClaudePages {
  /** The page last viewed before a restart, or null for claude.ai's home. */
  start: string | null;
  /**
   * Called with each page the user views, allowlisted and stripped of its query (claude-policy.ts),
   * or null when the Peek shows one `claudePage` refuses (/login, /settings): nothing allowed is on screen.
   */
  onViewed: (page: string | null) => void;
}

/** The shape of Electron's `will-navigate` / `will-redirect` events that the guards read. */
type NavigationEvent = { url: string; isMainFrame: boolean; preventDefault(): void };

/**
 * Creates the claude.ai view shown in the Peek (ADR 0001) and starts loading `pages.start`. No Node,
 * sandboxed, in its own persistent partition. It may only show claude.ai and Google's sign-in
 * pages (claude-policy.ts); other web links open in the default browser. The one window it may
 * open is Google's sign-in popup; every other new window opens in the default browser, but only
 * right after the user clicked or typed in the view. Browser permissions are denied except
 * claude.ai's clipboard writes. The only script added to the page is the draft detector,
 * claude-preload.ts.
 */
export function createClaudeView(pages: ClaudePages): WebContentsView {
  const claudeSession = session.fromPartition(CLAUDE_PARTITION);
  claudeSession.setPermissionRequestHandler((_contents, permission, grant, details) =>
    grant(claudePermission(permission, details.requestingUrl)),
  );
  claudeSession.setPermissionCheckHandler((_contents, permission, origin) => claudePermission(permission, origin));

  const view = new WebContentsView({
    webPreferences: { ...LOCKED_DOWN, preload: path.join(__dirname, 'claude-preload.js') },
  });
  const contents = view.webContents;
  let lastUserInputAt = -Infinity;
  contents.on('input-event', (_event, input) => {
    if (ACTIVATING_INPUT.has(input.type)) lastUserInputAt = Date.now();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (!isGoogleSignIn(url)) {
      if (Date.now() - lastUserInputAt <= USER_ACTIVATION_MS) openOutside(url);
      return { action: 'deny' };
    }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: { width: 480, height: 640, autoHideMenuBar: true, webPreferences: LOCKED_DOWN },
    };
  });
  contents.on('did-create-window', (popup) => guardSignInPopup(popup, contents));
  const guard = (event: NavigationEvent) => {
    if (!event.isMainFrame || claudeNavigation(event.url) === 'allow') return;
    event.preventDefault();
    openOutside(event.url);
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  // claude.ai moves between Chats without loading a page, so in-page navigations count too.
  const viewed = (url: string) => {
    pages.onViewed(claudePage(url));
  };
  contents.on('did-navigate', (_event, url) => viewed(url));
  contents.on('did-navigate-in-page', (_event, url, isMainFrame) => isMainFrame && viewed(url));
  openClaudePage(view, pages.start ?? CLAUDE_URL);
  return view;
}

/**
 * Loads `page` in the claude.ai view, unless it already shows it (a reload would blank claude.ai
 * for nothing). Only an allowlisted claude.ai page (claude-policy.ts) is ever loaded; anything else
 * is ignored. Its callers' pages were checked where they came in (settings file, Status events),
 * but they reach here from input any local program can write, so the Peek's one way to navigate
 * checks again rather than trust every future caller to (#8).
 */
export function openClaudePage(view: WebContentsView, page: string) {
  const allowed = claudePage(page);
  if (allowed && claudePage(view.webContents.getURL()) !== allowed) void view.webContents.loadURL(allowed);
}

/**
 * Keeps Google's sign-in popup on Google's sign-in pages and above the Peek. When the flow heads
 * back to claude.ai, that page loads in the Peek instead and the popup closes; anywhere else opens
 * in the default browser.
 */
function guardSignInPopup(popup: BrowserWindow, peek: WebContents) {
  popup.setAlwaysOnTop(true, 'screen-saver');
  popup.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });
  const guard = (event: NavigationEvent) => {
    if (!event.isMainFrame || isGoogleSignIn(event.url)) return;
    event.preventDefault();
    if (claudeNavigation(event.url) !== 'allow') return openOutside(event.url);
    void peek.loadURL(event.url);
    popup.close();
  };
  popup.webContents.on('will-navigate', guard);
  popup.webContents.on('will-redirect', guard);
}

/** Opens a link in the default browser instead of the Peek, if it is a web link at all. */
function openOutside(url: string) {
  if (claudeNavigation(url) !== 'block') void shell.openExternal(url);
}
