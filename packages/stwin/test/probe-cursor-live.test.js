// The LIVE Cursor probe must not advertise proven, must not write LIVE-PROVEN,
// and must stay BLOCKED-ON-LIVE until a ledger actually carries a launch and a
// hook-minted effect. This file never spawns cursor-agent.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "./helpers/scratch.js";
import { Log } from "../src/log.js";
import { DEFAULT_ADAPTERS, observationPath } from "../src/participant.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROBE = join(ROOT, "scripts", "probe-cursor-live.mjs");

function runProbe(args, extra = {}) {
  return spawnSync("node", [PROBE, ...args], {
    encoding: "utf8",
    cwd: ROOT,
    timeout: extra.timeout ?? 20_000,
    env: { ...process.env, NO_COLOR: "1" },
  });
}

describe("probe-cursor-live", () => {
  test("the script exists; absent observation keeps the checkout unproven", () => {
    assert.equal(existsSync(PROBE), true, "scripts/probe-cursor-live.mjs is missing");
    if (existsSync(observationPath(ROOT, "cursor"))) return;
    const a = DEFAULT_ADAPTERS.find((x) => x.id === "cursor");
    assert.match(a.unproven || "", /no observation/i);
  });

  test("preflight is BLOCKED-ON-LIVE and never writes LIVE-PROVEN", () => {
    const r = runProbe([]);
    assert.equal(r.error, undefined, `probe did not start: ${r.error?.message}`);
    const out = `${r.stdout || ""}${r.stderr || ""}`;
    assert.equal(r.status, 0, `preflight should exit 0 with a verdict, got ${r.status}\n${out}`);
    assert.doesNotMatch(out, /VERDICT:\s*LIVE-PROVEN/, "the probe wrote VERDICT: LIVE-PROVEN");
    assert.doesNotMatch(out, /Runs on Cursor/, "the probe advertised Runs on Cursor");
    if (!existsSync(observationPath(ROOT, "cursor"))) {
      assert.match(out, /BLOCKED-ON-LIVE/, "preflight must label BLOCKED-ON-LIVE while unproven");
      assert.match(out, /unproven/i);
    }
  });

  test("--run without cursor-agent stays BLOCKED-ON-LIVE", (t) => {
    const which = spawnSync("sh", ["-c", 'command -v "$1"', "sh", "cursor-agent"], { encoding: "utf8" });
    if (which.status === 0 && String(which.stdout || "").trim()) {
      t.diagnostic("cursor-agent is on PATH — not launching a live mission from the suite");
      return;
    }
    const r = runProbe(["--run"]);
    const out = `${r.stdout || ""}${r.stderr || ""}`;
    assert.notEqual(r.status, 0, `--run with no binary must refuse, got 0\n${out}`);
    assert.match(out, /BLOCKED-ON-LIVE/);
    assert.doesNotMatch(out, /VERDICT:\s*LIVE-PROVEN/);
  });

  test("--from-ledger reports missing hook effect as BLOCKED-ON-LIVE", () => {
    const repo = scratch("stwin-cursor-probe-nfx-");
    const home = join(repo, ".home");
    mkdirSync(home, { recursive: true });
    const log = new Log(join(repo, ".stwin"), { home });
    log.append("MissionCreated", { id: "mi_PROBE", goal: "probe" }, "human");
    log.append("ParticipantLaunchResult", {
      participant: "cursor", reason: "exit", exitCode: 0, moved: true, inert: false, durationMs: 12,
    });
    const r = runProbe(["--from-ledger", repo]);
    const out = `${r.stdout || ""}${r.stderr || ""}`;
    assert.notEqual(r.status, 0);
    assert.match(out, /BLOCKED-ON-LIVE/);
    assert.match(out, /EffectProposed: missing/);
    assert.doesNotMatch(out, /VERDICT:\s*LIVE-PROVEN/);
  });

  test("--from-ledger with launch + hook effect is OBSERVATION-READY, not LIVE-PROVEN", () => {
    const repo = scratch("stwin-cursor-probe-ok-");
    const home = join(repo, ".home");
    mkdirSync(home, { recursive: true });
    const log = new Log(join(repo, ".stwin"), { home });
    log.append("MissionCreated", { id: "mi_PROBE", goal: "probe" }, "human");
    log.append("ParticipantLaunchResult", {
      participant: "cursor", reason: "exit", exitCode: 0, moved: true, inert: false, durationMs: 12,
    });
    log.append("EffectProposed", {
      id: "ef_probe", kind: "file.write", idempotencyKey: "hook:write:PROBE.txt:deadbeef",
    });
    const r = runProbe(["--from-ledger", repo, "--write-observation"]);
    const out = `${r.stdout || ""}${r.stderr || ""}`;
    assert.equal(r.status, 0, out);
    assert.match(out, /OBSERVATION-READY/);
    assert.match(out, /ParticipantLaunchResult: yes/);
    assert.match(out, /hook-minted EffectProposed: ef_probe/);
    assert.doesNotMatch(out, /VERDICT:\s*LIVE-PROVEN/);
    const draft = join(repo, "observed", "cursor.json");
    assert.equal(existsSync(draft), true, "draft artefact should land in the mission repo");
    const o = JSON.parse(readFileSync(draft, "utf8"));
    assert.equal(o.adapter, "cursor");
    assert.equal(o.command, DEFAULT_ADAPTERS.find((a) => a.id === "cursor").command);
    assert.equal(o.isolated === true, false);
    assert.equal(draft.startsWith(ROOT + "/"), false,
      "the probe must write the draft in the mission repo, not into stwin/");
  });

  test("claiming proven in the advertised adapter without observation is still red", () => {
    const a = DEFAULT_ADAPTERS.find((x) => x.id === "cursor");
    if (existsSync(observationPath(ROOT, "cursor"))) return;
    assert.match(a.description, /UNPROVEN/);
    assert.doesNotMatch(a.description, /Observed running/i);
    assert.doesNotMatch(a.unproven || "", /LIVE-PROVEN/);
  });
});
