import path from "node:path";
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, Notification, screen, session, shell, Tray } from "electron";
import type { AgentEvent } from "../shared/types";
import { Agent, AnthropicModel } from "./agent";
import { ClaudeCodeEngine, claudeCodeStatus } from "./claudeCodeEngine";
import { ConfigStore } from "./config";
import { ACCESS_KINDS, accessStatus, requestAccess, setAutomationKnown } from "./access";
import { englishVoices, helperPath, IS_WIN, playSound, speakOnce } from "./platform";
import { afiToolName, describeRule, isHarmless, isRisky, ruleFor } from "./permissions";
import { Memory } from "./memory";
import { describeSchedule, Routines } from "./routines";
import { captureFrontApp, contextLine, replaceSelection, selectedText } from "./context";
import { setAfiHost } from "./tools/afi";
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
const memory = new Memory(app.getPath("userData"));
const routines = new Routines(app.getPath("userData"));
const apiEngine = new Agent(new AnthropicModel(() => credentials.client()), new ToolRegistry(TOOLS), () => config.get(), () => memory.prompt());
const claudeCodeEngine = new ClaudeCodeEngine(() => config.get(), () => memory.prompt());
const engines = [apiEngine, claudeCodeEngine];
/** The engine the user picked: their own Claude Code (subscription) or an API key. */
const engine = () => (config.get().engine === "claude-code" ? claudeCodeEngine : apiEngine);
const anyBusy = () => engines.some((e) => e.busy);
// Apple's recognizer ships inside the packaged app; whisper.cpp is the fallback for development.
const stt = new FirstAvailable([
  new AppleSpeech(app.isPackaged ? helperPath(process.resourcesPath, "afi-speech") : null),
  new WhisperCpp(() => config.get().whisperModel),
]);
const pendingConfirms = new Map<string, (allow: boolean) => void>();
const pendingRules = new Map<string, string>();
// "Hey Afi": an always-on, on-device listener bundled in the packaged app.
const wake = new WakeListener(
  app.isPackaged ? helperPath(process.resourcesPath, "afi-listen") : null,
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

let orb: BrowserWindow | null = null;

/**
 * The floating orb: a small always-on-top circle that shows what Afi is doing
 * (listening, working, speaking) without covering the screen. It never takes
 * focus; clicking it opens the panel. Drag it anywhere.
 */
const ORB_SIZE = 76;

/** Keep the Helper fully on a screen: the one it is mostly on, or the main one if that screen is gone. */
function orbPlace(pos: { x: number; y: number } | null): { x: number; y: number } {
  if (!pos) {
    const { workArea } = screen.getPrimaryDisplay();
    return { x: workArea.x + workArea.width - ORB_SIZE - 24, y: workArea.y + workArea.height - ORB_SIZE - 24 };
  }
  const { workArea: a } = screen.getDisplayNearestPoint({ x: pos.x + ORB_SIZE / 2, y: pos.y + ORB_SIZE / 2 });
  return {
    x: Math.round(Math.min(Math.max(pos.x, a.x), a.x + a.width - ORB_SIZE)),
    y: Math.round(Math.min(Math.max(pos.y, a.y), a.y + a.height - ORB_SIZE)),
  };
}

/** Drag state: where in the Helper the pointer grabbed it. */
let orbGrab: { dx: number; dy: number } | null = null;

function onOrbDrag(phase: "start" | "move" | "end", cursor: { x: number; y: number }): void {
  if (!orb) return;
  if (phase === "start") {
    const [x, y] = orb.getPosition();
    orbGrab = { dx: cursor.x - x, dy: cursor.y - y };
    return;
  }
  if (!orbGrab) return;
  const raw = { x: cursor.x - orbGrab.dx, y: cursor.y - orbGrab.dy };
  if (phase === "move") {
    orb.setPosition(Math.round(raw.x), Math.round(raw.y));
    return;
  }
  orbGrab = null;
  const placed = orbPlace(raw);
  orb.setPosition(placed.x, placed.y);
  config.update({ orbPosition: placed });
}

function createOrb(): BrowserWindow {
  const size = ORB_SIZE;
  const { x, y } = orbPlace(config.get().orbPosition);
  const o = new BrowserWindow({
    width: size,
    height: size,
    x,
    y,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  o.setAlwaysOnTop(true, "floating");
  o.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  o.setContentProtection(true);
  o.loadFile(path.join(__dirname, "../renderer/index.html"), { query: { view: "orb" } });
  o.once("ready-to-show", () => o.showInactive());
  return o;
}

function showWindow(): void {
  if (!win) return;
  // Note the app the user was in first, so "this" and "selected" mean something.
  // On a Mac that's instant; on Windows it takes a PowerShell call, so wait briefly for it.
  if (!win.isVisible()) {
    const capture = captureFrontApp();
    if (IS_WIN) {
      void Promise.race([capture, new Promise((r) => setTimeout(r, 800))]).then(revealWindow);
      return;
    }
  }
  revealWindow();
}

function revealWindow(): void {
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
  orb?.webContents.send("afi:event", e);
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
  if (spoken) ack = say(ACKS[Math.floor(Math.random() * ACKS.length)]).catch(() => undefined);
  try {
    await sendToEngine(text, spoken);
  } finally {
    await ack;
  }
  if (spoken || config.get().speakReplies) await speakLastReply(text);
}

const ACKS = ["Got it.", "On it.", "Okay."];

function sendToEngine(text: string, spoken: boolean): Promise<void> {
  const context = contextLine();
  return engine().send(text, emit, async (req) => {
    const action = { tool: afiToolName(req.name), input: req.input };
    if (isHarmless(action)) return true;
    if (config.get().askOnlyRisky && !isRisky(action)) return true;
    const rule = ruleFor(action);
    if (rule && config.get().allowRules.includes(rule)) return true;
    if (!spoken) showWindow();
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
  }, { context });
}

/** Hide Afi's panel so the app the user was in is in front again; returns how to bring it back. */
async function stepAside(): Promise<() => void> {
  const visible = !!win?.isVisible();
  if (visible) {
    win!.hide();
    if (!IS_WIN) app.hide();
    await new Promise((r) => setTimeout(r, 150));
  }
  return () => {
    if (visible) win?.showInactive();
  };
}

setAfiHost({
  remember: (note) => memory.add(note),
  forget: (match) => memory.forget(match),
  async selectedText() {
    let back = () => {};
    try {
      return await selectedText(async () => {
        back = await stepAside();
      });
    } finally {
      back();
    }
  },
  async replaceSelection(text) {
    let back = () => {};
    try {
      return await replaceSelection(text, async () => {
        back = await stepAside();
      });
    } finally {
      back();
    }
  },
  addRoutine(r) {
    const added = routines.add(r);
    return `Added routine "${added.name}" (${describeSchedule(added)}).`;
  },
  listRoutines() {
    const all = routines.all();
    if (!all.length) return "No routines yet.";
    return all
      .map((r) => `- ${r.name} (${describeSchedule(r)}${r.enabled ? "" : ", paused"}): ${r.prompt}`)
      .join("\n");
  },
  removeRoutine(q) {
    const r = routines.find(q);
    if (!r) return `No routine matches "${q}".`;
    routines.remove(r.id);
    return `Removed routine "${r.name}".`;
  },
});

/** Run routines that are due, one at a time, when Afi isn't busy with something else. */
let routineRunning = false;
async function checkRoutines(): Promise<void> {
  if (routineRunning || anyBusy() || pendingConfirms.size || wake.inConversation) return;
  const [due] = routines.due();
  if (!due) return;
  routineRunning = true;
  try {
    await runRoutine(due.id);
  } finally {
    routineRunning = false;
  }
}

async function runRoutine(id: string): Promise<void> {
  const r = routines.update(id, { lastRun: Date.now() });
  if (!r) return;
  await sendToEngine(`(Routine "${r.name}") ${r.prompt}`, false);
  const text = plainText(lastReply);
  if (!text) return;
  if (Notification.isSupported()) {
    const n = new Notification({ title: `Afi: ${r.name}`, body: text.slice(0, 280) });
    n.on("click", showWindow);
    n.show();
  }
  if (r.speak) {
    for (let i = 0; i < 25 && wake.hearing; i++) await new Promise((res) => setTimeout(res, 200));
    await say((text.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? text).slice(0, 300));
  }
}

async function onWake(a: WakeAction): Promise<void> {
  switch (a.type) {
    case "interrupt":
      stopSpeaking();
      break;
    case "wake":
      void captureFrontApp();
      // The orb shows that Afi is listening; the panel opens only when asked ("show me").
      emit({ type: "voice", state: "listening" });
      playSound("wake");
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
    case "ignored":
      emit({ type: "voice", state: "listening" }); // clear the stray words from the orb
      break;
    case "command":
      emit({ type: "voice", state: "idle" });
      if (voiceAnswer) {
        voiceAnswer(a.text);
        break;
      }
      await onVoiceCommand(a.text);
      break;
  }
}

const SHOW = /^(?:(?:can you |please )?show(?: me)?(?: it| that| this| the (?:result|answer|details|preview|panel|window))?|preview|open (?:the )?(?:preview|panel|window)|let me see(?: it)?)\b/;
const HIDE = /^(?:hide(?: it| the (?:preview|panel|window))?|close (?:the )?(?:preview|panel|window))\b/;
const CANCEL = /^(?:stop|cancel|stop working|cancel that|never ?mind|abort)\b/;
const queue: string[] = [];

/**
 * Handle one finished spoken sentence. Afi keeps listening the whole time, even
 * while it works: "stop" cancels the task, "show me" opens the panel, and anything
 * else said during a task goes to that task at once ("also open Facebook", "show me
 * before you submit"), so Claude can do both. If the task can't take it, it is queued.
 */
async function onVoiceCommand(text: string): Promise<void> {
  const listen = () => {
    emit({ type: "voice", state: "listening" });
    wake.listenForCommand();
  };
  if (SHOW.test(text)) {
    showWindow();
    return listen();
  }
  if (HIDE.test(text)) {
    win?.hide();
    return listen();
  }
  if (anyBusy() && CANCEL.test(text)) {
    queue.length = 0;
    stopTask();
    return listen();
  }
  if (DONE_PHRASES.test(text)) {
    wake.listenForWake(); // the task, if any, carries on; the conversation ends
    emit({ type: "voice", state: "idle" });
    return;
  }
  listen();
  if (anyBusy()) {
    const running = engines.find((e) => e.busy);
    if (running?.inject(text)) emit({ type: "user", text });
    else queue.push(text);
    playSound("queued"); // "noted", without talking
    return;
  }
  await runRequest(text, true);
  while (queue.length && !anyBusy()) await runRequest(queue.shift()!, true);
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
    else await speakOnce(text.slice(0, 4000), voice, abort.signal);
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

function wireIpc(): void {
  ipcMain.handle("afi:send", (_e, text: string) => {
    // Typed while a task runs: add it to that task, as with speech.
    const running = engines.find((e) => e.busy);
    if (running?.inject(text)) return void emit({ type: "user", text });
    return runRequest(text, false);
  });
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
  ipcMain.handle("afi:access:status", () => accessStatus());
  ipcMain.handle("afi:access:request", async (_e, kind: Parameters<typeof requestAccess>[0]) => {
    if (!ACCESS_KINDS.includes(kind)) throw new Error("unknown access");
    showWindow(); // permission dialogs can hide the panel
    const r = await requestAccess(kind);
    showWindow();
    return r;
  });
  ipcMain.handle("afi:memory:get", () => memory.read());
  ipcMain.handle("afi:memory:set", (_e, text: string) => {
    memory.write(String(text ?? ""));
    return memory.read();
  });
  ipcMain.handle("afi:routines:list", () => routines.all().map((r) => ({ ...r, schedule: describeSchedule(r) })));
  ipcMain.handle("afi:routines:update", (_e, id: string, patch: { enabled?: boolean; speak?: boolean }) => {
    const safe: { enabled?: boolean; speak?: boolean } = {};
    if (typeof patch?.enabled === "boolean") safe.enabled = patch.enabled;
    if (typeof patch?.speak === "boolean") safe.speak = patch.speak;
    routines.update(String(id), safe);
  });
  ipcMain.handle("afi:routines:remove", (_e, id: string) => void routines.remove(String(id)));
  ipcMain.handle("afi:routines:run", async (_e, id: string) => {
    if (anyBusy()) throw new Error("Afi is busy. Try again when it's done.");
    await runRoutine(String(id));
  });
  ipcMain.on("afi:orb:drag", (_e, phase, x, y) => {
    if ((phase === "start" || phase === "move" || phase === "end") && Number.isFinite(x) && Number.isFinite(y)) onOrbDrag(phase, { x, y });
  });
  ipcMain.handle("afi:toggle-panel", () => (win?.isVisible() ? win.hide() : showWindow()));
  ipcMain.handle("afi:voice:test", (_e, voice: string) => {
    const name = config.get().userName.trim();
    return say(`Hi${name ? ` ${name}` : ""}, this is how I sound.`, voice);
  });
}

function applyLoginItem(): void {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: config.get().openAtLogin });
}

/**
 * Afi talks little: the first sentence of the reply, unless the request asked for
 * something to be read or explained. The full reply is in the panel ("show me").
 */
async function speakLastReply(request = ""): Promise<void> {
  const text = plainText(lastReply);
  if (!text) return;
  const wantsAll = /\b(read|tell me|explain|story|details?|describe|summari[sz]e|what does it say|list)\b/i.test(request);
  const first = text.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? text;
  // Don't talk over the user: wait until they finish the sentence they're saying.
  for (let i = 0; i < 25 && wake.hearing; i++) await new Promise((r) => setTimeout(r, 200));
  await say(wantsAll ? text : first.slice(0, 300));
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
  if (IS_WIN) app.setAppUserModelId("com.afi.assistant");
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "media"));

  win = createWindow();
  if (!process.env.AFI_SMOKE) orb = createOrb();
  if (!process.env.AFI_SMOKE) setInterval(() => void checkRoutines(), 30_000);
  // Screens added, removed or resized: keep the Helper on one.
  const replaceOrb = () => {
    const p = orbPlace(config.get().orbPosition);
    orb?.setPosition(p.x, p.y);
  };
  screen.on("display-removed", replaceOrb);
  screen.on("display-metrics-changed", replaceOrb);
  // First run: open the panel once to ask for permissions up front.
  if (!process.env.AFI_SMOKE && !config.get().accessSetupDone) win.once("ready-to-show", showWindow);
  // macOS tints a black template icon to fit the menu bar; Windows shows the amber Helper as is.
  const trayIcon = nativeImage.createFromPath(path.join(__dirname, "../../assets", IS_WIN ? "tray-win.png" : "trayTemplate.png"));
  if (!IS_WIN) trayIcon.setTemplateImage(true);
  tray = new Tray(trayIcon);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Afi", click: showWindow },
      { label: "New conversation", click: resetConversation },
      {
        label: "Move Helper back to the corner",
        click: () => {
          config.update({ orbPosition: null });
          const p = orbPlace(null);
          orb?.setPosition(p.x, p.y);
        },
      },
      { type: "separator" },
      { label: "Quit Afi", role: "quit" },
    ]),
  );
  tray.on("click", toggleWindow);

  setAutomationKnown(config.get().accessSetupDone);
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
      {
        // Drag the Helper 300 px left and 200 px up; it moves there and remembers it.
        const saved = config.get().orbPosition;
        const wasVisible = win!.isVisible();
        win!.hide();
        config.update({ orbPosition: null });
        orb = createOrb();
        await new Promise<void>((r) => orb!.webContents.once("did-finish-load", () => r()));
        await new Promise((r) => setTimeout(r, 300));
        const [x0, y0] = orb.getPosition();
        const at = (dx: number, dy: number) => ({ x: 38, y: 38, globalX: x0 + 38 + dx, globalY: y0 + 38 + dy });
        orb.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...at(0, 0) });
        for (let i = 1; i <= 10; i++) {
          orb.webContents.sendInputEvent({ type: "mouseMove", button: "left", ...at(-30 * i, -20 * i) });
          await new Promise((r) => setTimeout(r, 20));
        }
        orb.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...at(-300, -200) });
        await new Promise((r) => setTimeout(r, 300));
        const [x1, y1] = orb.getPosition();
        const pos = config.get().orbPosition;
        const panelOpened = win!.isVisible();
        // A press without moving is still a click: it opens the panel.
        orb.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, x: 38, y: 38 });
        orb.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, x: 38, y: 38 });
        await new Promise((r) => setTimeout(r, 500));
        const clickOpened = win!.isVisible();
        if (!wasVisible) win!.hide();
        config.update({ orbPosition: saved });
        orb.destroy();
        orb = null;
        if (x1 !== x0 - 300 || y1 !== y0 - 200 || pos?.x !== x1 || pos?.y !== y1 || panelOpened || !clickOpened) {
          fail(`orb drag: moved ${x0},${y0} -> ${x1},${y1}, saved ${JSON.stringify(pos)}, panel opened by drag ${panelOpened}, by click ${clickOpened}`);
          return;
        }
        console.log("[afi] smoke: orb drags and remembers its place");
      }
      if (process.env.AFI_SMOKE_ORB) {
        const o = createOrb();
        await new Promise<void>((r) => o.webContents.once("did-finish-load", () => r()));
        for (const state of ["listening", "speaking"] as const) {
          o.webContents.send("afi:event", { type: "voice", state });
          await new Promise((r) => setTimeout(r, 500));
          require("node:fs").writeFileSync(`${process.env.AFI_SMOKE_ORB}-${state}.png`, (await o.webContents.capturePage()).toPNG());
        }
        console.log("[afi] smoke: orb rendered");
      }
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
