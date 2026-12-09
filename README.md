# Terminal-Sessions

A small always-available overlay for Windows and macOS. A strip of dots (the Indicator) sits at the right (or left) edge of the screen and shows whether a Code session on this computer is Working, Done or waiting on an Approval; hovering it will open the Peek, a compact panel listing this computer's Code sessions, so you can see them without switching apps. See [GLOSSARY.md](GLOSSARY.md) for the vocabulary and [docs/adr](docs/adr) for key decisions.

Current state: the app starts with a tray / menu-bar icon (click it for Position ▸ Left / Right, Launch at login, Settings… and Quit) and draws the Indicator at the chosen edge of the primary display (right on a fresh install), which hides itself after 4 s and comes back when the pointer touches that screen edge. Resting the pointer on the Indicator for 300 ms slides out the Peek with the Session list (below). With the Claude Code hooks below added, Code sessions on this computer color the dots: orange while an Agent is Working (seen when you touch the edge; it never pops up for that), white with a 5 s Done card naming the Code session and previewing the reply's first sentences when it is Done, and blue when it Needs approval. Needs approval beats Done, Done beats Working. Each row of the Session list shows its Status in words beside a dot of the same colour, and a Done row previews the reply. A Done stays until you open that Code session in the Peek; hovering or clicking the Done card opens it. A Code session no hook reports (started before the hooks were added, or with them off) gets its Status from its transcript file: Working while its newest turn has no reply (for at most 30 minutes after its last line), then Done when the reply ends the turn.

## Claude Code hooks

Terminal-Sessions gets Code session Status from Claude Code [command hooks](https://code.claude.com/docs/en/hooks) that run Terminal-Sessions itself for a moment (the forwarder; [ADR 0003](docs/adr/0003-hooks-run-the-app-as-a-forwarder.md)). On first run a window lists exactly the entries it would add to your global Claude Code settings (`~/.claude/settings.json`, or `settings.json` in `CLAUDE_CONFIG_DIR` if you set it), says what they pass on, and asks:

- **Add hooks** merges them in. Your other hooks under the same events, and every other setting, stay as they are, and the file as it was before Terminal-Sessions first changed it is kept beside it as `settings.json.terminal-sessions-backup`. Adding them again changes nothing. While the switch is on, each start points the entries at wherever the app now is, and turns an earlier version's `http` hooks (to `http://127.0.0.1:47615/hooks`, or to `/hooks` on another loopback port with the `X-Claude-Bridge-Session` header) into these, in place: entries you deleted by hand stay deleted, and your own timeout and matcher stay. While it is off, or before you have answered, each start takes those `http` hooks out instead (nothing listens on their port any more, so any program could take it), adds nothing, and logs it. Another program's `http` hook is left alone.
- **Don't add** adds nothing (if any of Terminal-Sessions' entries are already there, an earlier version's included, it takes exactly those out), and the app works as before; Code sessions on this computer just don't color the dots. Closing the window or pressing Esc is the same as Don't add, so it isn't asked again; turn the hooks on later in Settings. Quitting the app while it is open isn't an answer: it asks again next start. Using the Settings switch while it is open answers it.
- Settings… in the tray has a **Code session Status** switch showing whether the entries are in the file now: off removes exactly these entries (an earlier version's too) and nothing else; on adds them (also back after you deleted them by hand). If a start can't bring them up to date, or take an earlier version's out, Settings says why, and the tray menu and tooltip say `Code session hooks: couldn’t update your Claude Code settings (see Settings)` until it is fixed.
- If the file isn't plain JSON (comments, trailing commas or a typo) or is read-only, nothing is written and the window or Settings says so.
- Before deleting the app, turn the switch off, or run it once with `--remove-hooks` (it removes the entries, forgets your answer so a reinstall asks again, and quits; exit code 1 with the reason if it couldn't): `npx electron . --remove-hooks` from a checkout. The packaged installers ([#11](https://github.com/Danie1Le/Terminal-Sessions/issues/11)) will run it on uninstall; until then, do it yourself, or Claude Code reports the hooks as failed once the app is gone. A running copy's Settings switch reads the file again when its window gains focus, so it shows Off after this.

The entries, for a packaged app on Windows (from a checkout, `command` is `node_modules\electron\dist\electron.exe` and `args` starts with the built `dist\main.js`; the consent window shows the exact ones). Each runs the program directly with its `args`, with no shell in between:

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "C:\\…\\Terminal-Sessions.exe", "args": ["--terminal-sessions-hook", "C:\\Users\\you\\AppData\\Roaming\\terminal-sessions\\hook-channel"], "timeout": 5 }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "…same…", "args": ["…same…"], "timeout": 5 }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "…same…", "args": ["…same…"], "timeout": 5 }] }],
    "StopFailure": [{ "hooks": [{ "type": "command", "command": "…same…", "args": ["…same…"], "timeout": 5 }] }],
    "Notification": [{ "matcher": "permission_prompt", "hooks": [{ "type": "command", "command": "…same…", "args": ["…same…"], "timeout": 5 }] }],
    "PostToolUse": [{ "hooks": [{ "type": "command", "command": "…same…", "args": ["…same…"], "timeout": 5 }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "…same…", "args": ["…same…"], "timeout": 5 }] }]
  }
}
```

- `UserPromptSubmit` → Working, `Stop` → Done (the card previews the reply's first sentences), `StopFailure` (a turn that ended on an API error, such as a rate limit) → Done with no reply line, `Notification` with `permission_prompt` → Needs approval. Claude Code sends this notification once an Approval has waited about 6 s.
- `PostToolUse` → Working again, so a Code session whose Approval you answered goes from blue back to orange once the tool has run. `SessionEnd` (exit, `/clear`, `/resume`) forgets the Code session, so a closed one no longer colors the dots, unless its Done is unread: that stays until it is opened.
- `SessionStart` (a Code session starting or opened again, as with `claude --resume`) marks it held by a process, so the Peek offers no reply to it until its `SessionEnd`. Earlier versions did not add this entry. When a version adds hook events your yes did not cover, the window opens again at start listing only those: **Add** adds just them (same backup, nothing else touched); **Not now**, closing it or quitting changes nothing and it asks again next start. Until SessionStart is in, the Peek offers no replies. Nothing is ever added without asking.
- Pressing Esc to interrupt the Agent fires no hook, so that Code session stays Working (orange on hover) until its next prompt, reply or end.
- A Code session that sends no hook for 30 minutes is forgotten, so one whose terminal was closed (no `SessionEnd`, e.g. while an Approval waited) stops coloring the dots.
- A Done stays white until you open that Code session in the Peek (or read its reply there as it finishes) or its next hook. A Done for a Code session the Session list doesn't hold (another config folder) is forgotten after 30 minutes, since it can't be opened. The app follows at most 64 Code sessions; past that it forgets the oldest one that isn't an unread Done the Session list holds (or, if all are, the oldest of those), and a hook whose `session_id` isn't 1 to 128 letters, digits, `-` or `_` is dropped.
- What leaves the forwarder: Claude Code hands each hook the whole event (your prompt, each tool's input and output, the reply). The forwarder keeps only the Code session's `session_id`, the event name and `source` (how a Code session started, sent with `SessionStart`), the notification type, the reply's first sentences, 240 characters at most, the Code session's title and the name of its folder (not its path), each cut to 500 characters. For a reply sent from the Peek it adds that send's random marker (`reply_marker`, from the environment the app started that `claude` with), so the app can tell the reply's own hooks from another process's. Nothing is logged.
- Where it goes: to the running app only. On macOS and Linux that is a Unix socket in a folder only your account can enter; on Windows a named pipe, whose default ACL lets other accounts read but not write. Each message is sealed (AES-256-GCM) with a key the app makes afresh at each start and keeps in `hook-channel` in its userData folder (`%APPDATA%\terminal-sessions` on Windows, `~/Library/Application Support/terminal-sessions` on macOS). Only your account can read it: on macOS and Linux the folder is yours with mode 0700 and the key 0600 (the forwarder sends nothing from a folder that isn't); on Windows the app gives the folder an ACL of its own at each start, before it writes the key, with what it inherits from your profile folder removed and your account alone granted, and doesn't open the channel if it can't. Quit deletes the key. Another account that takes the pipe's name gets only ciphertext, and the app drops anything not sealed with its key. A program running as you can still read the key and post a fake Status, as it could read your transcripts anyway; a fake `SessionStart` and `SessionEnd` would also offer the reply box for a session another process holds, and a reply there would fork its transcript. Such a program could run `claude` itself, so this adds little. Nothing listens on a network port, so Windows Firewall has nothing to ask about.
- The forwarder always exits with code 0 and prints nothing but `{}` of its own (Electron on Windows prints a newline first), which Claude Code reads as no decision and no context; nothing it receives is ever passed back to Claude Code. After Quit it finds no key and ends at once. After a crash the key stays until the next start replaces it, so a hook connects to the old pipe or socket: with nothing there it ends at once; if another account has taken the pipe's name it gets ciphertext, and the hook can wait up to 2 s. Those 2 s count from when the forwarder has started and read the hook's input. Each hook adds about 0.1 s (the app's executable starting; about 0.4 s cold).
- If the channel can't open (on Windows, also when the folder's ACL can't be set), the tray menu and tooltip say `Code session Status off: its hook channel couldn’t open` (the reason goes to the log).
- If an edit leaves the app's own `settings.json` unreadable (not a JSON object; an empty file counts as empty and is simply written), the app runs on the defaults and never writes over it, so nothing it holds is lost; choices made meanwhile last until quit, and are saved again once the file is fixed. The `hookPort` setting of earlier versions is no longer read.

## Session list

The Peek lists this computer's Code sessions, newest activity first: the title (your rename, else Claude's own title, else your first prompt), the Provider (Claude Code), the project folder and how long ago. Sessions started in the Claude desktop app, a terminal or VS Code all appear, since Claude Code keeps every session's transcript in its config folder (`~/.claude/projects`, or `CLAUDE_CONFIG_DIR` if set). A new session, or new lines in one, shows within about a second, with no restart.

The list shows what matters now: every Code session that is Working, Needs approval or Done (unread), however old, and any other with activity in the last 48 hours (exactly 48 h still counts). They are grouped under Needs you, Working and Last 48 hours, and the tabs **All · Needs you · Working** filter them, each with its count (Needs you = Needs approval + Done). A line under All says how many older sessions are hidden; nothing is deleted. A session you open keeps its row while the Peek stays open, even once read, and each count (the tabs' and the group headings') counts the rows shown, that row included, until the Peek closes. Closing the Peek goes back to the list and clears the search, so resting on the dots opens it on the normal list (a Done card still opens its Code session's Thread); no thread is read while it is closed. Search (Ctrl+F, Cmd+F on macOS) finds any session by its title or project, older ones included: a new search starts on All, a tab narrows it, Enter opens the first result, Esc clears it.

A Code session run in a terminal (`claude` or `claude -p`, as its transcript records) that no process holds any more (the app heard it open and then end, `SessionStart` then `SessionEnd`, while running with that hook; an end alone counts for nothing) can be replied to from its Thread: type in the box under it and press Enter (Shift+Enter for a new line). The app runs your own `claude`, the first on your PATH, else in its install folders (`~/.local/bin`, `~/.claude/local`, and off Windows `/opt/homebrew/bin`, `/usr/local/bin`), never through a shell, as `claude -p --resume <session id> --output-format stream-json --verbose` in the session's own project folder, with the reply on its standard input, so it runs on your account and settings and Claude Code adds it to the transcript itself. The answer streams in under the reply (Working…, then Done); one reply per session at a time. If it can't (no `claude` found, not signed in, it stops or gives no answer in 30 minutes, or the session is held), the box says why in a few words, in claude's own first line of error when the app doesn't know the error, and gives the reply back; that stays until you send again or leave the thread, and Send waits until the session is free. Once the reply's `claude` has exited, however it ended, the app counts the session free and not Working again, unless another process opened it meanwhile. A half-typed reply is kept per session until you send or clear it, and keeps the Peek open while it shows. Sessions run in the Claude desktop app or elsewhere, sessions some process still holds, and sessions no hook has reported keep the Open Claude button instead, since a second writer there would fork the session. The hooks can't tell two processes on one session apart: if the same session is open in two terminals, the first to exit makes it look free while the second still holds it; and a Claude Code started before the hook was added can open a session unheard.

**New session** at the foot of the Session list starts a Code session from the Peek. **Choose…** opens your system's folder dialog; the folder must be one on this computer that is there (not a network share (on Windows even through a mapped drive or a link; a share mounted as a local folder on macOS or Linux can't be told apart and is taken), nor a device path), and the next New session offers it again. Type the first message and press Enter or **Start session**. The app runs your own `claude`, found as for a reply, never through a shell, as `claude -p --session-id <a new random id> --output-format stream-json --verbose` in that folder, with the message on its standard input: one turn, as `claude -p` in a terminal there would run it. The session is listed as Working at once and its thread opens, the answer streaming under your message; when the turn ends no process holds it, so you continue it with a reply (with the `SessionStart` hook added). If it can't start (no folder, the folder gone, no `claude` found, not signed in, or `claude` stopping before it answered), the form says why and keeps your message, and nothing is listed. Claude Code writes your message to a transcript even when it then fails (signed out, say), so the app deletes that file, and logs its path: only the one named by the id it made for this start, in that folder's project folder, made and last written during this run, and holding no answer. Any other file stays, so if `claude` stops after it answered, the session stays listed with the reason in its thread, as for a reply.

Apart from a reply or a new session, which Claude Code itself writes, and the transcript a failed new session left with no answer (above), the Peek only reads those files: it never writes, renames or deletes them, draws their text as plain text and never logs it. Nothing from them leaves the computer: the Peek's page may load nothing but its own files. A reply or a new session is the one exception, made by your own `claude`: like `claude --resume` or `claude -p` in a terminal, it sends that session's conversation to Claude Code's API on your account; the app itself sends nothing. A large transcript is read only at its start and end, lines it can't parse (such as one Claude Code is still writing) and entry types it doesn't know are skipped, and a file it can't read at all lists as `Untitled session` with a short note. See [ADR 0002](docs/adr/0002-peek-is-our-own-ui-over-local-agent-data.md).

Earlier versions embedded claude.ai in the Peek and kept its sign-in in `Partitions/claude` in the app's userData folder; each start deletes that folder (a link there is removed, never followed) and logs it.

## Hotkey

Ctrl+Shift+Space (Cmd+Shift+Space on macOS) opens the Peek from any app with the keyboard in it: Tab moves to the tabs (left and right arrows switch them), then into the list, where the arrow keys move through it. Press it again, or Esc, to close it; keyboard focus goes back to the app you were in. Clicking away from a Peek the hotkey opened closes it like the mouse leaving does. On a Peek the mouse opened, the hotkey focuses it instead of closing it.

Why this chord: neither OS assigns it (Windows reserves Win+… and Alt+Space, macOS Cmd+Space and Ctrl+Space; launchers and Claude's own quick entry use Alt/Option+Space); it has no Ctrl+Alt, which many Windows keyboard layouts read as AltGr for typing characters; and Space sits in the same place on every layout. Some apps use it inside themselves (VS Code's parameter hints, Word's non-breaking space); if it gets in your way, change it.

Change it from the tray: Settings… opens a small window; click the field and press the new chord (it needs Ctrl, Alt or Win/Cmd, and on Windows not Ctrl+Alt alone, which is AltGr). On Windows a letter or symbol key is saved as your layout labels it (AZERTY's A is A); on macOS by its position, as macOS reads shortcuts. It is used and saved (`hotkey` in `settings.json`) only if the OS gives it to the app; if another app holds it, the window says so and the old one stays. If the hotkey can't be had at start, the app runs without one and the tray menu and tooltip say `Hotkey off: … is in use by another app`.

## Theme

Settings… also has a Theme choice: Ink ledger (the default), Framed sheet or Terminal dark, each tile previewing its colours and type, the chosen one checked. A pick applies at once to the Peek, the Done card and Settings, with no restart, and is saved as `theme` in `settings.json`; a value there that isn't one of the three reads as Ink ledger. The Indicator's dots and the Status colours stay the same in every Theme. The fonts are bundled in `assets/fonts` (each family's own release files and licence, listed in `assets/fonts/SOURCES.md`), so nothing loads from the web.

## Run

Requires Node 22.

```sh
npm install
npm start
```

## Test

```sh
npm run typecheck   # TypeScript, no emit
npm test            # unit tests (the Overlay state machine, the Providers, the Session list's rules, Themes and fonts, the hooks and their channel); runs in CI
npm run test:smoke  # builds, launches the real app and checks the Indicator and Peek windows; needs a display; runs on the fixture Claude config folder (`test/fixtures/claude-config`) with a fake `claude` first on PATH, so no network and no tokens; it logs every request the run makes and checks none went to claude.ai or anthropic.com
npx vitest run --project smoke -t "^Themes \(#59\) "  # one describe alone (after npm run build): each passes on its own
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
- Clicking into the Peek focuses it; the Peek turns fully opaque while hovered or focused.
- Moving the mouse out of the Peek closes it.
- The Peek lists your Code sessions from this computer, with title, Claude Code, project and age; start a new one in a terminal and it appears within a second or two.
- After the Peek closes, by any route (including Alt+F4 / Cmd+W, which hide it like Esc), resting on the dots opens it again, on the list even if a thread was open.
- When the Peek closes, keyboard focus goes back to the app you were in.

With the hooks set up, in a Code session on this computer:

- Send a prompt, then touch the screen edge: the dots are orange and pulse gently (with reduced motion on, they hold still, every other dot dimmed); they did not pop up on their own.
- When the reply finishes, the Indicator comes back by itself with white dots and a Done card beside it naming the Code session and previewing the reply in up to 3 lines; both hide after about 5 s. Click the card: the Peek opens on that Code session's thread, and its row no longer says Done.
- Ask for something that needs an Approval and wait about 6 s: the Indicator comes back in blue, for about 4 s. Allow it: once the tool has run, touching the edge shows orange again.
- Exit that Code session (or `/clear` it): its color no longer shows.
- With two Code sessions, one waiting on an Approval and one Done, the dots are blue.
- Quit the app and send a prompt: the Code session carries on as usual, with no delay and no hook error. Start the app again: the next prompt colors the dots.
- When a reply finishes, rest the pointer on its card: the Peek opens on that Code session's thread, which reads its Done. Move away: the Peek closes, the Indicator hides after about 4 s, and touching the edge shows the dots without white; resting on them opens the Peek on the list, not the thread.

The hotkey (#5), by hand:

- In another app, press Ctrl+Shift+Space (Cmd+Shift+Space): the Peek slides out focused; Tab moves into the list. Press it again: it closes and you are typing in the app you came from. Same with Esc.
- Open it with the hotkey, then click another app: it closes.
- Tray ▸ Settings… ▸ click the field ▸ press e.g. Ctrl+Alt+Shift+K: it shows `Saved`, the new chord works and the old one no longer does; it survives a restart.
- On a non-US layout (e.g. French AZERTY), record Ctrl+Shift+A: Settings shows Ctrl+Shift+A and the key labelled A fires it.
- Click the field, then have another app take the current chord before pressing Esc: the window and tray say the hotkey is off.
- Choose a chord another app holds (or run a second copy with `--user-data-dir=<temp folder>`): the window says it is in use and the old chord keeps working. Start the app while another app holds its chord: the tray menu and tooltip say `Hotkey off: …`.
- macOS: check that closing the Peek gives focus back to the app you were in (not verified yet; Windows does this on its own).

The Theme (#59), by hand:

- Tray ▸ Settings… ▸ Terminal dark: the Peek, the Done card and Settings switch at once, and stay switched after a restart.
- Windows: turn on a contrast theme (Settings ▸ Accessibility ▸ Contrast themes): the chosen Theme's tile still stands out, with a heavier edge and a check.

## Layout

- `src/overlay/` the Overlay state machine: pure, events in, view model out, injected clock. Unit tests sit beside each module they test (`*.test.ts`).
- `src/main/` Electron main process: tray, Indicator, Peek and Settings windows, the global hotkey (`hotkey.ts`), the Claude Code hook forwarder (`hook-forwarder.ts`), channel (`hook-channel.ts`) and adapter (`hook-adapter.ts`), Open Claude's one fixed link (`claude-app.ts`), cursor hit-testing (`pointer-regions.ts`), wiring the state machine to timers and IPC.
- `src/providers/` the Provider seam (`provider.ts`) and the Claude Code Provider, which reads its transcript files.
- `src/shared/` what the main process and the pages share: the IPC contract (`ipc.ts`), the Theme ids (`themes.ts`), the session-id rule (`session-id.ts`), and two small checks (`is-object.ts`, `folder-name.ts`).
- `src/renderer/` the Indicator page, the Peek's Session list, the Settings page; the list's 48-hour rule and counts (`listing.ts`) and the Done-read rule (`list-state.ts`), which live here on the wall clock, beside what they draw (#60); `status-dot.css` (every Status dot beside words), `tokens.css` (the design tokens every overlay surface shares) and `themes.css` (the three Themes' tokens for the Peek, the Done card and Settings; their fonts are bundled in `assets/fonts`, each with its upstream licence; `SOURCES.md` there says where each came from).
- `test/smoke/` the one end-to-end test that launches the app.
- `test/fixtures/` the pretend Claude: a fixture Claude config folder and a fake `claude` program.
