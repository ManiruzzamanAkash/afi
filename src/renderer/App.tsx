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

      {status?.auth === "missing" && (
        <div className="banner">
          Not signed in to the Claude API. In a terminal run <code>ant auth login</code> (or set ANTHROPIC_API_KEY), then restart Afi.
        </div>
      )}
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
          <label className="check danger">
            <input type="checkbox" checked={settings.autoApprove} onChange={(e) => save({ autoApprove: e.target.checked })} />
            Run risky actions without asking
          </label>
        </div>
      )}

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
    </div>
  );
}
