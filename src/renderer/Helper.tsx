// Afi's "Helper" mark: an A with a face. The face shows what Afi is doing.
export type Face = "ready" | "listening" | "working" | "speaking" | "done" | "asking";

const BODY = "M14 50a36 36 0 0 1 72 0v34a8 8 0 0 1-16 0v-4a5 5 0 0 0-5-5H35a5 5 0 0 0-5 5v4a8 8 0 0 1-16 0z";

function Eyes({ face }: { face: Face }) {
  const eye = "#FFF4DC";
  if (face === "listening")
    return (
      <g fill={eye}>
        <rect x="36" y="45" width="11" height="5" rx="2.5" />
        <rect x="53" y="45" width="11" height="5" rx="2.5" />
      </g>
    );
  if (face === "done")
    return (
      <g fill="none" stroke={eye} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M36 51l5.5-6 5.5 6" />
        <path d="M53 51l5.5-6 5.5 6" />
      </g>
    );
  return (
    <g fill={eye} className="eyes">
      <rect x="38.5" y="38" width="7" height="17" rx="3.5" />
      <rect x="54.5" y="38" width="7" height="17" rx="3.5" />
    </g>
  );
}

export function Helper({ face = "ready", size = 56 }: { face?: Face; size?: number }) {
  return (
    <svg className={`helper ${face}`} width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <path fill="#FFB52E" d={BODY} />
      <rect x="26" y="32" width="48" height="30" rx="15" fill="#1E1A33" />
      <Eyes face={face} />
    </svg>
  );
}
