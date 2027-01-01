import os from "node:os";
import Anthropic from "@anthropic-ai/sdk";
import type { AgentEvent, Settings } from "../shared/types";
import type { ToolRegistry } from "./tools";
import type { ToolOutput } from "./tools/types";
import { IS_WIN } from "./platform";

type Params = Anthropic.Beta.Messages.MessageCreateParamsStreaming;
type Message = Anthropic.Beta.BetaMessage;
type MessageParam = Anthropic.Beta.BetaMessageParam;
type ToolUse = Anthropic.Beta.BetaToolUseBlock;
type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;

/** The model behind the loop. Injected so tests can script replies. */
export interface ModelClient {
  run(params: Omit<Params, "stream">, onText: (delta: string) => void, signal: AbortSignal): Promise<Message>;
}

export class AnthropicModel implements ModelClient {
  /** `makeClient` is called per request, so a newly saved key takes effect at once. */
  constructor(private makeClient: () => Anthropic = () => new Anthropic()) {}

  async run(params: Omit<Params, "stream">, onText: (d: string) => void, signal: AbortSignal) {
    const stream = this.makeClient().beta.messages.stream(params, { signal });
    stream.on("text", onText);
    return stream.finalMessage();
  }
}

export type ConfirmFn = (req: {
  id: string;
  name: string;
  summary: string;
  detail: string;
  input: Record<string, unknown>;
}) => Promise<boolean>;

function systemPrompt(s: Settings): string {
  return [
    `You are Afi, a voice and text assistant that operates the user's ${IS_WIN ? "Windows PC" : "Mac"} on their behalf.`,
    `The computer runs ${IS_WIN ? "Windows; run_shell uses PowerShell" : "macOS"}; the user's home is ${os.homedir()} and their default project folder is ${s.defaultCwd}.`,
    "Turn each request into action with your tools rather than explaining how the user could do it.",
    "Prefer the most direct tool: open_app and open_url for launching things, vscode_open for code,",
    "claude_code for real coding work inside a project, run_shell for everything a terminal can do,",
    `screenshot to see the screen before acting inside an app, ${IS_WIN ? "powershell_script" : "applescript"} for app automation.`,
    "Some tools ask the user to approve first. If they deny a call, do not retry it the same way: ask or adapt.",
    "Never enter passwords, payment details or other secrets, and never send messages, buy things or delete data unless the user clearly asked for exactly that.",
    "Your final reply is read aloud. Lead with one short, plain sentence saying what you did or found; put any details after it.",
  ].join("\n");
}

export interface SendOptions {
  /** Added to the request for Claude only (not shown): what the user was looking at. */
  context?: string;
}

/** One conversation with Claude. History is append-only, as preserved thinking requires. */
export class Agent {
  private history: MessageParam[] = [];
  private abort: AbortController | null = null;

  constructor(
    private model: ModelClient,
    private tools: ToolRegistry,
    private getSettings: () => Settings,
    /** More instructions, read for every request (what Afi remembers about the user). */
    private extraInstructions: () => string = () => "",
  ) {}

  get busy(): boolean {
    return this.abort !== null;
  }

  stop(): void {
    this.abort?.abort();
  }

  reset(): void {
    this.stop();
    this.abort = null;
    this.history = [];
    this.inbox = [];
  }

  /** Messages the user added while this task runs; they reach Claude at its next step. */
  private inbox: string[] = [];

  /** Add something the user said to the task that is running. False when nothing runs. */
  inject(text: string): boolean {
    if (!this.abort) return false;
    this.inbox.push(text);
    return true;
  }

  private takeInbox(): string | null {
    if (!this.inbox.length) return null;
    const text = this.inbox.map((t) => `(The user added, while you were working:) ${t}`).join("\n");
    this.inbox = [];
    return text;
  }

  async send(text: string, emit: (e: AgentEvent) => void, confirm: ConfirmFn, opts: SendOptions = {}): Promise<void> {
    if (this.abort) throw new Error("Afi is already working on something");
    const abort = new AbortController();
    this.abort = abort;
    // Hold this run's history locally: reset() swaps in a fresh array, so a
    // run that is still finishing can never leak tool results into it.
    const history = this.history;
    emit({ type: "user", text });
    history.push({ role: "user", content: opts.context ? `${text}\n\n${opts.context}` : text });
    try {
      await this.loop(history, emit, confirm, abort.signal);
    } catch (err) {
      emit({ type: "error", message: describeError(err, abort.signal) });
    } finally {
      if (this.abort === abort) this.abort = null;
      emit({ type: "done" });
    }
  }

  private async loop(history: MessageParam[], emit: (e: AgentEvent) => void, confirm: ConfirmFn, signal: AbortSignal) {
    let badInputRetries = 0;
    for (let step = 0; step < 40; step++) {
      const settings = this.getSettings();
      let message: Message;
      try {
        message = await this.model.run(
          {
            model: settings.model,
            max_tokens: 64000,
            system: [systemPrompt(settings), this.extraInstructions()].filter(Boolean).join("\n\n"),
            tools: this.tools.definitions(),
            messages: history,
            output_config: { effort: settings.effort },
            cache_control: { type: "ephemeral" },
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
          },
          (delta) => emit({ type: "text", delta }),
          signal,
        );
        badInputRetries = 0;
      } catch (err) {
        // With eager input streaming the SDK throws a plain error when a tool
        // input can't be parsed (or the connection drops). Retry those; rethrow API errors.
        // AnthropicError covers API errors and missing credentials, which retrying won't fix.
        if (err instanceof Anthropic.AnthropicError || signal.aborted || badInputRetries++ >= 2) throw err;
        continue;
      }
      emit({ type: "turn_end" });

      if (message.stop_reason === "refusal") {
        throw new Error("Claude declined this request.");
      }
      history.push({ role: "assistant", content: message.content });
      if (message.stop_reason === "pause_turn") continue;

      const uses = message.content.filter((b): b is ToolUse => b.type === "tool_use");
      if (uses.length === 0) {
        const added = this.takeInbox();
        if (!added) return;
        history.push({ role: "user", content: added });
        continue;
      }
      if (message.stop_reason === "max_tokens") {
        // Never run a tool on input that was cut off; tell Claude instead.
        history.push({
          role: "user",
          content: uses.map((u) => errorResult(u.id, "Tool input was truncated; nothing ran.")),
        });
        continue;
      }

      const results: ToolResult[] = [];
      for (const use of uses) {
        results.push(signal.aborted ? errorResult(use.id, "Cancelled by the user.") : await this.runTool(use, emit, confirm, signal));
      }
      // All results go back in one user message, with anything the user added meanwhile.
      const added = this.takeInbox();
      history.push({ role: "user", content: added ? [...results, { type: "text", text: added }] : results });
      if (signal.aborted) throw new Error("Stopped.");
    }
    throw new Error("Stopped after 40 steps without finishing.");
  }

  private async runTool(use: ToolUse, emit: (e: AgentEvent) => void, confirm: ConfirmFn, signal: AbortSignal): Promise<ToolResult> {
    const tool = this.tools.get(use.name);
    if (!tool) return errorResult(use.id, `Unknown tool ${use.name}`);
    const parsed = tool.schema.safeParse(use.input);
    if (!parsed.success) {
      return errorResult(use.id, `Invalid input: ${parsed.error.message}`);
    }
    const input = parsed.data;
    const summary = tool.summarize(input);
    const settings = this.getSettings();

    if (tool.risk(input) === "confirm" && !settings.autoApprove) {
      const allowed = await confirm({
        id: use.id,
        name: tool.name,
        summary,
        detail: JSON.stringify(input, null, 2),
        input: input as Record<string, unknown>,
      });
      if (!allowed) {
        emit({ type: "tool_end", id: use.id, ok: false, output: "Denied" });
        return errorResult(use.id, "The user denied this action.");
      }
    }

    emit({ type: "tool_start", id: use.id, name: tool.name, summary });
    try {
      const output = await tool.run(input, { settings, signal });
      emit({ type: "tool_end", id: use.id, ok: true, output: preview(output) });
      return { type: "tool_result", tool_use_id: use.id, content: output };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      emit({ type: "tool_end", id: use.id, ok: false, output: msg });
      return errorResult(use.id, msg);
    }
  }
}

function errorResult(id: string, content: string): ToolResult {
  return { type: "tool_result", tool_use_id: id, content, is_error: true };
}

function preview(out: ToolOutput): string {
  const text = typeof out === "string" ? out : out.map((b) => (b.type === "text" ? b.text : "[image]")).join("\n");
  return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
}

function describeError(err: unknown, signal: AbortSignal): string {
  if (signal.aborted) return "Stopped.";
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.CredentialsError) {
    return "Afi isn't connected to Claude yet. Open ⚙ Settings and paste your Claude API key.";
  }
  if (err instanceof Anthropic.RateLimitError) return "Rate limited by the Claude API. Try again in a moment.";
  if (err instanceof Anthropic.APIError) return `Claude API error ${err.status}: ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}
