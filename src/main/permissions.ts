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
const HARMLESS_AFI_TOOLS = new Set(["open_app", "open_url", "vscode_open", "speak", "screenshot", "browser_active_tab"]);

// Opening, focusing, hiding or quitting an app, opening a URL or file, speaking.
const APP_CONTROL = [
  /^open(\s+-a)?\s+("[^"]+"|'[^']+'|[\w.\-/~:]+)$/,
  /^osascript\s+-e\s+(['"])tell application "[^"]+" to (quit|activate|hide)\1$/,
  /^osascript\s+-e\s+(['"])quit app "[^"]+"\1$/,
  /^say\s/,
];

/** Never "always allowed": deleting, privileges, disks, shutdown, downloads piped to a shell. */
const DANGEROUS = /(^|[\s;&|(`'"])(rm|rmdir|sudo|dd|mkfs|diskutil|shutdown|reboot|halt|kill|killall|pkill|chmod|chown|launchctl|defaults\s+write|git\s+(push|reset|clean|restore|checkout\s+--|branch\s+-D))\b|curl[^|]*\|\s*(ba|z)?sh|>\s*\/(etc|System|usr)/;

export interface PermissionInput {
  tool: string;
  input: Record<string, unknown>;
}

function command(p: PermissionInput): string {
  if (p.tool === "Bash" || p.tool === "run_shell") return String(p.input.command ?? "").trim();
  if (p.tool === "applescript") return `osascript -e '${String(p.input.script ?? "").trim()}'`;
  return "";
}

/** True when the action is harmless and needs no card. */
export function isHarmless(p: PermissionInput): boolean {
  if (READ_ONLY_TOOLS.has(p.tool) || HARMLESS_AFI_TOOLS.has(p.tool)) return true;
  if (p.tool === "read_file") return true;
  const cmd = command(p);
  if (!cmd) return false;
  if (p.tool !== "applescript" && classifyShell(cmd) === "safe") return true;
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
    if (DANGEROUS.test(cmd) || /[;&|`$]|\$\(/.test(cmd)) return null;
    if (p.tool === "applescript" || cmd.startsWith("osascript")) return "AppleScript";
    return `Shell: ${cmd.split(/\s+/)[0]}`;
  }
  if (p.tool === "claude_code") return null;
  return p.tool;
}

/**
 * For "only ask before risky actions" mode: deleting, sudo, killing processes,
 * system settings, pushing code, piping downloads into a shell, and writing
 * files outside the home folder. Everything else just runs.
 */
export function isRisky(p: PermissionInput): boolean {
  const cmd = command(p);
  if (cmd) return DANGEROUS.test(cmd);
  const file = typeof p.input.file_path === "string" ? p.input.file_path : typeof p.input.path === "string" ? p.input.path : "";
  if (file && ["Write", "Edit", "MultiEdit", "NotebookEdit", "write_file"].includes(p.tool)) {
    const abs = path.resolve(file.replace(/^~(?=$|\/)/, os.homedir()));
    return !abs.startsWith(os.homedir() + path.sep) || /\/(Library|\.ssh|\.gnupg)\//.test(abs.slice(os.homedir().length));
  }
  return false;
}

/** Plain-English label for a rule, shown on the button and in Settings. */
export function describeRule(rule: string): string {
  if (rule === "AppleScript") return "controlling apps with AppleScript";
  if (rule.startsWith("Shell: ")) return `running "${rule.slice(7)}" commands`;
  if (rule === "Write" || rule === "write_file") return "creating files";
  if (rule === "Edit" || rule === "MultiEdit") return "editing files";
  return `using ${rule}`;
}
