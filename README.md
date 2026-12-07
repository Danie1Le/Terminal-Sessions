# Terminal-Sessions

A small always-available overlay for Windows and macOS. A strip of dots (the Indicator) sits at the left edge of the screen and shows whether a Claude Chat or Code session is Working, Done or waiting on an Approval; hovering it will open the Peek, a compact claude.ai panel for reading and replying without switching apps. See [GLOSSARY.md](GLOSSARY.md) for the vocabulary and [docs/adr](docs/adr) for key decisions.

## Setup

Requires Node 22.

```sh
npm install
```

## Test

```sh
npm run typecheck   # TypeScript, no emit
npm test            # unit tests; runs in CI
```

## Layout

- `src/overlay/` the Overlay state machine: pure, events in, view model out, injected clock. Most tests live here.
- `src/shared/` the IPC contract between the main process and the Indicator page.
- `src/renderer/` the Indicator page and `tokens.css`, the design tokens every overlay surface shares.
