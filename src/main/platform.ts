import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { exec } from "./tools/exec";

// Everything that differs between macOS and Windows, in one place.

export const IS_WIN = process.platform === "win32";
export const IS_MAC = process.platform === "darwin";

/** Windows PowerShell 5.1 ships with every Windows 10/11; pwsh is optional. */
export const POWERSHELL = IS_WIN
  ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  : "pwsh";

/** Run a PowerShell script. Values go in through stdin (as JSON) so they are never spliced into code. */
export function powershell(script: string, input?: unknown, opts: { signal?: AbortSignal; timeoutMs?: number } = {}) {
  const prelude = "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;$in=[Console]::In.ReadToEnd()|ConvertFrom-Json;";
  return exec(POWERSHELL, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", prelude + script], {
    input: JSON.stringify(input ?? null),
    signal: opts.signal,
    timeoutMs: opts.timeoutMs ?? 60_000,
  });
}

/** The Afi helper binary bundled in the app's resources, named for this platform. */
export function helperPath(resources: string, name: "afi-listen" | "afi-speech"): string {
  // On Windows one helper does both live listening and push-to-talk (--file).
  return IS_WIN ? path.join(resources, "afi-listen.exe") : path.join(resources, name);
}

/** Say text without the listener helper (it isn't running). */
export function speakOnce(text: string, voice: string, signal?: AbortSignal) {
  if (IS_WIN) {
    return powershell(
      "Add-Type -AssemblyName System.Speech;$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;" +
        "if($in.voice){try{$s.SelectVoice($in.voice)}catch{}};$s.Speak($in.text)",
      { voice, text },
      { signal, timeoutMs: 600_000 },
    );
  }
  return exec("/usr/bin/say", [...(voice ? ["-v", voice] : []), text], { signal, timeoutMs: 600_000 });
}

const NOVELTY_VOICES = new Set([
  "Albert", "Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos", "Wobble", "Good News",
  "Jester", "Organ", "Superstar", "Trinoids", "Whisper", "Zarvox", "Fred", "Junior", "Ralph", "Kathy",
]);

/** English voices installed on this computer, e.g. "Samantha" or "Microsoft Zira Desktop". */
export async function englishVoices(): Promise<string[]> {
  if (IS_WIN) {
    const r = await powershell(
      "Add-Type -AssemblyName System.Speech;(New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices()|" +
        "?{$_.Enabled -and $_.VoiceInfo.Culture.Name -like 'en*'}|%{$_.VoiceInfo.Name}",
    );
    return r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }
  const r = await exec("/usr/bin/say", ["-v", "?"]);
  return r.stdout
    .split("\n")
    .map((line) => /^(.+?)\s+(en[_-]\w+)\s+#/.exec(line))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => m[1].trim())
    .filter((v) => !NOVELTY_VOICES.has(v));
}

/** The default voice for a new install. */
export const DEFAULT_VOICE = IS_WIN ? "Microsoft Zira Desktop" : "Samantha";

/** Short UI sounds: "wake" when Afi starts listening, "queued" when a request is noted. */
export function playSound(kind: "wake" | "queued"): void {
  if (IS_WIN) {
    const file = kind === "wake" ? "Windows Notify System Generic.wav" : "Windows Navigation Start.wav";
    void powershell("(New-Object Media.SoundPlayer $in).PlaySync()", path.join(process.env.SystemRoot ?? "C:\\Windows", "Media", file));
    return;
  }
  void exec("/usr/bin/afplay", [`/System/Library/Sounds/${kind === "wake" ? "Tink" : "Pop"}.aiff`]);
}

/** The user's first name from their account, e.g. "Akash". */
export function firstName(): string {
  try {
    if (IS_WIN) {
      const full = execFileSync(POWERSHELL, ["-NoProfile", "-Command", "([adsi]\"WinNT://$env:USERDOMAIN/$env:USERNAME,user\").FullName"], {
        encoding: "utf8",
        timeout: 5000,
        windowsHide: true,
      }).trim();
      return (full || os.userInfo().username).split(/\s+/)[0] ?? "";
    }
    const full = execFileSync("/usr/bin/id", ["-F"], { encoding: "utf8" }).trim();
    return full.split(/\s+/)[0] ?? "";
  } catch {
    return "";
  }
}

/** The global shortcut that opens Afi. Alt+Space is the window menu on Windows. */
export const DEFAULT_HOTKEY = IS_WIN ? "Control+Alt+Space" : "Alt+Space";
