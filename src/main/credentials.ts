import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { safeStorage } from "electron";

/**
 * Where Afi gets its Claude API credential, in order:
 * 1. a key the user pasted into Afi's setup screen (encrypted with the macOS Keychain or Windows DPAPI),
 * 2. ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN in the environment,
 * 3. an `ant auth login` profile, which the SDK finds on its own.
 */
export class Credentials {
  private file: string;
  private cached: string | null | undefined;

  constructor(dir: string) {
    this.file = path.join(dir, "api-key.bin");
  }

  storedKey(): string | null {
    if (this.cached !== undefined) return this.cached;
    try {
      this.cached = safeStorage.decryptString(fs.readFileSync(this.file));
    } catch {
      this.cached = null;
    }
    return this.cached;
  }

  has(): boolean {
    return (
      !!this.storedKey() ||
      !!process.env.ANTHROPIC_API_KEY ||
      !!process.env.ANTHROPIC_AUTH_TOKEN ||
      fs.existsSync(path.join(os.homedir(), ".config/anthropic"))
    );
  }

  /** Check the key with a free call, then save it. */
  async save(key: string): Promise<{ ok: boolean; error?: string }> {
    const trimmed = key.trim();
    if (!trimmed.startsWith("sk-ant-")) return { ok: false, error: "That doesn't look like a Claude API key (they start with sk-ant-)." };
    try {
      await new Anthropic({ apiKey: trimmed }).models.list({ limit: 1 });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) return { ok: false, error: "Claude didn't accept that key. Check you copied all of it." };
      if (err instanceof Anthropic.APIConnectionError) return { ok: false, error: "Couldn't reach Claude. Check your internet connection." };
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (!safeStorage.isEncryptionAvailable()) return { ok: false, error: process.platform === "win32" ? "Windows can't encrypt the key for storage right now." : "The macOS Keychain isn't available to store the key." };
    fs.writeFileSync(this.file, safeStorage.encryptString(trimmed), { mode: 0o600 });
    this.cached = trimmed;
    return { ok: true };
  }

  clear(): void {
    fs.rmSync(this.file, { force: true });
    this.cached = null;
  }

  /** A client for the current credential; rebuilt by callers when the key changes. */
  client(): Anthropic {
    const key = this.storedKey();
    return key ? new Anthropic({ apiKey: key }) : new Anthropic();
  }
}
