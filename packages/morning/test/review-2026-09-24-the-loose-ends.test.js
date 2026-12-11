/**
 * THE LOOSE ENDS AN INDEPENDENT REVIEW FOUND, 2026-09-24 — EACH PINNED.
 *
 *   1. A decision settled in a mission's last seconds left its card open: the
 *      bridge's stop() ran no final cycle.
 *   2. Decisions the IDLE sweep settled were never reported upstream at all.
 *   3. A claimed mission with no bar on a repo with nothing to grade went back
 *      to the queue and died at the claim cap without saying why.
 *   4. The planner's journal was rewritten in place by several workers.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { startDecisionBridge, settleAllClosedForRepo } from "../lib/decision-bridge.js";
import { resolveRepoIdentity } from "../lib/repo.js";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

describe("1 · stop() closes what was settled — and asks nothing new", () => {
  it("one close on stop, no mirror or apply cycle, and only once", async () => {
    let syncs = 0;
    let settles = 0;
    const bridge = startDecisionBridge({
      repo: "/r", missionId: "m", intervalMs: 3_600_000, log: () => {},
      sync: async () => { syncs += 1; return {}; },
      settle: async () => { settles += 1; return { settled: [{ id: "d", approval_id: "a" }] }; },
    });
    const tally = await bridge.stop();
    assert.equal(settles, 1, "no final close ran");
    assert.equal(syncs, 0, "stop() ran a full cycle — it would ask them about a decision already made");
    assert.equal(tally.settled, 1);
    await bridge.stop();
    assert.equal(settles, 1, "a second stop() closed again");
  });
});

describe("2 · the idle sweep's settlements reach Needs You", () => {
  let dir; let repo;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "settle-all-"));
    repo = join(dir, "repo");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q", repo]);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("settles only journals with a pending card that belongs to THIS repository", async () => {
    const decisions = join(dir, "decisions");
    mkdirSync(decisions);
    const mine = resolveRepoIdentity(repo);
    const j = (mission, repoId, rec = {}) => writeFileSync(join(decisions, `${mission}.json`),
      JSON.stringify({ mission_id: mission, decisions: { dec_1: { approval_id: "apr", repo: repoId, ...rec } } }));
    j("m_mine", mine);
    j("m_other_repo", "someone/else");
    j("m_already", mine, { cloud_settled_at: "2026-09-24" });
    j("m_applied", mine, { applied_at: "2026-09-24" });
    const asked = [];
    const r = await settleAllClosedForRepo({ repo, dir: decisions,
      settle: async ({ missionId }) => { asked.push(missionId); return { settled: [{}] }; } });
    assert.deepEqual(asked, ["m_mine"]);
    assert.equal(r.settled, 1);
  });

  it("the loop calls it after the sweep, on idle cycles", () => {
    const src = read("lib/watch.js");
    const sweep = src.indexOf("await sweepDecisions({ repo });");
    const settle = src.indexOf("const settledNow = await settleClosed({ repo });");
    assert.ok(sweep > 0 && settle > sweep, "the idle close is gone or runs before the sweep");
  });
});

describe("3 · a claimed mission with nothing to grade is closed, once, with the reason", () => {
  it("run.js returns close_as_failed with a blocked that names the fix, for claimed missions only", () => {
    const src = read("lib/run.js");
    assert.match(src, /if \(!effectiveDoneWhen && provenance !== "local"\) \{[\s\S]{0,120}phase: "done-when",[\s\S]{0,120}close_as_failed: true,/);
    assert.match(src, /missing: "a done_when for this mission"/);
  });
  it("watch closes it as failed instead of releasing it back to the queue", () => {
    const src = read("lib/watch.js");
    const close = src.indexOf("if (!out.ok && out.close_as_failed && claimed?.mission_id && claimed?.claim_token) {");
    const release = src.indexOf('if (!out.ok && (out.phase === "init" || out.phase === "hooks" || out.phase === "start"');
    assert.ok(close > 0 && close < release, "the close must come before the generic release");
    assert.match(src, /cloudClose\(missionId, \{ passed: false, status: "failed", summary, claimToken \}\)/);
  });
});

describe("4 · the planner journal is replaced, never rewritten in place", () => {
  it("temp file + rename", () => {
    const src = read("lib/plan-tick.js");
    assert.match(src, /writeFileSync\(tmp, /);
    assert.match(src, /renameSync\(tmp, path\);/);
    assert.doesNotMatch(src, /writeFileSync\(path, /);
  });
});
