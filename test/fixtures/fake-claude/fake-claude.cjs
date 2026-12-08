// The pretend `claude` for tests and hands-on runs (spec #54, Testing Decisions): put this folder
// first on PATH and the app finds it instead of the real Claude Code, so no test spends tokens.
// Each call appends its arguments and working folder, as one JSON line, to FAKE_CLAUDE_LOG.
// Later tickets make it replay recorded stream-json; for now it only records and exits.
const { appendFileSync } = require('node:fs');

if (process.env.FAKE_CLAUDE_LOG) {
  appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() })}\n`);
}
