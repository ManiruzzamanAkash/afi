import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { defineTool, type Risk } from "./types";
import { exec, formatResult } from "./exec";

const READ_ONLY = new Set([
  "ls", "pwd", "cat", "head", "tail", "wc", "echo", "date", "whoami", "which",
  "file", "stat", "du", "df", "uname", "sw_vers", "grep", "rg", "find", "tree",
  "ps", "uptime", "env", "printenv", "node", "npm", "python3", "sort", "uniq",
]);
const GIT_READ_ONLY = new Set(["status", "log", "diff", "branch", "show", "remote", "rev-parse"]);
// Flags that turn an otherwise read-only command into a writer or executor.
const DANGEROUS_ARGS = /(^|\s)(-delete|-exec|-execdir|-ok|-i|--in-place|-rf?)\b/;

/** Read-only commands run without asking; anything else needs a yes. */
export function classifyShell(command: string): Risk {
  if (/[;&`<>]|\$\(|\n/.test(command)) return "confirm";
  for (const segment of command.split("|")) {
    const words = segment.trim().split(/\s+/);
    const [cmd, sub] = words;
    if (!cmd) return "confirm";
    if (DANGEROUS_ARGS.test(segment)) return "confirm";
    if (cmd === "git") {
      if (!GIT_READ_ONLY.has(sub ?? "")) return "confirm";
      continue;
    }
    if (cmd === "node" || cmd === "npm" || cmd === "python3") {
      // Only version checks are read-only for interpreters and package managers.
      if (!(words.length === 2 && /^(-v|--version|-V)$/.test(sub ?? ""))) return "confirm";
      continue;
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
    "Run a zsh command on the user's Mac and return its exit code, stdout and stderr. " +
    "Use for files, git, builds, package managers and anything a terminal can do. " +
    "Read-only commands run immediately; others ask the user first.",
  schema: z.object({
    command: z.string().min(1).describe("The command line to run with zsh -lc"),
    cwd: z.string().optional().describe("Working directory; defaults to the user's workspace"),
    timeout_seconds: z.number().int().min(1).max(1800).optional(),
  }),
  risk: (i) => classifyShell(i.command),
  summarize: (i) => `$ ${i.command}${i.cwd ? `   (in ${i.cwd})` : ""}`,
  async run(i, ctx) {
    const cwd = expandHome(i.cwd ?? ctx.settings.defaultCwd);
    const r = await exec("/bin/zsh", ["-lc", i.command], {
      cwd,
      timeoutMs: (i.timeout_seconds ?? 120) * 1000,
      signal: ctx.signal,
    });
    return formatResult(r);
  },
});

export { expandHome };
