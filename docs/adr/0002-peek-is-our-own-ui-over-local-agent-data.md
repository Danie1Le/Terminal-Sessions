---
status: accepted
supersedes: ADR-0001
---

# The Peek is our own UI over local agent data

The Peek no longer embeds claude.ai (ADR 0001). It is our own UI, drawn from what each LLM tool keeps on this computer, starting with the transcript files Claude Code writes in its config folder, read-only, through one Provider per tool. We accept on purpose the trade ADR 0001 turned down: the Peek shows only Code sessions this computer hosts, and ordinary claude.ai Chats leave it. In return the Peek looks like our own app, holds every LLM in one list (Codex, Grok and Antigravity plug in as more Providers later), and shows only what matters now. Spec #54 records the change of direction; Remote Control in Claude's own apps keeps carrying Code sessions between devices.

## Considered Options

- **Keep claude.ai embedded** (ADR 0001): Chats and remote Code sessions included, but it can only ever look like Claude, holds one LLM, and lists every Chat and Code session ever had.
- **Claude Agent SDK signed in with the user's subscription**: not an allowed use of a subscription sign-in; replies go through the unmodified `claude` program instead (spec #54), or, for a Code session the Claude desktop app runs, are typed into the app (ADR 0005).
- **claude.ai's internal endpoints**: undocumented and outside supported use, as before.

## Consequences

- Transcripts are private code and secrets: the Peek draws them as text only, never logs them or sends them off the computer, and never writes, renames or deletes the files. One exception (#64 ruling): after a new session started from the Peek fails, the transcript it left is deleted if it is that start's own file (found by the id the app made, as its file name, the way the list finds transcripts), was made and last written during that run, and holds no assistant message.
- The files are Claude Code's own format, not a published API, and they change between versions: the reader skips what it doesn't understand, reads only the ends of large files, and shows a short note for a file it can't read.
- Status for Code sessions still comes from Claude Code hooks, added only with the user's consent; the claude.ai page signals go away with the embedded view. A Code session no hook reports gets its Status from its transcript file instead (#60): Working while its newest turn has no reply, Done when a reply ends a turn the app saw Working. The file can't show a waiting Approval, so Needs approval comes from hooks alone.
