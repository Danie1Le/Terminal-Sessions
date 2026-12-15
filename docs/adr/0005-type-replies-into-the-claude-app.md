---
status: accepted
---

# Replies to sessions the Claude app runs are typed into the app

A Reply goes through the unmodified `claude` program (ADR 0002) only once its Code session is Released. A Code session the Claude desktop app runs never is: the app keeps one `claude` process per session it has opened and stops none while idle, and a `claude -p --resume` beside that process forks the session, so the app never shows the reply (research 0003, "Desktop-app-run sessions: replies"). So on Windows the Peek types the Reply into the app's own message box, as the user would: `src/main/app-typing.ts` finds the session's title in the app's own records, opens that session from the app's sidebar with Windows UI Automation, checks the box is empty, types the text as keystrokes and presses Enter. One reply is typed at a time across all sessions, as the app has one window.

## Considered Options

- **`claude -p --resume` beside the app**: the session forks; the app keeps its own branch and never shows the reply.
- **Setting the box's text through UI Automation's ValuePattern**: the text shows in the box but fires no input event, so the app's editor never sends it.
- **Waiting until the app lets go of the session**: it doesn't while it runs, so the Peek could never reply.

## Consequences

- The app's window takes the focus for the few seconds the reply is typed, then gives it back; a minimized app is minimized again. This happens however the typing ends.
- Windows only, through the app's accessibility tree, which its updates can change. macOS sessions the app runs show Open Claude, as before.
- It refuses whenever it is unsure where the text would go: the app isn't open, the title is shared or missing (in the records or the sidebar), no heading outside the sidebar shows the title after the click, or the box holds the user's own draft. It types in short chunks and checks before each, and just before Enter, that the app's box still has the focus; if another window takes it, it stops at once and says part of the reply may be in that window. Anything that fails after Enter says the reply may have been sent, so the user checks before sending again.
- The app is left showing the session the reply went to: UI Automation can't tell which sidebar entry was open before (the entry's current state isn't exposed), and switching back would hide the reply the user just sent.
- Keystrokes go to the window in front, so the smoke tests type into a stand-in app (`test/fixtures/fake-chat-app`), never the real Claude app, and need the desktop left alone while they run.
