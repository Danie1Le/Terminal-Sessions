import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { claudeAppDataFolders, findAppSession, SHARED_TITLE } from './claude-app-sessions';

/**
 * Replies into a session the Claude desktop app runs (Windows): the app holds each open session in
 * its own `claude` process and a second writer would fork it (research 0003, ADR 0005), so the
 * reply is typed into the app's own message box, as if the user had: Windows UI Automation opens
 * the session in the app's sidebar by its title, checks the box is empty, types the text as
 * keystrokes (an editor ignores text set any other way) and presses Enter. Focus goes back where it
 * was, and a minimized window is minimized again, however the script ends.
 *
 * It stops, typing nothing, when it can't be sure where the text would go: the app isn't open, the
 * title names no sidebar entry or more than one, no heading outside the sidebar shows the title
 * after the click, or the box already holds text (the user's own draft is never touched or sent).
 * It types in short chunks and checks before each, and again just before Enter, that the box still
 * has the keyboard focus; if not it stops at once and presses nothing more.
 */

/** Where to type: the app's process name and window title, the session's sidebar title, the text. */
export interface AppTyping {
  process: string;
  window: string;
  session: string;
  text: string;
}

/** The Claude desktop app, as Windows names it; TS_CLAUDE_APP_PROCESS/WINDOW point tests at a stand-in. */
export function claudeAppTarget(env: NodeJS.ProcessEnv): Pick<AppTyping, 'process' | 'window'> {
  return { process: env.TS_CLAUDE_APP_PROCESS || 'claude', window: env.TS_CLAUDE_APP_WINDOW || 'Claude' };
}

/** Said when the reply may have reached the app after Enter was pressed, so sending again may send it twice. */
export const MAYBE_SENT = 'The reply may have been sent in the Claude app. Check the app before sending again';
/** Said when typing stopped partway for a reason the script couldn't report. */
const STOPPED = 'Typing into the Claude app stopped partway, so the reply wasn’t sent. Check the app’s message box before sending again';
const FAILED = 'Couldn’t type into the Claude app';

/** What each outcome the script reports means for the user; `ok` is none. */
export const PROBLEMS: Record<string, string> = {
  'no-app': 'The Claude app isn’t open. Open it, then send again',
  'no-session': 'The Claude app’s records list this session, but its sidebar doesn’t show it',
  // The sidebar has two entries with the title: the same problem as two records sharing it.
  'many-sessions': SHARED_TITLE,
  'not-opened': 'Couldn’t open this session in the Claude app',
  'no-box': 'Couldn’t reach the Claude app’s message box',
  draft: 'The Claude app has unsent text in this session’s message box. Send or clear it there first',
  typing: 'The reply didn’t type correctly into the Claude app, so it wasn’t sent',
  left: 'The reply didn’t type correctly into the Claude app, so it wasn’t sent. Its message box was left as it was: check it there before sending again',
  timeout: 'Typing into the Claude app took too long, so the reply wasn’t sent',
  'focus-lost':
    'Another window took the focus while the reply was typed into the Claude app, so it wasn’t sent. Part of it may have been typed into that window: check it',
  'not-taken': 'The Claude app didn’t seem to take the reply: it’s still in the app’s message box. Check the app before sending again',
  'maybe-sent': MAYBE_SENT,
  stopped: STOPPED,
};

/**
 * The note for the script's output: its last line (`RESULT:<outcome>`), null when the reply was
 * sent. With no outcome (the script was killed or crashed), the furthest `STAGE:` line it printed
 * decides: past Enter (`STAGE:sent`) the reply may have gone, so the note says to check first.
 */
export function typingProblem(output: string): string | null {
  const outcome = /RESULT:([a-z-]+)\s*$/.exec(output.trim())?.[1];
  if (outcome === 'ok') return null;
  if (outcome !== undefined) return PROBLEMS[outcome] ?? FAILED;
  if (output.includes('STAGE:sent')) return MAYBE_SENT;
  if (output.includes('STAGE:typing')) return STOPPED;
  return FAILED;
}

/** How long one reply may take to type and send, at most; the script gives up well before (DEADLINE_S). */
const TIMEOUT_MS = 90_000;

/** Windows PowerShell by full path, never looked up in the current folder or PATH. */
function powershell(env: NodeJS.ProcessEnv): string {
  return join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * Types `typing.text` into the app's session `typing.session` and sends it. Resolves null once the
 * app took it, else a short note why not. Never rejects. Windows only.
 */
export function typeIntoApp(typing: AppTyping, run: typeof execFile = execFile): Promise<string | null> {
  return new Promise((resolve) => {
    const child = run(
      powershell(process.env),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
      { timeout: TIMEOUT_MS, windowsHide: true },
      (_error, stdout) => resolve(typingProblem(String(stdout))),
    );
    // The text goes on stdin, never on the command line, as base64 so no encoding mangles it.
    child.stdin?.end(Buffer.from(JSON.stringify(typing), 'utf8').toString('base64') + '\n');
  });
}

/** Said when a reply comes while another is being typed into the Claude app. */
export const APP_BUSY = 'Another reply is being typed into the Claude app. Send this one once it’s done';
/** Whether a reply is being typed into the Claude app now, for any session. */
let appBusy = false;
/** Whether a reply is being typed into the Claude app now, so another can be refused before it starts. */
export const typingIntoApp = (): boolean => appBusy;

/**
 * Types `text` into the Claude app's own session for Claude Code session `id` (found in the app's
 * records, then typed by its title); null once sent, else why not. One reply at a time across all
 * sessions: the app has one window, and a second run clicking another session while the first
 * types or presses Enter would send into the wrong one. Never rejects.
 */
export async function replyInClaudeApp(id: string, text: string, env: NodeJS.ProcessEnv = process.env, type = typeIntoApp): Promise<string | null> {
  if (appBusy) return APP_BUSY;
  appBusy = true;
  try {
    const found = await findAppSession(await claudeAppDataFolders(env), id);
    if ('problem' in found) return found.problem;
    return await type({ ...claudeAppTarget(env), session: found.title, text });
  } catch {
    return FAILED;
  } finally {
    appBusy = false;
  }
}

/**
 * The UI Automation script typeIntoApp runs; reads one base64 JSON AppTyping line on stdin and
 * prints `STAGE:typing` before the first keystroke, `STAGE:sent` before Enter and `RESULT:<outcome>`
 * last. Every way out goes through Restore (focus back, minimize again).
 */
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$DEADLINE_S = 60
$CHUNK = 32
$clock = [Diagnostics.Stopwatch]::StartNew()
$LF = [string][char]10
$script:win = $null; $script:hwnd = [IntPtr]::Zero; $script:wp = $null; $script:wasMinimized = $false
$script:before = [IntPtr]::Zero; $script:box = $null; $script:focusLost = $false; $script:typing = $false; $script:entered = $false
function Stage($s) { [Console]::Out.WriteLine("STAGE:$s"); [Console]::Out.Flush() }
function Late() { $clock.Elapsed.TotalSeconds -gt $DEADLINE_S }

function Run {
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class TsKeys {
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit, Size=40)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KEYBDINPUT ki; }
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  static INPUT K(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.ki.wVk = vk; i.ki.wScan = scan; i.ki.dwFlags = flags; return i; }
  static uint Send(System.Collections.Generic.List<INPUT> l) { return SendInput((uint)l.Count, l.ToArray(), Marshal.SizeOf(typeof(INPUT))); }
  public static uint Type(string text) {
    var l = new System.Collections.Generic.List<INPUT>();
    foreach (char ch in text) {
      if (ch == '\r') continue;
      if (ch == '\n') { l.Add(K(0x10,0,0)); l.Add(K(0x0D,0,0)); l.Add(K(0x0D,0,2)); l.Add(K(0x10,0,2)); continue; }
      l.Add(K(0, ch, 4)); l.Add(K(0, ch, 6));
    }
    return Send(l);
  }
  public static uint Enter() { var l = new System.Collections.Generic.List<INPUT>(); l.Add(K(0x0D,0,0)); l.Add(K(0x0D,0,2)); return Send(l); }
  public static uint ClearAll() { var l = new System.Collections.Generic.List<INPUT>(); l.Add(K(0x11,0,0)); l.Add(K(0x41,0,0)); l.Add(K(0x41,0,2)); l.Add(K(0x11,0,2)); l.Add(K(0x2E,0,0)); l.Add(K(0x2E,0,2)); return Send(l); }
}
"@
$A = [System.Windows.Automation.AutomationElement]
$CT = [System.Windows.Automation.ControlType]
$Scope = [System.Windows.Automation.TreeScope]
$All = [System.Windows.Automation.Condition]::TrueCondition
$Walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
$job = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine())) | ConvertFrom-Json
$text = [string]$job.text

function Elements() { @($script:win.FindAll($Scope::Descendants, $All)) }
function Edits($els) { @($els | Where-Object { $_.Current.ControlType -eq $CT::Edit -and $_.Current.IsEnabled -and $_.Current.IsKeyboardFocusable }) }
function BoxText() {
  try { return $script:box.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value } catch {}
  try { return $script:box.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1) } catch {}
  return $null
}
# Text as an editor gives it back: CRLF as LF, no-break spaces as spaces, one trailing newline dropped.
function Norm($s) {
  if ($null -eq $s) { return $null }
  $t = ([string]$s -replace '\r\n?', $LF) -replace '\u00A0', ' '
  if ($t.EndsWith($LF)) { $t = $t.Substring(0, $t.Length - 1) }
  return $t
}
function Same($a, $b) { $na = Norm $a; ($null -ne $na) -and ($na -ceq (Norm $b)) }
function Inside($el, $parent) {
  $p = $Walker.GetParent($el)
  while ($null -ne $p) { if ([System.Windows.Automation.Automation]::Compare($p, $parent)) { return $true }; $p = $Walker.GetParent($p) }
  return $false
}
# The sidebar: the outermost container of the entry that holds no text box (the message box sits beside it).
function Sidebar($entry) {
  $edit = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, $CT::Edit)
  $side = $entry; $p = $Walker.GetParent($entry)
  while ($null -ne $p -and -not [System.Windows.Automation.Automation]::Compare($p, $script:win)) {
    if ($null -ne $p.FindFirst($Scope::Descendants, $edit)) { break }
    $side = $p; $p = $Walker.GetParent($p)
  }
  return $side
}
function Headings($els, $sidebar) {
  @($els | Where-Object {
    $_.Current.Name -ceq $job.session -and
    ($_.Current.ControlType -eq $CT::Header -or ($_.Current.ControlType -eq $CT::Text -and $_.Current.LocalizedControlType -eq 'heading')) -and
    -not [System.Windows.Automation.Automation]::Compare($_, $sidebar) -and -not (Inside $_ $sidebar)
  })
}
# The keyboard goes to the box: the app's window is in front and the box has the focus.
function Focused() {
  if ([TsKeys]::GetForegroundWindow() -ne $script:hwnd) { return $false }
  try { return [System.Windows.Automation.Automation]::Compare($A::FocusedElement, $script:box) } catch { return $false }
}
# Gives up before Enter: clears the box only if it has the focus and holds a start of the reply (what
# was typed), else leaves it alone and says so.
function Abandon($outcome) {
  if (-not (Focused)) { $script:focusLost = $true; return 'focus-lost' }
  $now = Norm (BoxText)
  if ($now -eq '') { return $outcome }
  if ($null -eq $now -or -not (Norm $text).StartsWith($now, [StringComparison]::Ordinal)) { return 'left' }
  [void][TsKeys]::ClearAll()
  return $outcome
}

$ids = @(Get-Process -Name $job.process -ErrorAction SilentlyContinue | ForEach-Object Id)
$script:win = $A::RootElement.FindAll($Scope::Children, $All) | Where-Object { $ids -contains $_.Current.ProcessId -and $_.Current.Name -eq $job.window } | Select-Object -First 1
if ($null -eq $script:win) { return 'no-app' }
$script:hwnd = [IntPtr]$script:win.Current.NativeWindowHandle
$script:before = [TsKeys]::GetForegroundWindow()
try { $script:wp = $script:win.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern) } catch {}
if ($script:wp -and $script:wp.Current.WindowVisualState -eq [System.Windows.Automation.WindowVisualState]::Minimized) {
  $script:wasMinimized = $true; $script:wp.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Normal); Start-Sleep -Milliseconds 300
}

# Chromium builds its accessibility tree once a client asks: wait for the page to show a text box.
$els = @()
for ($i = 0; $i -lt 40; $i++) { $els = Elements; if ((Edits $els).Count -gt 0) { break }; Start-Sleep -Milliseconds 250 }

$entries = @($els | Where-Object {
  $_.Current.Name -ceq $job.session -and $_.Current.ControlType -ne $CT::Edit -and $_.Current.ControlType -ne $CT::Text -and $_.Current.ControlType -ne $CT::Document -and
  ($_.GetSupportedPatterns() | Where-Object { $_.ProgrammaticName -match 'InvokePatternIdentifiers|SelectionItemPatternIdentifiers' })
})
if ($entries.Count -eq 0) { return 'no-session' }
if ($entries.Count -gt 1) { return 'many-sessions' }
$entry = $entries[0]
$sidebar = Sidebar $entry
try { $entry.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
catch { $entry.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select() }

# The session is open once a heading outside the sidebar shows its title. Before the click such a
# heading names the session that was showing; one that already named this session means it was
# open (no other entry has its title). A sidebar label, a second list or a tooltip never counts.
$opened = $false
for ($i = 0; $i -lt 20 -and -not $opened; $i++) {
  Start-Sleep -Milliseconds 150
  $els = Elements
  $opened = (Headings $els $sidebar).Count -gt 0
}
if (-not $opened) { return 'not-opened' }

$script:box = Edits $els | Where-Object { -not (Inside $_ $sidebar) } | Sort-Object { $_.Current.BoundingRectangle.Bottom } | Select-Object -Last 1
if ($null -eq $script:box) { return 'no-box' }
$draft = BoxText
if ($null -eq $draft) { return 'no-box' }
if ($draft.Trim() -ne '') { return 'draft' }

$script:box.SetFocus()
Start-Sleep -Milliseconds 150
if (-not (Focused)) { return 'no-box' }

# In short chunks, each only while the box still has the focus: a window that takes it mid-reply
# gets at most the chunk under way, and nothing more is pressed.
Stage 'typing'; $script:typing = $true
for ($at = 0; $at -lt $text.Length; ) {
  if (-not (Focused)) { $script:focusLost = $true; return 'focus-lost' }
  if (Late) { return (Abandon 'timeout') }
  $n = [Math]::Min($CHUNK, $text.Length - $at)
  if ($at + $n -lt $text.Length -and [char]::IsHighSurrogate($text[$at + $n - 1])) { $n++ }
  [void][TsKeys]::Type($text.Substring($at, $n))
  $at += $n
  Start-Sleep -Milliseconds 15
}
# The page takes the keystrokes after SendInput returns: wait until the box holds the text, or stops changing.
$typed = $null; $settle = 0
for ($i = 0; $i -lt (20 + $text.Length / 20) -and $settle -lt 10; $i++) {
  if (Late) { return (Abandon 'timeout') }
  Start-Sleep -Milliseconds 100
  $now = BoxText
  if (Same $now $text) { $typed = $now; break }
  if ($now -ceq $typed) { $settle++ } else { $settle = 0; $typed = $now }
}
if (-not (Same $typed $text)) { return (Abandon 'typing') }
# Enter only into the box: never into a window that took the focus while the text settled.
if (-not (Focused)) { $script:focusLost = $true; return 'focus-lost' }
Stage 'sent'; $script:entered = $true
[void][TsKeys]::Enter()
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 150
  $now = BoxText
  if ($null -ne $now -and $now.Trim() -eq '') { return 'ok' }
}
if (Same (BoxText) $text) { return 'not-taken' }
return 'maybe-sent'
}

# Focus back and a minimized app minimized again, whatever happened; not when another window took
# the focus mid-reply: the user (or that window) has it now, and it is not taken from them.
function Restore {
  try {
    if ($script:wasMinimized -and -not ($script:focusLost -and [TsKeys]::GetForegroundWindow() -eq $script:hwnd)) {
      $script:wp.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Minimized)
    }
    if (-not $script:focusLost -and $script:before -ne [IntPtr]::Zero) { [void][TsKeys]::SetForegroundWindow($script:before) }
  } catch {}
}

$outcome = 'error'
try { $outcome = @(Run)[-1] }
catch {
  [Console]::Error.WriteLine($_)
  $outcome = if ($script:entered) { 'maybe-sent' } elseif ($script:typing) { 'stopped' } else { 'error' }
}
finally { Restore }
[Console]::Out.WriteLine("RESULT:$outcome")
`;
