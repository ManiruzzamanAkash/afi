import type Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import type { Settings } from "../../shared/types";

export type Risk = "safe" | "confirm";

export interface ToolContext {
  settings: Settings;
  signal: AbortSignal;
}

/** What a tool hands back to Claude: text, optionally with images. */
export type ToolOutput =
  | string
  | Array<Anthropic.Beta.BetaTextBlockParam | Anthropic.Beta.BetaImageBlockParam>;

/**
 * The single interface every tool implements. The agent loop validates input
 * with `schema`, asks `risk` whether a human must approve, then calls `run`.
 */
export interface Tool<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  risk(input: z.infer<S>): Risk;
  /** One line shown to the user, e.g. the command about to run. */
  summarize(input: z.infer<S>): string;
  run(input: z.infer<S>, ctx: ToolContext): Promise<ToolOutput>;
}

/** Helper that keeps each tool file's types inferred from its schema. */
export function defineTool<S extends z.ZodType>(tool: Tool<S>): Tool<S> {
  return tool;
}
