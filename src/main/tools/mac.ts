import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { which } from "../bin";
import { defineTool } from "./types";
import { exec, formatResult } from "./exec";
import { expandHome } from "./shell";

/** Run AppleScript, passing values as argv so they are never spliced into code. */
export function osascript(script: string, args: string[] = [], signal?: AbortSignal) {
  return exec("/usr/bin/osascript", ["-e", script, ...args], { signal, timeoutMs: 60_000 });
}

export const openAppTool = defineTool({
  name: "open_app",
  description: "Launch a macOS application, or bring it to the front if it is already running.",
  schema: z.object({ app: z.string().min(1).describe('App name, e.g. "Safari", "Slack", "Notes"') }),
  risk: () => "safe",
  summarize: (i) => `Open ${i.app}`,
  async run(i, ctx) {
    return formatResult(await exec("/usr/bin/open", ["-a", i.app], { signal: ctx.signal }));
  },
});

export const openUrlTool = defineTool({
  name: "open_url",
  description: "Open a web page in the default browser, or in a named browser.",
  schema: z.object({
    url: z.string().url().refine((u) => /^https?:\/\//i.test(u), "Only http(s) URLs"),
    browser: z.string().optional().describe('Optional app name, e.g. "Google Chrome", "Safari", "Arc"'),
  }),
  risk: () => "safe",
  summarize: (i) => `Open ${i.url}${i.browser ? ` in ${i.browser}` : ""}`,
  async run(i, ctx) {
    const args = i.browser ? ["-a", i.browser, i.url] : [i.url];
    return formatResult(await exec("/usr/bin/open", args, { signal: ctx.signal }));
  },
});

const BROWSERS = ["Google Chrome", "Safari", "Arc", "Brave Browser", "Microsoft Edge"] as const;

function tabScript(browser: (typeof BROWSERS)[number], withText: boolean): string {
  const js = "document.body.innerText.slice(0, 20000)";
  if (browser === "Safari") {
    return `tell application "Safari"
      set t to current tab of front window
      set out to (URL of t) & linefeed & (name of t)
      ${withText ? `set out to out & linefeed & linefeed & (do JavaScript "${js}" in t)` : ""}
      return out
    end tell`;
  }
  return `tell application "${browser}"
    set t to active tab of front window
    set out to (URL of t) & linefeed & (title of t)
    ${withText ? `set out to out & linefeed & linefeed & (execute t javascript "${js}")` : ""}
    return out
  end tell`;
}

export const browserTabTool = defineTool({
  name: "browser_active_tab",
  description:
    "Read the URL and title of the front tab in a running browser, and optionally the page's visible text. " +
    "Reading page text needs 'Allow JavaScript from Apple Events' turned on in the browser.",
  schema: z.object({
    browser: z.enum(BROWSERS).optional().describe("Defaults to the first one that is running"),
    include_text: z.boolean().optional(),
  }),
  risk: () => "safe",
  summarize: (i) => `Read the front tab${i.browser ? ` of ${i.browser}` : ""}${i.include_text ? " (with text)" : ""}`,
  async run(i, ctx) {
    let browser = i.browser;
    if (!browser) {
      for (const b of BROWSERS) {
        if ((await exec("/usr/bin/pgrep", ["-x", b])).code === 0) {
          browser = b;
          break;
        }
      }
    }
    if (!browser) return "No supported browser is running.";
    const r = await osascript(tabScript(browser, !!i.include_text), [], ctx.signal);
    return r.code === 0 ? `${browser}\n${r.stdout.trim()}` : formatResult(r);
  },
});

export const vscodeTool = defineTool({
  name: "vscode_open",
  description: "Open a file or folder in Visual Studio Code, optionally at a line.",
  schema: z.object({
    path: z.string().min(1),
    line: z.number().int().positive().optional(),
    new_window: z.boolean().optional(),
  }),
  risk: () => "safe",
  summarize: (i) => `Open ${i.path}${i.line ? `:${i.line}` : ""} in VS Code`,
  async run(i, ctx) {
    const code = which("code");
    const target = expandHome(i.path);
    if (!code) {
      return formatResult(await exec("/usr/bin/open", ["-a", "Visual Studio Code", target], { signal: ctx.signal }));
    }
    const args = [...(i.new_window ? ["-n"] : []), ...(i.line ? ["-g", `${target}:${i.line}`] : [target])];
    return formatResult(await exec(code, args, { signal: ctx.signal }));
  },
});

export const claudeCodeTool = defineTool({
  name: "claude_code",
  description:
    "Hand a coding task to Claude Code in a project folder. mode 'headless' runs `claude -p` and returns " +
    "its final answer (use allow_edits to let it change files). mode 'terminal' opens an interactive " +
    "Claude Code session in Terminal for the user to watch and steer.",
  schema: z.object({
    prompt: z.string().min(1).describe("The task, written as you would brief a developer"),
    cwd: z.string().min(1).describe("Project folder"),
    mode: z.enum(["headless", "terminal"]).default("headless"),
    allow_edits: z.boolean().default(false),
  }),
  risk: () => "confirm",
  summarize: (i) =>
    `Claude Code (${i.mode}${i.allow_edits ? ", may edit files" : ", read-only"}) in ${i.cwd}: ${i.prompt}`,
  async run(i, ctx) {
    const claude = which("claude");
    if (!claude) return "Claude Code CLI not found. Install it from https://claude.com/claude-code";
    const cwd = expandHome(i.cwd);
    if (i.mode === "terminal") {
      const script = `on run argv
        set cmd to "cd " & quoted form of (item 1 of argv) & " && " & quoted form of (item 2 of argv) & " " & quoted form of (item 3 of argv)
        tell application "Terminal"
          activate
          do script cmd
        end tell
      end run`;
      return formatResult(await osascript(script, [cwd, claude, i.prompt], ctx.signal));
    }
    const args = ["-p", i.prompt, "--output-format", "text"];
    if (i.allow_edits) args.push("--permission-mode", "acceptEdits");
    const r = await exec(claude, args, { cwd, timeoutMs: 30 * 60_000, signal: ctx.signal });
    return formatResult(r);
  },
});

export const screenshotTool = defineTool({
  name: "screenshot",
  description:
    "Capture the main screen and look at it. Use it to see what the user sees before acting in an app.",
  schema: z.object({}),
  risk: () => "safe",
  summarize: () => "Take a screenshot",
  async run(_i, ctx) {
    const file = path.join(os.tmpdir(), `afi-shot-${Date.now()}.jpg`);
    const shot = await exec("/usr/sbin/screencapture", ["-x", "-t", "jpg", file], { signal: ctx.signal });
    if (shot.code !== 0 || !fs.existsSync(file)) {
      return `Screenshot failed. Grant Screen Recording to Afi (or Electron) in System Settings > Privacy & Security.\n${formatResult(shot)}`;
    }
    await exec("/usr/bin/sips", ["-Z", "1568", file]);
    const data = fs.readFileSync(file).toString("base64");
    fs.unlinkSync(file);
    return [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data } },
      { type: "text", text: "Screenshot of the main display." },
    ];
  },
});

export const appleScriptTool = defineTool({
  name: "applescript",
  description:
    "Run AppleScript to control apps: click menu items, type with System Events, move windows, " +
    "control Music, Mail, Finder and so on. Always asks the user first.",
  schema: z.object({ script: z.string().min(1) }),
  risk: () => "confirm",
  summarize: (i) => `AppleScript: ${i.script.split("\n")[0].slice(0, 120)}`,
  async run(i, ctx) {
    return formatResult(await osascript(i.script, [], ctx.signal));
  },
});

export const speakTool = defineTool({
  name: "speak",
  description: "Say a short sentence out loud with the Mac's voice.",
  schema: z.object({ text: z.string().min(1).max(1000) }),
  risk: () => "safe",
  summarize: (i) => `Say "${i.text.slice(0, 80)}"`,
  async run(i, ctx) {
    const voice = ctx.settings.voice ? ["-v", ctx.settings.voice] : [];
    return formatResult(await exec("/usr/bin/say", [...voice, i.text], { signal: ctx.signal }));
  },
});
