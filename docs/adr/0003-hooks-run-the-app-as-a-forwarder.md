---
status: accepted
---

# Hooks run the app itself as a forwarder over a sealed per-user channel

Our Claude Code hooks used to be `http` hooks to `127.0.0.1:47615`. Any account on the computer could hold that port while the app wasn't listening, receive every prompt, tool output and reply, and answer with text Claude Code feeds back to the Agent (#65). The hooks are now exec-form `command` hooks that run the app's own executable with `--terminal-sessions-hook <channel folder>`. That forwarder reads the hook payload from stdin, keeps only what Status needs (session id, event, notification type, the reply's first line, the title or folder name, the Remote Control id), and sends it to the running app, sealed with AES-256-GCM under a key the app makes afresh at each start and keeps in its userData folder, readable by this account only. The channel is a Unix socket in a 0700 folder on macOS and Linux, and a named pipe named after the key on Windows. The forwarder always prints `{}` (no decision, no context) and exits 0, within 2 s at most and at once when there is no app; it never reads a reply back into Claude Code.

We chose the app's own executable because Node can't be assumed: Claude Code's native install ships no Node, and macOS has no interpreter we may count on. Exec form (`command` plus `args`) needs no shell, so the quoting rules of Git Bash, PowerShell and `sh` never apply. Sealing is there because Node can't narrow a Windows pipe's ACL, and pipe names are global there: another account can create a pipe of the same name first, and the forwarder can't tell whose pipe it reached. With the seal, such a squatter gets only ciphertext, and anything the app reads that isn't sealed with this start's key is dropped. The forwarder is done once its message is handed to the OS, so a squatter that never closes the connection can't hold a hook up either. On macOS and Linux the forwarder reads no key, and so sends nothing, from a channel folder that isn't this account's alone.

## Considered Options

- **Keep `http` hooks with a token header**: Claude Code sends the header to whoever holds the port, so a token proves nothing.
- **`ELECTRON_RUN_AS_NODE=1` with a small script**: starts faster (about 55 ms against 90 ms here) and prints nothing of its own, but setting an environment variable needs shell form, whose shell differs by platform and by whether Git Bash is installed, and it rules out turning off Electron's RunAsNode fuse when the app is packaged.
- **A plain script for an interpreter that is always there** (PowerShell, `sh` plus `nc`): PowerShell takes 300 ms or more to start on every tool call, and neither can trim JSON or seal it without more moving parts.
- **Verify the pipe's owner from the forwarder** (`GetNamedPipeServerProcessId`): needs native code.

## Consequences

- Each hook starts the app's executable: about 90 ms on Windows once warm (400 ms cold), added to every prompt, tool call and reply. Hooks stay synchronous so events keep their order.
- Packaging (#11) can turn off the RunAsNode, NODE_OPTIONS and inspect fuses: the forwarder needs none of them. On macOS the packaged app should set `LSUIElement`, so a hook never shows a Dock icon; this is not yet checked on a Mac.
- Electron on Windows prints a newline to stdout before any of our code runs. Claude Code would read a newline alone as plain-text output, so the forwarder prints `{}` after it, which Claude Code reads as JSON with nothing in it (it trims before parsing).
- The entries name the executable's path, so each start brings them up to date in place, as before. Deleting the app without turning the hooks off leaves entries Claude Code reports as failed.
- A later Approval from the Peek (#63) can answer on the same connection, sealed the other way, before the app closes it.
- Other programs running as the same user can still read the key and post fake Status, as with the old endpoint; they could already read the transcripts.
- Replay, accepted: on Windows the pipe has no per-user ACL and its name can be seen, so another account that got hold of a sealed event could send it again within the same app run (the next start's key turns it away). Getting one is hard: the default ACL lets other accounts read but not create an instance of the app's pipe, and the app writes nothing back; an event caught on a squatted pipe after Quit is sealed with a key the next start no longer uses. At worst it repeats a Status the Code session already had (a Done card, a Needs approval dot) and learns nothing. A counter or a cache of seen IVs in the app would cost more code than that is worth; revisit if the channel ever carries an Approval decision (#63).
