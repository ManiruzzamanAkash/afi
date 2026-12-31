import os from "node:os";
import path from "node:path";
import { classifyShell } from "./tools/shell";

// Decides which actions need an Allow/Deny card. Harmless ones (looking at things,
// opening or quitting apps) just run. For the rest, the card offers "Always allow",
// which remembers a rule so that kind of action never asks again. A few commands
// can delete or change the system and always ask, whatever was remembered.

/** Claude Code tools that only read or look things up. */
const READ_ONLY_TOOLS = new Set([
  "Read", "Glob", "Grep", "LS", "NotebookRead", "WebSearch", "WebFetch", "TodoWrite", "Task", "ToolSearch",
]);

/** Afi's own tools (API mode) that are harmless. */
const HARMLESS_AFI_TOOLS = new Set([
  "open_app", "open_url", "vscode_open", "speak", "screenshot", "browser_active_tab",
  "remember", "forget", "selected_text", "list_routines", "remove_routine",
]);

/** Afi's tools reach Claude Code through an MCP server named "afi": mcp__afi__remember -> remember. */
export function afiToolName(tool: string): string {
  return tool.startsWith("mcp__afi__") ? tool.slice("mcp__afi__".length) : tool;
}

// Opening, focusing, hiding or quitting an app, opening a URL or file, speaking.
const APP_CONTROL = [
  /^open(\s+-a)?\s+("[^"]+"|'[^']+'|[\w.\-/~:]+)$/,
  /^osascript\s+-e\s+(['"])tell application "[^"]+" to (quit|activate|hide)\1$/,
  /^osascript\s+-e\s+(['"])quit app "[^"]+"\1$/,
  /^say\s/,
  // Windows: start an app, file or URL; close an app by name.
  /^(Start-Process|start)\s+("[^"]+"|'[^']+'|[\w.\-:\\/]+)$/i,
  /^Stop-Process\s+-Name\s+("[^"]+"|'[^']+'|[\w.\-]+)$/i,
  /^code(\.cmd)?\s+("[^"]+"|'[^']+'|[\w.\-:\\/~]+)$/i,
];

/** Never "always allowed": deleting, privileges, disks, shutdown, downloads piped to a shell. */
const DANGEROUS = /(^|[\s;&|(`'"])(rm|rmdir|sudo|dd|mkfs|diskutil|shutdown|reboot|halt|kill|killall|pkill|chmod|chown|launchctl|defaults\s+write|git\s+(push|reset|clean|restore|checkout\s+--|branch\s+-D))\b|curl[^|]*\|\s*(ba|z)?sh|>\s*\/(etc|System|usr)/;

/** The same for PowerShell and cmd on Windows (case-insensitive, as they are). */
const WIN_DANGEROUS = new RegExp(
  [
    String.raw`(^|[\s;&|(\`'"])(del|erase|rd|rmdir|rm|ri|Remove-Item|Remove-ItemProperty|Clear-Content|Clear-RecycleBin|Stop-Process|taskkill|Stop-Service|Format-Volume|Clear-Disk|diskpart|bcdedit|reg\s+(add|delete|import)|Set-ItemProperty|New-ItemProperty|Set-ExecutionPolicy|Restart-Computer|Stop-Computer|shutdown|schtasks|netsh|cipher|takeown|icacls|git\s+(push|reset|clean|restore|checkout\s+--|branch\s+-D))\b`,
    String.raw`-Verb\s+RunAs`,
    String.raw`(iwr|irm|Invoke-WebRequest|Invoke-RestMethod|curl|wget)[^|]*\|\s*(iex|Invoke-Expression)`,
    String.raw`>\s*["']?C:\\(Windows|Program Files)`,
  ].join("|"),
  "i",
);

function dangerous(cmd: string): boolean {
  return DANGEROUS.test(cmd) || (process.platform === "win32" && WIN_DANGEROUS.test(cmd));
}

export interface PermissionInput {
  tool: string;
  input: Record<string, unknown>;
}

function command(p: PermissionInput): string {
  if (p.tool === "Bash" || p.tool === "run_shell") return String(p.input.command ?? "").trim();
  if (p.tool === "applescript") return `osascript -e '${String(p.input.script ?? "").trim()}'`;
  if (p.tool === "powershell_script" || p.tool === "PowerShell") return String(p.input.script ?? p.input.command ?? "").trim();
  return "";
}

/** True when the action is harmless and needs no card. */
export function isHarmless(p: PermissionInput): boolean {
  if (READ_ONLY_TOOLS.has(p.tool) || HARMLESS_AFI_TOOLS.has(p.tool)) return true;
  if (p.tool === "read_file") return true;
  const cmd = command(p);
  if (!cmd) return false;
  if (p.tool !== "applescript" && p.tool !== "powershell_script" && classifyShell(cmd) === "safe") return true;
  return APP_CONTROL.some((re) => re.test(cmd));
}

/**
 * The rule "Always allow" would save for this action, or null when it must keep asking.
 * Shell commands are remembered by their program (e.g. "Bash: brew"); file edits and
 * other tools by tool name.
 */
export function ruleFor(p: PermissionInput): string | null {
  const cmd = command(p);
  if (cmd) {
    if (dangerous(cmd) || /[;&|`$]|\$\(/.test(cmd)) return null;
    if (p.tool === "applescript" || cmd.startsWith("osascript")) return "AppleScript";
    if (p.tool === "powershell_script") return "PowerShell script";
    return `Shell: ${cmd.split(/\s+/)[0]}`;
  }
  if (p.tool === "claude_code" || p.tool === "add_routine") return null;
  return p.tool;
}

/**
 * For "only ask before risky actions" mode: deleting, sudo, killing processes,
 * system settings, pushing code, piping downloads into a shell, and writing
 * files outside the home folder. Everything else just runs.
 */
export function isRisky(p: PermissionInput): boolean {
  // A routine runs a request later, unattended: always ask before adding one.
  if (p.tool === "add_routine") return true;
  const cmd = command(p);
  if (cmd) return dangerous(cmd);
  const file = typeof p.input.file_path === "string" ? p.input.file_path : typeof p.input.path === "string" ? p.input.path : "";
  if (file && ["Write", "Edit", "MultiEdit", "NotebookEdit", "write_file"].includes(p.tool)) {
    const abs = path.resolve(file.replace(/^~(?=$|[\\/])/, os.homedir()));
    if (process.platform === "win32") {
      const home = os.homedir().toLowerCase() + path.sep;
      return !abs.toLowerCase().startsWith(home) || /\\(appdata|\.ssh|\.gnupg)\\/i.test(abs.slice(home.length - 1));
    }
    return !abs.startsWith(os.homedir() + path.sep) || /\/(Library|\.ssh|\.gnupg)\//.test(abs.slice(os.homedir().length));
  }
  return false;
}

/** Plain-English label for a rule, shown on the button and in Settings. */
export function describeRule(rule: string): string {
  if (rule === "AppleScript") return "controlling apps with AppleScript";
  if (rule === "PowerShell script") return "controlling apps with PowerShell scripts";
  if (rule.startsWith("Shell: ")) return `running "${rule.slice(7)}" commands`;
  if (rule === "Write" || rule === "write_file") return "creating files";
  if (rule === "Edit" || rule === "MultiEdit") return "editing files";
  return `using ${rule}`;
}
