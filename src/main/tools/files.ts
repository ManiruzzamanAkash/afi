import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { defineTool } from "./types";
import { expandHome } from "./shell";

const MAX_READ = 100_000;

export const readFileTool = defineTool({
  name: "read_file",
  description: "Read a text file (first 100 KB).",
  schema: z.object({ path: z.string().min(1) }),
  risk: () => "safe",
  summarize: (i) => `Read ${i.path}`,
  async run(i) {
    const p = expandHome(i.path);
    const buf = await fs.readFile(p);
    const text = buf.subarray(0, MAX_READ).toString("utf8");
    return buf.length > MAX_READ ? `${text}\n…(truncated, ${buf.length} bytes total)` : text;
  },
});

export const writeFileTool = defineTool({
  name: "write_file",
  description: "Create or overwrite a text file. Always asks the user first.",
  schema: z.object({ path: z.string().min(1), contents: z.string() }),
  risk: () => "confirm",
  summarize: (i) => `Write ${i.contents.length} chars to ${i.path}`,
  async run(i) {
    const p = expandHome(i.path);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, i.contents);
    return `Wrote ${i.contents.length} characters to ${p}`;
  },
});
