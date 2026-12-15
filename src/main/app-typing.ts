import { execFile } from 'node:child_process';

/**
 * Replies into a session the Claude desktop app runs (Windows): the app holds each open session in
 * its own `claude` process and a second writer would fork it (research 0003), so the reply is typed
 * into the app's own message box, as if the user had: Windows UI Automation opens the session in
 * the app's sidebar by its title, checks the box is empty, types the text as keystrokes (an editor
 * ignores text set any other way) and presses Enter. Focus goes back where it was, and a minimized
 * window is minimized again.
 *
 * It stops, typing nothing, when it can't be sure where the text would go: the app isn't open, the
 * title names no sidebar entry or more than one, the app doesn't show that session after the
 * click, or the box already holds text (the user's own draft is never touched or sent).
 */

/** Where to type: the app's process name and window title, the session's sidebar title, the text. */
export interface AppTyping {
  process: string;
  window: string;
  chat: string;
  text: string;
}

/** The Claude desktop app, as Windows names it; TS_CLAUDE_APP_PROCESS/WINDOW point tests at a stand-in. */
export function claudeAppTarget(env: NodeJS.ProcessEnv): Pick<AppTyping, 'process' | 'window'> {
  return { process: env.TS_CLAUDE_APP_PROCESS || 'claude', window: env.TS_CLAUDE_APP_WINDOW || 'Claude' };
}

/** What each outcome the script reports means for the user; `ok` is none. */
const PROBLEMS: Record<string, string> = {
  'no-app': 'The Claude app isn’t open. Open it, then send again',
  'no-chat': 'Couldn’t find this session in the Claude app’s sidebar',
  'many-chats': 'More than one Claude app session has this name. Rename one in the Claude app to reply from here',
  'not-opened': 'Couldn’t open this session in the Claude app',
  'no-box': 'Couldn’t reach the Claude app’s message box',
  draft: 'The Claude app has unsent text in this session’s message box. Send or clear it there first',
  typing: 'The reply didn’t type correctly into the Claude app, so it wasn’t sent',
  'not-taken': 'The Claude app didn’t take the reply. It’s still in the app’s message box',
};
const FAILED = 'Couldn’t type into the Claude app';

/** The note for the script's last output line (`RESULT:<outcome>`); null when the reply was sent. */
export function typingProblem(output: string): string | null {
  const outcome = /RESULT:([a-z-]+)\s*$/.exec(output.trim())?.[1];
  if (outcome === 'ok') return null;
  return (outcome !== undefined && PROBLEMS[outcome]) || FAILED;
}

/** How long one reply may take to type and send, at most. */
const TIMEOUT_MS = 90_000;

/**
 * Types `typing.text` into the app's session `typing.chat` and sends it. Resolves null once the app
 * took it, else a short note why not. Never rejects. Windows only.
 */
export function typeIntoApp(typing: AppTyping, run: typeof execFile = execFile): Promise<string | null> {
  return new Promise((resolve) => {
    const child = run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
      { timeout: TIMEOUT_MS, windowsHide: true },
      (error, stdout) => resolve(error && !String(stdout).includes('RESULT:') ? FAILED : typingProblem(String(stdout))),
    );
    // The text goes on stdin, never on the command line, as base64 so no encoding mangles it.
    child.stdin?.end(Buffer.from(JSON.stringify(typing), 'utf8').toString('base64') + '\n');
  });
}

/** The UI Automation script typeIntoApp runs; reads one base64 JSON AppTyping line on stdin. */
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
function Done($outcome) { [Console]::Out.WriteLine("RESULT:$outcome"); exit 0 }
try {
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
$job = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine())) | ConvertFrom-Json

$ids = @(Get-Process -Name $job.process -ErrorAction SilentlyContinue | ForEach-Object Id)
$win = $A::RootElement.FindAll($Scope::Children, $All) | Where-Object { $ids -contains $_.Current.ProcessId -and $_.Current.Name -eq $job.window } | Select-Object -First 1
if ($null -eq $win) { Done 'no-app' }

$before = [TsKeys]::GetForegroundWindow()
$wp = $null; $wasMinimized = $false
try { $wp = $win.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern) } catch {}
if ($wp -and $wp.Current.WindowVisualState -eq [System.Windows.Automation.WindowVisualState]::Minimized) {
  $wasMinimized = $true; $wp.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Normal); Start-Sleep -Milliseconds 300
}
function Finish($outcome) {
  if ($wasMinimized) { try { $wp.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Minimized) } catch {} }
  [void][TsKeys]::SetForegroundWindow($before)
  Done $outcome
}
function Elements() { @($win.FindAll($Scope::Descendants, $All)) }
function Edits($els) { @($els | Where-Object { $_.Current.ControlType -eq $CT::Edit -and $_.Current.IsEnabled -and $_.Current.IsKeyboardFocusable }) }
function BoxText($box) {
  try { return $box.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value } catch {}
  try { return $box.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1) } catch {}
  return $null
}
function Same($a, $b) { (($a -replace '\s+', ' ').Trim()) -ceq (($b -replace '\s+', ' ').Trim()) }
function Inside($el, $parent) {
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $p = $walker.GetParent($el)
  while ($null -ne $p) { if ([System.Windows.Automation.Automation]::Compare($p, $parent)) { return $true }; $p = $walker.GetParent($p) }
  return $false
}

# Chromium builds its accessibility tree once a client asks: wait for the page to show a text box.
$els = @()
for ($i = 0; $i -lt 40; $i++) { $els = Elements; if ((Edits $els).Count -gt 0) { break }; Start-Sleep -Milliseconds 250 }

$chats = @($els | Where-Object {
  $_.Current.Name -ceq $job.chat -and $_.Current.ControlType -ne $CT::Edit -and $_.Current.ControlType -ne $CT::Text -and $_.Current.ControlType -ne $CT::Document -and
  ($_.GetSupportedPatterns() | Where-Object { $_.ProgrammaticName -match 'InvokePatternIdentifiers|SelectionItemPatternIdentifiers' })
})
if ($chats.Count -eq 0) { Finish 'no-chat' }
if ($chats.Count -gt 1) { Finish 'many-chats' }
$chat = $chats[0]
try { $chat.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
catch { $chat.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select() }

# The session counts as open once its title shows outside the sidebar entry (the page's heading).
$opened = $false
for ($i = 0; $i -lt 20 -and -not $opened; $i++) {
  Start-Sleep -Milliseconds 150
  $els = Elements
  $opened = @($els | Where-Object { $_.Current.Name -ceq $job.chat -and ($_.Current.ControlType -eq $CT::Text -or $_.Current.ControlType -eq $CT::Header) -and -not (Inside $_ $chat) }).Count -gt 0
}
if (-not $opened) { Finish 'not-opened' }

$box = Edits $els | Sort-Object { $_.Current.BoundingRectangle.Bottom } | Select-Object -Last 1
if ($null -eq $box) { Finish 'no-box' }
$draft = BoxText $box
if ($null -eq $draft) { Finish 'no-box' }
if ($draft.Trim() -ne '') { Finish 'draft' }

$box.SetFocus()
Start-Sleep -Milliseconds 150
if (-not [System.Windows.Automation.Automation]::Compare($A::FocusedElement, $box)) { Finish 'no-box' }
[void][TsKeys]::Type($job.text)
# The page takes the keystrokes after SendInput returns: wait until the box holds the text, or stops changing.
$typed = $null; $settle = 0
for ($i = 0; $i -lt (20 + $job.text.Length / 20) -and $settle -lt 10; $i++) {
  Start-Sleep -Milliseconds 100
  $now = BoxText $box
  if (Same $now $job.text) { $typed = $now; break }
  if ($now -ceq $typed) { $settle++ } else { $settle = 0; $typed = $now }
}
if (-not (Same $typed $job.text)) {
  if ([System.Windows.Automation.Automation]::Compare($A::FocusedElement, $box)) { [void][TsKeys]::ClearAll() }
  Finish 'typing'
}
[void][TsKeys]::Enter()
for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 150; if ((BoxText $box).Trim() -eq '') { Finish 'ok' } }
Finish 'not-taken'
} catch { [Console]::Error.WriteLine($_); Done 'error' }
`;
