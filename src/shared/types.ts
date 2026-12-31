// Types shared by the main process and the overlay UI.

export type AccessKind = "microphone" | "accessibility" | "screen" | "automation" | "speech";
export type AccessState = "granted" | "denied" | "not-asked";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/** "claude-code": the user's own Claude Code and its sign-in. "api": an API key. "": not chosen yet. */
export type EngineKind = "" | "api" | "claude-code";

export interface Settings {
  engine: EngineKind;
  model: string;
  effort: Effort;
  hotkey: string;
  speakReplies: boolean;
  /** Skip the confirmation card for risky tools. Off by default. */
  autoApprove: boolean;
  /** Ask only before risky actions (deleting, sudo, system changes). On by default. */
  askOnlyRisky: boolean;
  /** Seconds of silence before Afi stops listening for a follow-up; 0 = until you say "bye" or press Esc. */
  listenSeconds: number;
  /** Kinds of action the user chose "Always allow" for, e.g. "AppleScript" or "Shell: brew". */
  allowRules: string[];
  /** Working directory for shell and Claude Code when none is given. */
  defaultCwd: string;
  /** Optional path to a whisper.cpp ggml model (for voice input). */
  whisperModel: string;
  /** Listen for "Hey Afi" all the time (packaged app only). */
  wakeWord: boolean;
  /** macOS voice Afi speaks with (see `say -v ?`). */
  voice: string;
  /** What Afi calls the user, e.g. in "Hey Akash, how can I help?". */
  userName: string;
  /** The one-time "Access" setup screen (macOS permissions and how much to ask) was finished. */
  accessSetupDone: boolean;
  /** Start Afi when the user logs in (packaged app only). */
  openAtLogin: boolean;
  /** Where the user dragged the floating Helper to (screen coordinates); null = bottom-right corner. */
  orbPosition: { x: number; y: number } | null;
}

/** A request Afi runs by itself on a schedule. */
export interface Routine {
  id: string;
  /** Short label, e.g. "Morning check". */
  name: string;
  /** What Afi is asked to do, in the user's words. */
  prompt: string;
  /** 24-hour local time, "HH:MM". */
  time: string;
  days: Array<"sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat">;
  /** Say the first sentence of the result out loud (a notification is always shown). */
  speak: boolean;
  enabled: boolean;
  createdAt: number;
  lastRun?: number;
}

/** Events the main process sends to the overlay while a task runs. */
export type AgentEvent =
  | { type: "user"; text: string }
  | { type: "text"; delta: string }
  | { type: "turn_end" }
  | { type: "tool_start"; id: string; name: string; summary: string }
  | { type: "tool_end"; id: string; ok: boolean; output: string }
  | { type: "confirm_answered"; id: string }
  | { type: "confirm"; id: string; name: string; summary: string; detail: string; always?: string }
  | { type: "error"; message: string }
  | { type: "voice"; state: "listening" | "heard" | "speaking" | "idle"; text?: string }
  | { type: "done" };

/** The API exposed on window.afi by the preload script. */
export interface AfiBridge {
  send(text: string): Promise<void>;
  stop(): Promise<void>;
  reset(): Promise<void>;
  answerConfirm(id: string, allow: boolean, always?: boolean): Promise<void>;
  transcribe(wav: ArrayBuffer): Promise<{ text?: string; error?: string }>;
  getSettings(): Promise<Settings>;
  saveSettings(s: Partial<Settings>): Promise<Settings>;
  /** "darwin" or "win32". */
  platform: string;
  accessStatus(): Promise<Partial<Record<AccessKind, AccessState>>>;
  requestAccess(kind: AccessKind): Promise<Partial<Record<AccessKind, AccessState>>>;
  status(): Promise<{
    auth: "ok" | "missing";
    engine: EngineKind;
    claudeCode: "ready" | "not-installed" | "not-signed-in";
    voice: "ok" | "missing";
    voiceHint: string;
  }>;
  hide(): Promise<void>;
  saveApiKey(key: string): Promise<{ ok: boolean; error?: string }>;
  clearApiKey(): Promise<void>;
  openExternal(url: string): Promise<void>;
  /** From the orb: open or hide the panel. */
  togglePanel(): Promise<void>;
  /** What Afi remembers about the user (Markdown list), and replacing it. */
  memoryGet(): Promise<string>;
  memorySet(text: string): Promise<string>;
  routines(): Promise<Array<Routine & { schedule: string }>>;
  routineUpdate(id: string, patch: { enabled?: boolean; speak?: boolean }): Promise<void>;
  routineRemove(id: string): Promise<void>;
  routineRun(id: string): Promise<void>;
  /** Dragging the floating Helper: "start" when the pointer goes down, "move" while it moves, "end" when it lifts. */
  orbDrag(phase: "start" | "move" | "end", screenX: number, screenY: number): void;
  voices(): Promise<string[]>;
  testVoice(voice: string): Promise<void>;
  onEvent(cb: (e: AgentEvent) => void): () => void;
  onShown(cb: () => void): () => void;
}
