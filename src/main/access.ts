import { desktopCapturer, shell, systemPreferences } from "electron";
import { exec } from "./tools/exec";

// macOS asks for each kind of access the first time Afi uses it, which used to
// happen in the middle of a task. The setup screen asks for all of it up front.

import type { AccessKind, AccessState } from "../shared/types";

const PANES: Record<AccessKind, string> = {
  microphone: "Privacy_Microphone",
  accessibility: "Privacy_Accessibility",
  screen: "Privacy_ScreenCapture",
  automation: "Privacy_Automation",
};

// The apps Afi drives most. Asking each once puts Afi in the Automation list.
const AUTOMATION_APPS = ["System Events", "Finder"];
let automation: AccessState = "not-asked";

function media(kind: "microphone" | "screen"): AccessState {
  const s = systemPreferences.getMediaAccessStatus(kind);
  return s === "granted" ? "granted" : s === "not-determined" ? "not-asked" : "denied";
}

export function accessStatus(): Record<AccessKind, AccessState> {
  return {
    microphone: media("microphone"),
    accessibility: systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "not-asked",
    screen: media("screen"),
    automation,
  };
}

/** Ask macOS for one kind of access; if it was already refused, open its Settings pane. */
export async function requestAccess(kind: AccessKind): Promise<Record<AccessKind, AccessState>> {
  const before = accessStatus()[kind];
  if (before === "denied") {
    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${PANES[kind]}`);
    return accessStatus();
  }
  if (kind === "microphone") await systemPreferences.askForMediaAccess("microphone");
  if (kind === "accessibility") systemPreferences.isTrustedAccessibilityClient(true);
  if (kind === "screen") {
    await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }).catch(() => undefined);
    if (media("screen") !== "granted") await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${PANES.screen}`);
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

/** Automation is only known after asking; remember it across restarts via settings. */
export function setAutomationKnown(granted: boolean): void {
  if (granted && automation === "not-asked") automation = "granted";
}
