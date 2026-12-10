# Checklist

Every user-facing behaviour, one item each, with how to check it by hand. Run it before a release,
on Windows 11 and on a Mac. The **Result** column is the last run; the run's screenshots are not
kept in the repo.

Last run: 2026-12-10, Windows 11 Home (26300), 1024×720 work area, from a checkout of #11 part 3.
Items marked *scripted* were driven with Playwright against the app (`menu-entry.cjs`), with a
temporary userData folder, `CLAUDE_CONFIG_DIR` and `CODEX_HOME` holding copies of `test/fixtures`,
the fake `claude` on `PATH`, and real OS key presses and mouse moves where the item says so. The
installer items ran the built `Terminal-Sessions-0.1.0-win-x64.exe` for real.

Totals for the last run: **46 pass, 0 fail, 17 needs Daniel**.

## First run and hooks

| # | Behaviour | How to check | Result |
| --- | --- | --- | --- |
| H1 | First run asks about the hooks, listing the exact entries and the file | Start with an empty userData folder. A window lists the eight hook entries and names `settings.json` in the Claude Code config folder. | Pass, scripted |
| H2 | **Don't add** writes nothing; the app runs; not asked again | Click Don't add. The Claude Code settings file is unchanged, the Indicator appears, and a restart doesn't ask. | Pass, scripted |
| H3 | Settings shows the hooks Off, and the switch adds them | Tray ▸ Settings…; Code session Status reads Off. Turn it on: the file now holds the eight events, each running the app with `--terminal-sessions-hook`. | Pass, scripted |
| H4 | `--remove-hooks` takes exactly our entries out and forgets the answer | With the hooks on, run the app with `--remove-hooks`: exit 0, our entries gone, other settings kept, `claudeHooks` gone from the app's `settings.json`. Click back into Settings: the switch reads Off. | Pass, scripted (the page's focus event; a scripted window focus doesn't fire it when the window already has focus) |

## Indicator and Peek

| # | Behaviour | How to check | Result |
| --- | --- | --- | --- |
| I1 | The Indicator sits at the right edge, centred in the work area | Fresh install: the dots are on the right edge, halfway down. | Pass, scripted |
| I2 | It hides about 4 s after start; the edge brings it back; it hides ~4 s after leaving | Watch it go; touch the right edge; move away and time it. | Pass, scripted (3.9 s) |
| I3 | A quick pass over the dots doesn't open the Peek; resting ~300 ms does, without taking focus | Sweep across the dots, then rest on them while typing in another app: the Peek opens and your typing still goes to that app. | Pass, scripted |
| P1 | The Peek turns fully opaque while hovered | Rest the pointer in the Peek. | Pass, scripted |
| P2 | Moving out closes the Peek; resting on the dots opens it again on the list | | Pass, scripted |
| P3 | Alt+F4 hides the Peek rather than destroying it | Open it by the hotkey, press Alt+F4, open it again. | Pass, scripted |
| R1 | The real mouse on the edge, then resting on the dots, opens the Peek and the app in front keeps focus | Use the mouse, not a script. | Pass, scripted with real OS mouse moves |

## Session list and Threads

| # | Behaviour | How to check | Result |
| --- | --- | --- | --- |
| L1 | The Peek lists Code sessions newest first: title, Provider, project, age | Open the Peek. | Pass, scripted |
| L2 | A new Code session's transcript shows up within a second or two, with no restart | Run `claude` in a terminal; watch the list. | Pass, scripted (0.9 s) |
| L3 | The tabs All / Needs you / Working filter the list, each with its count | | Pass, scripted |
| L4 | Ctrl+F searches every Code session by title or project, older ones too; Esc clears it | | Pass, scripted |
| L5 | Codex threads are listed, marked CX, and open read-only | Open a CX row: no composer, no Open Claude. | Pass, scripted |
| T1 | Opening a Code session shows its Thread; Back returns; Esc steps back, then closes | | Pass, scripted |

## Status and the Done card

| # | Behaviour | How to check | Result |
| --- | --- | --- | --- |
| S1 | Stop: white dots and a Done card naming the Code session with the reply preview, gone after ~5 s | Let `claude` finish a reply. | Pass, scripted (5.0 s) |
| S2 | Clicking the Done card opens its Thread, which reads the Done | | Pass, scripted |
| S3 | UserPromptSubmit → orange (Working); Claude Code's `permission_prompt` Notification → blue (Needs approval) beats it; PostToolUse → orange; SessionEnd forgets it | Send a prompt, then one that needs an Approval, answer it, then `/exit`. | Pass, scripted |
| S4 | A junk message on the hook channel changes nothing and crashes nothing | | Pass, scripted |

## Hotkey

| # | Behaviour | How to check | Result |
| --- | --- | --- | --- |
| K1 | Ctrl+Shift+Space opens the Peek focused; again closes it and gives focus back | Type in Notepad, press the chord, Tab into the list, press it again, keep typing: the text lands in Notepad. | Pass for an ordinary window in front (scripted, OS key events, a window of our own). Not shown with the Claude app in front: there the hidden Peek still read as the foreground window afterwards; see D1. |
| K2 | Esc closes a Peek the hotkey opened | | Pass, scripted |
| K3 | Settings records a new hotkey; the new chord works and the old one doesn't | Tray ▸ Settings…, click the field, press Ctrl+Alt+Shift+K. | Pass, scripted |

## Tray, windows and display

| # | Behaviour | How to check | Result |
| --- | --- | --- | --- |
| B1 | No taskbar entry and nothing in Alt-Tab | Open the Peek, press Alt-Tab. | Pass, scripted (both windows are tool windows) |
| B2 | A second copy quits at once, leaving one Indicator | Start the app twice. | Pass, scripted (0.14 s) |
| B3 | Tray menu: Position, Launch at login, Settings…, Quit Terminal-Sessions | Right-click the tray icon. | Pass, scripted |
| B4 | Position ▸ Left moves the Indicator and the Peek opens to its right; Right moves it back; saved | | Pass, scripted |
| B5 | Launch at login toggles the saved choice; a development build never registers | Toggle it from a checkout; the `Run` key under `HKCU\…\CurrentVersion` doesn't change. | Pass, scripted |
| B6 | A display change keeps the overlay on the chosen edge | | Pass, scripted (emulated metrics change); see D9 for a real one |
| Q1 | Quit closes the app and frees the hotkey; a restart keeps the edge, Theme and hotkey | | Pass, scripted |

## Reply, Approval, New session, Open Claude

| # | Behaviour | How to check | Result |
| --- | --- | --- | --- |
| G1 | Reply from the Peek to a Code session run in a terminal that no process holds: Working, then Done | Run `claude` in a terminal, exit, then reply from its Thread. | Pass, scripted with the fake `claude` |
| G2 | The Approval of a Code session run in a terminal shows in the Peek; Allow answers the hook | Ask `claude` to run `npm test`; answer in the Peek with Always. The rule `Bash(npm test)` lands in the project's local settings. | Pass, scripted |
| G3 | New session from the Peek: listed as Working, streams, then Done | New session ▸ Choose… a folder ▸ send a prompt. | Pass, scripted (folder dialog stubbed) |
| G4 | Open Claude on a Code session from the desktop app opens `claude://code/new` | | Pass, scripted (the link was caught, not opened); see D11 |

## Theme

| # | Behaviour | How to check | Result |
| --- | --- | --- | --- |
| M1 | A Theme applies at once to the Peek, the Done card and Settings, and is saved | Tray ▸ Settings…, pick Terminal dark. | Pass, scripted |

## Safety

| # | Behaviour | How to check | Result |
| --- | --- | --- | --- |
| N1 | The app makes no network requests | Watch the app's requests while using it. | Pass, scripted |
| X1 | The real Claude Code settings file is never touched by a test run | Hash it before and after. | Pass, scripted |

## Windows installer

| # | Behaviour | How to check | Result |
| --- | --- | --- | --- |
| W1 | `npm run dist:win` builds `release/Terminal-Sessions-<version>-win-x64.exe` | | Pass (117 MiB) |
| W2 | It installs for this account only, with no administrator prompt | Run it: no UAC prompt; the app lands in `%LOCALAPPDATA%\Programs\terminal-sessions` with Start menu and desktop shortcuts. | Pass (silent install) |
| W3 | The installed app runs, and its start points the hook entries at the installed exe | Start it with the hooks on. | Pass (with a temp userData set to `launchAtLogin: false`, so the test registered no login item) |
| W4 | The hook command runs from the installed path | Pipe `{}` into `Terminal-Sessions.exe --terminal-sessions-hook <folder>`: it prints `{}` and exits 0. | Pass (~80 ms) |
| W5 | Uninstalling runs `--remove-hooks` | Settings ▸ Apps ▸ Terminal-Sessions ▸ Uninstall. Our entries are gone from the Claude Code settings file; your other settings stay. | Pass (silent uninstall) |
| W6 | Uninstalling leaves nothing behind but userData | The install folder, shortcuts, uninstall key, `%LOCALAPPDATA%\terminal-sessions-updater` and the login item (Task Manager ▸ Startup apps) are gone. | Pass; the login-item step ran against a registry key of its own, since the test registers none (D6 checks it for real) |
| W7 | Installing and uninstalling never touches login items | The `Run` key, `StartupApproved` and the Startup folders are as before. | Pass |
| W8 | The packaged apps start on CI | The Installers workflow runs each built app as the forwarder; on macOS it also checks the ad-hoc signature and `LSUIElement`. | Pass |

## Needs Daniel

These need a person, a real keyboard, the Claude app or a Mac. Each says exactly what to do.

| # | Behaviour | Steps |
| --- | --- | --- |
| D1 | Hotkey with a real keyboard, from the Claude app | With the Claude desktop app in front and its message box focused, press Ctrl+Shift+Space, Tab into the list, press Ctrl+Shift+Space again, and type a word. It should land in Claude's box. Scripted, focus came back to an ordinary window but not to the Claude app, so this may be a bug; synthetic key events meet Windows' foreground rules differently from a real keyboard. |
| D2 | A real Ctrl-C | Start a reply from the Peek; while it is Working, press Ctrl-C in the terminal that ran `npm start`. The app quits without leaving a `claude` child (Task Manager) and starts clean next time. |
| D3 | Windows contrast themes | Settings ▸ Accessibility ▸ Contrast themes ▸ Night sky. The dots, the Peek and Settings stay readable, and the Peek is opaque. |
| D4 | AZERTY | Add the French keyboard, switch to it, record Ctrl+Shift+A in Settings: it saves as A and works. |
| D5 | SmartScreen on a downloaded installer | Download the Windows artifact from the Installers workflow, run it: "Windows protected your PC" ▸ More info ▸ Run anyway installs it. |
| D6 | Launch at login on an installed build | Install, start once, sign out and in: the Indicator appears. Tray ▸ Launch at login off, sign out and in: it doesn't. Turn it on again, uninstall: Task Manager ▸ Startup apps no longer lists Terminal-Sessions. |
| D7 | macOS look | On a Mac, open the Peek over a busy window: it is slightly see-through (92 %), with no blur, since the app draws none on either OS. With Reduce transparency on, it is opaque. Say whether macOS should blur what is behind it (vibrancy): that would be new work. |
| D8 | macOS hotkey focus | In TextEdit, press Cmd+Shift+Space: the Peek takes keyboard focus (Tab moves into the list). Press it again and type: the text lands in TextEdit. The app takes focus with `app.focus({ steal: true })` and hands it back with `app.hide()` then `app.show()` (#144). |
| D9 | Real dock and undock | With the Indicator on the right, plug in or unplug a monitor: the dots stay on the right edge of the primary display. |
| D10 | Visible on every Space and over full-screen apps (macOS) | Make a second Space and a full-screen app: the edge still brings the Indicator back on each, and the Peek opens there. Both windows call `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })` (#144); macOS CI checks the flag, not the look. |
| D11 | Open Claude opens the Claude app | On a desktop-app session, click Open Claude: the Claude app comes forward on a new Code session. |
| D12 | `CLAUDE_CONFIG_DIR` from Finder | With `CLAUDE_CONFIG_DIR` exported in your shell profile, start the app from Finder. Expected today: it doesn't see the variable (an app started from Finder, the Dock or at login doesn't inherit the shell's environment), so it lists and hooks `~/.claude`, and Settings names `~/.claude/settings.json` while `claude` in Terminal reads the other folder. If so, rule: read the variable from a login shell, or show the target file more prominently in the consent window and Settings. |
| D13 | No Dock icon (macOS) | Start the installed app: no Dock icon and nothing in Cmd-Tab, only the menu-bar icon. |
| D14 | Gatekeeper | Download the macOS artifact, open the dmg, drag to Applications, open: refused. Right-click ▸ Open ▸ Open (macOS 15: Privacy & Security ▸ Open Anyway) starts it. |
| D15 | macOS uninstall | With the hooks on, run `/Applications/Terminal-Sessions.app/Contents/MacOS/Terminal-Sessions --remove-hooks`: exit 0, our entries gone from `~/.claude/settings.json`. Quit, drag to the Trash. |
| D16 | macOS hotkey taken by another app | macOS gives a chord to every app that registers it, so Settings can't say it is in use (the smoke test is skipped on macOS). Check that Cmd+Shift+Space works, and note what happens if another app also uses it. |
| D17 | The whole list above, on a Mac | Run the scripted items by hand on macOS: the CI smoke suite covers them headless, not with a real pointer. |
