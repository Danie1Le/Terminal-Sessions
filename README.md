# Terminal-Sessions

A small always-available overlay for Windows and macOS. A strip of dots (the Indicator) sits at the left edge of the screen and shows whether a Claude Chat or Code session is Working, Done or waiting on an Approval; hovering it will open the Peek, a compact claude.ai panel for reading and replying without switching apps. See [GLOSSARY.md](GLOSSARY.md) for the vocabulary and [docs/adr](docs/adr) for key decisions.

Current state: skeleton. The app starts with a tray / menu-bar icon (click it for Quit) and draws the Indicator, which hides itself after 4 s and comes back when the pointer touches the left screen edge.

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
npm run test:smoke  # builds, launches the real app and checks the Indicator window; needs a display
```

The smoke test drives the page directly, so it can't see OS-level pointer behaviour. Check these by hand after `npm start` (Windows 11 and macOS):

- The Indicator shows at the left edge, vertically centered, then hides after about 4 s.
- Touching the left screen edge with the mouse brings it back; it hides about 4 s after the mouse moves away.
- Clicks anywhere else, including just right of the dots, reach the app underneath.
- The app you were typing in keeps keyboard focus throughout.
- No taskbar / Dock entry; the tray / menu-bar icon's Quit closes the app.

## Layout

- `src/overlay/` the Overlay state machine: pure, events in, view model out, injected clock. Most tests live here.
- `src/main/` Electron main process: tray, Indicator window, wiring the state machine to timers and IPC.
- `src/shared/` the IPC contract between the main process and the Indicator page.
- `src/renderer/` the Indicator page and `tokens.css`, the design tokens every overlay surface shares.
- `test/smoke/` the one end-to-end test that launches the app.
