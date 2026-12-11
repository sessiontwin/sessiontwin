/**
 * Needs You kind gate — only real decisions reach the founder.
 *
 * THE MEASURED DEFECT (2026-08-21): judgmentFromApprovals filtered approvals
 * by `!answered` alone and read `kind` nowhere, so every operational approval
 * — routine worker questions the Twin might answer — entered the founder's
 * Needs You queue and drove the "N decisions need you" headline. The dead
 * base44 plane had FOUNDER_BLOCKING_APPROVAL_KINDS (payment, judgment) in
 * shared/founder-orchestrator.js; the live plane never got it. The product's
 * central promise to their attention was unimplemented where it runs.
 *
 * THE DIRECTION THAT MATTERS: the conservative default. An approval with NO
 * kind, or a kind this plane has never heard of, is FOUNDER-BLOCKING — the
 * failure mode is an unnecessary interruption, never a silently swallowed
 * decision. The tests below pin that direction so a mutant that flips the
 * default (unknown → silent) fails loudly.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const judgment = await import(pathToFileURL(join(ROOT, "functions/_shared/judgment.ts")).href);

describe("isFounderBlockingApproval (unit)", () => {
  it("payment and judgment block — the base44 spec list", () => {
    assert.equal(judgment.isFounderBlockingApproval({ answered: false, kind: "payment" }), true);
    assert.equal(judgment.isFounderBlockingApproval({ answered: false, kind: "judgment" }), true);
  });

  it("operational does not block — the one kind known to be routine", () => {
    assert.equal(
      judgment.isFounderBlockingApproval({ answered: false, kind: "operational" }),
      false,
    );
  });

  it("answered rows never block, whatever their kind", () => {
    assert.equal(judgment.isFounderBlockingApproval({ answered: true, kind: "payment" }), false);
    assert.equal(judgment.isFounderBlockingApproval({ answered: true, kind: "judgment" }), false);
    assert.equal(judgment.isFounderBlockingApproval({ answered: true }), false);
  });

  it("a row that is not there does not block", () => {
    assert.equal(judgment.isFounderBlockingApproval(null), false);
    assert.equal(judgment.isFounderBlockingApproval(undefined), false);
  });

  it("NO kind blocks — conservative, wake them (pins the direction)", () => {
    assert.equal(judgment.isFounderBlockingApproval({ answered: false }), true);
    assert.equal(judgment.isFounderBlockingApproval({ answered: false, kind: null }), true);
    assert.equal(judgment.isFounderBlockingApproval({ answered: false, kind: "" }), true);
  });

  it("UNKNOWN kind blocks — conservative, wake them (pins the direction)", () => {
    assert.equal(
      judgment.isFounderBlockingApproval({ answered: false, kind: "telemetry" }),
      true,
    );
    assert.equal(
      judgment.isFounderBlockingApproval({ answered: false, kind: "Operational" }),
      true,
      "case variants are unknown kinds, not a looser match — they surface",
    );
  });
});

describe("judgmentFromApprovals kind gate", () => {
  it("operational approvals stay out of Needs You; blocking ones enter", () => {
    const out = judgment.judgmentFromApprovals([
      { id: "op-1", answered: false, kind: "operational", question: "retry the fetch?" },
      { id: "pay-1", answered: false, kind: "payment", question: "spend $40?", risk: "high" },
      { id: "jud-1", answered: false, kind: "judgment", question: "close unverified?" },
    ]);
    assert.deepEqual(
      out.items.map((i) => i.approval_id).sort(),
      ["jud-1", "pay-1"],
      "operational must not enter the founder's queue",
    );
    assert.equal(out.count, 2);
    assert.equal(out.primary.approval_id, "pay-1", "high risk still sorts first");
  });

  it("unknown kind => surfaces (the conservative default, end to end)", () => {
    const out = judgment.judgmentFromApprovals([
      { id: "weird", answered: false, kind: "telemetry", question: "?" },
    ]);
    assert.equal(out.count, 1);
    assert.equal(out.items[0].approval_id, "weird");
  });

  it("missing kind => surfaces (rows may predate the kind column)", () => {
    const out = judgment.judgmentFromApprovals([
      { id: "old-row", answered: false, question: "pre-kind approval" },
    ]);
    assert.equal(out.count, 1);
    assert.equal(out.items[0].approval_id, "old-row");
  });

  it("withheld operational rows are counted, never silently dropped", () => {
    const out = judgment.judgmentFromApprovals([
      { id: "op-1", answered: false, kind: "operational", question: "a?" },
      { id: "op-2", answered: false, kind: "operational", question: "b?" },
      { id: "jud-1", answered: false, kind: "judgment", question: "c?" },
      // Answered rows are neither blocking nor withheld — they are history.
      { id: "op-done", answered: true, kind: "operational", question: "d?" },
    ]);
    assert.equal(out.count, 1);
    assert.equal(out.non_blocking_count, 2);
  });

  it("empty input: nothing blocking, nothing withheld", () => {
    const out = judgment.judgmentFromApprovals([]);
    assert.equal(out.count, 0);
    assert.equal(out.non_blocking_count, 0);
  });
});

describe("cross-plane drift guard", () => {
  it("edge FOUNDER_BLOCKING_APPROVAL_KINDS equals the base44 list it was ported from", () => {
    /* Same pattern as base44/shared/os-load.js's local-copy guard: a kind the
     * ported list does not know about is a founder decision that silently
     * never surfaces — or a routine kind that starts waking them again. If the
     * base44 list changes, this plane must decide on purpose, not drift. */
    const src = read("../base44/shared/founder-orchestrator.js");
    const m = src.match(
      /FOUNDER_BLOCKING_APPROVAL_KINDS\s*=\s*Object\.freeze\(\[([^\]]*)\]\)/,
    );
    assert.ok(m, "base44 spec list not found — the port lost its anchor");
    const base44Kinds = m[1].split(",").map((s) => s.trim().replace(/["']/g, "")).filter(Boolean);
    assert.deepEqual([...judgment.FOUNDER_BLOCKING_APPROVAL_KINDS], base44Kinds);
  });

  it("judgmentFromApprovals routes through the kind gate, not a bare answered filter", () => {
    const src = read("functions/_shared/judgment.ts");
    const body = src.slice(src.indexOf("export function judgmentFromApprovals"));
    assert.match(
      body,
      /isFounderBlockingApproval/,
      "the queue must consult the kind gate — an unused predicate is the old defect back",
    );
  });
});

describe("a decision about a terminal objective is not a Needs You item", () => {
  /* Measured live 2026-08-21: four kind=judgment escalations ("This objective
   * failed 2 times — approve another retry?") sat in Needs You forever, each
   * tied to a CANCELLED objective. Nothing dismisses an approval when its
   * objective ends. The DB row is genuinely unanswered and stays that way
   * (approvals_answered_by_check forbids inventing an answerer); the fix is to
   * not SURFACE a moot decision. */
  const judgmentApproval = (id, objective_id) => ({
    id, kind: "judgment", answered: false, objective_id,
    question: "This objective failed 2 times. Approve another retry?",
    options: ["approve", "deny"], risk: "medium",
  });

  it("drops a judgment approval whose objective is terminal", () => {
    const terminal = new Set(["obj-cancelled"]);
    const out = judgment.judgmentFromApprovals(
      [judgmentApproval("a1", "obj-cancelled")], [], terminal,
    );
    assert.equal(out.count, 0, "an escalation about a cancelled objective is dead work");
    assert.equal(out.items.length, 0);
  });

  it("keeps a judgment approval whose objective is still live", () => {
    const terminal = new Set(["obj-cancelled"]);
    const out = judgment.judgmentFromApprovals(
      [judgmentApproval("a2", "obj-open")], [], terminal,
    );
    assert.equal(out.count, 1, "a real pending decision on a live objective must still reach them");
    assert.equal(out.items[0].approval_id, "a2");
  });

  it("keeps an approval with no objective_id (not all approvals have one)", () => {
    const out = judgment.judgmentFromApprovals(
      [judgmentApproval("a3", null)], [], new Set(["obj-cancelled"]),
    );
    assert.equal(out.count, 1, "a null objective_id cannot be terminal — do not silently drop it");
  });

  it("defaults to surfacing when no terminal set is passed (back-compat)", () => {
    const out = judgment.judgmentFromApprovals([judgmentApproval("a4", "obj-x")], []);
    assert.equal(out.count, 1, "the third arg is optional; omitting it must not hide live decisions");
  });
});
