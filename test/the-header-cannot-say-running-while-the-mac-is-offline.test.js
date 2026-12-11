/**
 * The header pulse is the one piece of state visible on every screen of /os.
 *
 * It read `snapshot.brief.organization_running` alone — "a mission row is
 * marked running". That row stays marked running after the Mac goes offline,
 * because nothing on the machine is left to close it. So the product rendered
 * a green "Running" in the top-right, directly above its own banner reading
 * "Work paused — this Mac is offline". Nothing was executing. The founder
 * glancing at the corner was told their company was working when it could not be.
 *
 * The banner already had the truth (companyMacState). The header just never
 * asked. This pins them to one source: when the Mac cannot work, the header
 * shows the Mac's state, never "Running".
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { companyMacState } from "../src/lib/company-mac-state.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const runtime = readFileSync(join(root, "src/pages/OS.runtime.jsx"), "utf8");

const OFFLINE = {
  cli_linked: true,
  claude_code_connected: true,
  repos_registered: 1,
  worker_online: false,
};
const ONLINE = {
  ...OFFLINE,
  worker_online: true,
  watched_repos: ["acme/app"],
  work_claimable: true,
};

describe("the header cannot say Running while the Mac is offline", () => {
  it("an offline Mac is not a state work can happen in", () => {
    const state = companyMacState(OFFLINE);
    assert.equal(state.id, "paused");
    assert.equal(state.label, "Paused");
    // and the same Mac online is the only state that clears the gate
    assert.equal(companyMacState(ONLINE).id, "operational");
  });

  it("the header consults the Mac, not just the mission flag", () => {
    assert.match(
      runtime,
      /const headerMac = companyMacState\(connectionHealth\)/,
      "the header must derive its state from the same source as the banner",
    );
    // Was pinned to a literal that also let "unknown" through. That allowance
    // was the same mistake this file exists to stop — an unmeasured Mac is not
    // a Mac that can work, and it rendered a green "Running" directly above
    // the Brief's own "Nobody is on this Mac." Only measured-operational now.
    assert.match(runtime, /const macCanWork = headerMac\.id === "operational";/);
    assert.doesNotMatch(runtime, /macCanWork = [^;]*"unknown"/, "unknown may not clear the gate");
  });

  it("orgRunning alone can never produce the green Running label", () => {
    // The label is only reachable through macCanWork. If a later edit reverts
    // the header to a bare `orgRunning ? "Running" : "Idle"` ternary, this is
    // the assertion that goes red.
    assert.doesNotMatch(
      runtime,
      /orgRunning \? "Running" : "Idle"/,
      "the header may not choose its label from orgRunning alone",
    );
    assert.match(runtime, /: orgRunning\s*\n?\s*\? \{ label: "Running", tone: "ok"/);
  });

  it("the pulse colour follows the same state as the label", () => {
    assert.doesNotMatch(
      runtime,
      /background: orgRunning \? "var\(--ok\)"/,
      "a green pulse may not be driven by orgRunning alone",
    );
    assert.match(runtime, /data-tone=\{health\.tone\}/);
    assert.match(runtime, /"--health": `var\(--\$\{health\.tone\}\)`/);
  });

  it("the label colour is not hardcoded green", () => {
    // Fixing the JS alone left `.health { color: var(--ok) }` in place, so the
    // dot turned amber while the word "PAUSED" stayed green — still a healthy
    // -looking header. Colour and glow must both follow the state.
    const css = readFileSync(join(root, "src/styles/os-cursor.css"), "utf8");
    assert.match(css, /\.health \{[^}]*color: var\(--health, var\(--ok\)\)/s);
    assert.doesNotMatch(css, /\.health \{[^}]*color: var\(--ok\);/s);
    assert.match(css, /\.health:not\(\[data-tone="ok"\]\) \.pulse \{ animation: none; \}/);
  });
});
