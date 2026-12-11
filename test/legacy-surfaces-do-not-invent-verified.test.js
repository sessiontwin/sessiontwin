/**
 * Residual fiction audit — Dashboard / BillingSuccess must not mint "verified"
 * from null coalescing or marketing copy (Wave 2 T4 follow-up).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

describe("legacy surfaces do not invent verified", () => {
  it("Dashboard never coalesces verified_hours to 0", () => {
    const src = read("src/pages/Dashboard.jsx");
    assert.doesNotMatch(
      src,
      /verified_hours\s*\?\?\s*0/,
      "?? 0 printed '0h verified' with nothing graded",
    );
    assert.match(src, /verified_hours_source/, "must require a measured source");
  });

  it("BillingSuccess does not sell unlimited verified runs", () => {
    const src = read("src/pages/BillingSuccess.jsx");
    assert.doesNotMatch(src, /Unlimited verified runs/i);
    assert.match(src, /independent verifier|started runs/i);
  });

  it("Settings Plan never meters verified hours from status or wall-clock", () => {
    const src = read("src/pages/Settings.jsx");
    assert.match(src, /started runs/i);
    assert.match(src, /not verified hours/i);
    assert.doesNotMatch(src, /verified runs per month/i);
    assert.doesNotMatch(src, /customers:\s*\d+/i);
  });

  it("Overview does not invent running from bare status", () => {
    const src = read("src/components/os/views/OverviewView.jsx");
    assert.doesNotMatch(
      src,
      /status === ["']running["']\s*\|\|\s*m\.status === ["']verifying["']/,
    );
    assert.match(src, /run_state === ["']working["']/);
  });

  it("DailyBrief only says verified when hours_source exists", () => {
    const src = read("src/components/os/views/DailyBriefView.jsx");
    assert.match(src, /verified_hours_source/);
  });

  it("Brief / Overview / Missions / Detail print the one honesty line, never invent PASS", () => {
    const missions = read("src/components/os/views/MissionsView.jsx");
    const overview = read("src/components/os/views/OverviewView.jsx");
    const detail = read("src/components/os/views/MissionDetailView.jsx");
    for (const [name, src] of [["Missions", missions], ["Overview", overview], ["Detail", detail]]) {
      assert.match(src, /missionHonesty(Line|Words)/, `${name} must read the one derivation`);
      assert.doesNotMatch(src, /status === ["']completed["']\s*\?\s*["']PASS["']/, `${name} must not mint PASS from status`);
    }
  });

  it("an UNBOUND close step title must not say Verified", () => {
    const src = read("base44/functions/report/entry.js");
    assert.match(src, /OPEN — local runtime reported pass · UNBOUND/);
    assert.doesNotMatch(src, /Verified — local runtime reported pass · UNBOUND/);
  });
});
