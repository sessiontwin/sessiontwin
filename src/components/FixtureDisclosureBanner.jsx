import { Link } from "react-router-dom";
import { devBypassEnabled, devFixtureMode } from "../lib/dev-bypass.js";

/**
 * THE-COMPANY.md §38 — Simulated means SIMULATED.
 * Always disclose when the UI is running on local-preview / fixture data.
 */
export default function FixtureDisclosureBanner({
  surface = "this screen",
  className = "preview-banner",
}) {
  if (!devBypassEnabled()) return null;
  const empty = devFixtureMode() === "empty";
  return (
    <div
      className={className}
      role="status"
      data-fixture-disclosure="local-preview"
      data-fixture-mode={empty ? "empty" : "sample"}
      style={className === "preview-banner" ? undefined : {
        background: "var(--warn-soft, #f5e6c8)",
        color: "var(--warn, #8a5a00)",
        textAlign: "center",
        fontSize: 12,
        fontWeight: 600,
        padding: "6px 12px",
      }}
    >
      SIMULATED / local preview — {empty ? "an empty company fixture (nobody hired, no machine)" : "fixture sample data"} on {surface}, not your live company
      {" · "}
      <Link to="/os" style={{ color: "inherit" }}>Open Company OS</Link>
    </div>
  );
}
