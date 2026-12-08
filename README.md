# Terminal-Sessions

A small always-available overlay for Windows and macOS. A strip of dots (the Indicator) sits at the right (or left) edge of the screen and shows whether a Claude Chat or Code session is Working, Done or waiting on an Approval; hovering it will open the Peek, a compact claude.ai panel for reading and replying without switching apps. See [GLOSSARY.md](GLOSSARY.md) for the vocabulary and [docs/adr](docs/adr) for key decisions.

Current state: the app starts with a tray / menu-bar icon (click it for Position ▸ Left / Right, Launch at login, Settings… and Quit) and draws the Indicator at the chosen edge of the primary display (right on a fresh install), which hides itself after 4 s and comes back when the pointer touches that screen edge. Resting the pointer on the Indicator for 300 ms slides out the Peek with claude.ai; sign in there once and it stays signed in across restarts. With the Claude Code hooks below added, Code sessions on this computer color the dots: orange while an Agent is Working (seen when you touch the edge; it never pops up for that), white with a 5 s card naming the Code session and the first line of the reply when it is Done, and blue when it Needs approval. Needs approval beats Done, Done beats Working.

## Claude Code hooks

Terminal-Sessions listens for Claude Code [http hooks](https://code.claude.com/docs/en/hooks) on `http://127.0.0.1:47615/hooks`. On first run a window lists exactly the entries it would add to your global Claude Code settings (`~/.claude/settings.json`, or `settings.json` in `CLAUDE_CONFIG_DIR` if you set it) and asks:

- **Add hooks** merges them in. Your other hooks under the same events, and every other setting, stay as they are, and the file as it was before Terminal-Sessions first changed it is kept beside it as `settings.json.terminal-sessions-backup`. Adding them again changes nothing; if you change `hookPort`, the next start moves the entries to the new port, and entries an older version added get the Remote Control header below (entries you deleted by hand stay deleted; your own timeout, matcher, headers and env vars stay). Any `http` hook to `http://127.0.0.1:<port>/hooks` counts as Terminal-Sessions' own, so entries added by hand from below are taken over rather than doubled.
- **Don't add** adds nothing (if any of Terminal-Sessions' entries are already there, say added by hand from below, it takes exactly those out), and the app works as before; Code sessions on this computer just don't color the dots. Closing the window or pressing Esc is the same as Don't add, so it isn't asked again; turn the hooks on later in Settings. Quitting the app while it is open isn't an answer: it asks again next start. Using the Settings switch while it is open answers it.
- Settings… in the tray has a **Code session Status** switch showing whether the entries are in the file now: off removes exactly these entries (at any port) and nothing else; on adds them (also back after you deleted them by hand). If a start can't bring them up to date (a new `hookPort`, the Remote Control header), Settings says why.
- If the file isn't plain JSON (comments, trailing commas or a typo) or is read-only, nothing is written and the window or Settings says so.
- Before deleting the app, turn the switch off, or run it once with `--remove-hooks` (it removes the entries, forgets your answer so a reinstall asks again, and quits; exit code 1 with the reason if it couldn't): `npx electron . --remove-hooks` from a checkout. The packaged installers ([#11](https://github.com/Danie1Le/Terminal-Sessions/issues/11)) will run it on uninstall; until then, do it yourself. A running copy's Settings switch reads the file again when its window gains focus, so it shows Off after this.

The entries, also how to add them by hand (merge into the `hooks` object; each event takes a list):

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:47615/hooks",
            "timeout": 5,
            "headers": {
              "X-Claude-Bridge-Session": "$CLAUDE_CODE_BRIDGE_SESSION_ID"
            },
            "allowedEnvVars": [
              "CLAUDE_CODE_BRIDGE_SESSION_ID"
            ]
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:47615/hooks",
            "timeout": 5,
            "headers": {
              "X-Claude-Bridge-Session": "$CLAUDE_CODE_BRIDGE_SESSION_ID"
            },
            "allowedEnvVars": [
              "CLAUDE_CODE_BRIDGE_SESSION_ID"
            ]
          }
        ]
      }
    ],
    "StopFailure": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:47615/hooks",
            "timeout": 5,
            "headers": {
              "X-Claude-Bridge-Session": "$CLAUDE_CODE_BRIDGE_SESSION_ID"
            },
            "allowedEnvVars": [
              "CLAUDE_CODE_BRIDGE_SESSION_ID"
            ]
          }
        ]
      }
    ],
    "Notification": [
      {
        "matcher": "permission_prompt",
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:47615/hooks",
            "timeout": 5,
            "headers": {
              "X-Claude-Bridge-Session": "$CLAUDE_CODE_BRIDGE_SESSION_ID"
            },
            "allowedEnvVars": [
              "CLAUDE_CODE_BRIDGE_SESSION_ID"
            ]
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:47615/hooks",
            "timeout": 5,
            "headers": {
              "X-Claude-Bridge-Session": "$CLAUDE_CODE_BRIDGE_SESSION_ID"
            },
            "allowedEnvVars": [
              "CLAUDE_CODE_BRIDGE_SESSION_ID"
            ]
          }
        ]
      }
    ],
    "SessionEnd": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:47615/hooks",
            "timeout": 5,
            "headers": {
              "X-Claude-Bridge-Session": "$CLAUDE_CODE_BRIDGE_SESSION_ID"
            },
            "allowedEnvVars": [
              "CLAUDE_CODE_BRIDGE_SESSION_ID"
            ]
          }
        ]
      }
    ]
  }
}
```

- `UserPromptSubmit` → Working, `Stop` → Done (the card shows the first line of the reply), `StopFailure` (a turn that ended on an API error, such as a rate limit) → Done with no reply line, `Notification` with `permission_prompt` → Needs approval. Claude Code sends this notification once an Approval has waited about 6 s.
- `PostToolUse` → Working again, so a Code session whose Approval you answered goes from blue back to orange once the tool has run. `SessionEnd` (exit, `/clear`, `/resume`) forgets the Code session, so a closed one no longer colors the dots.
- Pressing Esc to interrupt the Agent fires no hook, so that Code session stays Working (orange on hover) until its next prompt, reply or end.
- A Code session that sends no hook for 30 minutes is forgotten, so one whose terminal was closed (no `SessionEnd`, e.g. while an Approval waited) stops coloring the dots.
- Code sessions are told apart by `session_id` and named after their title, or else the folder they run in.
- `SessionStart` (discovery) is understood too, but Claude Code only allows command hooks there, and it changes nothing you can see yet, so it is left out.
- While Terminal-Sessions isn't running, Claude Code reports these hooks as failed (non-blocking) and carries on.
- The port is `hookPort` in `settings.json` in the app's userData folder (`%APPDATA%\terminal-sessions` on Windows, `~/Library/Application Support/terminal-sessions` on macOS). If another program has the port, the tray menu says so; set another `hookPort` in `settings.json` and restart; with the hooks on, the hook URLs follow (added by hand, change them too). If an edit leaves `settings.json` unreadable (not a JSON object; an empty file counts as empty and is simply written), the app runs on the defaults and never writes over it, so nothing it holds is lost; choices made meanwhile last until quit, and are saved again once the file is fixed.
- Only this computer can reach the endpoint (it binds 127.0.0.1, so Windows Firewall has nothing to ask about). It refuses anything with a browser `Origin` header, a host name other than `127.0.0.1` / `localhost`, a non-JSON body or one over 1 MiB, so a web page can't post to it. There is no secret token in the URL: a program running as you could read one from the same settings files (see `src/main/hook-server.ts`).
- Status for Chats and for Code sessions hosted on other computers comes later from the Peek's page (#9).

## Which page the Peek opens on

Hovering the Done card, or the Indicator while something is new, opens the Peek on that Chat or Code session: the one whose card is up, else the newest that Needs approval, else the newest Done. Opening it clears that Done, and any other Done on the same page (white goes back to idle); so does going to a page inside the open Peek, and a reply that finishes on the page the Peek shows is never white at all. An Approval stays blue until it is answered. With nothing new, the Peek shows the page you last viewed, also after a restart (`lastPage` in `settings.json`). A Peek held open by an unsent draft reopens where it was instead, so the draft isn't lost.

A Code session reporting through hooks opens on its own page, `https://claude.ai/code/session_…`, while it has Remote Control on. The hook payload's `session_id` is Claude Code's local id, not the one in that URL, so each hook also sends the `X-Claude-Bridge-Session` header, which Claude Code fills from `CLAUDE_CODE_BRIDGE_SESSION_ID`: set to the Remote Control session id (`session_…`, the id in that Code session's claude.ai URL) while Remote Control is connected, and empty otherwise (Claude Code 2.1.199 or later; an organization's managed `httpHookAllowedEnvVars` that leaves this variable out blanks the header too). Claude Code 2.1.302 filling the header from this variable was confirmed in a live Remote Control session during the #8 hands-on test. Without Remote Control, or with a header that isn't a well-formed `session_` id, it opens on [claude.ai/code](https://claude.ai/code), the Code session list. Opening that list clears the Done of Code sessions without their own page (Remote Control off); a Remote Control session's Done clears only on its own page.

The Peek only ever opens, and only remembers, claude.ai conversation pages: `https://claude.ai/` with `/new`, `/recents`, `/projects`, `/code`, `/chat/<id>`, `/code/<id>` or `/project/<id>`, without query or fragment. A hook can only name a Remote Control id, which must be `session_` followed by up to 120 letters, digits, `_` or `-` before it becomes part of a URL; every page is checked again before it loads, and a saved one when it is read, so nothing a local program posts or writes can send the Peek off claude.ai.

## Hotkey

Ctrl+Shift+Space (Cmd+Shift+Space on macOS) opens the Peek from any app with claude.ai's text box focused, so you can reply without the mouse. Press it again, or Esc, to close it; keyboard focus goes back to the app you were in. Clicking away from a Peek the hotkey opened closes it like the mouse leaving does (an unsent draft still holds it open). On a Peek the mouse opened, the hotkey focuses it instead of closing it.

Why this chord: neither OS assigns it (Windows reserves Win+… and Alt+Space, macOS Cmd+Space and Ctrl+Space; launchers and Claude's own quick entry use Alt/Option+Space); it has no Ctrl+Alt, which many Windows keyboard layouts read as AltGr for typing characters; and Space sits in the same place on every layout. Some apps use it inside themselves (VS Code's parameter hints, Word's non-breaking space); if it gets in your way, change it.

Change it from the tray: Settings… opens a small window; click the field and press the new chord (it needs Ctrl, Alt or Win/Cmd, and on Windows not Ctrl+Alt alone, which is AltGr). On Windows a letter or symbol key is saved as your layout labels it (AZERTY's A is A); on macOS by its position, as macOS reads shortcuts. It is used and saved (`hotkey` in `settings.json`) only if the OS gives it to the app; if another app holds it, the window says so and the old one stays. If the hotkey can't be had at start, the app runs without one and the tray menu and tooltip say `Hotkey off: … is in use by another app`.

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
npm run test:smoke  # builds, launches the real app and checks the Indicator and Peek windows; needs a display (claude.ai is stood in for, no network)
```

The main process polls the cursor position for hover; the smoke test feeds it a fake cursor, so it can't see OS-level pointer behaviour. Check these by hand after `npm start` (Windows 11 and macOS):

- The Indicator shows at the right edge on a fresh install, vertically centered, then hides after about 4 s.
- Tray ▸ Position ▸ Left moves it (and the hot zone) to the left edge at once and shows it there; the Peek then opens to its right. Right moves it back, the Peek opening to its left. The choice survives a restart (saved in `settings.json` in the app's userData folder).
- Touching that screen edge with the mouse brings it back; it hides about 4 s after the mouse moves away.
- Clicks anywhere else, including on the edge strip and just inside the dots (toward the screen centre), reach the app underneath.
- The app you were typing in keeps keyboard focus throughout.
- No taskbar / Dock entry and nothing in Alt-Tab / Cmd-Tab; the tray / menu-bar icon's Quit closes the app.
- Change the display setup (dock or undock, change the resolution or scaling, move the taskbar): the Indicator stays on the primary display's chosen edge, and the Peek opens beside it.
- Start a second copy while one runs: it quits at once; still one Indicator and one tray icon.
- Launch at login (checked on a fresh install) registers the app with the OS; unchecking it removes it, and the choice is saved in `settings.json` (`launchAtLogin`). A development build (`npm start`) only saves the choice and never registers itself, since it would start bare Electron at login: check this on an installed build.
- Passing over the dots quickly does not open the Peek; resting on them for about 300 ms does, and the app you were typing in keeps focus.
- Clicking claude.ai's text box focuses it; the Peek turns fully opaque while hovered or focused (Windows: the blurred rim shows then).
- Moving the mouse out of the Peek closes it when the text box is empty; with unsent text (typed or pasted) it stays open until you send or clear it, or press Esc.
- After the Peek closes, by any route (including Alt+F4 / Cmd+W, which hide it like Esc), resting on the dots opens it again.
- When the Peek closes, keyboard focus goes back to the app you were in.
- claude.ai may first show Cloudflare's "Verify you are human" check in the Peek; complete it there yourself.
- Sign in once with "Continue with Google" (it completes inside the Peek; Apple sign-in opens in your default browser), quit, start again: still signed in. Links to other sites, claude.ai's subdomains included, open in your default browser.

With the hooks set up, in a Code session on this computer:

- Send a prompt, then touch the screen edge: the dots are orange and pulse gently; they did not pop up on their own.
- When the reply finishes, the Indicator comes back by itself with white dots and a card beside it naming the Code session and the reply's first line; both hide after about 5 s.
- Ask for something that needs an Approval and wait about 6 s: the Indicator comes back in blue, for about 4 s. Allow it: once the tool has run, touching the edge shows orange again.
- Exit that Code session (or `/clear` it): its color no longer shows.
- With two Code sessions, one waiting on an Approval and one Done, the dots are blue.
- Start anything else on port 47615 before the app: the tray menu and tooltip say `Code session Status off: port 47615 is in use`.
- With Remote Control on in that Code session (`/remote-control`), when a reply finishes, rest the pointer on its card: the Peek opens on that Code session's own page, the same URL as its `/rc active` link. With Remote Control off, it opens on claude.ai/code (the Code session list). Move away: the Indicator hides after about 4 s, and touching the edge shows the dots idle, not white.
- Open a Chat in the Peek, quit from the tray, start again and hover the dots: the Peek opens on that Chat.

The hotkey (#5), by hand:

- In another app, press Ctrl+Shift+Space (Cmd+Shift+Space): the Peek slides out with the caret in claude.ai's text box; type at once. Press it again: it closes and you are typing in the app you came from. Same with Esc.
- Open it with the hotkey, then click another app: it closes (unless you left unsent text in it).
- Tray ▸ Settings… ▸ click the field ▸ press e.g. Ctrl+Alt+Shift+K: it shows `Saved`, the new chord works and the old one no longer does; it survives a restart.
- On a non-US layout (e.g. French AZERTY), record Ctrl+Shift+A: Settings shows Ctrl+Shift+A and the key labelled A fires it.
- Click the field, then have another app take the current chord before pressing Esc: the window and tray say the hotkey is off.
- Choose a chord another app holds (or run a second copy with `--user-data-dir=<temp folder>`): the window says it is in use and the old chord keeps working. Start the app while another app holds its chord: the tray menu and tooltip say `Hotkey off: …`.
- macOS: check that closing the Peek gives focus back to the app you were in (not verified yet; Windows does this on its own).

The Peek's draft detection reads only whether the text boxes you have had focus in are empty (see `src/main/claude-preload.ts`).

## Layout

- `src/overlay/` the Overlay state machine: pure, events in, view model out, injected clock. Most tests live here.
- `src/main/` Electron main process: tray, Indicator, Peek and Settings windows, the global hotkey (`hotkey.ts`), the Claude Code hook endpoint (`hook-server.ts`) and adapter (`hook-adapter.ts`), the claude.ai lockdown rules (`claude-policy.ts`) and draft preload, cursor hit-testing (`pointer-regions.ts`), wiring the state machine to timers and IPC.
- `src/shared/` the IPC contract between the main process and the overlay's pages.
- `src/renderer/` the Indicator page, the Peek frame, the Settings page and `tokens.css`, the design tokens every overlay surface shares.
- `test/smoke/` the one end-to-end test that launches the app.
