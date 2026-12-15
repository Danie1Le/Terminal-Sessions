# Terminal-Sessions

A small always-available overlay for following and replying to this computer's Code sessions, across LLM tools, without switching to each tool's own app.

## Language

### Conversations

**Chat**:
A regular Claude conversation, the same one that appears in the claude.ai website and the Claude desktop app alike. Not shown in the Peek yet, so it has no Thread.
_Avoid_: session

**Code session**:
A Claude Code conversation, the kind listed under "Code" in the Claude desktop app, or another Provider's like it, such as a Codex thread. It runs on a Host.
_Avoid_: session (alone), terminal, task, thread (Codex's own word; ours is Thread, below)

**Host**:
The computer a Code session runs on. Other devices can read and write a Code session only while its Host is on.
_Avoid_: owner, server, machine

**Provider**:
An LLM tool whose Code sessions the Peek shows: Claude Code, and Codex read-only (ADR 0004); later Grok or Antigravity. Each Code session belongs to exactly one Provider, whose short mark its row shows (CC, CX).
_Avoid_: backend, integration, plugin

**Agent**:
The AI on the other end of a Chat or Code session, such as Claude (later Codex or another LLM).
_Avoid_: bot, model, LLM

**Status**:
Where a Chat or Code session stands right now: _Working_ (the Agent is replying), _Done_ (the Agent finished and the reply is unread until the user opens the Code session in the Peek), _Needs approval_ (the Agent is paused on an Approval), or _Idle_ (nothing new). Comes from Claude Code or Codex hooks, or from the session's transcript file for a Code session no hook reports.
_Avoid_: state, mode

**Approval**:
A request from the Agent, mid-task, for the user to allow or deny a specific action before it continues.
_Avoid_: permission prompt, confirmation

**Released**:
A Code session no process holds any more: the app heard it open and then end (SessionStart, then SessionEnd), or its own process for it exited (a Reply, or a New session's first turn). Only a released Code session run in a terminal can be replied to from the Peek, since a second writer to a held one forks its transcript.
_Avoid_: closed, idle (an Idle session may still be held)

**New session** (from the Peek):
A Code session the user starts from the Peek in a folder on this computer: one turn of their own `claude` with the first message they type, after which it is Released and continues by Reply.
_Avoid_: new chat, launch

### Overlay

**Indicator**:
The small strip of dots at the screen edge that shows Status at a glance and is the hover target for opening the Peek. Hidden when there is nothing new.
_Avoid_: button, toggle, pill

**Peek**:
The compact hover panel that opens from the Indicator, where the user sees their Code sessions and replies to them without leaving their current app.
_Avoid_: sidebar, popup, window

**Done card**:
The small card that appears beside the Indicator for about 5 s when a reply is Done, naming the Code session and previewing the reply's first sentences. Hovering or clicking it opens that Code session's Thread in the Peek.
_Avoid_: notification, toast, popup

**Thread**:
What happened in one Code session as the Peek shows it: the user's messages, the Agent's replies and each tool step as one line, newest at the bottom. Read from the session's transcript file, which holds much more.
_Avoid_: transcript (the file it is read from), conversation, history

**Reply** (from the Peek):
A message the user types under a released Code session's Thread and sends with their own `claude`. A Provider whose tool itself refuses to resume a held Code session needs no Released (research 0004). For a Code session the Claude app runs, which the app always holds, the reply is typed into the app's own message box instead (Windows). Until sent or cleared it is that session's draft.
_Avoid_: prompt, composer message

**Session list**:
The Peek's list of Code sessions from every Provider, one row per Code session.
_Avoid_: inbox, feed, history

**Theme**:
One set of colours and type for the Peek, the Done card and Settings, chosen in Settings: Ink ledger (the default), Framed sheet or Terminal dark. Every Theme shares the same layout, and Status colours mean the same in each.
_Avoid_: skin, style, mode
