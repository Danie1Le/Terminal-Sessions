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

Real `claude` calls: **8** that reached the model (runs 1-8 below), plus one interactive launch that stopped at the workspace-trust dialog before any model request, and one `-p` rejected at argument parsing (bad `--session-id`), also with no model request.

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

**Terminal UI meanwhile, double answer: not observed.** The interactive CLI, started in a terminal tab, stopped first at "Accessing workspace … Is this a project you created or one you trust?" for the new temp folder. Answering it is Daniel's call, so the tab was closed without answering and no model request was made. Whether the TUI shows its own Allow/Deny dialog while a `PermissionRequest` hook is still running (a double-answer risk) is therefore still open. The desktop-app run below covers the same question for the app.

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

**Held open but idle between turns (an interactive session waiting at its prompt): not tested**, blocked by the same trust dialog. `claude --help` notes that `--bg --resume <id>` "starts a copy and says so when the session is already running". Claude Code can tell a session is running, but plain `-p --resume` did not check (run 3).

## Findings

1. **Answering an Approval from outside: works with conditions** (CLI, `-p`).
   - A command `PermissionRequest` hook can hold a tool call for minutes (182 s seen; bounded by its `timeout`) and Allow, Deny (with a message the model sees) or Always.
   - Conditions:
     - Our hook entry needs a long `timeout`. The forwarder from ADR 0003 always prints `{}` within 2 s, so it must change for `PermissionRequest` (ADR 0003 already foresees answering on the same connection, #63).
     - On timeout, `-p` denies.
     - "Always in this project" must be sent by us as an `addRules` / `localSettings` update: Claude Code's own suggestion for Write is session-only. It lands in `<project>/.claude/settings.local.json`.
   - Not yet known: what an interactive TUI (or the app) shows while the hook waits, i.e. the double-answer risk.
2. **Replying by resuming while another process is mid-turn: unsafe.**
   - Nothing is lost or duplicated line-wise, but the transcript forks.
   - The resuming process marks the open tool call as interrupted while the holder then runs it.
   - The holder never sees the reply, and the next resume follows the holder's branch, so the reply is orphaned.
3. **Replying by resuming an idle, unheld session: works.** It appends to the newest leaf, same session id, no fork.
4. **Replying to a session held open but idle** (an interactive CLI or the app waiting at its prompt): unknown. Until tested, treat it as unsafe.

**Peek capabilities, CLI-run sessions (for #62 and #63):**
- **Answer Approval: on**, through a blocking `PermissionRequest` hook with a long timeout, pending the double-answer check.
- **Reply: on only when no process holds the session.** No `SessionEnd` after its last `Stop`, or a live `claude` process for it, means it is held: fall back to Open in Claude.
- **Desktop-app-run sessions:** fall back to Open in Claude for both, until the run below says otherwise.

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

## Housekeeping

- Settings hashes (SHA-256), before and after:
  - `~/.claude/settings.json`: `A5727883…46A7D` both times
  - `~/.claude/settings.local.json`: absent both times
  - `~/.claude.json`: changed. Only cache keys changed (`cachedGrowthBookFeatures*`, `passesEligibilityCache`, `groveConfigCache`, `pluginUsage`, `clientDataCacheSlots`, `additionalModel*`, `cachedFeatureFlagsAt`, `migrationVersion`). No project entry was added. Every running Claude Code rewrites these, and the desktop app had about 15 `claude.exe` processes running throughout. Claude Code cannot be run without that, and the spike did not edit the file.
- Sessions deleted from `~/.claude/projects/` (only these ids, and their `session-env` / `file-history` folders): `9dbdf17d…`, `e01f24f1…`, `8ac9bd40…`, `9057ea67…`, `af080c0f…`, `32e2b690…`. The interactive launch (`967bfc5d…`) never got past the trust dialog and left no files. The now-empty project folder for the temp path was removed.
