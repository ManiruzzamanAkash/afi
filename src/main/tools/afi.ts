import { z } from "zod";
import type { Routine } from "../../shared/types";
import { defineTool } from "./types";

// Afi's own tools: memory, the selected text, and routines. They work through a
// host that the main process provides (it owns the clipboard, files and timer).

export interface AfiHost {
  remember(note: string): string;
  forget(match: string): string;
  selectedText(): Promise<string>;
  replaceSelection(text: string): Promise<string>;
  addRoutine(r: Omit<Routine, "id" | "createdAt" | "lastRun" | "enabled">): string;
  listRoutines(): string;
  removeRoutine(idOrName: string): string;
}

let host: AfiHost | null = null;

export function setAfiHost(h: AfiHost): void {
  host = h;
}

function need(): AfiHost {
  if (!host) throw new Error("Afi isn't ready yet.");
  return host;
}

export const rememberTool = defineTool({
  name: "remember",
  description:
    "Save one lasting fact about the user for future conversations, e.g. \"The shop project is in ~/workspace/shop\" " +
    "or \"Prefers short spoken answers\". One fact per call, written as a plain sentence.",
  schema: z.object({ note: z.string().min(1).max(500) }),
  risk: () => "safe",
  summarize: (i) => `Remember: ${i.note}`,
  run: async (i) => need().remember(i.note),
});

export const forgetTool = defineTool({
  name: "forget",
  description: "Forget remembered notes that contain the given words (case-insensitive).",
  schema: z.object({ match: z.string().min(1) }),
  risk: () => "safe",
  summarize: (i) => `Forget notes about "${i.match}"`,
  run: async (i) => need().forget(i.match),
});

export const selectedTextTool = defineTool({
  name: "selected_text",
  description:
    "Get the text the user has selected (highlighted) in the app they were using. Use it when they say " +
    "\"this\", \"the selected text\" or \"what I highlighted\", e.g. \"fix the grammar in this\" or \"translate this\".",
  schema: z.object({}),
  risk: () => "safe",
  summarize: () => "Read the selected text",
  run: async () => need().selectedText(),
});

export const replaceSelectionTool = defineTool({
  name: "replace_selection",
  description:
    "Replace the user's selected text in the app they were using with new text (it is pasted over the selection). " +
    "Use it after selected_text when the user asked you to change the text in place, e.g. \"fix this\" or \"rewrite this shorter\".",
  schema: z.object({ text: z.string() }),
  risk: () => "confirm",
  summarize: (i) => `Replace the selection with: ${i.text.replace(/\s+/g, " ").slice(0, 100)}`,
  run: async (i) => need().replaceSelection(i.text),
});

const DAY = z.enum(["sun", "mon", "tue", "wed", "thu", "fri", "sat"]);

export const addRoutineTool = defineTool({
  name: "add_routine",
  description:
    "Schedule a request for Afi to run by itself, e.g. \"every weekday at 9, check my GitHub PRs and tell me what needs me\". " +
    "Afi runs the prompt at that local time, shows a notification and (if speak) says the first sentence. " +
    "Write the prompt as a complete request that makes sense on its own later.",
  schema: z.object({
    name: z.string().min(1).max(60).describe("Short label, e.g. \"Morning PR check\""),
    prompt: z.string().min(1).max(2000),
    time: z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/).describe("24-hour local time, HH:MM"),
    days: z.array(DAY).min(1).describe("Days it runs; all seven for every day"),
    speak: z.boolean().default(true),
  }),
  risk: () => "confirm",
  summarize: (i) => `Add routine "${i.name}": ${i.days.length === 7 ? "every day" : i.days.join(", ")} at ${i.time}`,
  run: async (i) => need().addRoutine({ name: i.name, prompt: i.prompt, time: i.time, days: i.days, speak: i.speak }),
});

export const listRoutinesTool = defineTool({
  name: "list_routines",
  description: "List the scheduled routines.",
  schema: z.object({}),
  risk: () => "safe",
  summarize: () => "List routines",
  run: async () => need().listRoutines(),
});

export const removeRoutineTool = defineTool({
  name: "remove_routine",
  description: "Delete a scheduled routine, by its name (or part of it) or id.",
  schema: z.object({ routine: z.string().min(1) }),
  risk: () => "safe",
  summarize: (i) => `Remove routine "${i.routine}"`,
  run: async (i) => need().removeRoutine(i.routine),
});

/** Tools both engines get. */
export const AFI_TOOLS = [
  rememberTool,
  forgetTool,
  selectedTextTool,
  replaceSelectionTool,
  addRoutineTool,
  listRoutinesTool,
  removeRoutineTool,
];
