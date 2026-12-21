import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { which } from "./bin";
import { exec } from "./tools/exec";

/** Speech-to-text behind one small interface, so other engines can slot in. */
export interface SpeechToText {
  available(): { ok: boolean; hint: string };
  transcribe(wav: Buffer): Promise<string>;
}

const MODEL_DIRS = [
  path.join(os.homedir(), ".afi/models"),
  "/opt/homebrew/share/whisper-cpp",
  "/usr/local/share/whisper-cpp",
];

const INSTALL_HINT =
  "Voice needs whisper.cpp: run `brew install whisper-cpp`, then download a model, e.g. " +
  "`mkdir -p ~/.afi/models && curl -L -o ~/.afi/models/ggml-base.en.bin " +
  "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin`. " +
  "Until then, use macOS Dictation in the text box (press Fn twice).";

/** Local whisper.cpp (`whisper-cli`). Audio never leaves the Mac. */
export class WhisperCpp implements SpeechToText {
  constructor(private modelSetting: () => string) {}

  private model(): string | null {
    const configured = this.modelSetting();
    if (configured && fs.existsSync(configured)) return configured;
    for (const dir of MODEL_DIRS) {
      try {
        const hit = fs.readdirSync(dir).find((f) => /^ggml-.*\.bin$/.test(f));
        if (hit) return path.join(dir, hit);
      } catch {
        /* dir missing */
      }
    }
    return null;
  }

  available() {
    const ok = !!which("whisper-cli") && !!this.model();
    return { ok, hint: ok ? "" : INSTALL_HINT };
  }

  async transcribe(wav: Buffer): Promise<string> {
    const bin = which("whisper-cli");
    const model = this.model();
    if (!bin || !model) throw new Error(INSTALL_HINT);
    const file = path.join(os.tmpdir(), `afi-voice-${Date.now()}.wav`);
    fs.writeFileSync(file, wav);
    try {
      const r = await exec(bin, ["-m", model, "-f", file, "-nt", "-np", "-l", "auto"], { timeoutMs: 60_000 });
      if (r.code !== 0) throw new Error(`whisper-cli failed: ${r.stderr.slice(0, 500)}`);
      return r.stdout.replace(/\[.*?\]/g, "").replace(/\s+/g, " ").trim();
    } finally {
      fs.unlinkSync(file);
    }
  }
}
