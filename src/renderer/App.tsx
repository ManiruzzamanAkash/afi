import { useEffect, useRef, useState } from "react";
import type { AccessKind, AccessState, AgentEvent, Effort, Settings } from "../shared/types";
import { Helper } from "./Helper";
import { Markdown } from "./Markdown";
import { Recorder } from "./recorder";

type Item =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  | { kind: "tool"; id: string; summary: string; state: "running" | "ok" | "failed"; output?: string }
  | { kind: "confirm"; id: string; name: string; summary: string; detail: string; always?: string; answered?: boolean }
  | { kind: "error"; text: string };

type Tool = Extract<Item, { kind: "tool" }>;
type Step = { kind: "note"; text: string } | Tool;
/** What's drawn: consecutive tool calls (and Claude's notes between them) fold into one "Working" row. */
type Row = Exclude<Item, { kind: "tool" }> | { kind: "steps"; steps: Step[] };

function toRows(items: Item[]): Row[] {
  const rows: Row[] = [];
  items.forEach((it, i) => {
    const prev = rows[rows.length - 1];
    const next = items[i + 1];
    if (it.kind === "tool") {
      if (prev?.kind === "steps") prev.steps.push(it);
      else rows.push({ kind: "steps", steps: [it] });
    } else if (it.kind === "assistant" && next?.kind === "tool") {
      // "Let me check the repo first…" between steps is detail, not the answer.
      if (prev?.kind === "steps") prev.steps.push({ kind: "note", text: it.text });
      else rows.push({ kind: "steps", steps: [{ kind: "note", text: it.text }] });
    } else {
      rows.push(it);
    }
  });
  return rows;
}

function Steps({ steps }: { steps: Step[] }) {
  const tools = steps.filter((s): s is Tool => s.kind === "tool");
  const running = tools.some((t) => t.state === "running");
  const failed = tools.filter((t) => t.state === "failed").length;
  const current = [...tools].reverse().find((t) => t.state === "running");
  return (
    <details className={`steps ${running ? "running" : failed ? "failed" : "ok"}`}>
      <summary>
        <span className="dot" />{" "}
        {running ? `Working… ${current ? `(${current.summary.slice(0, 60)})` : ""}` : `Done · ${tools.length} step${tools.length === 1 ? "" : "s"}${failed ? `, ${failed} failed` : ""}`}
      </summary>
      <div className="steps-body">
        {steps.map((st, j) =>
          st.kind === "note" ? (
            <div key={j} className="note"><Markdown text={st.text} /></div>
          ) : (
            <details key={j} className={`tool ${st.state}`}>
              <summary>
                <span className="dot" /> {st.summary}
              </summary>
              {st.output && <pre>{st.output}</pre>}
            </details>
          ),
        )}
      </div>
    </details>
  );
}

type Status = Awaited<ReturnType<Window["afi"]["status"]>>;

/** Fold one agent event into the transcript. */
function reduce(items: Item[], e: AgentEvent): Item[] {
  const last = items[items.length - 1];
  switch (e.type) {
    case "user":
      return [...items, { kind: "user", text: e.text }];
    case "text":
      if (last?.kind === "assistant") return [...items.slice(0, -1), { ...last, text: last.text + e.delta }];
      return [...items, { kind: "assistant", text: e.delta }];
    case "confirm_answered":
      return items.map((i) => (i.kind === "confirm" && i.id === e.id ? { ...i, answered: true } : i));
    case "confirm":
      return [...items, { kind: "confirm", id: e.id, name: e.name, summary: e.summary, detail: e.detail, always: e.always }];
    case "tool_start":
      return [...items, { kind: "tool", id: e.id, summary: e.summary, state: "running" }];
    case "tool_end": {
      const idx = items.findIndex((i) => i.kind === "tool" && i.id === e.id);
      if (idx === -1) return [...items, { kind: "tool", id: e.id, summary: e.output, state: "failed" }];
      const next = [...items];
      next[idx] = { ...(items[idx] as Extract<Item, { kind: "tool" }>), state: e.ok ? "ok" : "failed", output: e.output };
      return next;
    }
    case "error":
      return [...items, { kind: "error", text: e.message }];
    default:
      return items;
  }
}

const KEYS_URL = "https://platform.claude.com/settings/keys";

/** First-run screen: connect Afi to Claude without a terminal. */
const IS_WIN = window.afi.platform === "win32";
/** What to call the user's computer in the UI. */
const COMPUTER = IS_WIN ? "PC" : "Mac";
const OS_NAME = IS_WIN ? "Windows" : "macOS";

const ACCESS: { kind: AccessKind; title: string; why: string }[] = IS_WIN
  ? [
      { kind: "microphone", title: "Microphone", why: "to hear “Hey Afi” and what you ask. Turn on “Let desktop apps access your microphone”" },
      { kind: "speech", title: "Online speech recognition", why: "to understand you accurately. Turn it on in Speech settings (otherwise Afi uses a rougher offline recognizer)" },
    ]
  : [
      { kind: "microphone", title: "Microphone", why: "to hear “Hey Afi” and what you ask" },
      { kind: "automation", title: "Control other apps", why: "to open, quit and work in apps like Finder" },
      { kind: "accessibility", title: "Accessibility", why: "to click and type for you in other apps" },
      { kind: "screen", title: "Screen recording", why: "to look at your screen when you ask about it" },
    ];

const ASK_LEVELS = [
  { id: "never", title: "Just do it", fine: "Never ask. Afi does everything you ask, including deleting files." },
  { id: "risky", title: "Ask only before anything hard to undo", fine: "Deleting files, sudo, pushing code, system settings. Everything else just runs.", tag: "recommended" },
  { id: "changes", title: "Ask before every change", fine: "Afi asks before it edits files or runs commands that change things." },
] as const;

/**
 * One-time setup after sign-in: ask the OS for every kind of access now, and choose
 * how much Afi asks, so it doesn't stop mid-task for permissions.
 */
function AccessSetup({ settings, onDone }: { settings: Settings; onDone: (s: Settings) => void }) {
  const [access, setAccess] = useState<Partial<Record<AccessKind, AccessState>> | null>(null);
  const [asking, setAsking] = useState<AccessKind | "all" | null>(null);
  const level = settings.autoApprove ? "never" : settings.askOnlyRisky ? "risky" : "changes";

  useEffect(() => {
    window.afi.accessStatus().then(setAccess);
  }, []);

  const request = async (kind: AccessKind) => {
    setAsking(kind);
    setAccess(await window.afi.requestAccess(kind));
    setAsking(null);
  };
  const allowAll = async () => {
    setAsking("all");
    for (const a of ACCESS) if (access?.[a.kind] !== "granted") setAccess(await window.afi.requestAccess(a.kind));
    setAsking(null);
  };
  const choose = async (id: (typeof ASK_LEVELS)[number]["id"]) =>
    onDone(await window.afi.saveSettings({ autoApprove: id === "never", askOnlyRisky: id !== "changes" }));

  return (
    <div className="setup">
      <h2><Helper size={30} /> Let Afi help without interrupting</h2>
      <p>
        {IS_WIN
          ? "Windows keeps these switches in Settings. Turn them on now, so Afi can listen without stopping to ask."
          : "macOS asks once for each kind of access. Allow them now, so Afi doesn't stop in the middle of a task to ask."}
      </p>
      {ACCESS.map((a) => {
        const st = access?.[a.kind];
        return (
          <div className="choice" key={a.kind}>
            <div>
              <b>{a.title}</b>
              <div className="fine">Afi needs this {a.why}.</div>
            </div>
            {st === "granted" ? (
              <span className="granted">✓ Allowed</span>
            ) : (
              <button disabled={!!asking} onClick={() => request(a.kind)}>
                {asking === a.kind ? "Waiting…" : st === "denied" || IS_WIN ? "Open Settings" : "Allow"}
              </button>
            )}
          </div>
        );
      })}
      <div className="row">
        <button className="primary" disabled={!!asking} onClick={allowAll}>
          {asking === "all" ? `Asking ${OS_NAME}…` : IS_WIN ? "Open all settings" : "Allow all"}
        </button>
      </div>

      <p>How much should Afi ask while it works?</p>
      {ASK_LEVELS.map((l) => (
        <label className={`choice pick ${level === l.id ? "on" : ""}`} key={l.id}>
          <input type="radio" name="ask" checked={level === l.id} onChange={() => choose(l.id)} />
          <div>
            <b>{l.title}</b> {"tag" in l && <span className="tag">{l.tag}</span>}
            <div className="fine">{l.fine}</div>
          </div>
        </label>
      ))}
      <div className="row">
        <button className="primary" onClick={async () => onDone(await window.afi.saveSettings({ accessSetupDone: true }))}>
          Done
        </button>
        <span className="fine">You can change this later in Settings.</span>
      </div>
    </div>
  );
}

function Setup({ status, onDone }: { status: Status; onDone: () => void }) {
  const [key, setKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });

  const useSubscription = async () => {
    await window.afi.saveSettings({ engine: "claude-code" });
    onDone();
  };

  const connect = async () => {
    setState({ busy: true });
    const r = await window.afi.saveApiKey(key);
    if (r.ok) onDone();
    else setState({ busy: false, error: r.error });
  };

  const cc = status.claudeCode;
  return (
    <div className="setup">
      <h2><Helper size={30} /> Welcome to Afi</h2>
      <p>Afi uses Claude to understand what you ask and do it on your {COMPUTER}. Choose how it connects to Claude:</p>

      <div className="choice">
        <div>
          <b>Use my Claude subscription</b> <span className="tag">recommended</span>
          <div className="fine">
            {cc === "ready" && `Afi works through Claude Code on this ${COMPUTER}, using the Claude account it's signed in with. Nothing to paste.`}
            {cc === "not-signed-in" && "Claude Code is installed but not signed in. Open Claude Code once, sign in with your Claude account, then come back."}
            {cc === "not-installed" && `This uses the Claude Code app on your ${COMPUTER}, which isn't installed yet.`}
          </div>
        </div>
        {cc === "ready" && <button className="primary" onClick={useSubscription}>Use my subscription</button>}
        {cc === "not-installed" && <button onClick={() => window.afi.openExternal("https://claude.com/claude-code")}>Get Claude Code</button>}
        {cc === "not-signed-in" && <button onClick={onDone}>Check again</button>}
      </div>

      <div className="choice">
        <div>
          <b>Use a Claude API key</b>
          <div className="fine">Pay as you go from a Claude Console account. Good if you don't have a subscription.</div>
        </div>
        {!showKey && <button onClick={() => setShowKey(true)}>Use a key</button>}
      </div>

      {showKey && (
        <>
          <p className="fine">
            <button onClick={() => window.afi.openExternal(KEYS_URL)}>Get my API key</button> then paste it here (it starts
            with <code>sk-ant-</code>). It's stored encrypted on your {COMPUTER} ({IS_WIN ? "Windows data protection" : "the macOS Keychain"}) and only sent to Claude.
          </p>
          <div className="row">
            <input
              type="password"
              autoFocus
              placeholder="sk-ant-…"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && key && connect()}
            />
            <button className="primary" disabled={!key || state.busy} onClick={connect}>
              {state.busy ? "Checking…" : "Connect"}
            </button>
          </div>
          {state.error && <div className="error">{state.error}</div>}
        </>
      )}
    </div>
  );
}

/** Turns a key press into Electron's shortcut format, e.g. "Alt+Space" or "CommandOrControl+Shift+K". */
function toAccelerator(e: React.KeyboardEvent): string | null {
  const mods = [e.metaKey && (IS_WIN ? "Super" : "Command"), e.ctrlKey && "Control", e.altKey && "Alt", e.shiftKey && "Shift"].filter(Boolean) as string[];
  const code = e.code;
  let key: string | null = null;
  if (code === "Space") key = "Space";
  else if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit\d$/.test(code)) key = code.slice(5);
  else if (/^F\d{1,2}$/.test(code)) key = code;
  else if (code === "Enter") key = "Return";
  if (!key) return null; // only a modifier so far
  if (!mods.length && !/^F\d/.test(key)) return null; // plain letters would block typing everywhere
  return [...mods, key].join("+");
}

/** Shows ⌥ Space style names for an Electron shortcut. */
function prettyShortcut(accel: string): string {
  if (IS_WIN) return accel.replace("Control", "Ctrl").replace("Super", "Win").split("+").join(" + ");
  const names: Record<string, string> = { Command: "⌘", CommandOrControl: "⌘", Control: "⌃", Alt: "⌥", Option: "⌥", Shift: "⇧" };
  return accel.split("+").map((p) => names[p] ?? p).join(" ");
}

function ShortcutInput({ value, onChange }: { value: string; onChange: (accel: string) => void }) {
  const [recording, setRecording] = useState(false);
  return (
    <button
      className={`shortcut ${recording ? "on" : ""}`}
      onClick={() => setRecording(true)}
      onBlur={() => setRecording(false)}
      onKeyDown={(e) => {
        if (!recording) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") return setRecording(false);
        const accel = toAccelerator(e);
        if (accel) {
          setRecording(false);
          if (accel !== value) onChange(accel);
        }
      }}
    >
      {recording ? "Press the keys you want…" : `${prettyShortcut(value)}   (click to change)`}
    </button>
  );
}

export function App() {
  const [items, setItems] = useState<Item[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [notice, setNotice] = useState("");
  const [voice, setVoice] = useState<{ state: string; text?: string }>({ state: "idle" });
  const [voices, setVoices] = useState<string[]>([]);
  const recorder = useRef(new Recorder());
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const offEvent = window.afi.onEvent((e) => {
      if (e.type === "user") setBusy(true);
      if (e.type === "done") setBusy(false);
      if (e.type === "voice") {
        setVoice({ state: e.state, text: e.text });
        return;
      }
      setItems((prev) => reduce(prev, e));
    });
    const offShown = window.afi.onShown(() => {
      inputRef.current?.focus();
      window.afi.status().then(setStatus);
    });
    window.afi.status().then(setStatus);
    window.afi.getSettings().then(setSettings);
    window.afi.voices().then(setVoices);
    return () => {
      offEvent();
      offShown();
    };
  }, []);

  // Braces matter: newer Chromium returns a Promise from scrollIntoView, and React
  // treats any returned value as a cleanup function, which blanked the window.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [items]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (busy || voice.state === "speaking") window.afi.stop();
        else window.afi.hide();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, voice.state]);

  const submit = (text = input) => {
    const t = text.trim();
    if (!t || busy) return;
    setInput("");
    setNotice("");
    window.afi.send(t);
  };

  const toggleMic = async () => {
    if (status?.voice !== "ok") {
      setNotice(status?.voiceHint ?? "");
      return;
    }
    if (!recording) {
      try {
        await recorder.current.start();
        setRecording(true);
      } catch (err) {
        setNotice(`Microphone unavailable: ${String(err)}`);
      }
      return;
    }
    setRecording(false);
    setTranscribing(true);
    const wav = await recorder.current.stop();
    const r = await window.afi.transcribe(wav);
    setTranscribing(false);
    if (r.error) setNotice(r.error);
    else if (r.text) submit(r.text);
  };

  const answer = (id: string, allow: boolean, always = false) => {
    window.afi.answerConfirm(id, allow, always);
    setItems((prev) => prev.map((i) => (i.kind === "confirm" && i.id === id ? { ...i, answered: true } : i)));
  };

  const save = async (patch: Partial<Settings>) => setSettings(await window.afi.saveSettings(patch));

  return (
    <div className="shell">
      <div className="bar">
        <span className="logo"><Helper size={26} /></span>
        <textarea
          ref={inputRef}
          autoFocus
          rows={1}
          value={input}
          placeholder={busy ? "Working… (Esc to stop)" : `Ask Afi to do anything on your ${COMPUTER}`}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <button className={`mic ${recording ? "on" : ""}`} onClick={toggleMic} title="Talk to Afi" disabled={busy || transcribing}>
          {transcribing ? "…" : recording ? "■" : "🎙"}
        </button>
        {busy || voice.state === "speaking" ? (
          <button onClick={() => window.afi.stop()} title="Stop">Stop</button>
        ) : (
          <button onClick={() => { window.afi.reset(); setItems([]); }} title="New conversation">New</button>
        )}
        <button onClick={() => setShowSettings((s) => !s)} title="Settings">⚙</button>
        <button
          className="collapse"
          onClick={() => window.afi.hide()}
          title="Collapse to the Helper. Afi keeps working; click the Helper to open this again."
          aria-label="Collapse"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <path d="M3 5.5 7 9.5 11 5.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>

      {notice && <div className="banner">{notice}</div>}
      {voice.state !== "idle" && (
        <div className="listening">
          <span className="pulse" />{" "}
          {voice.state === "speaking" ? "Speaking… say “stop” or press Esc" : voice.state === "heard" ? `“${voice.text}”` : `${voice.text || "Listening…"}  Say “bye” or press Esc when you're done.`}
        </div>
      )}

      {showSettings && settings && (
        <div className="settings">
          <label>
            Effort
            <select value={settings.effort} onChange={(e) => save({ effort: e.target.value as Effort })}>
              {(["low", "medium", "high", "xhigh", "max"] as Effort[]).map((x) => <option key={x}>{x}</option>)}
            </select>
          </label>
          <label>
            Shortcut to open Afi
            <ShortcutInput value={settings.hotkey} onChange={(hotkey) => save({ hotkey }).catch((e: unknown) => setNotice(String(e instanceof Error ? e.message : e).replace(/^.*Error: /, "")))} />
          </label>
          <label>
            Default folder
            <input defaultValue={settings.defaultCwd} onBlur={(e) => save({ defaultCwd: e.target.value })} />
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.speakReplies} onChange={(e) => save({ speakReplies: e.target.checked })} />
            Speak replies
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.wakeWord} onChange={(e) => save({ wakeWord: e.target.checked })} />
            Listen for “Hey Afi”
          </label>
          <label>
            Afi's voice
            <span className="row">
              <select value={settings.voice} onChange={(e) => save({ voice: e.target.value })}>
                {(voices.includes(settings.voice) ? voices : [settings.voice, ...voices]).map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
              <button onClick={() => window.afi.testVoice(settings.voice)}>▶︎</button>
            </span>
          </label>
          <label>
            Keep listening after “Hey Afi”
            <select value={settings.listenSeconds} onChange={(e) => save({ listenSeconds: Number(e.target.value) })}>
              <option value={0}>Until I say “bye” or press Esc</option>
              <option value={30}>30 seconds of silence</option>
              <option value={60}>1 minute of silence</option>
              <option value={300}>5 minutes of silence</option>
            </select>
          </label>
          <label>
            Your name
            <input defaultValue={settings.userName} onBlur={(e) => save({ userName: e.target.value })} />
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.openAtLogin} onChange={(e) => save({ openAtLogin: e.target.checked })} />
            Open Afi when I log in
          </label>
          <label className="check">
            <button
              onClick={async () => {
                await window.afi.clearApiKey();
                setSettings(await window.afi.saveSettings({ engine: "" }));
                setStatus(await window.afi.status());
              }}
            >
              Change how Afi connects to Claude
            </button>
          </label>
          {settings.allowRules.length > 0 && (
            <label>
              Always allowed
              <span className="rules">
                {settings.allowRules.map((r) => (
                  <button key={r} title="Click to ask again for this" onClick={() => save({ allowRules: settings.allowRules.filter((x) => x !== r) })}>
                    {r} ✕
                  </button>
                ))}
              </span>
            </label>
          )}
          <label className="check">
            <input type="checkbox" checked={settings.askOnlyRisky} onChange={(e) => save({ askOnlyRisky: e.target.checked })} />
            Only ask before risky actions (deleting files, sudo, system changes)
          </label>
          <button onClick={() => save({ accessSetupDone: false })}>Check {COMPUTER} permissions…</button>
          <label className="check danger">
            <input type="checkbox" checked={settings.autoApprove} onChange={(e) => save({ autoApprove: e.target.checked })} />
            Run risky actions without asking
          </label>
          <MemoryAndRoutines />
        </div>
      )}

      {status?.auth === "missing" ? (
        status && <Setup status={status} onDone={async () => setStatus(await window.afi.status())} />
      ) : settings && !settings.accessSetupDone ? (
        <AccessSetup settings={settings} onDone={setSettings} />
      ) : (
      <div className="log">
        {items.length === 0 && (
          <div className="empty">
            Say “Hey Afi”, or type. Try “open my afi project in VS Code”, “what's in my Downloads folder?”, or “ask Claude Code to add a README to ~/workspace/afi”.
          </div>
        )}
        {toRows(items).map((it, i) => {
          switch (it.kind) {
            case "steps":
              return <Steps key={i} steps={it.steps} />;
            case "user":
              return <div key={i} className="user">{it.text}</div>;
            case "assistant":
              return <div key={i} className="assistant"><Markdown text={it.text} /></div>;
            case "error":
              return <div key={i} className="error">{it.text}</div>;
            case "confirm":
              return (
                <div key={i} className={`confirm ${it.answered ? "answered" : ""}`}>
                  <div className="title">Afi wants to run <b>{it.name}</b></div>
                  <div className="summary">{it.summary}</div>
                  <details>
                    <summary>Details</summary>
                    <pre>{it.detail}</pre>
                  </details>
                  {!it.answered && (
                    <div className="actions">
                      <button className="deny" onClick={() => answer(it.id, false)}>Deny</button>
                      <button className="allow" onClick={() => answer(it.id, true)}>Allow once</button>
                      {it.always && (
                        <button className="allow" title={`Never ask again before ${it.always}`} onClick={() => answer(it.id, true, true)}>
                          Always allow
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
          }
        })}
        {busy && items[items.length - 1]?.kind === "user" && (
          <div className="steps running">
            <span className="dot" /> Thinking…
          </div>
        )}
        <div ref={bottomRef} />
      </div>
      )}
    </div>
  );
}

/** Settings: what Afi remembers about you, and the routines it runs on a schedule. */
function MemoryAndRoutines() {
  const [memory, setMemory] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [list, setList] = useState<Awaited<ReturnType<typeof window.afi.routines>>>([]);
  const [error, setError] = useState("");

  const load = () => {
    void window.afi.memoryGet().then((m) => {
      setMemory(m);
      setDraft(m);
    });
    void window.afi.routines().then(setList);
  };
  useEffect(load, []);

  const act = (p: Promise<unknown>) =>
    p.then(load, (e: unknown) => setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e)));

  return (
    <>
      <label className="wide">
        What Afi remembers about you
        <textarea
          className="memory"
          rows={4}
          value={draft}
          placeholder={"Nothing yet. Tell Afi things like “remember that my shop project is in ~/workspace/shop”."}
          onChange={(e) => setDraft(e.target.value)}
        />
        {memory !== null && draft !== memory && (
          <span className="row">
            <button onClick={() => act(window.afi.memorySet(draft))}>Save</button>
            <button onClick={() => setDraft(memory)}>Undo changes</button>
          </span>
        )}
      </label>
      <div className="wide routines">
        <div>Routines</div>
        {list.length === 0 && (
          <div className="hint">None yet. Ask Afi, for example: “every weekday at 9, check my GitHub pull requests and tell me what needs me”.</div>
        )}
        {list.map((r) => (
          <div key={r.id} className={`routine ${r.enabled ? "" : "off"}`}>
            <div className="what">
              <b>{r.name}</b> <span className="when">{r.schedule}</span>
              <div className="prompt">{r.prompt}</div>
            </div>
            <label className="check" title="Say the result out loud">
              <input type="checkbox" checked={r.speak} onChange={(e) => act(window.afi.routineUpdate(r.id, { speak: e.target.checked }))} />
              Speak
            </label>
            <button onClick={() => act(window.afi.routineUpdate(r.id, { enabled: !r.enabled }))}>{r.enabled ? "Pause" : "Resume"}</button>
            <button onClick={() => act(window.afi.routineRun(r.id))}>Run now</button>
            <button title="Delete this routine" onClick={() => act(window.afi.routineRemove(r.id))}>✕</button>
          </div>
        ))}
        {error && <div className="danger">{error}</div>}
      </div>
    </>
  );
}
