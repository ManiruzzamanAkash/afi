import { desktopCapturer, shell, systemPreferences } from "electron";
import type { AccessKind, AccessState } from "../shared/types";
import { exec } from "./tools/exec";

// The operating system asks for each kind of access the first time Afi uses it,
// which used to happen in the middle of a task. The setup screen asks for all of
// it up front. macOS has four kinds; Windows only needs the microphone and the
// online speech setting (for accurate "Hey Afi" recognition).

const IS_WIN = process.platform === "win32";

const MAC_PANES: Partial<Record<AccessKind, string>> = {
  microphone: "Privacy_Microphone",
  accessibility: "Privacy_Accessibility",
  screen: "Privacy_ScreenCapture",
  automation: "Privacy_Automation",
};
const WIN_PAGES: Partial<Record<AccessKind, string>> = {
  microphone: "ms-settings:privacy-microphone",
  speech: "ms-settings:privacy-speech",
};

/** The kinds of access this platform asks for, in the order the setup screen shows them. */
export const ACCESS_KINDS: AccessKind[] = IS_WIN ? ["microphone", "speech"] : ["microphone", "automation", "accessibility", "screen"];

// The apps Afi drives most on the Mac. Asking each once puts Afi in the Automation list.
const AUTOMATION_APPS = ["System Events", "Finder"];
let automation: AccessState = "not-asked";
// Windows can't tell apps whether online speech recognition is on; trust the user's visit to Settings.
let speech: AccessState = "not-asked";

function media(kind: "microphone" | "screen"): AccessState {
  const s = systemPreferences.getMediaAccessStatus(kind);
  return s === "granted" ? "granted" : s === "not-determined" ? "not-asked" : "denied";
}

export function accessStatus(): Partial<Record<AccessKind, AccessState>> {
  if (IS_WIN) return { microphone: media("microphone"), speech };
  return {
    microphone: media("microphone"),
    accessibility: systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "not-asked",
    screen: media("screen"),
    automation,
  };
}

function openSettings(kind: AccessKind): Promise<void> {
  const url = IS_WIN ? WIN_PAGES[kind] : MAC_PANES[kind] && `x-apple.systempreferences:com.apple.preference.security?${MAC_PANES[kind]}`;
  return url ? shell.openExternal(url) : Promise.resolve();
}

/** Ask the OS for one kind of access; if it was already refused, open its Settings page. */
export async function requestAccess(kind: AccessKind): Promise<Partial<Record<AccessKind, AccessState>>> {
  if (!ACCESS_KINDS.includes(kind)) return accessStatus();
  if (IS_WIN) {
    // Windows has no permission prompt for desktop apps: the switches live in Settings.
    if (kind === "speech") speech = "granted";
    if (kind === "speech" || accessStatus()[kind] !== "granted") await openSettings(kind);
    return accessStatus();
  }
  if (accessStatus()[kind] === "denied") {
    await openSettings(kind);
    return accessStatus();
  }
  if (kind === "microphone") await systemPreferences.askForMediaAccess("microphone");
  if (kind === "accessibility") systemPreferences.isTrustedAccessibilityClient(true);
  if (kind === "screen") {
    await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }).catch(() => undefined);
    if (media("screen") !== "granted") await openSettings("screen");
  }
  if (kind === "automation") {
    let ok = true;
    for (const appName of AUTOMATION_APPS) {
      const r = await exec("/usr/bin/osascript", ["-e", `tell application "${appName}" to get name`], { timeoutMs: 60_000 }).catch(() => null);
      if (!r || r.code !== 0) ok = false;
    }
    automation = ok ? "granted" : "denied";
  }
  return accessStatus();
}

/** Automation and the Windows speech setting are only known after asking; setup completion stands in across restarts. */
export function setAutomationKnown(granted: boolean): void {
  if (granted && automation === "not-asked") automation = "granted";
  if (granted && speech === "not-asked") speech = "granted";
}
