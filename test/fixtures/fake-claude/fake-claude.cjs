// The pretend `claude` for tests and hands-on runs (spec #54, Testing Decisions): put this folder
// first on PATH and the app finds it instead of the real Claude Code, so no test spends tokens.
//
// Each call appends one JSON line to FAKE_CLAUDE_LOG: its arguments, working folder, everything it
// read on stdin, and the names of the CLAUDE* variables it was given.
//
// It answers `-p --resume <id> --output-format stream-json` (a reply, #62) and `-p --session-id <id>
// --output-format stream-json` (a new session, #64) the way Claude Code 2.1.302 does, in stream-json
// on stdout, as FAKE_CLAUDE_MODE_FILE (a JSON file, read at each call) says; without one it replies
// "OK". A new session's transcript is written as the real one writes it: the prompt at once, then
// each step as it streams, in projects/<the folder, each character not a letter or digit made `-`>;
// only under CLAUDE_CONFIG_DIR, never a real ~/.claude. Signed out, the prompt is still written, as
// the real one writes it (#64 real check); error and exit write nothing. The modes:
//   { "mode": "reply", "reply": "text", "delayMs": 300 }  streams the reply in two parts, `delayMs`
//       apart, and appends the prompt and the reply to the session's transcript, but only under
//       CLAUDE_CONFIG_DIR: never a real ~/.claude
//   { "mode": "signed-out", "delayMs": 0 }  after `delayMs`, ends with an error result asking to log in, exit code 1
//   { "mode": "crash", "delayMs": 0 }  streams a start (a new session writes one step), then dies after `delayMs`
//       with exit code 3 and no result
//   { "mode": "exit", "stderr": "text" }  writes `stderr` (default "Error: something went wrong") and exits with code 2
//   { "mode": "error", "stderr": "text" }  ends with an error result that is no sign-in problem, writes `stderr`
//       (default none), exit code 1
//   { "mode": "hang", "toolPidFile": path }  streams a start, then never ends; with toolPidFile it first
//       starts a long-running child, as a tool would, and writes its pid there
const { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeSync } = require('node:fs');
const { join } = require('node:path');

const args = process.argv.slice(2);
const read = () => {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return ''; // No stdin (a hand run from a terminal).
  }
};
const stdin = args.includes('-p') ? read() : '';

if (process.env.FAKE_CLAUDE_LOG) {
  const claudeEnv = Object.keys(process.env).filter((name) => /^CLAUDE/i.test(name));
  appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ args, cwd: process.cwd(), stdin, claudeEnv, replyMarker: process.env.TERMINAL_SESSIONS_REPLY ?? null })}\n`);
}

const modeFile = process.env.FAKE_CLAUDE_MODE_FILE;
const { mode = 'reply', reply = 'OK', delayMs = 0, toolPidFile, stderr } = modeFile && existsSync(modeFile) ? JSON.parse(readFileSync(modeFile, 'utf8')) : {};
/** A new session's id (`--session-id`), or null for a reply. */
const newId = args.includes('--session-id') ? args[args.indexOf('--session-id') + 1] : null;
const id = newId ?? args[args.indexOf('--resume') + 1];
// Written at once, line by line, as Claude Code streams: process.stdout may hold a pipe's writes back.
const out = (line) => writeSync(1, `${JSON.stringify(line)}\n`);
const assistant = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: id });
const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Appends the prompt and the reply to session `id`'s transcript, as Claude Code does, only under CLAUDE_CONFIG_DIR. */
function appendTranscript(text) {
  const projects = process.env.CLAUDE_CONFIG_DIR && join(process.env.CLAUDE_CONFIG_DIR, 'projects');
  if (!projects || !existsSync(projects)) return;
  const folder = readdirSync(projects).find((name) => existsSync(join(projects, name, `${id}.jsonl`)));
  if (!folder) return;
  const line = (entry) => `${JSON.stringify({ sessionId: id, cwd: process.cwd(), entrypoint: 'sdk-cli', timestamp: new Date().toISOString(), ...entry })}\n`;
  appendFileSync(
    join(projects, folder, `${id}.jsonl`),
    line({ type: 'user', message: { role: 'user', content: stdin } }) + line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' } }),
  );
}

/** Appends `entry` to the new session's transcript, made in its project folder, only under CLAUDE_CONFIG_DIR. */
function writeNew(entry) {
  const projects = process.env.CLAUDE_CONFIG_DIR && join(process.env.CLAUDE_CONFIG_DIR, 'projects');
  if (!newId || !projects) return;
  const folder = join(projects, process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(folder, { recursive: true });
  appendFileSync(join(folder, `${newId}.jsonl`), `${JSON.stringify({ sessionId: newId, cwd: process.cwd(), entrypoint: 'sdk-cli', timestamp: new Date().toISOString(), ...entry })}\n`);
}
/** One step of the new session's answer: the last ends the turn; one before it says the turn goes on, as one before a tool call does. */
const newAnswer = (text, end) => writeNew({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: end ? 'end_turn' : 'tool_use' } });

async function run() {
  if (mode === 'exit') {
    process.stderr.write(stderr ?? 'Error: something went wrong\n');
    process.exit(2);
  }
  out({ type: 'system', subtype: 'init', session_id: id, cwd: process.cwd(), tools: [] });
  if (mode === 'signed-out') {
    writeNew({ type: 'user', message: { role: 'user', content: stdin } });
    await later(delayMs);
    out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', session_id: id });
    process.exit(1);
  }
  if (mode === 'error') {
    if (stderr) process.stderr.write(stderr);
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Something else broke', session_id: id });
    process.exit(1);
  }
  writeNew({ type: 'user', message: { role: 'user', content: stdin } });
  if (mode === 'crash') {
    newAnswer('On it.', false);
    await later(delayMs);
    process.exit(3);
  }
  if (mode === 'hang') {
    if (toolPidFile) {
      const tool = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], { stdio: 'ignore' });
      require('node:fs').writeFileSync(toolPidFile, String(tool.pid));
    }
    return setInterval(() => {}, 60_000);
  }
  const half = Math.ceil(reply.length / 2);
  out(assistant(reply.slice(0, half)));
  newAnswer(reply.slice(0, half), false);
  await later(delayMs);
  out(assistant(reply.slice(half)));
  newAnswer(reply.slice(half), true);
  await later(delayMs);
  if (!newId) appendTranscript(reply);
  out({ type: 'result', subtype: 'success', is_error: false, result: reply, session_id: id });
}

void run();
