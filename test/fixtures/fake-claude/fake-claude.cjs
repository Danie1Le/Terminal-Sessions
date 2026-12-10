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
//   { "mode": "crash", "delayMs": 0, "untilFile": path }  streams a start (a new session writes one step), then
//       dies after `delayMs`, or once `untilFile` exists if given, with exit code 3 and no result
//   { "mode": "exit", "stderr": "text" }  writes `stderr` (default "Error: something went wrong") and exits with code 2
//   { "mode": "error", "stderr": "text" }  ends with an error result that is no sign-in problem, writes `stderr`
//       (default none), exit code 1
//   { "mode": "hang", "toolPidFile": path }  streams a start, then never ends; with toolPidFile it first
//       starts a long-running child, as a tool would, and writes its pid there
//   { "mode": "approval", "tool": "Write", "input": {...}, "reply": "text" }  asks to use `tool` (#63): runs the
//       PermissionRequest command hook in CLAUDE_CONFIG_DIR's settings.json, as Claude Code 2.1.302 runs it (the
//       payload on stdin, killed at its timeout, CLAUDE_CODE_ENTRYPOINT=sdk-cli), and goes by what it prints:
//       allow runs the tool (PostToolUse hook) and replies `reply`; Always also adds its rule to the folder's
//       .claude/settings.local.json as Claude Code does; deny, or no decision (-p asks nobody), replies that it
//       couldn't. Logs the hook's output as { approval } to FAKE_CLAUDE_LOG. Then the Stop hook.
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
const { mode = 'reply', reply = 'OK', delayMs = 0, untilFile, toolPidFile, stderr, tool = 'Write', input = {} } = modeFile && existsSync(modeFile) ? JSON.parse(readFileSync(modeFile, 'utf8')) : {};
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

/** The first command hook for `event` in CLAUDE_CONFIG_DIR's settings.json, or null. */
function hookFor(event) {
  try {
    const settings = JSON.parse(readFileSync(join(process.env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
    return settings.hooks[event].flatMap((group) => group.hooks).find((hook) => hook.type === 'command') ?? null;
  } catch {
    return null;
  }
}

/**
 * Runs our command hook for `event` with `payload` as Claude Code does: exec form, the payload on
 * stdin, killed at its timeout. Resolves with what it printed, trimmed ('' for none or no hook).
 * Not as Electron-as-Node: the hook is the app itself.
 */
function runHook(event, payload) {
  const hook = hookFor(event);
  if (!hook) return Promise.resolve('');
  // FAKE_HOOK_ENV (JSON) puts back variables a test changed for the app: Electron started with the
  // smoke's temp USERPROFILE crashes at start (NOTES #65), and Claude Code gives hooks the user's own.
  const env = { ...process.env, ...JSON.parse(process.env.FAKE_HOOK_ENV ?? '{}'), CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' };
  delete env.ELECTRON_RUN_AS_NODE;
  return new Promise((resolve) => {
    const child = require('node:child_process').spawn(hook.command, hook.args ?? [], { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let printed = '';
    child.stdout.on('data', (chunk) => (printed += chunk));
    const timeout = setTimeout(() => child.kill(), (hook.timeout ?? 60) * 1000);
    child.on('error', () => resolve(''));
    child.on('close', () => {
      clearTimeout(timeout);
      resolve(printed.trim());
    });
    child.stdin.end(JSON.stringify({ session_id: id, transcript_path: 'fake.jsonl', cwd: process.cwd(), hook_event_name: event, ...payload }));
  });
}

/** Adds `rules` to the folder's .claude/settings.local.json, as Claude Code does for an `addRules` to localSettings. */
function addLocalRules(rules) {
  const file = join(process.cwd(), '.claude', 'settings.local.json');
  mkdirSync(join(process.cwd(), '.claude'), { recursive: true });
  const settings = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const allow = (settings.permissions ??= {}).allow ??= [];
  for (const rule of rules) allow.push(rule.ruleContent === undefined ? rule.toolName : `${rule.toolName}(${rule.ruleContent})`);
  require('node:fs').writeFileSync(file, JSON.stringify(settings, null, 2));
}

/** The approval mode's turn: ask, then go by the answer. Resolves with the reply text. */
async function askAndRun() {
  const printed = await runHook('PermissionRequest', { tool_name: tool, tool_input: input, permission_suggestions: [] });
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ approval: printed })}\n`);
  let decision = null;
  try {
    decision = JSON.parse(printed).hookSpecificOutput.decision;
  } catch {
    // {} or nothing: no decision, and -p asks nobody, so the tool is denied.
  }
  if (decision?.behavior !== 'allow') return `I couldn't use ${tool}: ${decision?.message ?? 'permission was not granted'}`;
  for (const update of decision.updatedPermissions ?? []) {
    if (update.type === 'addRules' && update.destination === 'localSettings') addLocalRules(update.rules);
  }
  await runHook('PostToolUse', { tool_name: tool, tool_input: input, tool_response: {} });
  return reply;
}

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
    if (untilFile) while (!existsSync(untilFile)) await later(50);
    else await later(delayMs);
    process.exit(3);
  }
  if (mode === 'approval') {
    newAnswer(`Using ${tool}.`, false);
    const answer = await askAndRun();
    out(assistant(answer));
    newAnswer(answer, true);
    if (!newId) appendTranscript(answer);
    await runHook('Stop', { last_assistant_message: answer });
    out({ type: 'result', subtype: 'success', is_error: false, result: answer, session_id: id });
    return;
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
