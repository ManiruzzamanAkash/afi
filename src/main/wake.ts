import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";

// Speech recognizers spell an unfamiliar name many ways; accept the common ones.
const NAME = "afi|afe|aafi|affi|affy|afy|afee|aafee|afie|afia|aphi|avi|ofi|offie|effie|effi|ifi";
// "Hey Afi" (recognizers often drop the "hey", so the name alone also counts),
// plus a few mishearings that are only safe after a greeting word.
const WAKE = new RegExp(`\\b(?:(?:hey|hi|hello|ok|okay|a)\\s+)?(?:${NAME})\\b|\\b(?:hey|hi)\\s+(?:fi|fe|fee|fey|iffy)\\b`);
const SILENCE_MS = 2000; // a pause this long ends a request
const TRAILING_MS = 3500; // ...unless the sentence clearly isn't finished ("open the", "and")
// Words a finished request rarely ends on: wait longer before acting.
const UNFINISHED = /\b(and|or|but|so|to|the|a|an|of|for|with|in|on|at|from|my|your|is|are|then|also|um|uh|like|that|which|because)$/;
const GREET_AFTER_MS = 1200; // "Hey Afi" followed by this much quiet: greet and wait
const DEFAULT_IDLE_MS = 120_000; // silence this long ends a conversation (0 = never)
// In a conversation, speech without "Afi" only counts if it starts this soon after Afi
// last spoke or heard a request. Later speech is usually someone else in the room (or a
// call, a video) and needs "Afi" in it. The conversation itself stays open for idleMs.
export const FOLLOW_UP_MS = 12_000;
// One word on its own is usually a fragment of background talk, except these.
const ONE_WORD_OK = /^(yes|yeah|yep|yup|no|nope|sure|ok|okay|stop|cancel|wait|thanks|bye|goodbye|continue|go|submit|send|allow|deny)$/;

export type WakeAction =
  | { type: "wake" } // heard "Hey Afi"
  | { type: "greet" } // "Hey Afi" and a pause: show that Afi is listening (it keeps listening)
  | { type: "heard"; text: string } // live transcript of the request, for the UI
  | { type: "command"; text: string } // the finished request
  | { type: "timeout" } // greeted, but the user said nothing
  | { type: "ignored" } // background talk in a conversation: not treated as a request
  | { type: "interrupt" } // the user talked over Afi ("stop", "OK got it"): stop speaking
  | { type: "helper"; cmd: "restart" | "pause" | "resume" };

// Said while Afi is talking, these cut it off. Afi hears its own voice through the
// mic too, so a phrase only counts if it isn't in what Afi itself is saying.
const INTERRUPT = new RegExp(
  `\\b(?:stop|enough|got it|ok(?:ay)? got it|shut up|be quiet|quiet|cancel|never ?mind|ok(?:ay)?|thanks|thank you|alright|wait|(?:hey|hi) (?:${NAME}))\\b`,
  "g",
);

/** True when the transcript contains a stop phrase that Afi's own speech doesn't. */
export function isInterruption(transcript: string, spoken: string): boolean {
  const heard = normalize(transcript);
  const own = ` ${normalize(spoken)} `;
  for (const m of heard.matchAll(INTERRUPT)) {
    // "...power nap stop" isn't something Afi said, even if Afi's text has "stop" somewhere.
    const before = heard.slice(0, m.index).trim().split(" ").pop() ?? "";
    const phrase = before ? `${before} ${m[0]}` : m[0];
    if (!own.includes(` ${phrase} `)) return true;
  }
  return false;
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").replace(/\s+/g, " ").trim();
}

/** Text after the wake phrase, or null if there is no wake phrase. */
// Ordinary words the recognizer sometimes hears for "Afi". Only trusted when the
// whole utterance is just that word (optionally after "hey"), so normal talk doesn't wake Afi.
const ALONE = /^(?:(?:hey|hi|a)\s+)?(?:happy|auntie|aunty|ali|ofy|offee|alfie|after)$/;

export function afterWakeWord(text: string): string | null {
  const t = normalize(text);
  if (ALONE.test(t)) return "";
  const m = WAKE.exec(t);
  return m ? t.slice(m.index + m[0].length).trim() : null;
}

/**
 * The wake-word state machine, kept free of timers and processes so it can be
 * tested with a scripted clock. Feed it transcripts and ticks; act on what it returns.
 */
export class WakeMachine {
  state: "wake" | "afterWake" | "command" | "speaking" | "paused" = "paused";
  private text = "";
  private spoken = "";
  private greeted = false;
  /** How long Afi keeps listening without hearing anything. 0 = until told to stop. */
  idleMs = DEFAULT_IDLE_MS;
  private lastChange = 0;
  private since = 0;
  /** The utterance being heard in a conversation started with "Afi". */
  private addressed = false;

  listenForWake(): WakeAction[] {
    this.state = "wake";
    this.text = "";
    // resume starts a paused helper; restart clears an old transcript if it was running.
    return [{ type: "helper", cmd: "resume" }, { type: "helper", cmd: "restart" }];
  }

  listenForCommand(now: number): WakeAction[] {
    this.state = "command";
    this.text = "";
    this.since = now;
    this.lastChange = now;
    return [{ type: "helper", cmd: "resume" }, { type: "helper", cmd: "restart" }];
  }

  /** While Afi talks, listen only for the user cutting in. */
  listenWhileSpeaking(spoken: string): WakeAction[] {
    this.state = "speaking";
    this.spoken = spoken;
    return [{ type: "helper", cmd: "resume" }, { type: "helper", cmd: "restart" }];
  }

  pause(): WakeAction[] {
    this.state = "paused";
    return [{ type: "helper", cmd: "pause" }];
  }

  onTranscript(transcript: string, now: number): WakeAction[] {
    switch (this.state) {
      case "wake": {
        const rest = afterWakeWord(transcript);
        if (rest === null) {
          // Keep idle transcripts short so a later "Hey Afi" is found quickly.
          return transcript.length > 160 ? [{ type: "helper", cmd: "restart" }] : [];
        }
        this.state = "afterWake";
        this.greeted = false;
        this.text = rest;
        this.since = now;
        this.lastChange = now;
        return [{ type: "wake" }, ...(rest ? [{ type: "heard", text: rest } as const] : [])];
      }
      case "afterWake": {
        // The recognizer often starts a new transcript after "Hey Afi" (it ends an
        // utterance on a pause). A transcript without the wake word is then the request
        // itself; ignoring it left Afi stuck saying "I'm listening".
        const rest = afterWakeWord(transcript) ?? normalize(transcript);
        if (rest !== this.text) {
          this.text = rest;
          this.lastChange = now;
          return [{ type: "heard", text: rest }];
        }
        return [];
      }
      case "speaking":
        if (isInterruption(transcript, this.spoken)) return [...this.pause(), { type: "interrupt" }];
        return transcript.length > 200 ? [{ type: "helper", cmd: "restart" }] : [];
      case "command": {
        let t = normalize(transcript);
        if (!this.text) {
          // A new utterance: is it meant for Afi?
          const rest = afterWakeWord(t);
          if (rest !== null) this.addressed = true;
          else if (now - this.since > FOLLOW_UP_MS) return transcript.length > 160 ? [{ type: "helper", cmd: "restart" }] : [];
          else this.addressed = false;
        }
        if (this.addressed) t = afterWakeWord(t) ?? t;
        if (t !== this.text) {
          this.text = t;
          this.lastChange = now;
          return [{ type: "heard", text: t }];
        }
        return [];
      }
      default:
        return [];
    }
  }

  tick(now: number): WakeAction[] {
    if (this.state === "afterWake") {
      if (this.text && this.quiet(now)) return this.finish();
      // No spoken greeting: it made people wait. Keep listening, just signal it once.
      if (!this.text && this.idle(now)) return [{ type: "timeout" }, ...this.listenForWake()];
      if (!this.text && !this.greeted && now - this.since >= GREET_AFTER_MS) {
        this.greeted = true;
        return [{ type: "greet" }];
      }
    }
    if (this.state === "command") {
      if (this.text && this.quiet(now)) {
        // A lone word nobody addressed to Afi ("kurt", "product"): ignore it, keep listening.
        if (!this.addressed && !this.text.includes(" ") && !ONE_WORD_OK.test(this.text)) {
          this.text = "";
          return [{ type: "ignored" }, { type: "helper", cmd: "restart" }];
        }
        return this.finish();
      }
      if (!this.text && this.idle(now)) return [{ type: "timeout" }, ...this.listenForWake()];
    }
    return [];
  }

  get hearing(): boolean {
    return (this.state === "command" || this.state === "afterWake") && this.text !== "";
  }

  private quiet(now: number): boolean {
    return now - this.lastChange >= (UNFINISHED.test(this.text) ? TRAILING_MS : SILENCE_MS);
  }

  private idle(now: number): boolean {
    return this.idleMs > 0 && now - this.since >= this.idleMs;
  }

  private finish(): WakeAction[] {
    const text = this.text;
    return [...this.pause(), { type: "command", text }];
  }
}

/** Runs the afi-listen helper and drives a WakeMachine with it. */
export class WakeListener {
  private child: ChildProcessWithoutNullStreams | null = null;
  private machine = new WakeMachine();
  private timer: NodeJS.Timeout | null = null;
  private spoken: (() => void) | null = null;
  private logged = 0;

  constructor(
    private helperPath: string | null,
    private onAction: (a: WakeAction) => void,
    private onError: (msg: string) => void,
    private logFile: string | null = null,
  ) {}

  available(): boolean {
    return !!this.helperPath && fs.existsSync(this.helperPath);
  }

  get running(): boolean {
    return this.child !== null;
  }

  /** Set by stop(): the helper should stay stopped. */
  private wanted = false;
  private respawnTimer: ReturnType<typeof setTimeout> | null = null;
  /** Delay before starting the helper again after it exits on its own; doubles up to a minute. */
  private backoffMs = 1000;
  private startedAt = 0;

  start(): void {
    this.wanted = true;
    if (this.respawnTimer) clearTimeout(this.respawnTimer);
    this.respawnTimer = null;
    if (this.child || !this.available()) return;
    const child = spawn(this.helperPath!, ["en-US"], { windowsHide: true });
    this.child = child;
    this.startedAt = Date.now();
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      this.log(line);
      let msg: { t: string; text?: string; msg?: string };
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.t === "partial" && msg.text) this.apply(this.machine.onTranscript(msg.text, Date.now()));
      if (msg.t === "spoken") this.spoken?.();
      if (msg.t === "error" && msg.msg) this.onError(msg.msg);
    });
    readline.createInterface({ input: child.stderr }).on("line", (line) => this.log(`stderr: ${line}`));
    child.on("exit", (code, signal) => {
      this.log(`exit ${code ?? signal}`);
      if (this.child !== child) return; // an old helper, already replaced
      this.child = null;
      this.spoken?.();
      this.stopTimer();
      // The helper exits on its own when the microphone dies (e.g. macOS restarted its
      // audio service) or it crashed. Start a fresh one so "Hey Afi" keeps working.
      // Exit code 1 means missing permissions or language: retrying won't help.
      if (!this.wanted || code === 1) return;
      if (Date.now() - this.startedAt > 5 * 60_000) this.backoffMs = 1000;
      const delay = this.backoffMs;
      this.backoffMs = Math.min(60_000, this.backoffMs * 2);
      this.log(`restarting the listener in ${delay} ms`);
      this.respawnTimer = setTimeout(() => {
        this.respawnTimer = null;
        if (this.wanted) this.start();
      }, delay);
    });
    this.apply(this.machine.listenForWake());
    this.timer = setInterval(() => this.apply(this.machine.tick(Date.now())), 200);
  }

  stop(): void {
    this.wanted = false;
    if (this.respawnTimer) clearTimeout(this.respawnTimer);
    this.respawnTimer = null;
    this.stopTimer();
    this.child?.kill();
    this.child = null;
  }

  /** After Afi finishes a voice request (and has spoken), wait for "Hey Afi" again. */
  listenForWake(): void {
    if (this.child) this.apply(this.machine.listenForWake());
  }

  /** True while the user is mid-sentence in a conversation. */
  get hearing(): boolean {
    return this.machine.hearing;
  }

  get state(): WakeMachine["state"] {
    return this.machine.state;
  }

  /**
   * Speak through the helper, whose echo cancellation keeps Afi from hearing itself.
   * Resolves when speech ends, is hushed, or the helper exits.
   */
  speak(voice: string, text: string, signal: AbortSignal): Promise<void> {
    if (!this.child) return Promise.resolve();
    this.spoken?.();
    return new Promise((resolve) => {
      const done = () => {
        if (this.spoken === done) this.spoken = null;
        signal.removeEventListener("abort", hush);
        resolve();
      };
      const hush = () => {
        this.child?.stdin.write("hush\n");
        done();
      };
      this.spoken = done;
      signal.addEventListener("abort", hush);
      this.child!.stdin.write(`speak ${JSON.stringify({ voice, text: text.replace(/\s+/g, " ") })}\n`);
    });
  }

  /** Listen for "stop" / "OK got it" while Afi speaks `text`. */
  listenWhileSpeaking(text: string): void {
    if (this.child) this.apply(this.machine.listenWhileSpeaking(text));
  }

  pause(): void {
    if (this.child) this.apply(this.machine.pause());
  }

  setIdleTimeout(ms: number): void {
    this.machine.idleMs = ms;
  }

  /** True while Afi is in a conversation (listening for a request without "Hey Afi"). */
  get inConversation(): boolean {
    return this.machine.state === "afterWake" || this.machine.state === "command";
  }

  /** After the greeting, listen for the request without needing "Hey Afi". */
  listenForCommand(): void {
    if (this.child) this.apply(this.machine.listenForCommand(Date.now()));
  }

  /** Everything the helper says and every state change goes to a log, for diagnosing voice problems. */
  private log(line: string): void {
    if (!this.logFile) return;
    try {
      if (++this.logged % 500 === 0 && fs.statSync(this.logFile).size > 5_000_000) {
        fs.renameSync(this.logFile, `${this.logFile}.old`);
      }
      fs.appendFileSync(this.logFile, `${new Date().toISOString()} [${this.machine.state}] ${line}\n`);
    } catch {
      /* logging is best effort */
    }
  }

  private apply(actions: WakeAction[]): void {
    for (const a of actions) {
      this.log(`action ${JSON.stringify(a)}`);
      if (a.type === "helper") this.child?.stdin.write(`${a.cmd}\n`);
      else this.onAction(a);
    }
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
