---
status: superseded by ADR-0002
---

# The Peek embeds claude.ai instead of a custom client

The Peek must read and write every Chat and every Remote Control Code session, the same way the Claude phone app does, including Code sessions whose Host is another computer. Only Anthropic's own clients (desktop, mobile, claude.ai) can do that: Remote Control has no public third-party API, and writing into a live Code session from a second process (`claude --resume`, Agent SDK) is documented as unsafe because both processes write one transcript and messages can be lost. So the Peek shows claude.ai, signed in as the user, in a compact embedded view, and the overlay's own code is limited to the Indicator, the Peek's window behaviour, and Status detection.

## Considered Options

- **Custom UI on the Agent SDK**: full design control, but only safe for Code sessions this computer hosts and started itself. No Chats, no remote Code sessions.
- **Custom UI on claude.ai's internal endpoints**: undocumented, breaks without notice, and outside supported use.
- **Channels** (`--channels`): true two-way into a live Code session, but research preview, opt-in at launch, and needs `--dangerously-load-development-channels` for a custom channel; normal desktop-app Code sessions don't have it.

## Consequences

- The Peek looks like claude.ai sized down; visual control is limited to the window around it.
- Status comes from two sources: Claude Code hooks for Code sessions this computer hosts (added only with the user's consent), and signals from the embedded page for everything else. Page signals can break when claude.ai changes.
- Revisit if Anthropic publishes a Remote Control client API.
