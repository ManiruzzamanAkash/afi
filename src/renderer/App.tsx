import { useEffect, useRef, useState } from "react";
import type { AgentEvent, Effort, Settings } from "../shared/types";
import { Recorder } from "./recorder";

type Item =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  | { kind: "tool"; id: string; summary: string; state: "running" | "ok" | "failed"; output?: string }
  | { kind: "confirm"; id: string; name: string; summary: string; detail: string; answered?: boolean }
  | { kind: "error"; text: string };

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
    case "confirm":
      return [...items, { kind: "confirm", id: e.id, name: e.name, summary: e.summary, detail: e.detail }];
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
function Setup({ onDone }: { onDone: () => void }) {
  const [key, setKey] = useState("");
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });

  const connect = async () => {
    setState({ busy: true });
    const r = await window.afi.saveApiKey(key);
    if (r.ok) onDone();
    else setState({ busy: false, error: r.error });
  };

  return (
    <div className="setup">
      <h2>Welcome to Afi ✦</h2>
      <p>Afi uses Claude to understand what you ask and do it on your Mac. Connect it once:</p>
      <ol>
        <li>
          Sign in to the Claude Console (free to create) and make an API key.{" "}
          <button onClick={() => window.afi.openExternal(KEYS_URL)}>Get my API key</button>
        </li>
        <li>Copy the key (it starts with <code>sk-ant-</code>) and paste it here:</li>
      </ol>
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
      <p className="fine">
        The key is stored in your Mac's Keychain and only sent to Claude. Usage is billed to your Console account; add
        credits under Billing there if Afi says your balance is too low.
      </p>
    </div>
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
  const recorder = useRef(new Recorder());
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const offEvent = window.afi.onEvent((e) => {
      if (e.type === "user") setBusy(true);
      if (e.type === "done") setBusy(false);
      setItems((prev) => reduce(prev, e));
    });
    const offShown = window.afi.onShown(() => {
      inputRef.current?.focus();
      window.afi.status().then(setStatus);
    });
    window.afi.status().then(setStatus);
    window.afi.getSettings().then(setSettings);
    return () => {
      offEvent();
      offShown();
    };
  }, []);

  useEffect(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), [items]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (busy) window.afi.stop();
        else window.afi.hide();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy]);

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

  const answer = (id: string, allow: boolean) => {
    window.afi.answerConfirm(id, allow);
    setItems((prev) => prev.map((i) => (i.kind === "confirm" && i.id === id ? { ...i, answered: true } : i)));
  };

  const save = async (patch: Partial<Settings>) => setSettings(await window.afi.saveSettings(patch));

  return (
    <div className="shell">
      <div className="bar">
        <span className="logo">✦</span>
        <textarea
          ref={inputRef}
          autoFocus
          rows={1}
          value={input}
          placeholder={busy ? "Working… (Esc to stop)" : "Ask Afi to do anything on your Mac"}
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
        {busy ? (
          <button onClick={() => window.afi.stop()} title="Stop">Stop</button>
        ) : (
          <button onClick={() => { window.afi.reset(); setItems([]); }} title="New conversation">New</button>
        )}
        <button onClick={() => setShowSettings((s) => !s)} title="Settings">⚙</button>
      </div>

      {notice && <div className="banner">{notice}</div>}

      {showSettings && settings && (
        <div className="settings">
          <label>
            Effort
            <select value={settings.effort} onChange={(e) => save({ effort: e.target.value as Effort })}>
              {(["low", "medium", "high", "xhigh", "max"] as Effort[]).map((x) => <option key={x}>{x}</option>)}
            </select>
          </label>
          <label>
            Hotkey
            <input defaultValue={settings.hotkey} onBlur={(e) => save({ hotkey: e.target.value })} />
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
            <input type="checkbox" checked={settings.openAtLogin} onChange={(e) => save({ openAtLogin: e.target.checked })} />
            Open Afi when I log in
          </label>
          <label className="check">
            <button
              onClick={async () => {
                await window.afi.clearApiKey();
                setStatus(await window.afi.status());
              }}
            >
              Change Claude API key
            </button>
          </label>
          <label className="check danger">
            <input type="checkbox" checked={settings.autoApprove} onChange={(e) => save({ autoApprove: e.target.checked })} />
            Run risky actions without asking
          </label>
        </div>
      )}

      {status?.auth === "missing" ? (
        <Setup onDone={async () => setStatus(await window.afi.status())} />
      ) : (
      <div className="log">
        {items.length === 0 && (
          <div className="empty">
            Try “open my afi project in VS Code”, “what's in my Downloads folder?”, or “ask Claude Code to add a README to ~/workspace/afi”.
          </div>
        )}
        {items.map((it, i) => {
          switch (it.kind) {
            case "user":
              return <div key={i} className="user">{it.text}</div>;
            case "assistant":
              return <div key={i} className="assistant">{it.text}</div>;
            case "error":
              return <div key={i} className="error">{it.text}</div>;
            case "tool":
              return (
                <details key={i} className={`tool ${it.state}`}>
                  <summary>
                    <span className="dot" /> {it.summary}
                  </summary>
                  {it.output && <pre>{it.output}</pre>}
                </details>
              );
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
                      <button className="allow" onClick={() => answer(it.id, true)}>Allow</button>
                    </div>
                  )}
                </div>
              );
          }
        })}
        <div ref={bottomRef} />
      </div>
      )}
    </div>
  );
}
