/**
 * WATCH NAMES THE DOCTOR CHECK THAT REFUSED THE CYCLE.
 *
 * Measured gap: launchd `morning watch` logged the single sentence
 * "Execution Worker not ready" for every `doctor().ok === false`. Interactive
 * `morning doctor` can be all-green — or fail Participant isolation, git, or
 * PATH — while that log names none of them. Operators cannot tell those
 * failures apart, and `blocked` always claimed "local execution tools".
 *
 * The watch gate must name the first required check that is not ok. Restoring
 * the generic-only string is the defect this file exists to catch.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { doctorWatchFailure } from "../lib/watch.js";

const GENERIC = "Execution Worker not ready";
const GENERIC_MISSING = "local execution tools";
const WATCH_SRC = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "watch.js"),
  "utf8",
);

function report(checks) {
  return doctorWatchFailure({ ok: false, checks });
}

describe("a failed doctor() names the first required check", () => {
  it("Participant isolation is not reported as missing execution tools", () => {
    const r = report([
      { name: "Node 22+", ok: true, detail: "v22.0.0" },
      { name: "git", ok: true, detail: "on PATH" },
      { name: "Execution tools", ok: true, detail: "available: cli://cursor" },
      { name: "Claude Code CLI", ok: false, detail: "optional" },
      { name: "Participant isolation", ok: false, detail: "no isolated OS user" },
    ]);
    assert.match(r.error, /^Participant isolation:/);
    assert.match(r.error, /no isolated OS user/);
    assert.notEqual(r.error, GENERIC);
    assert.doesNotMatch(r.error, /Execution Worker not ready/);
    assert.equal(r.blocked.missing, "Participant isolation");
    assert.notEqual(r.blocked.missing, GENERIC_MISSING);
    assert.equal(r.blocked.why, "no isolated OS user");
    assert.match(r.blocked.do, /STWIN_PARTICIPANT_USER|STWIN_ALLOW_SAME_UID_PARTICIPANT/);
    assert.doesNotMatch(r.blocked.do, /Install a local CLI tool/);
  });

  it("Execution tools keeps an honest PATH remedy", () => {
    const r = report([
      { name: "git", ok: true, detail: "on PATH" },
      {
        name: "Execution tools",
        ok: false,
        detail: "no production CLI tools on PATH (claude / codex / cursor / gemini)",
      },
      { name: "Participant isolation", ok: true, detail: "same-UID allowed" },
    ]);
    assert.match(r.error, /^Execution tools:/);
    assert.match(r.error, /no production CLI tools on PATH/);
    assert.notEqual(r.error, GENERIC);
    assert.equal(r.blocked.missing, "Execution tools");
    assert.equal(
      r.blocked.why,
      "no production CLI tools on PATH (claude / codex / cursor / gemini)",
    );
    assert.match(r.blocked.do, /Install a local CLI tool/);
  });

  it("git is named when PATH is the failure, not isolation or tools", () => {
    const r = report([
      { name: "Node 22+", ok: true, detail: "v22.0.0" },
      { name: "git", ok: false, detail: "install git" },
      { name: "Execution tools", ok: false, detail: "no production CLI tools on PATH" },
      { name: "Participant isolation", ok: false, detail: "no isolated OS user" },
    ]);
    assert.match(r.error, /^git:/);
    assert.match(r.error, /install git/);
    assert.notEqual(r.error, GENERIC);
    assert.equal(r.blocked.missing, "git");
    assert.notEqual(r.blocked.missing, GENERIC_MISSING);
    assert.equal(r.blocked.why, "install git");
    assert.match(r.blocked.do, /launchd PATH/);
    assert.doesNotMatch(r.blocked.do, /Install a local CLI tool/);
  });

  it("Claude Code CLI is optional and does not steal the first required failure", () => {
    const r = report([
      { name: "Claude Code CLI", ok: false, detail: "optional — install if missions use Claude Code" },
      { name: "Execution tools", ok: false, detail: "no production CLI tools on PATH" },
    ]);
    assert.match(r.error, /^Execution tools:/);
    assert.equal(r.blocked.missing, "Execution tools");
  });

  it("would fail if the watch gate restored the generic-only string", () => {
    assert.doesNotMatch(
      WATCH_SRC,
      /error:\s*"Execution Worker not ready"/,
      "restoring the generic-only error hides isolation vs PATH vs git",
    );
    assert.doesNotMatch(
      WATCH_SRC,
      /missing:\s*"local execution tools"/,
      "restoring generic blocked.missing lies when isolation or git failed",
    );
    assert.match(WATCH_SRC, /doctorWatchFailure\(/);
    assert.match(
      WATCH_SRC,
      /doctor\(repo, \{ buildGraph: false, probeVersions: false, checkDisk: false \}\)/,
      "watch must not block a claim on ensureGraph/graphify, and must not add a new"
        + " per-cycle subprocess spawn (`df`) to the same zero-spawn gate",
    );
    assert.match(WATCH_SRC, /executorOnPath\(/);
    assert.doesNotMatch(
      WATCH_SRC,
      /checkExecutorReady\(/,
      "pre-claim must not spawn --version under launchd",
    );
  });
});
