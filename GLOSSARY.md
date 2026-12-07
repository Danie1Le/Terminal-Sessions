# Terminal-Sessions

A small always-available overlay for reading and replying to Claude conversations without switching to the full Claude app.

## Language

### Conversations

**Chat**:
A regular Claude conversation, the same one that appears in the claude.ai website and the Claude desktop app alike.
_Avoid_: thread, session

**Code session**:
A Claude Code conversation, the kind listed under "Code" in the Claude desktop app. It runs on a Host.
_Avoid_: session (alone), terminal, task

**Host**:
The computer a Code session runs on. Other devices can read and write a Code session only while its Host is on.
_Avoid_: owner, server, machine

**Agent**:
The AI on the other end of a Chat or Code session, such as Claude (later Codex or another LLM).
_Avoid_: bot, model, LLM

**Status**:
Where a Chat or Code session stands right now: _Working_ (the Agent is replying), _Done_ (the Agent finished and the reply is unread), _Needs approval_ (the Agent is paused on an Approval), or _Idle_ (nothing new).
_Avoid_: state, mode

**Approval**:
A request from the Agent, mid-task, for the user to allow or deny a specific action before it continues.
_Avoid_: permission prompt, confirmation

### Overlay

**Indicator**:
The small strip of dots at the screen edge that shows Status at a glance and is the hover target for opening the Peek. Hidden when there is nothing new.
_Avoid_: button, toggle, pill

**Peek**:
The compact hover panel that opens from the Indicator, where the user reads a Chat or Code session and types replies without leaving their current app.
_Avoid_: sidebar, popup, window
