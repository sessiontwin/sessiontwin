/**
 * Phase 1 — companion is the default door; classic is an escape hatch.
 * Settings must not say Linked from a token prefix.
 * Landing must not say Try it free while signup is invite-only.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

describe("Phase 1 connect door", () => {
  it("classic setup does not treat a beating watch as Ready to run", () => {
    const setup = read("src/pages/OnboardingSetup.jsx");
    assert.match(setup, /canForm = mac\.id === "operational"/);
    assert.doesNotMatch(setup, /canForm = workerReady/);
  });

  it("OnboardingSetup defaults to companion, not ?preview=1", () => {
    const setup = read("src/pages/OnboardingSetup.jsx");
    assert.match(setup, /classicMode = params.get\("classic"\) === "1"/);
    assert.doesNotMatch(setup, /previewMode = params.get\("preview"\) === "1"/);
    assert.doesNotMatch(setup, /Simulation preview/);
    assert.match(setup, /Classic setup \(Terminal\)/);
    assert.match(setup, /department_id: "engineering"/);
    assert.match(setup, /canMintCliToken/);
  });

  it("companion records create_objective + default Engineering hire, not enqueue", () => {
    const door = read("src/components/ConnectWorkspacePreview.jsx");
    assert.match(door, /createObjective/);
    assert.match(door, /department_id: "engineering"/);
    assert.match(door, /isEngineeringClaudeEmployee/);
    assert.match(door, /auto_dispatch: false/);
    assert.doesNotMatch(door, /startMachineMission/);
    assert.doesNotMatch(door, /What should they accomplish/);
    assert.match(door, /What should the company accomplish\?/);
    assert.match(door, /cwp-repo-manual/);
    assert.match(door, /api_base/);
    assert.match(door, /list_github_repos/);
    // F254 (2026-09-29): these two lines pinned the door minting a device pair
    // (`create_device_pair`, `replace: true` on retry) to hand its exchange
    // token to whatever answered on loopback — the defect itself. The door now
    // asks the helper to start the device-code pairing instead.
    assert.doesNotMatch(door, /action: "create_device_pair"/);
    assert.match(door, /\$\{companionBase\(\)\}\/connect/);
    assert.match(door, /helper keeps this machine\s+connected/);
    assert.doesNotMatch(door, /helper starts morning/);
  });

  it("living-loop first-run copy hides morning watch and Super Agent", () => {
    const loop = read("src/lib/living-loop.js");
    assert.doesNotMatch(loop, /The clock is morning watch/);
    assert.doesNotMatch(loop, /The Super Agent will ask/);
    assert.doesNotMatch(loop, /The Super Agent does not invent work/);
    assert.match(loop, /Keep this machine online/);
    assert.match(loop, /The company does not invent work/);
  });

  it("first-run OS fallbacks do not name Super Agent", () => {
    const chat = read("src/components/FounderChatCore.jsx");
    const rail = read("src/components/os/ChatRail.jsx");
    const os = read("src/pages/OS.runtime.jsx");
    assert.doesNotMatch(chat, /The Super Agent will/);
    assert.doesNotMatch(rail, /The Super Agent will/);
    assert.doesNotMatch(os, /Super Agent will plan/);
    assert.match(chat, /Nothing has run yet/);
    assert.match(rail, /Nothing has run yet/);
  });

  it("Settings This Mac is not Linked from cli_token_prefix", () => {
    const settings = read("src/pages/Settings.jsx");
    assert.match(settings, /companyMacState/);
    assert.match(settings, /canMintCliToken/);
    assert.doesNotMatch(settings, /cli_token_prefix \? "Linked"/);
    assert.doesNotMatch(settings, /Connect with morning/);
  });

  it("landing is invite-honest", () => {
    const landing = read("public/clearline-landing-v4.html");
    assert.doesNotMatch(landing, /Try it free/);
    assert.match(landing, /Sign in/);
    assert.doesNotMatch(landing, /connect morning/i);
    assert.doesNotMatch(landing, /Overnight on your machine/);
    assert.doesNotMatch(landing, /morning CLI/);
  });

  it("login does not sell overnight or our models", () => {
    const login = read("src/pages/Login.jsx");
    assert.doesNotMatch(login, /Overnight on your machine/);
    assert.doesNotMatch(login, /our models/);
    assert.doesNotMatch(login, /cloud witness/);
    assert.doesNotMatch(login, /morning CLI/);
    assert.match(login, /Connect this machine/);
    assert.match(login, /not our model bill/);
  });

  it("this Mac is ready only when companyMacState says Operational", () => {
    const door = read("src/components/ConnectWorkspacePreview.jsx");
    assert.match(door, /const computerOk = mac\.id === "operational"/);
    assert.doesNotMatch(
      door,
      /computerOk = mac\.id === "operational" \|\|/,
      "a beating watch on the wrong repo must not clear the connect door",
    );
  });

  it("companion chip says Claude Code, not the URI tail", () => {
    const door = read("src/components/ConnectWorkspacePreview.jsx");
    assert.match(door, /\/claude\/i\.test\(raw\)/);
    assert.match(door, /return "Claude Code"/);
  });

  it("/os does not stay on an unlinked company", () => {
    const os = read("src/pages/OS.runtime.jsx");
    assert.match(os, /SETUP_PATH/);
    assert.match(os, /!connectionHealth\.workspace\.cli_linked/);
  });
});
