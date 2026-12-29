import { useEffect, useState } from "react";

type OrbState = "idle" | "listening" | "working" | "speaking" | "asking";

/**
 * The floating orb. No text: its look says what Afi is doing. Listening pulses,
 * working spins, speaking ripples, and amber means Afi is waiting for your OK.
 * Click it to open the panel; drag its edge to move it.
 */
export function Orb() {
  const [voice, setVoice] = useState<"idle" | "listening" | "speaking">("idle");
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(0);

  useEffect(() => {
    document.body.classList.add("orb-body");
    return window.afi.onEvent((e) => {
      if (e.type === "user") setBusy(true);
      if (e.type === "done") {
        setBusy(false);
        setAsking(0);
      }
      if (e.type === "confirm") setAsking((n) => n + 1);
      if (e.type === "confirm_answered") setAsking((n) => Math.max(0, n - 1));
      if (e.type === "tool_end" || e.type === "tool_start") setAsking(0);
      if (e.type === "voice") setVoice(e.state === "heard" ? "listening" : e.state);
    });
  }, []);

  const state: OrbState = asking ? "asking" : voice === "speaking" ? "speaking" : busy ? "working" : voice === "listening" ? "listening" : "idle";
  const label = { idle: "Afi: say “Hey Afi”", listening: "Afi is listening", working: "Afi is working", speaking: "Afi is speaking", asking: "Afi needs your OK" }[state];

  return (
    <div className={`orb-wrap ${state}`} title={`${label}. Click to show.`}>
      <button className="orb" aria-label={label} onClick={() => window.afi.togglePanel()}>
        <span className="core" />
        <span className="ring" />
      </button>
    </div>
  );
}
