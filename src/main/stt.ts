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
  process.platform === "win32"
    ? "Voice input isn't available in this build. Use Windows voice typing in the text box instead (press Win+H)."
    : "Voice input isn't available in this build. Use macOS Dictation in the text box instead (press Fn twice).";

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

/**
 * Apple's built-in speech recognizer, through the small `afi-speech` helper
 * bundled inside Afi.app. Needs no install; macOS asks once for permission.
 * Only used in the packaged app, whose Info.plist carries the usage text macOS requires.
 */
export class AppleSpeech implements SpeechToText {
  constructor(private helperPath: string | null) {}

  available() {
    const ok = !!this.helperPath && fs.existsSync(this.helperPath);
    return { ok, hint: ok ? "" : "Apple speech helper not bundled (development build)." };
  }

  async transcribe(wav: Buffer): Promise<string> {
    if (!this.helperPath) throw new Error("Apple speech helper missing");
    const file = path.join(os.tmpdir(), `afi-voice-${Date.now()}.wav`);
    fs.writeFileSync(file, wav);
    try {
      // The Windows helper transcribes recordings with --file; the Mac one takes the path alone.
      const r = await exec(this.helperPath, process.platform === "win32" ? ["--file", file] : [file], { timeoutMs: 70_000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || "Speech recognition failed");
      return r.stdout.trim();
    } finally {
      fs.unlinkSync(file);
    }
  }
}

/** Uses the first engine that is available. */
export class FirstAvailable implements SpeechToText {
  constructor(private engines: SpeechToText[]) {}

  private pick(): SpeechToText | undefined {
    return this.engines.find((e) => e.available().ok);
  }

  available() {
    const e = this.pick();
    return e ? { ok: true, hint: "" } : this.engines[this.engines.length - 1].available();
  }

  transcribe(wav: Buffer): Promise<string> {
    const e = this.pick();
    if (!e) return Promise.reject(new Error(this.available().hint));
    return e.transcribe(wav);
  }
}
