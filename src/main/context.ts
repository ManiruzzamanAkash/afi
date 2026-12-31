import { clipboard, ClipboardItem } from "electron";
import { IS_WIN, powershell } from "./platform";
import { exec } from "./tools/exec";

// What the user was looking at when they called Afi, and the text they had selected.
// "This" in "what's this error?" or "fix the grammar in this" means that.

export interface FrontApp {
  app: string;
  /** Window title, where the system shares it without extra permissions (Windows). */
  title?: string;
  /** Windows: the window to bring back before copying from it. */
  hwnd?: string;
  at: number;
}

let front: FrontApp | null = null;

/** Remember the app in front. Call it right before Afi's own window comes up. */
export async function captureFrontApp(): Promise<void> {
  try {
    if (IS_WIN) {
      const r = await powershell(
        `Add-Type 'using System;using System.Runtime.InteropServices;using System.Text;public static class AfiFg{[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")]public static extern int GetWindowText(IntPtr h,StringBuilder s,int n);[DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);}'
$h=[AfiFg]::GetForegroundWindow();$sb=New-Object Text.StringBuilder 512;[void][AfiFg]::GetWindowText($h,$sb,512);$p=0;[void][AfiFg]::GetWindowThreadProcessId($h,[ref]$p)
$name=(Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName
@{app=$name;title=$sb.ToString();hwnd=[string]$h}|ConvertTo-Json -Compress`,
        undefined,
        { timeoutMs: 5000 },
      );
      const v = JSON.parse(r.stdout.trim() || "{}");
      if (v.app && !/^afi$/i.test(v.app)) front = { app: v.app, title: v.title || undefined, hwnd: v.hwnd, at: Date.now() };
      return;
    }
    const asn = await exec("/usr/bin/lsappinfo", ["front"], { timeoutMs: 3000 });
    const info = await exec("/usr/bin/lsappinfo", ["info", "-only", "name", asn.stdout.trim()], { timeoutMs: 3000 });
    const app = /"LSDisplayName"="([^"]+)"/.exec(info.stdout)?.[1] ?? /"name"="([^"]+)"/i.exec(info.stdout)?.[1];
    if (app && app !== "Afi" && app !== "Electron") front = { app, at: Date.now() };
  } catch {
    // Not knowing the front app only makes "this" less precise.
  }
}

export function frontApp(): FrontApp | null {
  return front;
}

/** One line for the request's instructions, so "this" has something to point at. */
export function contextLine(): string {
  if (!front || Date.now() - front.at > 10 * 60_000) return "";
  const where = front.title ? `${front.app} ("${front.title.slice(0, 120)}")` : front.app;
  return (
    `[Context: when the user asked, ${where} was the app in front. ` +
    `If they say "this", "here", "on my screen" or "selected", use the screenshot tool to look, or selected_text for the text they highlighted.]`
  );
}

/** Everything on the clipboard (text, rich text, images), so it can be put back. */
async function saveClipboard(): Promise<Electron.ClipboardItem[]> {
  const saved: Electron.ClipboardItem[] = [];
  try {
    for (const item of await clipboard.read()) {
      const data: Record<string, Blob | string | Electron.ClipboardBookmark> = {};
      for (const type of item.types) {
        try {
          data[type] = await item.getType(type);
        } catch {
          // a type the platform lists but won't hand over
        }
      }
      if (Object.keys(data).length) saved.push(new ClipboardItem(data));
    }
  } catch {
    // an unreadable clipboard is left empty afterwards
  }
  return saved;
}

async function restoreClipboard(saved: Electron.ClipboardItem[]): Promise<void> {
  try {
    if (saved.length) await clipboard.write(saved);
    else clipboard.clear();
  } catch {
    clipboard.clear();
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Bring the app the user was in back to the front (Afi's own panel may have focus). */
async function refocus(hideAfi: () => Promise<void>): Promise<void> {
  await hideAfi();
  if (IS_WIN && front?.hwnd) {
    await powershell(
      `Add-Type 'using System;using System.Runtime.InteropServices;public static class AfiFg2{[DllImport("user32.dll")]public static extern bool SetForegroundWindow(IntPtr h);}'
[void][AfiFg2]::SetForegroundWindow([IntPtr][long]$in.h)`,
      { h: front.hwnd },
      { timeoutMs: 5000 },
    );
  } else if (!IS_WIN && front?.app) {
    await exec("/usr/bin/osascript", ["-e", `tell application ${JSON.stringify(front.app)} to activate`], { timeoutMs: 5000 });
  }
  await sleep(250);
}

async function pressKeys(key: "c" | "v"): Promise<{ ok: boolean; why: string }> {
  if (IS_WIN) {
    const r = await powershell(
      `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait($in.k)`,
      { k: `^${key}` },
      { timeoutMs: 5000 },
    );
    return { ok: r.code === 0, why: r.stderr.trim() };
  }
  const r = await exec(
    "/usr/bin/osascript",
    ["-e", `tell application "System Events" to keystroke "${key}" using command down`],
    { timeoutMs: 5000 },
  );
  return { ok: r.code === 0, why: r.stderr.trim() };
}

const ACCESSIBILITY_HINT = IS_WIN
  ? ""
  : " Afi needs Accessibility access for this: System Settings > Privacy & Security > Accessibility, turn on Afi.";

/** The text selected in the app the user was in. Copies it, then puts the clipboard back. */
export async function selectedText(hideAfi: () => Promise<void>): Promise<string> {
  await refocus(hideAfi);
  const saved = await saveClipboard();
  const marker = `afi-${Date.now()}-${Math.random()}`;
  await clipboard.writeText(marker);
  try {
    const keys = await pressKeys("c");
    if (!keys.ok) return `Couldn't copy the selection.${ACCESSIBILITY_HINT} ${keys.why}`.trim();
    let text = marker;
    for (let i = 0; i < 12 && text === marker; i++) {
      await sleep(60);
      text = await clipboard.readText();
    }
    if (text === marker || !text.trim()) return `Nothing is selected in ${front?.app ?? "the app in front"}.`;
    return `Selected text in ${front?.app ?? "the app in front"}:\n${text}`;
  } finally {
    await restoreClipboard(saved);
  }
}

/** Type `text` over the selection in the app the user was in (by pasting it). */
export async function replaceSelection(text: string, hideAfi: () => Promise<void>): Promise<string> {
  await refocus(hideAfi);
  const saved = await saveClipboard();
  await clipboard.writeText(text);
  try {
    const keys = await pressKeys("v");
    if (!keys.ok) return `Couldn't paste.${ACCESSIBILITY_HINT} ${keys.why}`.trim();
    await sleep(400); // let the app read the clipboard before it is put back
    return `Replaced the selection in ${front?.app ?? "the app in front"}.`;
  } finally {
    await restoreClipboard(saved);
  }
}
