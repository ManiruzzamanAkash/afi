import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Orb } from "./Orb";
import "./styles.css";

/** If the UI ever crashes, show what happened and a way back instead of a blank window. */
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="shell">
        <div className="setup">
          <h2>Afi hit a problem</h2>
          <pre>{String(this.state.error)}</pre>
          <button onClick={() => location.reload()}>Reload Afi</button>
        </div>
      </div>
    );
  }
}

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    {new URLSearchParams(location.search).get("view") === "orb" ? <Orb /> : <App />}
  </ErrorBoundary>,
);
