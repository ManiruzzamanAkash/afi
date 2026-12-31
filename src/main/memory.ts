import fs from "node:fs";
import path from "node:path";

/**
 * What Afi remembers about the user between conversations: their projects, where
 * they live, how they like things done. A plain Markdown list in Afi's settings
 * folder, so the user can read and edit it (Settings > What Afi remembers).
 * Its contents go into every request's instructions.
 */
export class Memory {
  private file: string;
  /** Keep the instructions small: past this, old notes must be forgotten first. */
  static readonly MAX_CHARS = 8000;

  constructor(dir: string) {
    this.file = path.join(dir, "memory.md");
  }

  read(): string {
    try {
      return fs.readFileSync(this.file, "utf8").trim();
    } catch {
      return "";
    }
  }

  write(text: string): void {
    const clean = text.trim().slice(0, Memory.MAX_CHARS);
    fs.writeFileSync(this.file, clean ? `${clean}\n` : "", { mode: 0o600 });
  }

  notes(): string[] {
    return this.read()
      .split("\n")
      .map((l) => l.replace(/^\s*[-*]\s*/, "").trim())
      .filter(Boolean);
  }

  /** Add one note; a note that is already there is not added twice. */
  add(note: string): string {
    const n = note.replace(/\s+/g, " ").trim();
    if (!n) return "Nothing to remember.";
    const notes = this.notes();
    if (notes.some((x) => x.toLowerCase() === n.toLowerCase())) return "Already remembered.";
    const next = [...notes, n].map((x) => `- ${x}`).join("\n");
    if (next.length > Memory.MAX_CHARS) return "Memory is full. Forget something old first.";
    this.write(next);
    return `Remembered: ${n}`;
  }

  /** Remove every note containing `match` (case-insensitive). */
  forget(match: string): string {
    const m = match.toLowerCase().trim();
    if (!m) return "Say what to forget.";
    const notes = this.notes();
    const keep = notes.filter((x) => !x.toLowerCase().includes(m));
    if (keep.length === notes.length) return `Nothing remembered matches "${match}".`;
    this.write(keep.map((x) => `- ${x}`).join("\n"));
    return `Forgot ${notes.length - keep.length} note(s).`;
  }

  /** The block added to the instructions for each request. */
  prompt(): string {
    const notes = this.read();
    return [
      "Memory: you keep notes about the user between conversations with the remember and forget tools.",
      "Remember lasting facts that will help later (their projects and where they live, preferences, people, accounts they use), not one-off details.",
      "Do it quietly when the user tells you something lasting or says \"remember\"; mention it in a few words at most.",
      notes ? `What you remember about the user:\n${notes}` : "You don't remember anything about the user yet.",
    ].join("\n");
  }
}
