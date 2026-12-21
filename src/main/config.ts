import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Settings } from "../shared/types";

const DEFAULTS: Settings = {
  engine: "",
  model: "claude-opus-5-5",
  effort: "medium",
  hotkey: "Alt+Space",
  speakReplies: false,
  autoApprove: false,
  defaultCwd: path.join(os.homedir(), "workspace"),
  whisperModel: "",
  openAtLogin: true,
};

export class ConfigStore {
  private file: string;
  private current: Settings;

  constructor(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, "settings.json");
    this.current = { ...DEFAULTS, ...this.read() };
  }

  get(): Settings {
    return { ...this.current };
  }

  update(patch: Partial<Settings>): Settings {
    this.current = { ...this.current, ...patch };
    fs.writeFileSync(this.file, JSON.stringify(this.current, null, 2), { mode: 0o600 });
    return this.get();
  }

  private read(): Partial<Settings> {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      return {};
    }
  }
}
