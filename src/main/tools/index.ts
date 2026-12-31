import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { Tool } from "./types";
import { shellTool } from "./shell";
import { readFileTool, writeFileTool } from "./files";
import * as mac from "./mac";
import * as win from "./windows";
import { AFI_TOOLS } from "./afi";

/** Add a tool here and it is available to Claude. Order is fixed for prompt caching. */
export const TOOLS: Tool[] = (
  process.platform === "win32"
    ? [
        shellTool,
        win.openAppTool,
        win.openUrlTool,
        win.vscodeTool,
        win.claudeCodeTool,
        win.screenshotTool,
        win.powershellTool,
        readFileTool,
        writeFileTool,
        win.speakTool,
        ...AFI_TOOLS,
      ]
    : [
        shellTool,
        mac.openAppTool,
        mac.openUrlTool,
        mac.browserTabTool,
        mac.vscodeTool,
        mac.claudeCodeTool,
        mac.screenshotTool,
        mac.appleScriptTool,
        readFileTool,
        writeFileTool,
        mac.speakTool,
        ...AFI_TOOLS,
      ]
) as Tool[];

/** The screenshot tool for this platform (Claude Code gets it through Afi's MCP server). */
export const SCREENSHOT_TOOL: Tool = (process.platform === "win32" ? win.screenshotTool : mac.screenshotTool) as Tool;

export class ToolRegistry {
  private byName = new Map<string, Tool>();

  constructor(tools: Tool[]) {
    for (const t of tools) this.byName.set(t.name, t);
  }

  get(name: string): Tool | undefined {
    return this.byName.get(name);
  }

  /** Tool definitions in the shape the Messages API expects. */
  definitions(): Anthropic.Beta.BetaToolUnion[] {
    return [...this.byName.values()].map((t) => {
      const { $schema: _ignored, ...schema } = z.toJSONSchema(t.schema, { io: "input" }) as Record<string, unknown>;
      return {
        name: t.name,
        description: t.description,
        input_schema: schema as Anthropic.Beta.BetaTool.InputSchema,
        eager_input_streaming: true,
      };
    });
  }
}
