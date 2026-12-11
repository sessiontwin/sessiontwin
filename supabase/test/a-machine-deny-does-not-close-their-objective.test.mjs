/**
 * A DENY THE USER DID NOT GIVE DOES NOT CLOSE THEIR OBJECTIVE "FAILED".
 *
 * Audit F65. `observeObjectiveClose` closed an objective terminally `failed`
 * on the latest answered super-agent escalation reading "deny", whoever gave
 * it, and wrote the outcome "Recovery was exhausted and you denied another
 * attempt". `answer/index.ts` writes `answered_by: null` for a service token
 * carrying mission:answer, and the Twin and a policy answer as themselves — so
 * a machine's deny was recorded as theirs, on a terminal state.
 *
 * The rule is the one `department-subscriptions.ts` and the plan-adoption path
 * already keep: only `answered_by === "human"` is their answer. Anything else
 * leaves the objective open (UNKNOWN), with a reason that names who answered.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const obs = await import(pathToFileURL(join(ROOT, "functions/_shared/super-agent-observe-edge.ts")).href);

const FAILED = [{ id: "m1", status: "failed" }, { id: "m2", status: "failed" }];
const deny = (answered_by) => ({
  id: "ap-deny",
  pattern: obs.escalationPattern(obs.RECOVERY_EXHAUSTED),
  answer: "deny",
  answered_by,
  answered_at: "2026-09-20T10:00:00Z",
});

describe("only their own deny closes the objective failed", () => {
  it("a service-token deny (answered_by null) leaves the objective open", () => {
    const out = obs.observeObjectiveClose(FAILED, [], { answeredEscalations: [deny(null)] });
    assert.equal(out.action, "none", `closed ${out.to} on a machine's deny: "${out.why}"`);
    assert.match(out.why, /not the founder/);
  });

  it("a twin or policy deny leaves it open too", () => {
    for (const by of ["twin", "policy"]) {
      const out = obs.observeObjectiveClose(FAILED, [], { answeredEscalations: [deny(by)] });
      assert.equal(out.action, "none", `answered_by ${by}`);
      assert.match(out.why, new RegExp(by));
    }
  });

  it("a deny whose author was never read is not theirs either", () => {
    const { answered_by: _unread, ...unread } = deny("human");
    const out = obs.observeObjectiveClose(FAILED, [], { answeredEscalations: [unread] });
    assert.equal(out.action, "none");
  });

  it("control: their deny closes it failed, citing the card", () => {
    const out = obs.observeObjectiveClose(FAILED, [], { answeredEscalations: [deny("human")] });
    assert.equal(out.action, "close");
    assert.equal(out.to, "failed");
    assert.equal(out.approval_id, "ap-deny");
  });

  it("advance reads answered_by with the answered approvals it hands to the close", () => {
    const src = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
    const at = src.indexOf("const { data: answeredApprovals, error: answeredApprovalsErr }");
    assert.ok(at > 0, "HARNESS: advance's answered-approvals read moved");
    assert.match(src.slice(at, at + 300), /\.select\("[^"]*\banswered_by\b/);
  });
});
