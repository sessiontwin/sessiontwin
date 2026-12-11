/**
 * AN OBJECTIVE CANNOT BE REFRESHED FOREVER.
 *
 * docs/AUDIT.md §4 "Boundaries already enforced" ends with the one it names
 * as missing: "lifetime mission cap per objective (founder can refresh
 * forever)." Measured on HEAD 87cecb2 by reading the two observe decisions:
 * every bound is per attempt — one in flight, one automatic retry, then a
 * question — and every non-deny answer grants one more attempt. Nothing
 * counted the missions an objective had already consumed, so an objective
 * that failed and was granted, failed and was granted, could draw runs and
 * model spend for as long as the user kept pressing approve, and the tick never
 * once told them how many times that had happened.
 *
 * THE NUMBER IS THE CODE'S OWN: OBJECTIVE_LIFETIME_MISSION_CAP =
 * MAX_PLAN_STEPS (12, the wire ceiling on plan steps) × 2 (the loop's attempt
 * ceiling per step with no grant: the mission plus its one automatic retry)
 * = 24, the most missions the loop can enqueue for one objective WITHOUT a
 * founder answer. Below it a healthy twelve-step plan would be paged
 * mid-way; above it can only be reached by spending grants — the refresh
 * the audit names. At the cap: a `judgment` card carrying the count, nothing
 * enqueued until the user rules, each non-deny answer worth exactly ONE more
 * mission, deny closing the objective `failed` like every other super-agent
 * escalation. The count is DERIVED from `missions` rows at read time — never
 * a stored counter (plan-limits.ts's header is the scar).
 *
 * The pure decision is executed here; the enqueue site is executed under
 * Deno by `test/harness/supabase-plane/lifetime-cap-probe.mjs` against the
 * real `advance` tick with the refresh-forever history seeded in.
 *
 * MUTATION PROOF (done while writing this): with the
 * `if (decision.action === "enqueue") { … lifetimeMissionCapDecision … }`
 * block removed from advance, "the 25th mission is refused and one judgment
 * card names the count" goes red on the probe's read-back (25 missions, zero
 * cards); with `count < allowed` flipped to `count <= allowed` in the pure
 * function, "at exactly the cap it escalates" goes red; restored, green.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const obs = await import(pathToFileURL(join(ROOT, "functions/_shared/super-agent-observe-edge.ts")).href);

const CAP = obs.OBJECTIVE_LIFETIME_MISSION_CAP;
const PATTERN = obs.escalationPattern(obs.LIFETIME_MISSION_CAP);

describe("the number is derived from the code's own ceilings", () => {
  it("MAX_PLAN_STEPS × 2 — twelve steps, each with one attempt and one automatic retry", () => {
    assert.equal(obs.MAX_PLAN_STEPS, 12);
    assert.equal(CAP, obs.MAX_PLAN_STEPS * 2);
    assert.equal(CAP, 24);
  });

  it("the pattern is a super-agent escalation, so a deny closes the objective through observeObjectiveClose", () => {
    assert.ok(PATTERN.startsWith(obs.ESCALATION_PATTERN), PATTERN);
    const close = obs.observeObjectiveClose(
      [{ id: "m1", status: "failed" }],
      [],
      { answeredEscalations: [{ id: "a-deny", pattern: PATTERN, answer: "deny", answered_by: "human", answered_at: "2026-09-17T10:00:00Z" }] },
    );
    assert.equal(close.action, "close");
    assert.equal(close.to, "failed");
    assert.equal(close.approval_id, "a-deny");
  });
});

describe("lifetimeMissionCapDecision — the pure rule", () => {
  it("below the cap it says nothing — the caller enqueues", () => {
    assert.equal(obs.lifetimeMissionCapDecision(0), null);
    assert.equal(obs.lifetimeMissionCapDecision(CAP - 1), null);
  });

  it("at exactly the cap it escalates, as judgment, naming the count and the cap", () => {
    const d = obs.lifetimeMissionCapDecision(CAP);
    assert.equal(d.action, "escalate", JSON.stringify(d));
    assert.equal(d.reason, obs.LIFETIME_MISSION_CAP);
    assert.equal(d.kind, "judgment");
    // Was `"medium"` — a risk nobody assessed, printed as "Risk · Medium" on
    // the card. A cap is not a risk assessment; the key is absent (audit F212).
    assert.equal(d.risk, undefined);
    assert.equal(d.pattern, PATTERN);
    assert.match(d.question, new RegExp(`\\b${CAP} missions\\b`), "the count the user is missing is in the question");
    assert.match(d.question, /only a Verdict can/, "approving does not mark it done");
    assert.equal(d.mission_id, null);
    assert.equal(obs.lifetimeMissionCapDecision(CAP, { lastMissionId: "m-24" }).mission_id, "m-24");
  });

  it("over the cap it still escalates — the count is the measured one, not the cap", () => {
    const d = obs.lifetimeMissionCapDecision(CAP + 7);
    assert.equal(d.action, "escalate");
    assert.match(d.question, new RegExp(`\\b${CAP + 7} missions\\b`));
  });

  it("an open card means skip, not a second card", () => {
    const d = obs.lifetimeMissionCapDecision(CAP, {
      openEscalations: [{ id: "a1", answered: false, pattern: PATTERN }],
    });
    assert.equal(d.action, "skip");
    assert.match(d.why, /open escalation already exists/);
  });

  it("each non-deny answer grants exactly one more mission; a deny grants nothing", () => {
    const approved = [{ pattern: PATTERN, answer: "approve" }];
    assert.equal(obs.lifetimeMissionCapDecision(CAP, { answeredEscalations: approved }), null, "24 with one grant → allowed");
    const again = obs.lifetimeMissionCapDecision(CAP + 1, { answeredEscalations: approved });
    assert.equal(again.action, "escalate", "25 with one grant → asked again");
    assert.match(again.question, /plus 1 you already granted/);
    const denied = obs.lifetimeMissionCapDecision(CAP, { answeredEscalations: [{ pattern: PATTERN, answer: "deny" }] });
    assert.equal(denied.action, "escalate", "a deny is not a grant");
    const other = obs.lifetimeMissionCapDecision(CAP, {
      answeredEscalations: [{ pattern: obs.escalationPattern(obs.RECOVERY_EXHAUSTED), answer: "approve" }],
    });
    assert.equal(other.action, "escalate", "a recovery grant is not a lifetime grant");
  });

  it("a count that is not a number is treated as zero, never as capped", () => {
    assert.equal(obs.lifetimeMissionCapDecision(NaN), null);
    assert.equal(obs.lifetimeMissionCapDecision(undefined), null);
  });
});

const probe = planeProbeResults("lifetime-cap");
const R = probe.results;

describe("the enqueue site, executed — the real advance tick under Deno", () => {
  it("deno is present, or the executed half of this file proves nothing and says so", () => {
    assert.ok(
      probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real workspace/index.ts advance tick was never run. "
      + "This is not a pass — install deno or run this where the edge runtime lives.",
    );
  });

  it("the 25th mission is refused and one judgment card names the count", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.cap, CAP);
    const a = R.atCap;
    assert.equal(a.missions, CAP, "no mission was enqueued past the cap");
    assert.equal(a.advanced.length, 0);
    assert.equal(a.cards.length, 1, JSON.stringify(a.cards));
    assert.equal(a.cards[0].kind, "judgment");
    assert.equal(a.cards[0].raised_by, "super-agent");
    assert.equal(a.cards[0].answered, false);
    assert.match(a.cards[0].question, new RegExp(`\\b${CAP} missions\\b`));
    assert.ok(a.cards[0].mission_id, "the card names the most recent mission");
    assert.equal(a.escalated[0]?.reason, obs.LIFETIME_MISSION_CAP);
    assert.equal(a.objective.status, "executing", "the objective is not closed by the cap — only their deny closes it");
  });

  it("no run is reserved for a refused enqueue", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.runsReservedTick1, 0);
  });

  it("the tick after finds the open card and skips — asked once", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.atCapAgain.missions, CAP);
    assert.equal(R.atCapAgain.cards.length, 1);
    assert.match(R.atCapAgain.skipped[0]?.why || "", /open escalation already exists for lifetime_mission_cap/);
  });

  it("their approve is worth exactly one mission, through the loop's own retry key", () => {
    if (!probe.denoAvailable) return;
    const a = R.atCapAfterApprove;
    assert.equal(a.missions, CAP + 1);
    assert.equal(a.advanced.length, 1);
    assert.equal(a.newest[0].status, "running");
    assert.match(a.newest[0].dedupe_key, /^obj-retry:/);
    assert.equal(a.newest[0].summary, "Queued by advance retry");
  });

  it("while the granted mission is still running, nothing is asked and nothing enqueued", () => {
    if (!probe.denoAvailable) return;
    const a = R.atCapWhileRunning;
    assert.equal(a.missions, CAP + 1);
    assert.equal(a.advanced.length, 0);
    assert.equal(a.escalated.length, 0, "a ruling was asked for before the mission it rules on had ended");
    assert.equal(a.cards.length, 1);
    assert.match(a.skipped[0]?.why || "", /active machine_queue mission already exists/);
  });

  it("when it fails, the per-attempt rule asks them first — 25 failures > 1 + 23 grants", () => {
    if (!probe.denoAvailable) return;
    const a = R.atCapAfterFailure;
    assert.equal(a.missions, CAP + 1, "a mission was enqueued without an answer");
    assert.equal(a.advanced.length, 0);
    assert.equal(a.escalated[0]?.reason, obs.RECOVERY_EXHAUSTED);
    assert.equal(a.openRecoveryCards.length, 1);
    assert.equal(a.cards.length, 1, "no second lifetime card before an enqueue is even decided");
  });

  it("and past the cap every mission is a ruling — the next enqueue is a second card", () => {
    if (!probe.denoAvailable) return;
    const a = R.atCapOneMore;
    assert.equal(a.missions, CAP + 1, "nothing enqueued without a second answer");
    assert.equal(a.cards.length, 2);
    assert.equal(a.cards.filter((c) => !c.answered).length, 1);
    assert.match(a.cards[1].question, new RegExp(`\\b${CAP + 1} missions\\b`));
    assert.match(a.cards[1].question, /plus 1 you already granted/);
  });

  it("the cap is 24, not 23 — the 24th mission is enqueued", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.underCap.missions, CAP);
    assert.equal(R.underCap.advanced.length, 1);
    assert.deepEqual(R.underCap.cards, []);
    assert.equal(R.underCapRunsReserved, 1, "an allowed enqueue does reserve its run");
  });

  it("their deny closes the objective failed, with the card as its evidence, and nothing is enqueued", () => {
    if (!probe.denoAvailable) return;
    const d = R.denied;
    assert.equal(d.missions, CAP);
    assert.equal(d.objective.status, "failed");
    assert.equal(d.objective.outcome_evidence?.approval_id, d.deniedCardId);
    assert.equal(d.closed[0]?.to, "failed");
    assert.equal(d.closed[0]?.approval_id, d.deniedCardId);
  });

  it("no real network call was made", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.fetchCalls, 0);
  });
});

describe("derived, never stored — and enforced before the run is spent", () => {
  const src = read("functions/workspace/index.ts");
  const advance = src.slice(src.indexOf('if (action === "advance")'));

  it("the count is a read of missions rows at the moment of the decision", () => {
    const at = advance.indexOf("lifetimeMissionCapDecision(");
    assert.ok(at > 0, "advance does not ask the lifetime rule");
    const before = advance.slice(Math.max(0, at - 1600), at);
    assert.match(before, /\.from\("missions"\)[\s\S]*?\.eq\("objective_id", objectiveId\)[\s\S]*?\.eq\("kind", MACHINE_QUEUE_KIND\)/);
    assert.match(before, /\.limit\(lifetimeWindow\)/);
    assert.match(before, /OBJECTIVE_LIFETIME_MISSION_CAP \+ answeredForObjective\.length \+ 1/, "the window covers the cap plus every grant");
  });

  it("no migration adds a mission counter column to objectives", () => {
    const migrations = readdirSync(join(ROOT, "migrations")).filter((f) => f.endsWith(".sql"));
    for (const f of migrations) {
      const sql = read(join("migrations", f));
      assert.doesNotMatch(sql, /alter table public\.objectives\s+add column[^;]*mission_count/i, `${f} stores the count`);
    }
  });

  it("a failed count read blocks the enqueue as UNKNOWN — it does not read as zero", () => {
    const at = advance.indexOf("lifetimeErr");
    const block = advance.slice(at, at + 900);
    assert.match(block, /if \(lifetimeErr\) \{[\s\S]*?blocked\.push\([\s\S]*?UNKNOWN[\s\S]*?continue;/);
  });

  it("the rule runs before reserve_mission_run — a refused enqueue spends nothing", () => {
    const rule = advance.indexOf("lifetimeMissionCapDecision(");
    const reserve = advance.indexOf('sr.rpc("reserve_mission_run"');
    assert.ok(rule > 0 && reserve > rule, "the run would be reserved before the cap is asked");
  });
});
