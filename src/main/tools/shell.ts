import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { defineTool, type Risk } from "./types";
import { exec, formatResult } from "./exec";
import { POWERSHELL } from "../platform";

// A command runs without asking only if it is plainly read-only. Anything
// unusual falls through to "confirm": a false alarm costs one click.
const READ_ONLY = new Set([
  "ls", "pwd", "cat", "head", "tail", "wc", "echo", "date", "whoami", "which",
  "file", "stat", "du", "df", "uname", "sw_vers", "grep", "ps", "uptime", "sort",
  // PowerShell and cmd on Windows (compared in lower case)
  "dir", "type", "gci", "gc", "gl", "gps", "where", "where.exe", "hostname", "ver", "systeminfo",
  "get-childitem", "get-content", "get-location", "get-date", "get-process", "get-item", "get-itemproperty",
  "get-command", "get-volume", "get-psdrive", "get-computerinfo", "get-host", "select-string", "measure-object",
  "sort-object", "select-object", "format-table", "format-list", "write-output", "out-string", "test-path", "resolve-path",
]);
const GIT_READ_ONLY = new Set(["status", "log", "diff", "show", "rev-parse"]);
// git subcommands that are read-only only when given no names (listing mode).
const GIT_LIST_ONLY = new Set(["branch", "remote"]);
const LIST_FLAGS = /^(-a|-r|-v|-vv|--list|--all)$/;
const VERSION_ONLY = new Set(["node", "npm", "python3"]);
// Only plain words, paths, flags, simple quotes and pipes; no $, (), {}, ;, &, <, >, backticks.
// Windows paths also use backslashes.
const PLAIN = /^[\w\s\-./~|'",:@+%*=]*$/;
const PLAIN_WIN = /^[\w\s\-./\\~|'",:@+%*=]*$/;
// Flags that make an otherwise read-only command write files or run programs.
const WRITE_FLAGS = /^(-o|--output|--pre|-i|--in-place|--ext-diff|--textconv)/;

export function classifyShell(command: string): Risk {
  if (!(process.platform === "win32" ? PLAIN_WIN : PLAIN).test(command)) return "confirm";
  for (const segment of command.split("|")) {
    const words = segment.trim().split(/\s+/).filter(Boolean);
    const [first, sub, ...rest] = words;
    const cmd = process.platform === "win32" ? first?.toLowerCase() : first;
    if (!cmd) return "confirm";
    if (words.slice(1).some((w) => WRITE_FLAGS.test(w.replace(/^['"]/, "")))) return "confirm";
    if (cmd === "git") {
      if (GIT_READ_ONLY.has(sub ?? "")) continue;
      if (GIT_LIST_ONLY.has(sub ?? "") && rest.every((w) => LIST_FLAGS.test(w))) continue;
      return "confirm";
    }
    if (VERSION_ONLY.has(cmd)) {
      if (words.length === 2 && /^(-v|--version|-V)$/.test(sub ?? "")) continue;
      return "confirm";
    }
    if (!READ_ONLY.has(cmd)) return "confirm";
  }
  return "safe";
}

function expandHome(p: string): string {
  return p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p;
}

export const shellTool = defineTool({
  name: "run_shell",
  description:
    (process.platform === "win32"
      ? "Run a PowerShell command on the user's Windows PC and return its exit code, stdout and stderr. "
      : "Run a zsh command on the user's Mac and return its exit code, stdout and stderr. ") +
    "Use for files, git, builds, package managers and anything a terminal can do. " +
    "Read-only commands run immediately; others ask the user first.",
  schema: z.object({
    command: z.string().min(1).describe(process.platform === "win32" ? "The command line to run with PowerShell" : "The command line to run with zsh -lc"),
    cwd: z.string().optional().describe("Working directory; defaults to the user's workspace"),
    timeout_seconds: z.number().int().min(1).max(1800).optional(),
  }),
  risk: (i) => classifyShell(i.command),
  summarize: (i) => `$ ${i.command}${i.cwd ? `   (in ${i.cwd})` : ""}`,
  async run(i, ctx) {
    const cwd = expandHome(i.cwd ?? ctx.settings.defaultCwd);
    const [file, args] =
      process.platform === "win32"
        ? [POWERSHELL, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", i.command]]
        : ["/bin/zsh", ["-lc", i.command]];
    const r = await exec(file, args, {
      cwd,
      timeoutMs: (i.timeout_seconds ?? 120) * 1000,
      signal: ctx.signal,
    });
    return formatResult(r);
  },
});

export { expandHome };
