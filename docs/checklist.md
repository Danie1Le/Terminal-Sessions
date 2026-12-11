# Checklist

Every user-facing behaviour, one item each, with how to check it by hand. Run it before a release,
on Windows 11 and on a Mac. The **Result** column is the last run; the run's screenshots are not
kept in the repo.

Last run: 2026-12-10, Windows 11 Home (26300), 1024×720 work area, from a checkout of #11 part 3.
Items marked *scripted* were driven with Playwright against the app (`menu-entry.cjs`), with a
temporary userData folder, `CLAUDE_CONFIG_DIR` and `CODEX_HOME` holding copies of `test/fixtures`,
the fake `claude` on `PATH`, and real OS key presses and mouse moves where the item says so. The
installer items ran the built `Terminal-Sessions-0.1.0-win-x64.exe` for real.

Totals for the last run: **47 pass, 0 fail, 21 needs Daniel** (K1 and D1–D20, tracked in #147).

Out of scope: #11's "sign-in persists". The Peek no longer embeds claude.ai (#54, ADR 0002), so there is no sign-in to keep.

## First run and hooks

| # | Behaviour | How to check | Result |
| --- | --- | --- | --- |
| H1 | First run asks about the hooks, listing the exact entries and the file | Start with an empty userData folder. A window lists the eight hook entries and names `settings.json` in the Claude Code config folder. | Pass, scripted |
| H2 | **Don't add** writes nothing; the app runs; not asked again | Click Don't add. The Claude Code settings file is unchanged, the Indicator appears, and a restart doesn't ask. | Pass, scripted |
| H3 | Settings shows the hooks Off, and the switch adds them | Tray ▸ Settings…; Code session Status reads Off. Turn it on: the file now holds the eight events, each running the app with `--terminal-sessions-hook`. | Pass, scripted |
| H4 | `--remove-hooks` takes exactly our entries out and forgets the answer | With the hooks on, run the app with `--remove-hooks`: exit 0, our entries gone, other settings kept, `claudeHooks` gone from the app's `settings.json`. Click back into Settings: the switch reads Off. Also (#161) it saves `launchAtLogin` as `false` and unregisters the login item. | Pass, scripted for the hooks part (the page's focus event; a scripted window focus doesn't fire it when the window already has focus). The login-item part (#161) is unit-tested with a fake host only; the real unregister is checked on an installed build (D18 on Windows, D15 on a Mac) |

## Indicator and Peek

| # | Behaviour | How to check | Result |
| --- | --- | --- | --- |
| I1 | The Indicator sits at the right edge, centred in the work area | Fresh install: the dots are on the right edge, halfway down. | Pass, scripted |
| I2 | It hides about 4 s after start; the edge brings it back; it hides ~1.5 s after leaving | Watch it go; touch the right edge; move away and time it. | Pass, unit-tested (1.5 s after leaving); re-time on a real screen |
| I3 | A quick pass over the dots doesn't open the Peek; resting ~300 ms does, without taking focus | Sweep across the dots, then rest on them while typing in another app: the Peek opens and your typing still goes to that app. | Pass, scripted with the app's test pointer; the foreground window stayed the same |
| P1 | The Peek turns fully opaque while hovered | Rest the pointer in the Peek. | Pass, scripted |
| P2 | Moving out closes the Peek; resting on the dots opens it again on the list | | Pass, scripted |
| P3 | Alt+F4 hides the Peek rather than destroying it | Open it by the hotkey, press Alt+F4, open it again. | Pass, scripted |
| R1 | The OS pointer on the edge, then resting on the dots, opens the Peek and the app in front keeps focus | Move the pointer itself (not the app's test pointer) to the edge, then onto the dots. | Pass, scripted with OS pointer moves (`SetCursorPos`) |
| C1 | Clicks away from the dots go through the Indicator's window to the app underneath | Put a window under the right edge and click near the top of the edge, away from the dots: that window gets the click. | Pass on Windows, scripted with a real OS click on a window of our own; macOS: M9 |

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
| K1 | Ctrl+Shift+Space opens the Peek focused; again closes it and gives focus back | Type in Notepad, press the chord, Tab into the list, press it again, keep typing: the text lands in Notepad. | Needs Daniel (possible bug). Scripted with OS key events, focus came back to a window of our own, but with the Claude app in front the hidden Peek still read as the foreground window afterwards. D1 checks it with a real keyboard; if it fails there, it is a bug. |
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
| G3 | New session from the Peek: listed as Working, streams, then Done | New session ▸ Choose… a folder ▸ send a prompt. | Pass, scripted: the script answered the folder dialog in place of the OS one |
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
| W5 | Uninstalling runs `--remove-hooks` | Run `Uninstall Terminal-Sessions.exe /S` (Settings ▸ Apps runs the same silent uninstall after its prompt). Our entries are gone from the Claude Code settings file; your other settings stay. | Pass (silent uninstall); through Settings ▸ Apps: D18 |
| W6 | Uninstalling leaves nothing behind but userData | The install folder, shortcuts, uninstall key, `%LOCALAPPDATA%\terminal-sessions-updater` and the login item (Task Manager ▸ Startup apps) are gone. | Pass; the login-item step ran against a registry key of its own, since the test registers none (D6 checks it for real) |
| W7 | A silent install and uninstall never touch login items | The `Run` key, `StartupApproved` and the Startup folders are as before. A double-click install starts the app, whose first start registers the login item (D6). | Pass |
| W8 | The packaged apps start on CI | The Installers workflow runs each built app as the hook forwarder, then starts it for real in temp folders and checks it still runs 10 s later; on macOS it also checks the ad-hoc signature and `LSUIElement`. Only the arm64 macOS app runs there. | Pass |
| W9 | A hook removal that fails on uninstall is logged | Put a trailing comma in the Claude Code `settings.json`, then uninstall. The one-click uninstaller is silent, so it shows nothing: the file is left as it was, and `%TEMP%\Terminal-Sessions-uninstall.log` says why. | Pass (silent uninstall, temp `CLAUDE_CONFIG_DIR`) |

## macOS

Checked by hand on an Apple Silicon Mac at aec465d, with temp user data and config folders. The automated suite also passed there: unit 1270, smoke 165 (6 skipped).

| # | Behaviour | How to check | Result |
| --- | --- | --- | --- |
| M1 | Tray menu | Click the menu-bar icon: Position ▸ Left/Right, Launch at login, Settings…, Quit. Left and Right move the Indicator. | Pass (Quit and Launch at login not clicked) |
| M2 | Settings window | Open it from the tray: Hotkey, Code session and Codex status, Theme (applies at once). | Pass (hook switches and hotkey change not pressed) |
| M3 | Done card | A session finishes: the card shows the folder, Done, the reply preview and Open. | Pass |
| M4 | Needs approval, Allow and Deny | A `PermissionRequest` turns the dots blue and the Thread shows Deny, Always in this project and Allow with the timer. Deny and Allow return the matching hook decision. | Pass (Always in this project not clicked) |
| M5 | Hides about 1.5 s after leaving | Move the pointer off the edge. | Pass (still up at 0.5 s, gone by about 2 s) |
| M6 | Hotkey focus (was D8) | In TextEdit, Cmd+Shift+Space, Tab into the list, Cmd+Shift+Space again and type: the text lands in TextEdit. With Settings focused first, focus goes back to Settings. | Pass (once, the first press right after a click did nothing; not seen again in 4 tries) |
| M7 | Over full-screen apps (was D10) | With a full-screen app on the current Space, the edge brings the Indicator back and the Peek opens over it. | Pass (a second Space not tried) |
| M8 | No Dock icon (was D13) | Start the packaged app (`electron-builder --mac --dir --arm64`): no Dock icon, only the menu-bar item. | Pass (`LSUIElement`; Cmd-Tab not looked at) |
| M9 | Click-through (was D19) | A window under the right edge gets a click near the top of the edge, away from the dots. | Pass |
| M10 | Dock change with the Peek open (D20, Mac half) | Start and quit an app with a Dock icon while the pointer is on the Peek: it stays open and in place. | Pass |

A packaged app registers launch at login on its first start, even with temp user data: after a test, check System Settings ▸ General ▸ Login Items.

## Needs Daniel

These need a person, a real keyboard, the Claude app or a Mac. Each says exactly what to do.

| # | Behaviour | Steps |
| --- | --- | --- |
| D1 | Hotkey with a real keyboard, from the Claude app | With the Claude desktop app in front and its message box focused, press Ctrl+Shift+Space, Tab into the list, press Ctrl+Shift+Space again, and type a word. It should land in Claude's box. This settles K1. Scripted, focus came back to an ordinary window but not to the Claude app, so this may be a bug; synthetic key events meet Windows' foreground rules differently from a real keyboard. |
| D2 | A real Ctrl-C | Start a reply from the Peek; while it is Working, press Ctrl-C in the terminal that ran `npm start`. The app quits without leaving a `claude` child (Task Manager) and starts clean next time. |
| D3 | Windows contrast themes | Settings ▸ Accessibility ▸ Contrast themes ▸ Night sky. The dots, the Peek and Settings stay readable, and the Peek is opaque. |
| D4 | AZERTY | Add the French keyboard, switch to it, record Ctrl+Shift+A in Settings: it saves as A and works. |
| D5 | SmartScreen on a downloaded installer | Download the Windows artifact from the Installers workflow, run it: "Windows protected your PC" ▸ More info ▸ Run anyway installs it. |
| D6 | Launch at login on an installed build | Install, start once, sign out and in: the Indicator appears. Tray ▸ Launch at login off, sign out and in: it doesn't. Turn it on again, uninstall: Task Manager ▸ Startup apps no longer lists Terminal-Sessions. |
| D7 | macOS blur behind the Peek (#160) | On a Mac with Reduce transparency and Increase contrast off, open the Peek over a busy, colourful window (Maps): the window behind shows through blurred, clearly at the frame (57 % of its colour) and faintly through the sheet (85 %), the same whether the pointer is on the Peek or not, and it stays blurred when another app is active. The blur (HUD material) is dark in Terminal dark and light in Ink ledger and Framed sheet (Settings ▸ Theme), with the system in light mode and in dark mode, and switches at once on a pick. In each Theme, the sheet's text reads clearly over a black and a white window behind; the top bar's dim label may read faint over extreme ones (accepted). The material's range in themes.test.ts was measured on macOS 27 arm64 from screenshot pixels (Digital Color Meter can't see vibrancy): re-measure after a macOS update. With Reduce transparency or Increase contrast on, the Peek is opaque. Settings follows the Theme's light or dark; the tray menu and the consent window don't (seen on a Mac, readable). The Indicator's dots look as before. |
| D9 | Real dock and undock | With the Indicator on the right, plug in or unplug a monitor: the dots stay on the right edge of the primary display. |
| D11 | Open Claude opens the Claude app | On a desktop-app session, click Open Claude: the Claude app comes forward on a new Code session. |
| D12 | `CLAUDE_CONFIG_DIR` from Finder | With `CLAUDE_CONFIG_DIR` exported in your shell profile, start the app from Finder. Expected today: it doesn't see the variable (an app started from Finder, the Dock or at login doesn't inherit the shell's environment), so it lists and hooks `~/.claude`, and Settings names `~/.claude/settings.json` while `claude` in Terminal reads the other folder. If so, rule: read the variable from a login shell, or show the target file more prominently in the consent window and Settings. |
| D14 | Gatekeeper | Download the macOS artifact, open the dmg, drag to Applications, open: refused. Right-click ▸ Open ▸ Open (macOS 15: Privacy & Security ▸ Open Anyway) starts it. |
| D15 | macOS uninstall | With the hooks on, run `/Applications/Terminal-Sessions.app/Contents/MacOS/Terminal-Sessions --remove-hooks`: exit 0, our entries gone from `~/.claude/settings.json`, Launch at login off (the tray checkbox reads unchecked after a restart, System Settings ▸ General ▸ Login Items no longer lists the app; #161). Quit, drag to the Trash. |
| D16 | macOS hotkey taken by another app | macOS gives a chord to every app that registers it, so Settings can't say it is in use (the smoke test is skipped on macOS). Check that Cmd+Shift+Space works, and note what happens if another app also uses it. Cmd+Shift+Space works on a Mac (M6); another app using it is not tested yet. |
| D18 | Uninstall from Settings ▸ Apps | Install by double-click (it starts the app), turn the hooks on in Settings, then Settings ▸ Apps ▸ Terminal-Sessions ▸ Uninstall and confirm. Our entries are gone from `~/.claude/settings.json`, and Task Manager ▸ Startup apps no longer lists Terminal-Sessions. |
| D20 | Moving the taskbar or Dock with the Peek open keeps it open (#155) | With the Indicator on the right, open the Peek and keep the pointer on it. Windows: Settings ▸ Personalization ▸ Taskbar ▸ Taskbar behaviors, turn Automatically hide the taskbar on and off (or drag an unlocked taskbar to another side). Mac: resize the Dock, or start and quit an app with a Dock icon. The Peek and the dots move in place to fit the new work area and the Peek stays open; it closes only if that move takes it out from under the pointer. Smoke emulates this with a `['workArea']` event; a real taskbar move is not scripted, since it changes the computer's settings. The Mac half passed (M10). |
