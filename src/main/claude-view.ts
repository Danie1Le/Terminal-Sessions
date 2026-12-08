import path from 'node:path';
import { WebContentsView, session, shell, type BrowserWindow, type WebContents } from 'electron';
import { claudeNavigation, claudePermission, isGoogleSignIn } from './claude-policy';

/** claude.ai's cookies and storage live here, on disk, apart from the app's own pages, so sign-in survives restarts. */
const CLAUDE_PARTITION = 'persist:claude';
const CLAUDE_URL = 'https://claude.ai/';
/** Locked-down page settings shared by the claude.ai view and its Google sign-in popup. */
const LOCKED_DOWN = { partition: CLAUDE_PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false };

/**
 * How long after a click or key press in the view a page may still open a link in the default
 * browser: Chromium's own user-activation span. Electron has no popup blocker, so without this any
 * frame, such as an artifact's iframe, could launch the default browser with no click at all.
 */
const USER_ACTIVATION_MS = 5_000;
/** Input that counts as the user acting on the page, as Chromium's user activation counts it. */
const ACTIVATING_INPUT = new Set(['mouseDown', 'mouseUp', 'rawKeyDown', 'keyDown', 'touchEnd']);

/** The shape of Electron's `will-navigate` / `will-redirect` events that the guards read. */
type NavigationEvent = { url: string; isMainFrame: boolean; preventDefault(): void };

/**
 * Creates the claude.ai view shown in the Peek (ADR 0001) and starts loading claude.ai. No Node,
 * sandboxed, in its own persistent partition. It may only show claude.ai and Google's sign-in
 * pages (claude-policy.ts); other web links open in the default browser. The one window it may
 * open is Google's sign-in popup; every other new window opens in the default browser, but only
 * right after the user clicked or typed in the view. Browser permissions are denied except
 * claude.ai's clipboard writes. The only script added to the page is the draft detector,
 * claude-preload.ts.
 */
export function createClaudeView(): WebContentsView {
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
  void contents.loadURL(CLAUDE_URL);
  return view;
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
