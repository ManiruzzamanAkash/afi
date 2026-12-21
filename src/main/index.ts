import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, screen, session, Tray } from "electron";
import type { AgentEvent } from "../shared/types";
import { Agent, AnthropicModel } from "./agent";
import { ConfigStore } from "./config";
import { WhisperCpp } from "./stt";
import { TOOLS, ToolRegistry } from "./tools";
import { exec } from "./tools/exec";

const config = new ConfigStore(path.join(app.getPath("userData")));
const agent = new Agent(new AnthropicModel(), new ToolRegistry(TOOLS), () => config.get());
const stt = new WhisperCpp(() => config.get().whisperModel);
const pendingConfirms = new Map<string, (allow: boolean) => void>();

let win: BrowserWindow | null = null;
let tray: Tray | null = null;

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: 680,
    height: 520,
    show: false,
    frame: false,
    transparent: true,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    vibrancy: "hud",
    visualEffectState: "active",
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  w.setContentProtection(true); // keep the overlay out of Afi's own screenshots
  w.loadFile(path.join(__dirname, "../renderer/index.html"));
  w.on("blur", () => {
    // Stay up while a task is running or waiting for a yes.
    if (!agent.busy && pendingConfirms.size === 0) w.hide();
  });
  return w;
}

function showWindow(): void {
  if (!win) return;
  const cursor = screen.getCursorScreenPoint();
  const { workArea } = screen.getDisplayNearestPoint(cursor);
  const [w] = win.getSize();
  win.setPosition(Math.round(workArea.x + (workArea.width - w) / 2), Math.round(workArea.y + workArea.height * 0.15));
  win.show();
  win.focus();
  win.webContents.send("afi:shown");
}

function toggleWindow(): void {
  if (win?.isVisible() && win.isFocused()) win.hide();
  else showWindow();
}

let lastReply = "";

function emit(e: AgentEvent): void {
  // Keep the text after the last tool call, so it can be spoken.
  if (e.type === "user" || e.type === "tool_start") lastReply = "";
  if (e.type === "text") lastReply += e.delta;
  win?.webContents.send("afi:event", e);
}

function registerHotkey(): boolean {
  globalShortcut.unregisterAll();
  const accel = config.get().hotkey;
  const ok = globalShortcut.register(accel, toggleWindow);
  tray?.setToolTip(ok ? `Afi (${accel})` : `Afi: hotkey ${accel} is taken`);
  console.log(`[afi] hotkey ${accel} ${ok ? "registered" : "FAILED to register"}`);
  return ok;
}

/** Stop the running task; any pending Allow/Deny card counts as Deny. */
function stopTask(): void {
  for (const resolve of pendingConfirms.values()) resolve(false);
  pendingConfirms.clear();
  agent.stop();
}

function resetConversation(): void {
  stopTask();
  agent.reset();
}

function hasCredentials(): boolean {
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return true;
  return fs.existsSync(path.join(os.homedir(), ".config/anthropic"));
}

function wireIpc(): void {
  ipcMain.handle("afi:send", async (_e, text: string) => {
    if (agent.busy) return;
    await agent.send(text, emit, (req) => {
      showWindow();
      emit({ type: "confirm", ...req });
      return new Promise<boolean>((resolve) => pendingConfirms.set(req.id, resolve));
    });
    if (config.get().speakReplies) void speakLastReply();
  });
  ipcMain.handle("afi:confirm", (_e, id: string, allow: boolean) => {
    pendingConfirms.get(id)?.(allow);
    pendingConfirms.delete(id);
  });
  ipcMain.handle("afi:stop", stopTask);
  ipcMain.handle("afi:reset", resetConversation);
  ipcMain.handle("afi:transcribe", async (_e, wav: ArrayBuffer) => {
    try {
      return { text: await stt.transcribe(Buffer.from(wav)) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle("afi:settings:get", () => config.get());
  ipcMain.handle("afi:settings:save", (_e, patch) => {
    const before = config.get().hotkey;
    const next = config.update(patch);
    if (next.hotkey !== before) registerHotkey();
    return next;
  });
  ipcMain.handle("afi:status", () => {
    const voice = stt.available();
    return { auth: hasCredentials() ? "ok" : "missing", voice: voice.ok ? "ok" : "missing", voiceHint: voice.hint };
  });
  ipcMain.handle("afi:hide", () => win?.hide());
}

async function speakLastReply(): Promise<void> {
  if (lastReply.trim()) await exec("/usr/bin/say", [lastReply.slice(0, 600)]);
}

app.whenReady().then(() => {
  app.dock?.hide();
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "media"));

  win = createWindow();
  tray = new Tray(nativeImage.createEmpty());
  tray.setTitle("✦ Afi");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Afi", click: showWindow },
      { label: "New conversation", click: resetConversation },
      { type: "separator" },
      { label: "Quit Afi", role: "quit" },
    ]),
  );
  tray.on("click", toggleWindow);

  wireIpc();
  const hotkeyOk = registerHotkey();

  if (process.env.AFI_SMOKE) {
    const fail = (why: string) => {
      console.error(`[afi] smoke FAILED: ${why}`);
      app.exit(1);
    };
    win.webContents.on("did-fail-load", (_e, _c, desc) => fail(`load: ${desc}`));
    win.webContents.on("console-message", (e) => {
      if (e.level === "error") fail(`renderer console: ${e.message}`);
    });
    win.webContents.once("did-finish-load", async () => {
      await new Promise((r) => setTimeout(r, 800));
      const ui = await win!.webContents.executeJavaScript(
        `({ bridge: typeof window.afi?.send === "function", textarea: !!document.querySelector("textarea") })`,
      );
      if (!ui.bridge || !ui.textarea) return fail(`ui ${JSON.stringify(ui)}`);
      console.log(`[afi] smoke: overlay mounted, bridge ok, hotkey ${hotkeyOk ? "ok" : "failed"}`);
      app.exit(hotkeyOk ? 0 : 1);
    });
  } else {
    showWindow();
  }
});

app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("window-all-closed", () => undefined); // keep running in the menu bar
