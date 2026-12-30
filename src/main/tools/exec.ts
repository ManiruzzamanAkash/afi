import { spawn } from "node:child_process";
import { childEnv } from "../bin";

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  input?: string;
  signal?: AbortSignal;
  maxBytes?: number;
}

/** Run a program with a timeout and an output cap. Never uses a shell itself. */
export function exec(file: string, args: string[], opts: ExecOptions = {}): Promise<ExecResult> {
  const { cwd, timeoutMs = 120_000, input, signal, maxBytes = 200_000 } = opts;
  return new Promise((resolve) => {
    // Windows can only start .cmd/.bat files through cmd.exe; quote each argument for it.
    const viaCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(file);
    const child = viaCmd
      ? spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${[file, ...args].map(cmdQuote).join(" ")}"`], {
          cwd, env: childEnv(), signal, windowsHide: true, windowsVerbatimArguments: true,
        })
      : spawn(file, args, { cwd, env: childEnv(), signal, windowsHide: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const cap = (buf: string, chunk: Buffer) =>
      buf.length >= maxBytes ? buf : (buf + chunk.toString()).slice(0, maxBytes);
    child.stdout.on("data", (c: Buffer) => (stdout = cap(stdout, c)));
    child.stderr.on("data", (c: Buffer) => (stderr = cap(stderr, c)));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + String(err.message), timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

/** Quote one argument for cmd.exe the way cross-spawn does: C runtime quoting, then ^-escape cmd's metacharacters. */
function cmdQuote(arg: string): string {
  const crt = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
  return crt.replace(/([()\][%!^"`<>&|;, *?])/g, "^$1");
}

/** Format an ExecResult as text for Claude. */
export function formatResult(r: ExecResult): string {
  const parts = [`exit code: ${r.code}${r.timedOut ? " (timed out)" : ""}`];
  if (r.stdout.trim()) parts.push(`stdout:\n${r.stdout.trimEnd()}`);
  if (r.stderr.trim()) parts.push(`stderr:\n${r.stderr.trimEnd()}`);
  return parts.join("\n");
}
