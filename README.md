# Terminal-Sessions

A small always-available overlay for Windows and macOS. A strip of dots (the Indicator) sits at the right (or left) edge of the screen and shows whether a Claude Chat or Code session is Working, Done or waiting on an Approval; hovering it will open the Peek, a compact claude.ai panel for reading and replying without switching apps. See [GLOSSARY.md](GLOSSARY.md) for the vocabulary and [docs/adr](docs/adr) for key decisions.

Current state: the app starts with a tray / menu-bar icon (click it for Position ▸ Left / Right and Quit) and draws the Indicator at the chosen edge of the primary display (right on a fresh install), which hides itself after 4 s and comes back when the pointer touches that screen edge. Resting the pointer on the Indicator for 300 ms slides out the Peek with claude.ai; sign in there once and it stays signed in across restarts.

## Run

Requires Node 22.

```sh
npm install
npm start
```

## Test

```sh
npm run typecheck   # TypeScript, no emit
npm test            # unit tests (the Overlay state machine); runs in CI
npm run test:smoke  # builds, launches the real app and checks the Indicator and Peek windows; needs a display and network
```

The main process polls the cursor position for hover; the smoke test feeds it a fake cursor, so it can't see OS-level pointer behaviour. Check these by hand after `npm start` (Windows 11 and macOS):

- The Indicator shows at the right edge on a fresh install, vertically centered, then hides after about 4 s.
- Tray ▸ Position ▸ Left moves it (and the hot zone) to the left edge at once and shows it there; the Peek then opens to its right. Right moves it back, the Peek opening to its left. The choice survives a restart (saved in `settings.json` in the app's userData folder).
- Touching that screen edge with the mouse brings it back; it hides about 4 s after the mouse moves away.
- Clicks anywhere else, including on the edge strip and just inside the dots (toward the screen centre), reach the app underneath.
- The app you were typing in keeps keyboard focus throughout.
- No taskbar / Dock entry; the tray / menu-bar icon's Quit closes the app.
- Passing over the dots quickly does not open the Peek; resting on them for about 300 ms does, and the app you were typing in keeps focus.
- Clicking claude.ai's text box focuses it; the Peek turns fully opaque while hovered or focused (Windows: the blurred rim shows then).
- Moving the mouse out of the Peek closes it when the text box is empty; with unsent text (typed or pasted) it stays open until you send or clear it, or press Esc.
- After the Peek closes, by any route (including Alt+F4 / Cmd+W, which hide it like Esc), resting on the dots opens it again.
- When the Peek closes, keyboard focus goes back to the app you were in.
- claude.ai may first show Cloudflare's "Verify you are human" check in the Peek; complete it there yourself.
- Sign in once with "Continue with Google" (it completes inside the Peek; Apple sign-in opens in your default browser), quit, start again: still signed in. Links to other sites, claude.ai's subdomains included, open in your default browser.

The Peek's draft detection reads only whether the text boxes you have had focus in are empty (see `src/main/claude-preload.ts`).

## Layout

- `src/overlay/` the Overlay state machine: pure, events in, view model out, injected clock. Most tests live here.
- `src/main/` Electron main process: tray, Indicator and Peek windows, the claude.ai lockdown rules (`claude-policy.ts`) and draft preload, cursor hit-testing (`pointer-regions.ts`), wiring the state machine to timers and IPC.
- `src/shared/` the IPC contract between the main process and the overlay's pages.
- `src/renderer/` the Indicator page, the Peek frame and `tokens.css`, the design tokens every overlay surface shares.
- `test/smoke/` the one end-to-end test that launches the app.
