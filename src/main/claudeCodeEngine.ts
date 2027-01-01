import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentEvent, Settings } from "../shared/types";
import type { ConfirmFn } from "./agent";
import { childEnv, which } from "./bin";
import { exec } from "./tools/exec";
import type { SendOptions } from "./agent";
import { AFI_TOOLS } from "./tools/afi";
import { SCREENSHOT_TOOL } from "./tools";
import type { Tool } from "./tools/types";

// Types only; the SDK itself is an ES module, loaded with import() below.
import type { CanUseTool, Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

/**
 * Runs Afi's requests through the user's own Claude Code installation, so they
 * use whatever Claude Code is signed in with (for example a claude.ai
 * subscription). For personal use on the user's own computer. Claude Code's built-in
 * tools (Bash, Read, Edit, ...) do the work; anything that needs permission
 * comes back through `confirm`, which shows Afi's Allow / Deny card.
 */
export class ClaudeCodeEngine {
  private sessionId: string | undefined;
  private abort: AbortController | null = null;

  constructor(
    private getSettings: () => Settings,
    private extraInstructions: () => string = () => "",
  ) {}

  get busy(): boolean {
    return this.abort !== null;
  }

  stop(): void {
    this.abort?.abort();
  }

  /** Set while a task runs: adds a user message to it. */
  private addMessage: ((text: string) => void) | null = null;

  /** Add something the user said to the task that is running. False when nothing runs. */
  inject(text: string): boolean {
    if (!this.addMessage) return false;
    this.addMessage(text);
    return true;
  }

  reset(): void {
    this.stop();
    this.abort = null;
    this.sessionId = undefined;
  }

  async send(text: string, emit: (e: AgentEvent) => void, confirm: ConfirmFn, opts: SendOptions = {}): Promise<void> {
    if (this.abort) throw new Error("Afi is already working on something");
    const abort = new AbortController();
    this.abort = abort;
    emit({ type: "user", text });
    try {
      await this.run(opts.context ? `${text}\n\n${opts.context}` : text, emit, confirm, abort);
    } catch (err) {
      emit({ type: "error", message: abort.signal.aborted ? "Stopped." : err instanceof Error ? err.message : String(err) });
    } finally {
      if (this.abort === abort) this.abort = null;
      emit({ type: "done" });
    }
  }

  private async run(text: string, emit: (e: AgentEvent) => void, confirm: ConfirmFn, abort: AbortController) {
    const claude = which("claude");
    if (!claude) throw new Error("Claude Code isn't installed. Install it from claude.com/claude-code, or switch Afi to an API key in ⚙ Settings.");
    const settings = this.getSettings();
    const sdk = await import("@anthropic-ai/claude-agent-sdk");
    const { query } = sdk;
    // Afi's own tools (memory, screenshot, selected text, routines) as an in-process MCP server.
    const afiServer = sdk.createSdkMcpServer({
      name: "afi",
      tools: [...(AFI_TOOLS as Tool[]), SCREENSHOT_TOOL].map((t) =>
        sdk.tool(t.name, t.description, (t.schema as unknown as { shape: Record<string, never> }).shape, async (args: unknown) => {
          const out = await t.run(t.schema.parse(args), { settings, signal: abort.signal });
          return { content: toMcpContent(out) };
        }),
      ),
    });

    const canUseTool: CanUseTool = async (toolName, input, { toolUseID }) => {
      if (settings.autoApprove) return { behavior: "allow" };
      const allowed = await confirm({
        id: toolUseID ?? `${toolName}-${Date.now()}`,
        name: toolName,
        summary: summarize(toolName, input),
        detail: JSON.stringify(input, null, 2),
        input,
      });
      return allowed ? { behavior: "allow" } : { behavior: "deny", message: "The user denied this action." };
    };

    const options: Options = {
      ...claudeExecutable(claude),
      cwd: settings.defaultCwd,
      resume: this.sessionId,
      abortController: abort,
      permissionMode: "default",
      canUseTool,
      includePartialMessages: true,
      effort: settings.effort,
      env: childEnv() as Record<string, string>,
      mcpServers: { afi: afiServer },
      // Leave the user's own Claude Code setup (their CLAUDE.md, skills, hooks, settings)
      // out of Afi's requests: it is written for their coding sessions, and running it here
      // made Afi slower and its spoken replies chatty. Sign-in is not affected.
      settingSources: [],
      skills: [],
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append: [process.platform === "win32" ? WINDOWS_PROMPT : MAC_PROMPT, AFI_TOOLS_PROMPT, this.extraInstructions()].filter(Boolean).join("\n\n"),
      },
    };

    const toolNames = new Map<string, string>();
    // Streaming input: the first message, plus anything the user adds while Claude works
    // ("before you submit, show me first"). The input ends once every message is answered.
    const pending: string[] = [text];
    let closed = false;
    let wakeInput: (() => void) | null = null;
    this.addMessage = (t) => {
      pending.push(`(The user added, while you were working:) ${t}`);
      wakeInput?.();
    };
    const close = () => {
      closed = true;
      this.addMessage = null;
      wakeInput?.();
    };
    abort.signal.addEventListener("abort", close);
    async function* input(): AsyncGenerator<SDKUserMessage> {
      while (true) {
        while (pending.length) {
          yield { type: "user", message: { role: "user", content: pending.shift()! }, parent_tool_use_id: null, priority: "next" };
        }
        if (closed) return;
        await new Promise<void>((r) => (wakeInput = r));
        wakeInput = null;
      }
    }

    try {
    for await (const msg of query({ prompt: input(), options }) as AsyncIterable<SDKMessage>) {
      if ("session_id" in msg && msg.session_id) this.sessionId = msg.session_id;
      if (msg.type === "stream_event" && msg.parent_tool_use_id === null) {
        const ev = msg.event;
        if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") emit({ type: "text", delta: ev.delta.text });
      } else if (msg.type === "assistant" && msg.parent_tool_use_id === null) {
        if (msg.error === "authentication_failed") {
          throw new Error("Claude Code isn't signed in. Open Claude Code once and sign in with your Claude account, then try again.");
        }
        for (const block of msg.message.content) {
          if (block.type === "tool_use") {
            toolNames.set(block.id, block.name);
            emit({ type: "tool_start", id: block.id, name: block.name, summary: summarize(block.name, block.input as Record<string, unknown>) });
          }
        }
      } else if (msg.type === "user" && msg.parent_tool_use_id === null && Array.isArray(msg.message.content)) {
        for (const block of msg.message.content) {
          if (typeof block === "object" && block.type === "tool_result" && toolNames.has(block.tool_use_id)) {
            emit({ type: "tool_end", id: block.tool_use_id, ok: !block.is_error, output: resultText(block.content) });
          }
        }
      } else if (msg.type === "result") {
        emit({ type: "turn_end" });
        if (msg.subtype !== "success") {
          const errors = "errors" in msg && Array.isArray(msg.errors) ? msg.errors.join("\n") : "";
          throw new Error(errors || `Claude Code stopped (${msg.subtype}).`);
        }
        // Claude often answers a message added mid-task in the same turn, so count no
        // turns: once a turn ends with nothing left to send, the conversation is done.
        if (!pending.length) close();
      }
    }
    } finally {
      close();
    }
  }
}

/**
 * How the SDK should start Claude Code. The native installer gives claude.exe, which
 * runs directly. An npm install on Windows gives claude.cmd, which Node can't spawn,
 * so run its cli.js with node instead.
 */
function claudeExecutable(claude: string): Pick<Options, "pathToClaudeCodeExecutable" | "executable"> {
  if (process.platform === "win32" && /\.cmd$/i.test(claude)) {
    const cli = path.join(path.dirname(claude), "node_modules", "@anthropic-ai", "claude-code", "cli.js");
    if (fs.existsSync(cli)) return { pathToClaudeCodeExecutable: cli, executable: "node" };
  }
  return { pathToClaudeCodeExecutable: claude };
}

/** Whether Claude Code is installed and signed in, for the setup screen. */
export async function claudeCodeStatus(): Promise<"ready" | "not-installed" | "not-signed-in"> {
  const claude = which("claude");
  if (!claude) return "not-installed";
  const r = await exec(claude, ["auth", "status"], { timeoutMs: 15_000 });
  try {
    return JSON.parse(r.stdout).loggedIn ? "ready" : "not-signed-in";
  } catch {
    return "not-signed-in";
  }
}

const MAC_PROMPT = [
  "You are running inside Afi, a voice and text assistant that operates the user's Mac for them.",
  `The user's home is ${os.homedir()}. Requests may be about anything on the Mac, not only code.`,
  "Act rather than explain. Useful commands: `open -a <App>` to launch apps, `open <url>` for web pages,",
  "`osascript -e 'tell application \"<App>\" to quit'` to close an app (run it as one plain command so it needs no approval),",
  "`osascript` for app automation (Safari/Chrome tabs, Music, Finder, System Events),",

  "`code <path>` (or `open -a 'Visual Studio Code' <path>`) for VS Code, `say` to speak.",
  "Never enter passwords or payment details, and never send messages, buy things or delete data unless the user clearly asked for exactly that.",
  "Your final reply is read aloud. Lead with one short, plain sentence saying what you did or found; put any details after it. Don't narrate your steps.",
].join("\n");

const WINDOWS_PROMPT = [
  "You are running inside Afi, a voice and text assistant that operates the user's Windows PC for them.",
  `The user's home is ${os.homedir()}. Requests may be about anything on the PC, not only code.`,
  "Act rather than explain. Use PowerShell for Windows tasks (run it as `powershell -NoProfile -Command \"...\"` if your shell is bash):",
  "`Start-Process <app or url>` to launch apps and web pages (for Start-menu apps, `Get-StartApps <name>` then `Start-Process shell:AppsFolder\\<AppID>`),",
  "`Stop-Process -Name <process>` to close an app, `Set-Clipboard`/`Get-Clipboard` for the clipboard,",
  "COM objects (Excel.Application, Outlook.Application, Shell.Application) and UI Automation for app automation,",

  "`code <path>` for VS Code, System.Speech to speak.",
  "Never enter passwords or payment details, and never send messages, buy things or delete data unless the user clearly asked for exactly that.",
  "Your final reply is read aloud. Lead with one short, plain sentence saying what you did or found; put any details after it. Don't narrate your steps.",
].join("\n");

const AFI_TOOLS_PROMPT = [
  "Afi's own tools (the mcp__afi__ ones): screenshot to look at the screen (use it whenever the user says \"this\", \"here\" or \"on my screen\"),",
  "selected_text to read the text the user highlighted and replace_selection to paste new text over it,",
  "remember and forget for lasting notes about the user, and add_routine, list_routines and remove_routine for requests Afi runs on a schedule.",
].join("\n");

/** Afi tool output (text and images) as MCP tool-result content. */
function toMcpContent(out: Awaited<ReturnType<Tool["run"]>>): Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> {
  if (typeof out === "string") return [{ type: "text", text: out }];
  return out.map((b) =>
    b.type === "image" && b.source.type === "base64"
      ? { type: "image" as const, data: b.source.data, mimeType: b.source.media_type }
      : { type: "text" as const, text: b.type === "text" ? b.text : "" },
  );
}

function summarize(tool: string, input: Record<string, unknown>): string {
  const s = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : "");
  if (tool === "Bash") return `$ ${s("command")}`;
  if (["Read", "Write", "Edit", "NotebookEdit"].includes(tool)) return `${tool} ${s("file_path") || s("notebook_path")}`;
  if (tool === "WebFetch") return `Fetch ${s("url")}`;
  if (tool === "WebSearch") return `Search "${s("query")}"`;
  if (tool === "Glob" || tool === "Grep") return `${tool} ${s("pattern")}`;
  const brief = JSON.stringify(input);
  return `${tool} ${brief.length > 120 ? `${brief.slice(0, 120)}…` : brief}`;
}

function resultText(content: unknown): string {
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((c) => (c && typeof c === "object" && "text" in c ? String(c.text) : "[image]")).join("\n")
        : "";
  return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
}
