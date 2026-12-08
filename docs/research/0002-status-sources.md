# Research 0002: Status sources

Spike for [#2](https://github.com/Danie1Le/Terminal-Sessions/issues/2) (parent spec #1). Run on 2026-12-08, Windows 11, Electron 45.6.1, Claude Code 2.1.302, against Daniel's signed-in claude.ai in the Peek. Status: **runs (a) and (b) done; run (c) and the 360x480 fit not run** (see Outcome).

## Questions

1. **Page signals.** Does the claude.ai page in the Peek show Working, Done and Needs approval for Chats and for Remote Control Code sessions, and do those signals keep coming while the Peek is closed?
2. **Desktop-app hooks.** Do Code sessions started in the Claude desktop app fire the user's global Claude Code hooks?
3. **360 px fit.** Is claude.ai usable at about 360x480?

## Method

A debug-only harness, on the unmerged branch `spike/2-status-sources`, logged one JSON line per observation to a local file:
- page loads
- the page title, cut to 60 characters
- the favicon, as a hash
- Enter presses and clicks
- snapshots of UI markers (button labels holding a UI keyword, `data-testid` and state attributes, live regions, `document.visibilityState`)
- claude.ai request method, path and timing
- redacted Claude Code hook payloads (event, key names, the Remote Control header)

It never recorded message text, bodies, headers, cookies or keys other than Enter. All timings below come from these local logs. They are not committed, because they hold Chat titles.

Run labels: (a) is the Chats run, (b) the Remote Control Code run, and (c) the desktop-app Code sessions with the app's own consent hooks, which was not run.

- **(a) Chats.** Daniel typed every prompt; the orchestrator only watched. He sent:
  - a one-word reply, then a reply with the Peek kept open
  - a reply after which he moved off so the Peek closed
  - a reply he stopped halfway
  - a reply after which he opened another Chat

  The last two were also redone with a 700-word story, because counting to 150 finished in about 2 s.
- **(b) Remote Control Code session.** `claude --remote-control spike-2 --setting-sources project --permission-mode default` ran in a test folder whose project hooks file posted every event to the app. The extra events seen below (`PreToolUse`, `PermissionRequest`, `SubagentStop` and others) came from that project hooks file, not from the hooks the app's consent screen installs. Daniel used the Peek:
  - a Bash approval, allowed after about 10 s
  - a second one sent with the Peek closed, then denied
  - a plain reply

## Evidence

### Q1: page signals

**Chats (a).**

- **Working.** 0.1–0.35 s after Enter the page gains:
  - `Stop response` (`button#chat-input-stop`)
  - a `Currently streaming message` article
  - `data-state=running`, `data-is-streaming=true` and `data-busy=true`
  - a `status` live region reading `responding`

  The favicon also starts alternating between two icons once a second.
- **Done.** Those markers go away, `data-state=done` and `Retry` (`button#action-bar-retry`) appear, and the send button returns. When a reply ended while the page was hidden, the favicon switched to a third icon, seen only then.
- **While the Peek is closed.** The offline stand-in reported `visibilityState=visible` while the Peek was closed, but the real claude.ai page reported `hidden`. The markers kept updating anyway:
  - in one run, Done arrived 2 s after the Peek closed
  - in the 700-word run, 16 s after
  - the favicon kept animating once a second while hidden, so timers were not throttled away
- **Stopped reply.** Clicking Stop gives the same Done markers about 0.2 s later. Only the click on `chat-input-stop` just before tells it apart.
- **Network.** Chats use `POST …/ConversationService/PerformAction` to send and `StreamTimeline` long-polls (about 2.6 s each) for the Chat on screen. No request opens and closes with the reply, so the DOM is the better signal.
- **Another Chat on screen.** Only the Chat on screen is polled. No marker or request about the other Chat was seen. Inconclusive: that reply was still running when Daniel came back about 10 s later. Treat a Chat that isn't on screen as unknown.

**Remote Control Code session (b).**

- **Exact page.** Every hook carried `X-Claude-Bridge-Session`, and it was always the same `session_…` id as the page's `/code/session_…` URL.
- **Working.** `Stop` (`button#code-prompt-stop`) and `data-state=busy` appear 0.1–0.6 s after the `UserPromptSubmit` hook.
- **Done.** They clear 0.5–1.5 s after the `Stop` hook, also while the Peek is closed.
- **Approval.**
  - `PermissionRequest` fires about 0.1 s after `PreToolUse`.
  - The page shows `Deny` (button) 0.45 s later, or 0.9 s later with the Peek closed.
  - `Notification [permission_prompt]` arrives **6.0 s after `PermissionRequest`**, in both runs.
  - `Deny` goes away when the Approval is answered.
- **User Deny.** Neither `PermissionDenied` nor `PostToolUseFailure` fired. The turn ended with `Stop` about 1.4 s after the click.
- **Background agent.** After every `Stop`, Claude Code fired `PreToolUse [Bash]` with an `agent_id`, then `SubagentStop`, 1–3 s later. That activity is not Working.
- **Network.** Opening a Code session opens a websocket, `wss://claude.ai/v1/sessions/ws/session_…/subscribe`. Sends go to `POST /v1/code/sessions/cse_…/events`.
- **Gaps and pitfalls.**
  - `SessionEnd` was not seen, because the CLI was closed with its window rather than `/exit`.
  - The first attempt started in the user's default auto mode, which would have approved the test command itself. Hands-on Approval tests need `--permission-mode default`.

### Q2: desktop-app hooks

Not run. The app's consent screen added six hooks (`UserPromptSubmit`, `Stop`, `StopFailure`, `Notification` with `permission_prompt`, `PostToolUse`, `SessionEnd`) to Daniel's real `~/.claude/settings.json`, with its backup. `--remove-hooks` took them out again, and the file's hash matched the original afterwards. The desktop-app session steps (run (c)) were not done (see Outcome). Of the six, only `UserPromptSubmit`, `Stop` and `Notification` were seen firing, through the project hooks in run (b). `PostToolUse`, `StopFailure` and `SessionEnd` were never observed.

### Q3: 360x480 fit

Not run (see Outcome).

## Findings

1. **Page signals work** for the Chat or Code session on screen. The DOM markers above flip within about a second and keep flipping while the Peek is closed. Nothing was seen for a Chat that isn't on screen. A stopped reply shows the same markers as Done, so only the earlier click on Stop tells them apart.
   **Verdict:** page signals are a technical GO for the Chat or Code session on screen, and moot after the direction change (see Outcome). They are no-go for a Chat that isn't on screen.
2. **`PermissionRequest` is the better Needs-approval source.** It is immediate, while `Notification permission_prompt` is 6 s late. `PermissionRequest` is not one of the six hooks the consent screen installs, so using it means adding it.
3. **A denied Approval ends with `Stop` alone.** A subagent's `PreToolUse` that comes after `Stop`, with an `agent_id`, must not turn the dots orange.
4. **Bug in the consent screen (#7).** Stopping the dev app with Ctrl-C while the consent window is open saves `claudeHooks: false`. That should count as no answer, as a normal quit does. Evidence: after runs (a) and (b), where Daniel never answered the consent window, the app's real `settings.json` (read from a terminal tab) held `"claudeHooks": false`. The window was open each time the app was stopped with Ctrl-C in its terminal. Seen in both runs.
5. **Testing note.** In this setup, shells started by the Claude desktop app see their own copy of `%APPDATA%`. The dev app, started from a terminal tab, uses the real one. Read or restore the app's `settings.json` from a terminal tab.

## Outcome

On 2026-12-08, partway through, Daniel changed direction:
- The Peek gets its own design instead of embedding claude.ai.
- It connects to several providers (Claude Code first, then Codex, Grok and Antigravity) through each one's local command-line agent, on his own subscriptions.
- The list shows only sessions that are active or touched in the last 48 hours.

So page signals (#9), the desktop-app hook question and the 360x480 fit no longer gate anything, and were stopped there. Findings 2 and 3 apply wherever Claude Code hook or permission events are still used. Finding 4 applies while the consent screen exists. Under #2's acceptance criteria, the remaining items (desktop-app hooks, 360x480 fit, the fallback noted on #9) are waived by this direction change. The harness stays on `spike/2-status-sources` and is not merged.
