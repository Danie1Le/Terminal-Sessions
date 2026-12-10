# Research 0004: Codex and other coding agents as Providers

Research for the second Provider (ADR 0002, the Provider seam's gap in [#91](https://github.com/Danie1Le/Terminal-Sessions/issues/91) A5). Done on 2026-12-10 on Windows 11, from primary sources: the [openai/codex](https://github.com/openai/codex) source at `fa16aac8053c` (release `rust-v0.175.0`), its docs, the other tools' docs and repos, and the Codex desktop app's data on this computer (`OpenAI.Codex` 26.1201.5006.0). No `claude` or `codex` was run, and nothing in `~/.codex` or `~/.claude` was changed.

Status: **desk research done.** Three things are still to check by running Codex: the resume guard, user hooks in the desktop app, and reverted-thread files (see "What only a run can settle").

## Questions

1. **Codex.**
   - What are the rollout files' format and the session ids?
   - Can Working, Done and Needs approval be told from the files alone?
   - Does the CLI write the same files as the desktop app?
   - What hooks or notifications does Codex offer?
   - Can the app send a reply, and is that safe while another process holds the thread?
   - Can Node read `.zst` without a native addon?
2. **Other agents.** Which agents are worth supporting next? Rank them by how many people use them and how readable their local data is.
3. **The seam.** What is the smallest Provider interface change that makes a second Provider one new piece?

## Method and privacy

- **Codex's own code first.** Its format and behaviour were taken from its source:
  - [`rollout/src/policy.rs`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/policy.rs) says what is persisted.
  - [`protocol/src/protocol.rs`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/protocol/src/protocol.rs) holds the record types.
  - [`rollout/src/writer_lock.rs`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/writer_lock.rs) is the cross-process lock.
  - [`hooks/`](https://github.com/openai/codex/tree/fa16aac8053c/codex-rs/hooks) and [`hooks/src/legacy_notify.rs`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/hooks/src/legacy_notify.rs) are hooks and `notify`.
  - [`exec/src/lib.rs`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/exec/src/lib.rs) and [`exec/src/cli.rs`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/exec/src/cli.rs) are `codex exec`.
- **Local files, shape only.**
  - Folder and file names were listed with every UUID masked.
  - Exactly one rollout (`.jsonl.zst`) was decompressed, in memory, by a script that printed record types, key names and a few enum values (`originator`, `source`, item types). It printed no text, paths or ids, and wrote nothing to disk.
  - A second pass over the same file printed only booleans (does `session_meta.id` equal `session_id`, and is it in the file name).
- **SQLite and config.**
  - The SQLite files were opened `mode=ro&immutable=1` (no WAL or SHM writes) and only table and column names were read.
  - `config.toml` was read for key names, plus the shape of `notify`, with its path cut down to the file name.
- **Other agents.** These came from their docs and repos (a delegated sweep, spot-checked: star counts, npm downloads, Copilot's hooks page, Cursor's redirect). None is installed here.

## Codex

### Where the data lives

`CODEX_HOME`, by default `~/.codex`, holds four things that matter here.

**`sessions/YYYY/MM/DD/rollout-<YYYY-MM-DDThh-mm-ss>-<thread id>.jsonl`**
- One file per thread: one JSON object per line.
- Thread ids are UUIDv7.
- Here, `session_meta.id` equals `session_meta.session_id`, and the file name carries that id.
- **Compression:** a rollout untouched for 7 days is compressed in place to `.jsonl.zst` ([`compression.rs` L373](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/compression.rs#L373)). Appending to it again turns it back into plain `.jsonl`. When both exist, the plain file wins ([`compression.rs` L1284](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/compression.rs#L1284)).
- So the live session is always plain JSONL. Here that is 1 plain file and 24 compressed ones, the plain one 28 MB.
- **`<thread id>_<rollout id>` files are not forks or sub-agents.** They are rollouts of a *reverted* thread ([`rollout_file_name.rs`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/rollout_file_name.rs)): one thread can have several files. Sub-agents are their own threads, marked inside the file (see below).

**`session_index.jsonl`**
- Lines of `{id, thread_name, updated_at}`, appended to; the newest line for an id wins ([`session_index.rs`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/session_index.rs)).
- It holds only the names the user gave a thread.

**`state_5.sqlite`, `thread_history_1.sqlite`**
- These are Codex's own indexes, with versioned file names.
- `state_5.sqlite`, table `threads`: `id, rollout_path, cwd, title, source, originator, updated_at_ms, archived, first_user_message, preview, name, agent_role, …`.
- `thread_history_1.sqlite`, table `thread_turns`: `thread_id, turn_id, status, started_at, completed_at, …`.
- The desktop app keeps its own `sqlite/codex.db` (inbox, automations, `local_thread_catalog`, `active_chat_turns`).

**`thread-writer-locks/<thread id>.lock`**
- An OS file lock held by whichever process writes a thread. See "Replying".

### The rollout line format

Every line is `{timestamp, ordinal, type, payload}`. The `type` values seen, and what the reader needs from each:

| `type` | `payload.type` | Use |
|---|---|---|
| `session_meta` | — | **First line.** `id`, `session_id`, `cwd`, `originator`, `cli_version`, `source`, `thread_source`, `parent_thread_id`, `forked_from_id`, `agent_role`, `history_mode`, `base_instructions`, `model_provider` ([`SessionMeta`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/protocol/src/protocol.rs#L3622)) |
| `turn_context` | — | One per turn: `turn_id`, `cwd`, `approval_policy`, `sandbox_policy`, `model`, `effort` |
| `response_item` | `message` | `role` is `user`, `assistant` or `developer`; `content[]` holds `input_text` or `output_text` blocks with `text`. Assistant messages also carry `phase` |
| `response_item` | `function_call`, `custom_tool_call`, `local_shell_call`, `web_search_call` | Tool steps: `name`, `call_id`, and `arguments` or `input` |
| `response_item` | `function_call_output`, `custom_tool_call_output` | Tool results, by `call_id` |
| `response_item` | `reasoning`, `additional_tools` | Skip: encrypted reasoning and tool lists |
| `event_msg` | `task_started` (alias `turn_started`) | Turn start: `turn_id`, `started_at` |
| `event_msg` | `task_complete` (alias `turn_complete`) | Turn end: `turn_id`, **`last_agent_message`**, `completed_at`, `duration_ms` |
| `event_msg` | `turn_aborted` | Turn interrupted: `turn_id`, `reason` (for example `interrupted`) |
| `event_msg` | `item_completed` | One finished item: `item.type` is `UserMessage`, `AgentMessage`, `Reasoning`, `CommandExecution` (`command`, `cwd`, `exit_code`, `status`), `FileChange` and so on |
| `event_msg` | `token_count`, `thread_settings_applied` | Skip |
| `token_usage_record`, `world_state`, `compacted` | — | Skip |

Messages and tool steps appear as `response_item` lines in both history modes. "Legacy" mode also writes the old `user_message`/`agent_message` events, and "paginated" mode writes `item_completed` with turn items instead ([`policy.rs`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/policy.rs)). So the Thread should read `response_item` only.

Some content is injected as context rather than typed by the user: AGENTS.md, environment context, developer instructions. Newer files write it as `role: developer`, which the Thread skips. Older rollouts wrote some of it as `role: user`, starting with an XML-like tag such as `<environment_context>`. The reader should skip those too, matching the markers Codex itself uses.

**Who ran it** is in `session_meta.originator` and `.source`:
- `Codex Desktop` with `source: vscode`: the desktop app. That pair was seen here.
- `codex_cli_rs`: the TUI ([`default_client.rs`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/login/src/auth/default_client.rs)).
- `codex_exec` with `source: exec`: `codex exec` ([`exec/src/lib.rs` L301](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/exec/src/lib.rs#L301)).
- `codex_vscode`: the IDE extension.
- A sub-agent thread has a `source` of `subagent` or a `thread_source` of `subagent`, and a `parent_thread_id`. The Session list should skip those, as Claude Code's reader skips sub-agent files.

### Status from the files alone

- **Working:** the newest `task_started` has no `task_complete` or `turn_aborted` with the same `turn_id` after it. This is the same rule as Claude Code's `replying` (#60).
- **Done:** a `task_complete` ends the newest turn. Its `last_agent_message` is the Done card's preview, and its `completed_at` is the activity time.
- **Interrupted:** a `turn_aborted` ends the turn with no reply. Count it as not replying, with no Done card.
- **Needs approval: not in the files.** Approval requests (`ExecApprovalRequest`, `ApplyPatchApprovalRequest`, `RequestPermissions`, …) are deliberately transient: `persisted_event_msg` returns `None` for them ([`policy.rs` L212](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/policy.rs#L212)). A Working turn that is really waiting on an Approval looks the same as one that is working. As with Claude Code (ADR 0002), only a hook can say Needs approval.

The sessions' end is easy to read:
- The live file is plain JSONL, so the existing "read both ends" approach works unchanged.
- Compressed files are at least 7 days cold, and change only when reopened. A compressed file can't be read from the end, so the reader has to stream-decompress it whole, keeping only a head window and a bounded tail ring, and cache the result by size and mtime. The largest one here is 5 MB compressed.

**CLI and app write the same files.** The desktop app, the TUI, `codex exec` and the IDE extension all go through the same rollout recorder in `CODEX_HOME`, and differ only in `originator` and `source`. The exceptions are `codex exec --ephemeral`, which writes no rollout ([non-interactive docs](https://learn.chatgpt.com/docs/non-interactive-mode)), and threads whose file is still deferred: the recorder can wait to create the file until there is something to write ([`recorder.rs`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/recorder.rs)).

**The SQLite indexes are not worth reading now.**
- They would give titles, `archived` and turn status in one query, and `node:sqlite` exists in Electron 45 (below).
- But they are Codex's private caches with versioned names (`state_5`, `thread_history_1`), written in WAL mode. Reading them while Codex writes means mapping its `-shm` file, and `immutable=1` gives a stale view.
- The rollout files are what Codex itself treats as authoritative. Read them; leave the SQLite files alone.

### Live Status: hooks, not `notify`

**`notify` is not viable.**
- It is marked legacy (`TODO: Remove this hook … when legacy notify support is removed`, [`legacy_notify.rs`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/hooks/src/legacy_notify.rs)).
- It fires only at turn end (`agent-turn-complete`), so it can give Done but never Working or Needs approval.
- It passes the user's input messages and the last reply as a **command-line argument**, which any process can read from the process list.
- On this computer `notify` is already taken: `["…\codex-computer-use.exe", "turn-ended"]`, the desktop app's computer-use helper. The helper chains one earlier notifier through its own `--previous-notify <json argv>` format, but that format is the helper's private one.

**Codex lifecycle hooks are the source.** They are on by default ([hooks docs](https://learn.chatgpt.com/docs/hooks)):
- Events: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `Stop`, `SessionEnd`, `SubagentStart`/`SubagentStop`, `PreCompact`/`PostCompact`, `Interrupt`, `Pre`/`PostModelRequest`.
- They read from `~/.codex/hooks.json`, `[hooks]` in `config.toml`, project `.codex/hooks.json` (in trusted projects only), and plugins.
- Every payload has `session_id` (the thread id), `transcript_path` (the rollout), `cwd`, `hook_event_name` and `model`. Turn events add `turn_id`, and `Stop` adds `last_assistant_message` ([schemas](https://github.com/openai/codex/tree/fa16aac8053c/codex-rs/hooks/schema/generated)).
- **These are the event names and payload keys our hook adapter already reads for Claude Code**, and `PermissionRequest` takes the same `hookSpecificOutput.decision.behavior: allow|deny` answer.

Five differences change how we install and use them:
1. **Trust.** Codex runs a user hook only after the user reviews and trusts it, with `/hooks` in the CLI or Settings > Hooks in the desktop app. Trust is tied to the hook's hash, so a changed command is skipped until trusted again. Our entries name the app's executable path, so every move or update of the app needs re-trusting. The app must not write the trust itself: that would weaken a security control that is the user's to manage.
2. **A shell runs them.** Codex has no exec form: the `command` string runs through `%COMSPEC%` (cmd.exe) on Windows and `sh` elsewhere ([`command_runner.rs` L542](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/hooks/src/engine/command_runner.rs#L542)). `commandWindows` overrides it on Windows. So ADR 0003's "exec form, no shell" doesn't carry over, and the forwarder's command must be quoted for cmd.exe and for `sh`.
3. **Timeouts.** `SessionEnd` and `Interrupt` default to 1 s, at most 3 s, which is under the forwarder's 2 s cap. Set `"timeout": 3` on those entries.
4. **No "Always".** `updatedPermissions` (Claude's `addRules`) makes Codex fail closed. Only Allow and Deny can be offered.
5. **When `PermissionRequest` runs.** It runs *before* Codex shows its own approval prompt ("if no hook decides, the normal approval flow continues"). A forwarder that blocks would hold back the TUI's and the desktop app's own dialog for up to 570 s. Payloads say nothing about which app runs the session (no `CLAUDE_CODE_ENTRYPOINT` equivalent), so the forwarder must block **only** under the app's own reply marker, that is in a `codex exec` the Peek started. Everywhere else it passes the event on as Status (Needs approval) and returns at once.

The reply marker reaches the hook: hooks inherit the environment, apart from a fixed list of Codex's own tokens ([`shell_environment.rs`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/protocol/src/shell_environment.rs)).

### Replying

The command is `codex exec --json resume <thread uuid> -`, with the prompt on stdin ([`exec/src/cli.rs`](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/exec/src/cli.rs), [docs](https://learn.chatgpt.com/docs/non-interactive-mode)).
- It reuses the thread's cwd, workspace roots and sandbox.
- `--json` streams `thread.started`, `turn.started`, `item.*`, `turn.completed` and `turn.failed`, which map onto `onSteps` the way `claude -p` stream-json does.
- `resume` also takes a *thread name*. Pass only UUIDs, as Claude Code's `send` already does, so a name can never be read as an option.

**Codex guards against a second writer itself.** Since September 2026 ([#44138](https://github.com/openai/codex/pull/44138)), each writing process holds `thread-writer-locks/<id>.lock` with an OS file lock.
- A second resume of a held thread fails with `thread <id> already has an active writer` ([`writer_lock.rs` L80-85](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/writer_lock.rs#L80-L85)).
- The app-server test suite asserts this for two app servers resuming one thread (`thread_resume.rs`).
- So the app doesn't need the hooks' "Released" to stay safe for Codex, unlike Claude Code (research 0003 Q2): it runs the resume and turns that error into the "open somewhere else" note.
- Node can't take or test such a lock itself (it has no `flock` or `LockFileEx`), but it doesn't need to.

**Approvals in a reply.** `codex exec` auto-declines approval requests ([`exec/src/lib.rs` L2591](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/exec/src/lib.rs#L2591)), as `claude -p` does. A `PermissionRequest` hook answered from the Peek therefore works the same way #63 does, Allow and Deny only.

**No CLI here yet.** This computer has no `codex` on PATH. The desktop app's bundled `codex.exe` is inside the protected MSIX folder (`WindowsApps`) and is not ours to run. Replies need the CLI installed (`npm i -g @openai/codex`), which is Daniel's call.

Two parts of this are still open:
- **Whether the desktop app holds the lock while a thread is only open.** One lock file is in `thread-writer-locks` now, and a `codex` process is running. Until a run shows it holds the lock, or that a reply written while it is open shows up in it, replies should go only to threads a terminal ran (`codex_cli_rs` or `codex_exec`). That is the #62 rule again, with the same open question as research 0003's desktop half.
- **Which versions have the guard.** Checking `cli_version` at least the first version with the writer lock would keep an older CLI from forking a thread. The exact version still has to be found.

### zstd and SQLite in Node

- Node's `zlib` has zstd (`zstdDecompressSync`, `createZstdDecompress`) since v23.8.0, backported to v22.15.0 ([Node zlib docs](https://nodejs.org/api/zlib.html#zlibzstddecompressbuffer-options-callback)). Measured here:
  - the system Node 22.17.1 has both functions;
  - **Electron 45.6.1 runs Node 24.23.0** (`ELECTRON_RUN_AS_NODE=1 electron -e …`) and has both, plus `node:sqlite`.
- **No native addon or new dependency is needed.**

## Other agents

Usage is npm downloads for 2026-12-02 to 12-08 ([npm API](https://api.npmjs.org/downloads/point/last-week/opencode-ai)) and GitHub stars as of today. For scale: `@openai/codex` had 29.2 M downloads that week and `@anthropic-ai/claude-code` 12.9 M.

| Agent | Usage | Sessions on disk | Status | Reply | Readable |
|---|---|---|---|---|---|
| **OpenCode** 2.x ([anomalyco/opencode](https://github.com/anomalyco/opencode)) | 3.29 M/wk, 232 k★ | One SQLite file, `~/.local/share/opencode/opencode.db` ([`database-path.ts`](https://github.com/anomalyco/opencode/blob/6035012/packages/cli/src/database-path.ts)); the docs say not to touch it | A shared local server: an SSE event stream `GET /api/event`, plus `POST /api/session/:id/permission/:req/reply` to answer an Approval ([protocol](https://github.com/anomalyco/opencode/blob/6035012/packages/protocol/src/groups/permission.ts)) | `opencode run --session <id> --format json`, or `POST /api/session/:id/prompt`; the server serialises sessions | Easy through its API, Moderate through the DB |
| **GitHub Copilot CLI** ([docs](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference)) | 2.53 M/wk | `~/.copilot/session-state/<id>/events.jsonl`; schema undocumented, closed source | Command hooks, including `permissionRequest`, which can answer `behavior: allow\|deny`; `agentStop`; `notification` ([hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference)) | `copilot -p … --resume <id> --output-format json`; since 1.0.110 a session in use is marked so `-p --resume` won't write into it ([changelog](https://github.com/github/copilot-cli/blob/10bd9d3/changelog.md)) | Moderate |
| **Gemini CLI** ([google-gemini/gemini-cli](https://github.com/google-gemini/gemini-cli)) | 586 k/wk, 110 k★ | `~/.gemini/tmp/<project slug>/chats/session-*.jsonl` ([`chatRecordingService.ts`](https://github.com/google-gemini/gemini-cli/blob/35ffa2f/packages/core/src/services/chatRecordingService.ts#L795-L840)) | Hooks (`BeforeAgent`/`AfterAgent`, `Notification` of type `ToolPermission`, …), but **none can grant an Approval** ([reference](https://github.com/google-gemini/gemini-cli/blob/35ffa2f/docs/hooks/reference.md)) | `gemini -p … --resume <id> -o stream-json`; no guard against a second writer found | Easy |
| **Grok Build** (xAI; **Cursor's CLI moved into it**: cursor.com/docs now 308-redirects to docs.grok.com) | 28 k★; no npm figure | `~/.grok/sessions/<cwd>/<uuidv7>/` with `summary.json`, `updates.jsonl`, `chat_history.jsonl`; live ones in `~/.grok/active_sessions.json` ([sessions guide](https://github.com/xai-org/grok-build/blob/2bdd1d6/crates/codegen/xai-grok-pager/docs/user-guide/17-sessions.md)) | Claude-style hooks, but no hook can answer an Approval ([docs](https://docs.grok.com/build/features/hooks)) | `grok -p … -r <id> --output-format json`; a second writer is guarded only best-effort | Easy, but its public source lags the shipped 2.x |
| **Qwen Code** (Gemini CLI fork) | 282 k/wk, 31 k★ | `~/.qwen/tmp/<project>/chats/<id>.jsonl`, Claude-like records | Claude-compatible hooks, including `PermissionRequest` | `qwen -p … --resume <id>`; guard unverified | Easy, and cheap once Gemini CLI is done |
| **Aider** | 50 k★; last release 2025-08 | `<repo>/.aider.chat.history.md`; **no session ids** | Only `--notifications-command`, at reply end | `aider --restore-chat-history --message …`; no guard | Moderate; can't tell sessions apart |
| **Antigravity** (Google) | — | Protobuf `.pb` conversations plus an index, per community reports only (unverified) | No hooks found | None | **Closed** |
| Cline, Crush, Kiro CLI, Amp | smaller | JSON task folders / SQLite / closed / server-side | — | — | Moderate to Closed |

**Ranked by usage times readability:**
1. **OpenCode.** It has the most users after Codex, and its local server gives Status, Approvals and replies through a documented API rather than files. But it is a different shape from our "files + command hooks + headless CLI" pattern: the Provider would be an HTTP/SSE client of a server that has to be running.
2. **GitHub Copilot CLI.** It fits our existing pattern best: JSONL files, a blocking `permissionRequest` hook that answers like Claude's and Codex's, and a resume guarded against a second writer. The costs are an undocumented event schema, closed source, and Copilot terms.
3. **Gemini CLI.** Clean, open JSONL, but its hooks can't answer Approvals and resume has no guard. Qwen Code comes almost free after it.
4. **Grok Build**, which now carries Cursor's CLI users. Easy files, but usage is unclear and its public source lags.

Two notes on hooks:
- **Cross-firing.** Copilot CLI also reads `.claude/settings.json` hooks, but only at repo level ([hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference)); our hooks live in the user's global `~/.claude/settings.json`. Grok Build reads `.claude/settings.json` too, and at which level is unverified. Either could send Claude-shaped events from a non-Claude session into our channel. The forwarder should tag every event with the Provider whose installer wrote the entry, and the app should drop any event whose session id the tagged Provider doesn't list.
- **Grok and Antigravity**, named in the Glossary as later Providers: Grok is Easy, now that it is Grok Build. Antigravity is Closed: nothing readable or documented.

## The seam: smallest change that makes a Provider one piece

This is what #91 A5 lists, and a ruling on each point.

### 1. A Provider list in main: `createProviderSet`

Add a new file, `src/providers/provider-set.ts`, that combines the Providers into **one `Provider`**:
- `list` merges the Providers' lists, newest first. If one Provider fails, its rows go and the others stay.
- `thread`, `send` and `start` find the owning Provider.
- `watch` fans in: any Provider's change calls `onChange`.

`main.ts` swaps `claudeCode` for `providers = createProviderSet([claudeCode, codex])` and otherwise reads as it does now. `transcriptStatus`, the overlay, the reply holds and the IPC handlers are untouched.

```ts
export interface Provider {
  /** Stable key, never shown: 'claude-code', 'codex'. Tags hook events and logs. */
  readonly key: string;
  list(): Promise<SessionSummary[]>;
  thread(id: string): Promise<Thread>;
  watch(onChange: () => void): () => void;
  /** Absent: the Provider can't reply at all (every row's canReply is false). */
  send?(id: string, text: string, onSteps: (items: ThreadItem[]) => void, marker?: string): Promise<string | null>;
  /** Absent: the Provider can't start a New session. */
  start?(id: string, folder: string, text: string, onSteps: (items: ThreadItem[]) => void, marker?: string): Promise<string | null>;
  /**
   * True when the tool itself refuses to resume a session another process holds (Codex's writer
   * lock), so a reply needs no Released from hooks; false when a second writer would fork it
   * (Claude Code, research 0003).
   */
  readonly guardsResume: boolean;
}
// provider-set.ts
export function createProviderSet(providers: Provider[]): Provider & { ownerOf(id: string): Provider | undefined };
```

### 2. Session ids keyed by Provider: an owner map, not a prefix

Each id stays the Provider's own. The set keeps `id → Provider` from its newest list, and `thread`, `send` and the `released` check route by it. An id two Providers both list is kept for the first Provider only and logged, so the other Provider's session never gets the wrong reply. Ids that are neither listed nor starting get the "gone" note.

Why not a `codex:<id>` prefix:
- Every id format in sight is unique on its own: UUIDv4 for Claude Code, UUIDv7 for Codex, Grok Build and OpenCode's `ses_…`, UUIDs for Gemini and Copilot.
- A prefix would touch the overlay's statuses, approvals, reply holds, the hook adapter, `isSessionId` (no `:`), every IPC validator and the renderer, and buy nothing today.

Revisit this if a Provider without unique ids is ever added. Aider has none, which is one reason it ranks low.

### 3. Status events: hooks stay per-Provider, through one forwarder and channel

**Ruling: the Provider interface gets no Status events.** Codex's hooks share Claude Code's event names, payload keys and `PermissionRequest` decision shape. So the forwarder, the sealed channel (ADR 0003), the hook adapter and `approvalWiring` serve both, with two small changes:
- The installed command gains `--provider <key>`. The forwarder adds that key to every message. The adapter and approvals drop an event whose `session_id` the named Provider doesn't list or isn't starting, which also takes care of cross-firing.
- The forwarder's blocking rule depends on the Provider:
  - **Claude Code:** unchanged.
  - **Codex:** block `PermissionRequest` only under the app's reply marker, and never offer Always.

What each Provider does own is a **hook installer**: Claude Code's writes `settings.json` (today's `hook-installer.ts`), Codex's writes `~/.codex/hooks.json`. Each has its own consent and Settings switch, and `--remove-hooks` runs them all. This keeps Status and Approvals in the one place that already has its threat model (ADR 0003).

Moving them into each Provider would duplicate that place, or force a callback interface on a channel that is one module today.

### 4. Per-Provider capabilities

- **`canReply` and `canAnswer` stay per session** on `SessionSummary`, as now. They differ per session: a terminal-run session versus a desktop-run one, and our own run versus another.
- **`canStart` is per Provider**: whether `start` exists. The New session flow stays Claude Code only until a later ticket adds a Provider pick to `IPC.start`; until then the set routes `start` to the first Provider that has one.
- **`guardsResume`** replaces the `overlay.view().released.includes(id)` check for Providers that guard themselves. In main:

  ```ts
  if (!providers.ownerOf(id)?.guardsResume && !released.includes(id)) HELD
  ```

- **The Open Claude link** in the thread view is Claude-specific. A Codex row shows no link; an "Open Codex" deep link is out of scope.

## What only a run can settle

These need a throwaway Codex session, run by Daniel or with his go-ahead. Never his real threads.

1. **Desktop app holding a thread.** Does a thread that is only *open* in the desktop app hold its writer lock, so that `codex exec resume` is refused? And if not, does a reply written meanwhile show up in the app?
2. **TUI holding a thread.** The same check for a thread held open in the TUI.
3. **User hooks in the desktop app.** Does the desktop app fire user `~/.codex/hooks.json` hooks once they are trusted in Settings > Hooks? And does a `PermissionRequest` returning `{}` at once leave its dialog alone?
4. **Reverted threads.** After a revert, is the newest-mtime `<thread>_<rollout>` file the live one? `state_5.threads.rollout_path` says which, and the files alone can't.
5. **Minimum version.** The first `cli_version` that has the writer lock.

## Proposed tickets

Each is a vertical slice; each needs the ones before it unless noted.

**1. Provider set (refactor, no behaviour change)**
- Acceptance:
  - `provider-set.ts`, with contract tests: lists merge newest first; one Provider failing keeps the others' rows; `thread` and `send` route to the owner; an id two Providers list goes to the first and is logged; an unknown id gets the gone note; `watch` fans in and its stop function stops all; `start` goes to the first Provider that has one.
  - `Provider` gains `key` and `guardsResume`; `send` and `start` become optional.
  - `main.ts` uses the set with Claude Code only, and the `released` check goes through `guardsResume`.
  - Every existing test passes unchanged.
- Blockers: none.

**2. Codex read-only: list, Thread, Status from files**
- Acceptance:
  - `src/providers/codex.ts` over `CODEX_HOME` (default `~/.codex`), read-only.
  - Finding files: finds `sessions/**/rollout-*.jsonl[.zst]`, with plain winning over `.zst`; one row per thread id (the newest rollout); sub-agent and `--ephemeral` threads skipped.
  - Each row:
    - title from the newest `session_index.jsonl` name, else the first real user message (injected context skipped);
    - project from `session_meta.cwd`;
    - `replying` from `task_started` against `task_complete`/`turn_aborted`;
    - preview from `last_agent_message`;
    - mark `CX`;
    - `canReply` and `canAnswer` false.
  - The Thread comes from `response_item` messages and tool calls, with the same bounds as Claude Code's.
  - Bounded reads: `.zst` stream-decompressed with a bounded tail and cached by size and mtime; a 28 MB live file opens as fast as a Claude Code one.
  - Unknown lines are skipped; a bad file gets a row note.
  - Tests use synthetic fixtures only, never a real rollout.
  - Codex rows show no Open Claude link.
- Blockers: 1.

**3. Codex live Status through hooks** (not `notify`, which is legacy, Done-only, passes text in argv, and is already taken here)
- Acceptance:
  - A Codex installer adds `SessionStart`, `UserPromptSubmit`, `PermissionRequest`, `PostToolUse`, `Stop` and `SessionEnd` (with `"timeout": 3`) to `~/.codex/hooks.json`. Each runs the forwarder with `--provider codex`, quoted for cmd.exe and `sh`.
  - It is behind its own consent and Settings switch, and is removed by `--remove-hooks`.
  - It never touches `notify` or Codex's trust state. Settings tells the user to trust the hooks in Codex (`/hooks` or Settings > Hooks).
  - The forwarder never blocks a Codex `PermissionRequest` without our marker, so the session shows Needs approval while Codex's own dialog is shown.
  - Events are dropped unless the Codex Provider lists the session.
- Blockers: 1, 2. Run checks 3 above. Daniel's answer on writing `hooks.json` and on re-trusting after each app update.

**4. Codex reply, and Approvals for our own runs**
- Acceptance:
  - `send` runs `codex exec --json resume <uuid> -` with the text on stdin, in the session's cwd, with our marker. It is offered only for UUID ids of threads a terminal ran (`codex_cli_rs` or `codex_exec`) whose `cli_version` is at least the writer-lock version.
  - "already has an active writer" becomes the "open somewhere else" note.
  - `guardsResume` is true.
  - A `PermissionRequest` under our marker blocks and is answered Allow or Deny from the Peek, never Always.
  - Steps stream from `item.*` events.
- Blockers: 2, and 3 for Approvals. Run checks 1, 2 and 5. A `codex` CLI on PATH (Daniel).

**5. The next agent: GitHub Copilot CLI or OpenCode**
- Acceptance: one Provider file, read-only first (list, Thread, Status), passing the same contract tests. Its hook installer, or SSE client, is a separate slice, as Codex's are.
- Blockers: 1. Daniel picks:
  - **Copilot CLI** fits the existing files + hooks + CLI pattern;
  - **OpenCode** has more users but needs an HTTP/SSE client of its local server.

## Questions only Daniel can answer

1. **Install the Codex CLI?** Install it (`npm i -g @openai/codex`) for replies, or should Codex stay read-only plus Status? The desktop app's bundled binary is not one we should run.
2. **Codex hooks.** Is it OK for the app to add entries to `~/.codex/hooks.json`, given that Codex makes you trust them by hand, and again after each app update or move? `notify` stays the computer-use helper's.
3. **Desktop-app threads.** Which of your Codex threads run in a terminal, and which only in the desktop app? Desktop-only threads stay read-only until run checks 1 and 3 are done.
4. **Next agent.** Copilot CLI or OpenCode: do you use either?

## Sources

- Codex source at [`fa16aac8053c`](https://github.com/openai/codex/tree/fa16aac8053c):
  - [rollout persistence policy](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/policy.rs)
  - [writer lock](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/writer_lock.rs)
  - [compression](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/compression.rs)
  - [file names](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/rollout_file_name.rs)
  - [session index](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/rollout/src/session_index.rs)
  - [protocol types](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/protocol/src/protocol.rs)
  - [legacy notify](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/hooks/src/legacy_notify.rs)
  - [hook schemas](https://github.com/openai/codex/tree/fa16aac8053c/codex-rs/hooks/schema/generated)
  - [hook command runner](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/hooks/src/engine/command_runner.rs)
  - [exec](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/exec/src/lib.rs) and [exec CLI](https://github.com/openai/codex/blob/fa16aac8053c/codex-rs/exec/src/cli.rs)
- Codex docs: [hooks](https://learn.chatgpt.com/docs/hooks), [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode), [config reference](https://developers.openai.com/codex/config-reference).
- Node: [zlib zstd](https://nodejs.org/api/zlib.html#zlibzstddecompressbuffer-options-callback), [node:sqlite](https://nodejs.org/api/sqlite.html).
- Other agents: linked inline in their table above.
