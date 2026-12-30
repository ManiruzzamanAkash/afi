import { useEffect, useRef, useState } from "react";
import { Helper, type Face } from "./Helper";

/**
 * The floating orb: Afi's Helper. No text, the face says what Afi is doing:
 * eyes when ready, dashes while listening, glancing while working, bouncing while
 * speaking, ^ ^ when done, blinking when it needs your OK.
 * Click to open the panel; drag the edge to move it.
 */
export function Orb() {
  const [voice, setVoice] = useState<"idle" | "listening" | "speaking">("idle");
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(0);
  const [done, setDone] = useState(false);
  const doneTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Dragging moves the Helper; a press that barely moves is a click.
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);

  useEffect(() => {
    document.body.classList.add("orb-body");
    return window.afi.onEvent((e) => {
      if (e.type === "user") {
        setBusy(true);
        setDone(false);
      }
      if (e.type === "done") {
        setBusy(false);
        setAsking(0);
        setDone(true);
        clearTimeout(doneTimer.current);
        doneTimer.current = setTimeout(() => setDone(false), 2500);
      }
      if (e.type === "confirm") setAsking((n) => n + 1);
      if (e.type === "confirm_answered" || e.type === "tool_end") setAsking((n) => Math.max(0, n - 1));
      if (e.type === "voice") setVoice(e.state === "heard" ? "listening" : e.state);
    });
  }, []);

  const face: Face = asking
    ? "asking"
    : voice === "speaking"
      ? "speaking"
      : busy
        ? "working"
        : done
          ? "done"
          : voice === "listening"
            ? "listening"
            : "ready";
  const label = {
    ready: "Afi: say “Hey Afi”",
    listening: "Afi is listening",
    working: "Afi is working",
    speaking: "Afi is speaking",
    done: "Afi is done",
    asking: "Afi needs your OK",
  }[face];

  return (
    <div className={`orb-wrap ${face}`} title={`${label}. Click to show, drag to move.`}>
      <button
        className="orb"
        aria-label={label}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.screenX, y: e.screenY, moved: false };
          window.afi.orbDrag("start", e.screenX, e.screenY);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          if (!d.moved && Math.hypot(e.screenX - d.x, e.screenY - d.y) < 4) return;
          d.moved = true;
          window.afi.orbDrag("move", e.screenX, e.screenY);
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          if (!d) return;
          window.afi.orbDrag("end", e.screenX, e.screenY);
          const moved = d.moved || Math.hypot(e.screenX - d.x, e.screenY - d.y) >= 4;
          if (!moved) window.afi.togglePanel();
        }}
        onPointerCancel={(e) => {
          if (drag.current) window.afi.orbDrag("end", e.screenX, e.screenY);
          drag.current = null;
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") window.afi.togglePanel();
        }}
      >
        <Helper face={face} size={58} />
      </button>
    </div>
  );
}
