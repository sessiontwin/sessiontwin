/**
 * THE MODEL'S OWN WORDS STAY MARKED AS ITS OWN, ALL THE WAY TO MISSION DETAIL.
 *
 * morning posts transcript prose as `kind: "assistant"`; the SPA labels a step
 * as the model's words only by that kind (MissionProgressRow.jsx
 * stepNarrative). Until 2026-09-29 the plane's closed step vocabulary did not
 * list it, so every such step was stored as `note` and a model sentence like
 * "All tests pass" sat on the timeline as an ordinary fact — the §38 failure
 * the label exists to prevent. The SPA's own suite stayed green because its
 * fixtures hand-write a kind the plane could never store.
 *
 * Calls the REAL handlers through
 * `test/harness/supabase-plane/model-prose-step-kind-probe.mjs`.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "model-prose-step-kind-probe.mjs");
const sk = await import(pathToFileURL(join(REPO_ROOT, "supabase", "functions", "_shared", "step-kind.ts")).href);

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never "refused"
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
    assert.ok(r && r.stored, "the probe printed no results");
  });

  it("PREMISE — the claim, the steps and the read were all accepted", () => {
    assert.equal(r.claimStatus, 200);
    assert.equal(r.stepsStatus, 200);
    assert.equal(r.detailStatus, 200);
  });
});

describe("an assistant step is stored and served as assistant", () => {
  it("report stores kind assistant, not note", () => {
    const prose = r.stored.find((s) => s.title === "All tests pass");
    assert.equal(prose?.kind, "assistant", `stored ${JSON.stringify(r.stored)}`);
  });

  it("mission_detail hands the SPA the kind its label keys on", () => {
    const prose = r.detailSteps.find((s) => s.title === "All tests pass");
    const note = r.detailSteps.find((s) => s.title === "ran npm test");
    assert.equal(prose?.kind, "assistant", `mission_detail steps ${JSON.stringify(r.detailSteps)}`);
    assert.equal(note?.kind, "note", "an ordinary note must stay a note");
  });

  it("assistant is never the evidence class", () => {
    assert.equal(sk.coerceStepKind("assistant"), "assistant");
    assert.notEqual(sk.coerceStepKind("assistant"), sk.EVIDENCE_KIND);
  });
});
