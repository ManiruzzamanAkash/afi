import path from "node:path";
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, screen, session, shell, Tray } from "electron";
import type { AgentEvent } from "../shared/types";
import { Agent, AnthropicModel } from "./agent";
import { ClaudeCodeEngine, claudeCodeStatus } from "./claudeCodeEngine";
import { ConfigStore } from "./config";
import { describeRule, isHarmless, isRisky, ruleFor } from "./permissions";
import { Credentials } from "./credentials";
import { AppleSpeech, FirstAvailable, WhisperCpp } from "./stt";
import { TOOLS, ToolRegistry } from "./tools";
import { exec } from "./tools/exec";
import { WakeListener, type WakeAction } from "./wake";

// Tests can run a separate copy next to the installed app.
if (process.env.AFI_USER_DATA) app.setPath("userData", process.env.AFI_USER_DATA);
if (!app.requestSingleInstanceLock()) app.quit();

const config = new ConfigStore(app.getPath("userData"));
const credentials = new Credentials(app.getPath("userData"));
const apiEngine = new Agent(new AnthropicModel(() => credentials.client()), new ToolRegistry(TOOLS), () => config.get());
const claudeCodeEngine = new ClaudeCodeEngine(() => config.get());
const engines = [apiEngine, claudeCodeEngine];
/** The engine the user picked: their own Claude Code (subscription) or an API key. */
const engine = () => (config.get().engine === "claude-code" ? claudeCodeEngine : apiEngine);
const anyBusy = () => engines.some((e) => e.busy);
// Apple's recognizer ships inside the packaged app; whisper.cpp is the fallback for development.
const stt = new FirstAvailable([
  new AppleSpeech(app.isPackaged ? path.join(process.resourcesPath, "afi-speech") : null),
  new WhisperCpp(() => config.get().whisperModel),
]);
const pendingConfirms = new Map<string, (allow: boolean) => void>();
const pendingRules = new Map<string, string>();
// "Hey Afi": an always-on, on-device listener bundled in the packaged app.
const wake = new WakeListener(
  app.isPackaged ? path.join(process.resourcesPath, "afi-listen") : null,
  (a) => void onWake(a),
  (msg) => {
    emit({ type: "error", message: msg });
    wake.stop();
  },
  path.join(app.getPath("logs"), "listen.log"),
);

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
    if (!anyBusy() && pendingConfirms.size === 0) w.hide();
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
  stopSpeaking();
  endConversation();
  voiceAnswer?.("");
  for (const resolve of pendingConfirms.values()) resolve(false);
  pendingConfirms.clear();
  engines.forEach((e) => e.stop());
}

function resetConversation(): void {
  stopTask();
  engines.forEach((e) => e.reset());
}

/** Run one request; replies to spoken requests are always spoken back. */
async function runRequest(text: string, spoken: boolean): Promise<void> {
  if (anyBusy()) {
    if (spoken) await say("I'm still working on the last thing.");
    return;
  }
  // Spoken requests get an instant "Got it" so it never feels like Afi didn't hear,
  // and a short update if the work takes a while.
  let ack: Promise<void> = Promise.resolve();
  let still: NodeJS.Timeout | undefined;
  if (spoken) {
    ack = say(ACKS[Math.floor(Math.random() * ACKS.length)]).catch(() => undefined);
    still = setTimeout(() => {
      if (anyBusy() && !speech) void say("Still working on it.").catch(() => undefined);
    }, 25_000);
  }
  try {
    await sendToEngine(text, spoken);
  } finally {
    clearTimeout(still);
    await ack;
  }
  if (spoken || config.get().speakReplies) await speakLastReply();
}

const ACKS = ["Got it.", "On it.", "Sure, one moment.", "Okay, working on it.", "Alright."];

function sendToEngine(text: string, spoken: boolean): Promise<void> {
  return engine().send(text, emit, async (req) => {
    const action = { tool: req.name, input: req.input };
    if (isHarmless(action)) return true;
    if (config.get().askOnlyRisky && !isRisky(action)) return true;
    const rule = ruleFor(action);
    if (rule && config.get().allowRules.includes(rule)) return true;
    showWindow();
    emit({
      type: "confirm",
      id: req.id,
      name: req.name,
      summary: req.summary,
      detail: req.detail,
      always: rule ? describeRule(rule) : undefined,
    });
    if (rule) pendingRules.set(req.id, rule);
    const answer = new Promise<boolean>((resolve) => pendingConfirms.set(req.id, resolve));
    // Hands-free: ask out loud and take "yes" / "no" as the answer. The card stays clickable.
    if (spoken && wake.running) {
      const what = req.summary.replace(/^\$\s*/, "").slice(0, 160);
      void askByVoice(`I need your OK to ${req.name === "Bash" ? "run " : ""}${what}. Should I go ahead?`).then((yes) => {
        const resolve = pendingConfirms.get(req.id);
        if (yes === null || !resolve) return;
        pendingConfirms.delete(req.id);
        pendingRules.delete(req.id);
        emit({ type: "confirm_answered", id: req.id });
        resolve(yes);
      });
    }
    return answer;
  });
}

async function onWake(a: WakeAction): Promise<void> {
  switch (a.type) {
    case "interrupt":
      stopSpeaking();
      break;
    case "wake":
      showWindow();
      emit({ type: "voice", state: "listening" });
      void exec("/usr/bin/afplay", ["/System/Library/Sounds/Tink.aiff"]);
      break;
    case "heard":
      emit({ type: "voice", state: "heard", text: a.text });
      break;
    case "greet": {
      // Shown, not spoken: a spoken greeting made you wait before you could talk.
      const name = config.get().userName.trim();
      emit({ type: "voice", state: "listening", text: name ? `Hey ${name}, I'm listening…` : "I'm listening…" });
      break;
    }
    case "timeout":
      emit({ type: "voice", state: "idle" });
      voiceAnswer?.("");
      break;
    case "command":
      emit({ type: "voice", state: "idle" });
      if (voiceAnswer) {
        voiceAnswer(a.text);
        break;
      }
      if (DONE_PHRASES.test(a.text)) {
        await say("Okay.");
        wake.listenForWake();
        break;
      }
      await runRequest(a.text, true);
      // Conversation mode: keep listening for a follow-up without "Hey Afi".
      // Silence for a few seconds (or "thanks", "stop") ends it.
      emit({ type: "voice", state: "listening" });
      wake.listenForCommand();
      break;
  }
}

let voiceAnswer: ((text: string) => void) | null = null;
const YES = /\b(yes|yeah|yep|yup|sure|ok|okay|go ahead|do it|allow|please|fine|go)\b/;
const NO = /\b(no|nope|don't|do not|stop|cancel|deny|wait)\b/;

/** Ask a yes/no question out loud; null if there was no clear answer. */
async function askByVoice(question: string): Promise<boolean | null> {
  await say(question);
  return new Promise((resolve) => {
    voiceAnswer = (text) => {
      voiceAnswer = null;
      wake.pause();
      resolve(NO.test(text) ? false : YES.test(text) ? true : null);
    };
    emit({ type: "voice", state: "listening" });
    wake.listenForCommand();
  });
}

/** Saying one of these ends a voice conversation. */
const DONE_PHRASES = /^(stop|cancel|never ?mind|no thanks|thanks|thank you|that's all|that is all|that's it|bye|bye bye|goodbye|good bye|nothing|no|stop listening|go to sleep)\b/;

/** End a voice conversation: Afi goes back to waiting for "Hey Afi". */
function endConversation(): void {
  if (!wake.inConversation) return;
  wake.listenForWake();
  emit({ type: "voice", state: "idle" });
}

function applyWakeWord(): void {
  wake.setIdleTimeout(config.get().listenSeconds * 1000);
  const on = config.get().wakeWord && config.get().engine !== "" && wake.available() && !process.env.AFI_SMOKE;
  if (on && !wake.running) wake.start();
  if (!on && wake.running) wake.stop();
}

let speech: AbortController | null = null;

/**
 * Speak `text`. While speaking, Afi listens for "stop" / "OK got it" and cuts itself
 * off; the Stop button and Esc do the same. Afterwards the listener goes back to
 * what it was doing (or stays paused for the voice flow to decide what's next).
 */
async function say(text: string, voice = config.get().voice): Promise<void> {
  stopSpeaking();
  const abort = new AbortController();
  speech = abort;
  const before = wake.running ? wake.state : "paused";
  wake.listenWhileSpeaking(text);
  emit({ type: "voice", state: "speaking" });
  try {
    if (wake.running) await wake.speak(voice, text.slice(0, 4000), abort.signal);
    else await exec("/usr/bin/say", [...(voice ? ["-v", voice] : []), text.slice(0, 4000)], { signal: abort.signal, timeoutMs: 600_000 });
  } finally {
    if (speech === abort) {
      speech = null;
      emit({ type: "voice", state: "idle" });
    }
    if (before === "wake") wake.listenForWake();
    else if (before === "command") wake.listenForCommand();
    else wake.pause();
  }
}

function stopSpeaking(): void {
  speech?.abort();
  speech = null;
}

const NOVELTY_VOICES = new Set([
  "Albert", "Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos", "Wobble", "Good News",
  "Jester", "Organ", "Superstar", "Trinoids", "Whisper", "Zarvox", "Fred", "Junior", "Ralph", "Kathy",
]);

/** English voices installed on this Mac, e.g. "Samantha" or "Ava (Premium)". */
async function englishVoices(): Promise<string[]> {
  const r = await exec("/usr/bin/say", ["-v", "?"]);
  return r.stdout
    .split("\n")
    .map((line) => /^(.+?)\s+(en[_-]\w+)\s+#/.exec(line))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => m[1].trim())
    .filter((v) => !NOVELTY_VOICES.has(v));
}

function wireIpc(): void {
  ipcMain.handle("afi:send", (_e, text: string) => runRequest(text, false));
  ipcMain.handle("afi:confirm", (_e, id: string, allow: boolean, always?: boolean) => {
    const rule = pendingRules.get(id);
    if (allow && always && rule) {
      const rules = config.get().allowRules;
      if (!rules.includes(rule)) config.update({ allowRules: [...rules, rule] });
    }
    pendingRules.delete(id);
    voiceAnswer?.(""); // answered by click: stop waiting for a spoken answer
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
    if (next.hotkey !== before && !registerHotkey()) {
      config.update({ hotkey: before });
      registerHotkey();
      throw new Error(`${patch.hotkey} is already used by another app. Try a different shortcut.`);
    }
    if ("openAtLogin" in patch) applyLoginItem();
    if ("wakeWord" in patch || "engine" in patch || "listenSeconds" in patch) applyWakeWord();
    return next;
  });
  ipcMain.handle("afi:apikey:save", async (_e, key: string) => {
    const r = await credentials.save(key);
    if (r.ok) {
      config.update({ engine: "api" });
      applyWakeWord();
    }
    return r;
  });
  ipcMain.handle("afi:apikey:clear", () => credentials.clear());
  ipcMain.handle("afi:open-external", (_e, url: string) => {
    // Only the pages the setup screen links to.
    if (url.startsWith("https://platform.claude.com/") || url.startsWith("https://claude.com/")) void shell.openExternal(url);
  });
  ipcMain.handle("afi:status", async () => {
    const voice = stt.available();
    const { engine: kind } = config.get();
    const claudeCode = await claudeCodeStatus();
    const ready = kind === "claude-code" ? claudeCode === "ready" : kind === "api" && credentials.has();
    return { auth: ready ? "ok" : "missing", engine: kind, claudeCode, voice: voice.ok ? "ok" : "missing", voiceHint: voice.hint };
  });
  ipcMain.handle("afi:hide", () => {
    endConversation();
    win?.hide();
  });
  ipcMain.handle("afi:voices", englishVoices);
  ipcMain.handle("afi:voice:test", (_e, voice: string) => {
    const name = config.get().userName.trim();
    return say(`Hi${name ? ` ${name}` : ""}, this is how I sound.`, voice);
  });
}

function applyLoginItem(): void {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: config.get().openAtLogin });
}

async function speakLastReply(): Promise<void> {
  const text = plainText(lastReply);
  if (text) await say(text);
}

/** Markdown to something pleasant to hear: no asterisks, backticks or link syntax read aloud. */
function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>]+/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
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
  applyLoginItem();
  applyWakeWord();
  const hotkeyOk = registerHotkey();
  app.on("second-instance", showWindow);

  if (process.env.AFI_SMOKE) {
    const fail = (why: string) => {
      console.error(`[afi] smoke FAILED: ${why}`);
      app.exit(1);
    };
    win.webContents.on("did-fail-load", (_e, _c, desc) => fail(`load: ${desc}`));
    win.webContents.on("console-message", (e) => {
      if (e.level === "error" && !process.env.AFI_SMOKE_SEND) fail(`renderer console: ${e.message}`);
    });
    win.webContents.once("did-finish-load", async () => {
      await new Promise((r) => setTimeout(r, 800));
      const ui = await win!.webContents.executeJavaScript(
        `({ bridge: typeof window.afi?.send === "function", textarea: !!document.querySelector("textarea"), setup: !!document.querySelector(".setup") })`,
      );
      if (!ui.bridge || !ui.textarea) return fail(`ui ${JSON.stringify(ui)}`);
      if (process.env.AFI_SMOKE_SHOT) {
        win!.showInactive();
        await new Promise((r) => setTimeout(r, 500));
        require("node:fs").writeFileSync(process.env.AFI_SMOKE_SHOT, (await win!.webContents.capturePage()).toPNG());
      }
      const sdk = await import("@anthropic-ai/claude-agent-sdk").then(() => "ok", (e) => `FAILED ${e}`);
      console.log(`[afi] smoke: claude-agent-sdk import ${sdk}, claude code ${await claudeCodeStatus()}`);
      if (process.env.AFI_SMOKE_SEND) {
        const errors: string[] = [];
        win!.webContents.on("console-message", (e) => errors.push(`${e.level}: ${e.message}`));
        await runRequest(process.env.AFI_SMOKE_SEND, false);
        await new Promise((r) => setTimeout(r, 1000));
        const text = await win!.webContents.executeJavaScript(`document.body.innerText`);
        if (process.env.AFI_SMOKE_SHOT) {
          require("node:fs").writeFileSync(process.env.AFI_SMOKE_SHOT, (await win!.webContents.capturePage()).toPNG());
        }
        console.log(`[afi] smoke: after send, page text:\n${text}\n[afi] console: ${JSON.stringify(errors)}`);
      }
      console.log(`[afi] smoke: overlay mounted, bridge ok, setup screen ${ui.setup ? "shown" : "hidden"}, hotkey ${hotkeyOk ? "ok" : "failed"}`);
      app.exit(hotkeyOk ? 0 : 1);
    });
  } else {
    showWindow();
  }
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  wake.stop();
});
app.on("window-all-closed", () => undefined); // keep running in the menu bar
