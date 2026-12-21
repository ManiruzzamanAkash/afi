import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { Tool } from "./types";
import { shellTool } from "./shell";
import { readFileTool, writeFileTool } from "./files";
import {
  appleScriptTool,
  browserTabTool,
  claudeCodeTool,
  openAppTool,
  openUrlTool,
  screenshotTool,
  speakTool,
  vscodeTool,
} from "./mac";

/** Add a tool here and it is available to Claude. Order is fixed for prompt caching. */
export const TOOLS: Tool[] = [
  shellTool,
  openAppTool,
  openUrlTool,
  browserTabTool,
  vscodeTool,
  claudeCodeTool,
  screenshotTool,
  appleScriptTool,
  readFileTool,
  writeFileTool,
  speakTool,
] as Tool[];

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
