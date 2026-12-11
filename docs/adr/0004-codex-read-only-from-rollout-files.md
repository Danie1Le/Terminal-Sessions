---
status: accepted
---

# Codex is read from its rollout files, read-only

Codex threads join the Session list as a second Provider (#133, research 0004), read only from the rollout files Codex itself treats as authoritative: `CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl`, and `.jsonl.zst` for a rollout Codex compressed after 7 days untouched (the plain file wins when both exist). Names come from `session_index.jsonl`. Status comes from the files alone: Working while the newest `task_started` has no `task_complete`, `turn_complete` or `turn_aborted` with its turn id; an interrupted turn (`turn_aborted`) has no reply and raises no Done card. The Provider has no `send` or `start`, every row's `canReply` and `canAnswer` are false, and a Codex thread shows no Open Claude link. A compressed rollout is stream-decompressed with Node's own `zlib` zstd (Node 22.15+, Electron 45's Node 24), keeping only its two ends and never past 64 MiB. Its row is cached by the file's size and modified time, so a list decompresses a cold file once per change; opening its Thread decompresses it again, which is cheap at that cap. A file refused as too large isn't decompressed again until it changes. No link under `CODEX_HOME` is followed, and nothing whose real path is outside it is read.

## Considered Options

- **Codex's SQLite indexes** (`state_5.sqlite`, `thread_history_1.sqlite`): titles and turn status in one query, but they are Codex's private caches, versioned by file name and written in WAL mode; reading them live means mapping their `-shm` file, and `immutable=1` gives a stale view.
- **A native zstd addon or npm package**: not needed, as Node's `zlib` has zstd; one more dependency to pin and build for two platforms.
- **Replies and Approvals now**: they need the `codex` CLI installed, Codex hooks the user trusts by hand, and run checks on the writer lock (research 0004, tickets 3 and 4). Read-only first ships the list and Thread without any of that.

## Consequences

- Needs approval never shows for a Codex thread: Codex keeps Approval requests out of its files, and no Codex hook is installed yet. A Working turn waiting on one reads as Working.
- Since #149 the bullet above holds only for Status from the files: the user can also add Codex command hooks (`CODEX_HOME/hooks.json`, asked first, as for Claude Code: ADR 0003) that run the forwarder with `--provider codex`, so a Codex session shows Working, Needs approval and Done as they happen. Their `PermissionRequest` never blocks and answers nothing: Codex asks in its own window, and the Peek offers no Approve or Deny for Codex. Codex runs a hook only once the user trusts it (Settings > Hooks, or `/hooks`), and trust is by the entry's hash, so the app never writes trust, and moving or updating it means trusting them again; a start that rewrites them opens the consent window to say so. Without them, or before trust, Status comes from the files as above. The app writes to `CODEX_HOME` only that file (and its backup beside it), only after a yes; the threads stay read-only.
- The rollout format is Codex's own: unknown lines are skipped, a file that can't be read or decompressed, or decompresses past the cap, lists with a note, and tests use synthetic fixtures only.
- A sessions folder that is itself a link (to another drive, say) isn't read.
- A sub-agent's thread is never a row of its own. Of a reverted thread's several rollouts the newest modified one is read, until a run shows which is live (research 0004, run check 4).
