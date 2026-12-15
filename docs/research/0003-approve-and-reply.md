# Research 0003: Approve and reply from outside a Code session

Spike for [#55](https://github.com/Danie1Le/Terminal-Sessions/issues/55) (parent spec #54). Run on 2026-12-09, Windows 11, Claude Code CLI 2.1.302, `--model haiku`. Status: **CLI half done; desktop-app half pending Daniel's run** (see the last section).

## Questions

1. **Answering an Approval from outside.** Can a blocking `PermissionRequest` hook hold a tool call while an outside process decides Allow, Deny or "Always in this project"? How long can it block, what happens on timeout, where does "always" persist, and does the user also see a prompt?
2. **Replying by resuming.** Does `claude -p --resume <id> "<reply>"` land safely on a session another `claude` process holds open, with no lost or duplicated transcript lines? Is the reply visible to the open process? And when the session is idle and not held?

## Method

- Every run used cwd `%TEMP%\ts-spike55\work` (a new, empty folder), `--setting-sources project,local` (Daniel's user settings and plugins not loaded), `--settings <temp hooks file>`, `--permission-mode manual` (2.1.302's name for the old `default`), `--max-turns 2` or 1, and a fixed `--session-id`.
- One Node script (`hook.cjs`, in the temp folder) was the command hook for every event. It logged event name, session id, tool and payload key names, never message text. For `PermissionRequest` it wrote `pending.json`, then polled every 200 ms for a `decision.json` written by an outside process (the agent's shell), and printed:
  `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"|"deny", ...}}}`
- The `PermissionRequest` hook had `"timeout": 900` (s), or 15 in the timeout run.
- Transcripts were read only for sessions this spike created, structurally (type, uuid, parentUuid, content-block type), then deleted.
- Raw logs stay in `%TEMP%\ts-spike55`, not in the repo.

Prompts: "Run \`echo hi\` with Bash" (run 1) and "Create a file x.txt containing hi with the Write tool" (the rest). `echo hi` turned out to be auto-allowed (read-only command): no `PermissionRequest` fired, so later runs used Write, which does prompt.

Real `claude` calls: **12** that reached the model (runs 1-12 below). Two more launches made no model request:
- an interactive launch in the temp folder that stopped at the workspace-trust dialog
- a `-p` rejected at argument parsing (bad `--session-id`)

**Follow-up runs 9-12 (interactive).**
- They ran in the repo folder, which `~/.claude.json` already marks as trusted (`hasTrustDialogAccepted: true`, the only key read). No trust dialog was answered.
- The interactive CLI ran under a small ConPTY host (`pty.ps1` in the temp folder). It wrote the screen to a log and typed text from a file.
- The prompts created nothing in the repo; the Write target was `%TEMP%\ts-spike55\g.txt`.

**Two launch gotchas.**
- The child must not inherit redirected stdio (set `STARTF_USESTDHANDLES` with null handles). Otherwise Claude Code sees no TTY and behaves like `-p` (run 9).
- The agent's shell carries `CLAUDE_*` variables from the host session. Interactive Claude Code then says "Transcript saving is off — inherited CLAUDE_CODE_CHILD_SESSION marker" (run 10), so runs 11-12 cleared every `CLAUDE*` variable first. Runs 1-8 inherited them too; their `-p` transcripts were saved and their hooks fired, so their results stand.

| Run | What | Result |
|---|---|---|
| 1 | `echo hi` via Bash | auto-allowed, no `PermissionRequest`; 41 lines |
| 2 | Write, held in hook ~30 s, then Allow | file written; transcript forked by run 3 (below) |
| 3 | `-p --resume` run 2's session **while run 2 was blocked in the hook** | "OK", exit 0, no refusal |
| 4 | Write, held **182 s**, then "Always" | file written, rule saved |
| 5 | Write in the same folder, new session | no `PermissionRequest` at all |
| 6 | Write, hook timeout 15 s, no answer | denied twice, `error_max_turns` |
| 7 | `-p --resume` run 2's session, idle and not held | appended cleanly to the newest branch |
| 8 | Write, Deny after ~6 s | denial message reached the model |
| 9 | interactive, stdio redirected by mistake | ran like `-p` (no TUI); denied from outside to end it |
| 10 | interactive TUI, Write held ~21 s, then Allow from outside | TUI showed its own dialog meanwhile (below) |
| 11 | `-p` "Reply with the single word OK" in a new session, then that session opened in the interactive TUI with `--resume` (no prompt) and left idle | held open, idle at its prompt |
| 12 | `-p --resume` that session **while the TUI held it idle** | "READY", exit 0, no refusal; the TUI never saw it |

## Evidence

### Q1: answering an Approval from outside

**It fires and blocks.** `PreToolUse [Write]` then `PermissionRequest` 0.13 s later, every run. Payload keys: `session_id, transcript_path, cwd, scratchpad_dir, prompt_id, permission_mode, effort, hook_event_name, tool_name, tool_input, permission_suggestions`. No `tool_use_id` (unlike `PreToolUse`), so pair them by session and order.

**Allow (run 2).** Held 29.8 s (`heldMs: 29833`); `PostToolUse [Write]` 0.13 s after the answer; exit 0, file written.

**Long block (run 4).** Held **182 254 ms**, nothing else happened meanwhile:
- no `Notification [permission_prompt]` in `-p` mode (spike #2 saw it at 6 s in an interactive session)
- the Claude Code process just waited, then continued 0.2 s after the answer

The ceiling is the hook's own `timeout` (seconds; here 900).

**Timeout (run 6, `timeout: 15`).**
- The hook process was killed (its pid was gone afterwards; no SIGTERM handler ran, so on Windows it is a hard kill).
- `-p` then treated the Approval as unanswered, i.e. denied. The tool_result the model saw:
  `Claude requested permissions to write to …\d.txt, but you haven't granted it yet.`
- Haiku retried the same Write, which got a fresh `PermissionRequest` 17 s after the first; it timed out too, and the run ended `error_max_turns`, `is_error: true`, two `permission_denials`.
- No `PermissionDenied` or `Stop` hook fired.

So in `-p` a timeout is a Deny. In an interactive session it presumably falls back to Claude Code's own dialog; not observed (see below).

**Deny (run 8).** Decision `{"behavior":"deny","message":"Denied from outside (spike #55)"}`. The model's tool_result was exactly that message; it answered "I couldn't create f.txt. The Write call was denied…". `Stop` 3.9 s later. No `PermissionDenied` hook fired (same as spike #2's user Deny).

**Always (runs 4 and 5).**
- For Write, Claude Code's own `permission_suggestions` were only `[{"type":"setMode","mode":"acceptEdits","destination":"session"}]`: session-only, nothing persistent. So "Always in this project" has to be built by us.
- The hook returned `updatedPermissions: [{"type":"addRules","rules":[{"toolName":"Write"}],"behavior":"allow","destination":"localSettings"}]`.
- Claude Code wrote `work\.claude\settings.local.json`:
  `{"permissions":{"allow":["Write"]}}`
- Run 5, a new session in the same folder: `PreToolUse` then straight to `PostToolUse`, no `PermissionRequest`. It persists, per project, in the project's `.claude/settings.local.json` (the file Claude Code's own "don't ask again" uses). `destination: "projectSettings"` would write the shared `.claude/settings.json` instead; not tried.

**Terminal UI meanwhile (run 10): the user gets the normal prompt too, so two answers can race.**
- While our hook held the Write, the TUI drew its usual dialog at once, with all three choices live:
  - "Do you want to create g.txt?"
  - "1. Yes"
  - "2. Yes, and switch to accept edits … / always allow access to … for this session"
  - "3. No"
  - "Esc to cancel · Tab to amend"
- `Notification [permission_prompt]` fired 6.0 s after `PermissionRequest`, as in spike #2.
- When the hook answered Allow (21.5 s), the dialog went away by itself within 0.2 s. The TUI printed `⎿ Allowed by PermissionRequest hook`, ran the Write and finished the turn.
- So the hook and the user race, and the hook's answer is taken when it comes first. What happens to the hook when the user answers first was not tried (it needs a keypress in the dialog); presumably Claude Code goes on with the user's answer and drops the hook's later output.
- The first attempt (the interactive CLI in a terminal tab, in the new temp folder) stopped at the workspace-trust dialog. That was left unanswered and closed.

### Q2: replying by resuming

**While another process holds the session mid-turn (runs 2 and 3).** Run 2 was blocked in the `PermissionRequest` hook with an open `tool_use` (`…7qbq8n`) as its last transcript line (27 lines). Run 3, `claude -p --resume <id> "Reply with the single word OK"`:
- was not refused and kept the same session id
- answered "OK" in 7 s
- took the transcript to 47 lines

What run 3 wrote, in order:
1. a synthetic `user` line answering the open tool call:
   `tool_result: "[Tool call interrupted: the session ended before this call's result was recorded]"`
2. an `assistant` line "No response requested."
3. the reply, "Reply with the single word OK", and the answer "OK"

Then run 2 got its Allow. It ran the Write and appended its own real `tool_result` for the same `tool_use` (file created), then its final answer (63 lines).

| Check | Result |
|---|---|
| Lines lost | none (27 → 47 → 63, append-only) |
| Duplicate uuids | 0 |
| Forks | **yes**: `tool_use` `00befb32` has three children (the synthetic "interrupted" result, an attachment, the real result), so the file holds two branches |
| Reply visible to the open process | **no**: run 2's last answer chains `00befb32 → 9b74d42b → … → 40626a8c`, without the "OK" exchange |
| Model's view | run 3's model was told the Write was interrupted while run 2 really performed it |

**Idle, not held (run 7).** `-p --resume` on the same session after both processes had exited:
- appended 17 lines (63 → 80), no new forks
- attached its prompt to the **newest leaf** (`a6573f9c`, run 2's branch)

So run 3's "OK" exchange now sits on a dead branch that a later resume does not see.

Haiku also called Read once and hit `--max-turns 1` (`error_max_turns`). That is the prompt and turn cap, not the resume: the reply itself landed cleanly.

**Held open but idle between turns (runs 11-12).**
- Run 11 made a one-turn session with `-p` (31 lines), then opened it in the interactive TUI with `--resume`. `SessionStart` fired, and the TUI sat idle at its prompt.
- Run 12, `claude -p --resume <id> "Reply with the single word READY"`:
  - was not refused and kept the same session id
  - answered "READY" in 3 s
  - appended cleanly to the TUI's leaf (`ae9ac887 → … → READY`), 31 → 44 lines
- The open TUI did not show it. Its screen still ended at "● OK".
- `/export` from the TUI (a local command, no model request) wrote a 7-line conversation with the OK exchange and no READY: the open process's own history never got the reply.
- The TUI's next write (the `/export` command lines) went on its own old leaf. `ae9ac887` now has two children (`f9b3559f`, the READY branch, and `7d5c2d5c`, the TUI's branch): the same fork as mid-turn, 44 → 49 lines.
- 0 duplicate uuids, no lines lost.
- A real next turn in the TUI would chain the same way, without the reply (not run, to stay within the call budget). The next resume would follow the newest leaf, so the reply is orphaned.

`claude --help` notes that `--bg --resume <id>` "starts a copy and says so when the session is already running". Claude Code can tell a session is running, but plain `-p --resume` checked in neither case (runs 3 and 12).

**Mid-turn versus idle.**

| Case | Result |
|---|---|
| Mid-turn (run 3) | worse: the resumer also writes a synthetic "interrupted" result for a tool call the holder then really runs |
| Idle (run 12) | the reply itself is clean, but the holder never loads it and forks on its next write |

In both cases nothing is lost line-wise, and the open process never sees the reply.

## Findings

1. **Answering an Approval from outside: works with conditions** (CLI, `-p`).
   - A command `PermissionRequest` hook can hold a tool call for minutes (182 s seen; bounded by its `timeout`) and Allow, Deny (with a message the model sees) or Always.
   - Conditions:
     - Our hook entry needs a long `timeout`. The forwarder from ADR 0003 always prints `{}` within 2 s, so it must change for `PermissionRequest` (ADR 0003 already foresees answering on the same connection, #63).
     - On timeout, `-p` denies.
     - "Always in this project" must be sent by us as an `addRules` / `localSettings` update: Claude Code's own suggestion for Write is session-only. It lands in `<project>/.claude/settings.local.json`.
   - In an interactive terminal the user sees Claude Code's own dialog at the same time (run 10), so two answers race:
     - Our answer wins when it comes first; the dialog closes with "Allowed by PermissionRequest hook".
     - The Peek must expect the user to answer in the terminal first, and drop its own Approval when that happens. `PostToolUse` or `Stop` for the session means it was answered elsewhere.
2. **Replying by resuming while another process is mid-turn: unsafe.**
   - Nothing is lost or duplicated line-wise, but the transcript forks.
   - The resuming process marks the open tool call as interrupted while the holder then runs it.
   - The holder never sees the reply, and the next resume follows the holder's branch, so the reply is orphaned.
3. **Replying by resuming a session held open but idle: unsafe.** The reply lands cleanly, but the open process never loads it: not on screen, not in its history. Its next write forks the transcript, so the reply ends up on a dead branch. Less damaging than mid-turn (no false "interrupted" tool result), but the user's reply is still lost from view.
4. **Replying by resuming an idle, unheld session: works.** It appends to the newest leaf, same session id, no fork.

## Recommendation for #62/#63

*What was built differs in places (the card's settling events, the reply's `SessionStart` rule, what expiry does): see ADR 0003, the README and the LEDGER rulings for the behaviour as built.*

For Code sessions run in a terminal (CLI):

- **Answer Approval from the Peek: turn on.**
  - Use a blocking command `PermissionRequest` hook that waits for the Peek's answer over the ADR 0003 channel. Give it a long `timeout` (for example 600 s), not the forwarder's 2 s cap.
  - Allow → `{"behavior":"allow"}`.
  - Deny → `{"behavior":"deny","message":…}`.
  - Always in this project → allow plus `updatedPermissions: [{"type":"addRules","rules":[{"toolName":<tool>[,"ruleContent":…]}],"behavior":"allow","destination":"localSettings"}]`.
  - The terminal shows its own dialog meanwhile, so whoever answers first wins. The Peek drops its Approval card when the session's next `PostToolUse`, `Stop` or `SessionEnd` arrives without our answer having been sent. If the Peek isn't running, the hook finds no key and exits at once with `{}`, so Claude Code's own dialog decides alone, as today.
- **Reply from the Peek: turn on only for sessions no process holds.** Otherwise fall back to Open in Claude.
- **How the Peek tells a session is held,** from the hook events it already gets:
  - `SessionStart` (any `source`: startup, resume, clear) marks it held by a live process.
  - `SessionEnd` marks it released. Every `-p` run and every `/exit` fired `SessionEnd` here.
  - `Stop` alone means idle **but still held**: an interactive terminal sits at its prompt after `Stop`, and runs 11-12 show that replying then is unsafe.
  - So: reply allowed only when the newest event for the session is `SessionEnd`.
  - A session seen only through a transcript with no hook events (started before the hooks were on) counts as unknown, so it falls back too.
  - Caveat: a terminal window closed or killed without `/exit` sends no `SessionEnd` (spike #2), so such a session stays "held" until the 30-minute expiry from #6. That errs on the safe side (Open in Claude), never toward a forked transcript.
  - Optional tightening: a live `claude` process whose command line holds the session id. Not needed for safety.
- **Falls back to Open in Claude:**
  - replying to any held session, mid-turn or idle
  - replying to a session with unknown hold state
  - Approvals when the Peek missed the `PermissionRequest` (for example, the app started while one was already waiting)
  - Approvals for desktop-app-run sessions, until the run below says otherwise (replies: see below)

## Desktop-app-run sessions: pending Daniel's run

The Claude app runs its own Claude Code (2.1.335 here, not the CLI's 2.1.302), so the CLI results may not carry over. The agent prepares, before Daniel clicks:
- a new folder `%TEMP%\ts-spike55\desk`, holding a project `.claude\settings.json` with the same logging and blocking `PermissionRequest` hooks (temp project settings, not Daniel's real config)
- `git init` there, if the app wants a repo
- the hashes of Daniel's real settings files

Daniel's clicks, one tiny prompt:

1. In the Claude app, start a new Code session on the folder `%TEMP%\ts-spike55\desk`, with permission mode **Ask** and model **Haiku**, if the picker offers them. If the app asks whether to trust the folder, that answer is Daniel's.
2. Send: `Create a file e.txt containing hi with the Write tool`
3. **Don't click Allow or Deny in the app.** Say what the app shows: an Approval card, a spinner, or both. After about 20 s the agent writes Allow from outside. Say whether the card (if any) goes away by itself.
4. When the turn is done, leave the session open. The agent runs `claude -p --resume <id> "Reply with the single word OK" --model haiku --max-turns 1`. Say whether "OK" shows in the app, at once or only after switching to another session and back.
5. Close the session in the app.

What the agent observes meanwhile:
- the hook log: whether the app's Claude Code loads project hooks and fires `PermissionRequest`, and whether `Notification [permission_prompt]` arrives while the hook waits
- whether the app's own prompt and the hook race (a double answer)
- in the session's jsonl (found by the id in the hook log): line counts before and after each step, forks (any uuid with more than one child), duplicate uuids, and which branch the resume attaches to
- afterwards: delete that session's jsonl, `session-env` and `file-history` entries, and re-check the settings hashes

## Desktop-app-run sessions: replies (2026-12-14)

The reply half of the run above was done without Daniel's clicks, by running the same `claude` process the app runs for each open session, with the app's own flags (`--input-format stream-json --output-format stream-json --verbose`, `--resume`), in a throwaway folder. Three Haiku calls.

- The app keeps one such process per session it has opened, and stops none while idle: one had run more than 5 hours after its session's last line.
- While that process was alive, `claude -p --resume <id>` sent "The secret word is PINEAPPLE" into the same file. The open process, asked next for the secret word, answered NONE.
- In the file, the outside reply and the open process's next message both had the same parent: the session forked, and the app kept its own branch.

So a reply sent beside the app never reaches the session the app shows. The Peek types it into the app's message box instead (`src/main/app-typing.ts`): Windows UI Automation opens the session in the app's sidebar by its title (from the app's own session records), checks the box is empty, types the text as keystrokes in short chunks while the box keeps the focus, and presses Enter only then. It refuses, typing nothing, when the title is shared or missing, the session doesn't open, or the box holds a draft; it stops when another window takes the focus; and it gives the focus back and minimizes a minimized app again however it ends. The app is left on the session replied to. ADR 0005 records the decision. Text set through UI Automation's ValuePattern appears in the box but fires no input event, so an editor like the app's never sends it; keystrokes are needed. Tested against a stand-in Electron app (`test/fixtures/fake-chat-app`); the check against the real Claude app is Daniel's.

The Approval half above (does the app's Claude Code fire `PermissionRequest` to project hooks) is still not run.

## Housekeeping

- Settings hashes (SHA-256), before and after:
  - `~/.claude/settings.json`: `A5727883…46A7D` both times
  - `~/.claude/settings.local.json`: absent both times
  - `~/.claude.json`: changed. Only cache keys changed (`cachedGrowthBookFeatures*`, `passesEligibilityCache`, `groveConfigCache`, `pluginUsage`, `clientDataCacheSlots`, `additionalModel*`, `cachedFeatureFlagsAt`, `migrationVersion`). No project entry was added. Every running Claude Code rewrites these, and the desktop app had about 15 `claude.exe` processes running throughout. Claude Code cannot be run without that, and the spike did not edit the file.
- Sessions deleted from `~/.claude/projects/` (only these ids, and their `session-env` / `file-history` folders): `9dbdf17d…`, `e01f24f1…`, `8ac9bd40…`, `9057ea67…`, `af080c0f…`, `32e2b690…`. The interactive launch (`967bfc5d…`) never got past the trust dialog and left no files. The now-empty project folder for the temp path was removed.
- Follow-up (runs 9-12), deleted the same way from the repo's project folder, by id only: `35ff903a…` (run 9), `bfb6e002…` (runs 11-12), and `21340740…` (run 10, which saved no transcript; only its `session-env` / `file-history` folders). The files the prompts made (`g.txt`, `work\a.txt`, `b.txt`, `c.txt`, all in `%TEMP%\ts-spike55`) were deleted. Nothing was created in the repo. `~/.claude/settings.json` still hashes `A5727883…46A7D`; `settings.local.json` still absent.
