/**
 * The buzz obeys the same kind gate as the queue — only real decisions wake
 * the phone.
 *
 * THE MEASURED DEFECT (2026-08-21 · handoff from U5): U5 gated the Needs You
 * QUEUE with isFounderBlockingApproval (judgmentFromApprovals), so an
 * `operational` approval — routine worker traffic the Twin might answer — no
 * longer showed up as "N decisions need you". But the PUSH path is separate and
 * read `kind` NOWHERE: pushApprovalToWorkspace fans out to every registered
 * device, and BOTH doors that raise it —
 *   · workspace create_approval (the buzz raised with the approval), and
 *   · notify `send` (a re-buzz of an existing approval)
 * fired for every created approval regardless of kind. The queue said "not for
 * you"; the phone buzzed anyway. The product's central promise to them
 * attention held on one plane and leaked on the other.
 *
 * THE DIRECTION THAT MATTERS (pinned below): payment and judgment BUZZ; a
 * MISSING or UNKNOWN kind BUZZES too — fail toward waking them. Only the one
 * kind positively known to be routine (`operational`) is silent. A mutant that
 * removes either gate, or flips the unknown/missing default to silence, fails.
 *
 * Both gates reuse the SAME predicate the queue uses (isFounderBlockingApproval
 * from _shared/judgment.ts). This test does not re-implement it — it imports
 * the real one and proves each buzz door is dominated by it.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const judgment = await import(
  pathToFileURL(join(ROOT, "functions/_shared/judgment.ts")).href
);

/** Comments may cite a rule; only code can break one. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

const WORKSPACE = stripComments(read("functions/workspace/index.ts"));
const NOTIFY = stripComments(read("functions/notify/index.ts"));

/** The decision the buzz doors make, evaluated with the REAL predicate. */
const wouldBuzz = (approval) => judgment.isFounderBlockingApproval(approval);

describe("the buzz direction — same rule as the Needs You queue", () => {
  it("payment and judgment BUZZ", () => {
    assert.equal(wouldBuzz({ answered: false, kind: "payment" }), true);
    assert.equal(wouldBuzz({ answered: false, kind: "judgment" }), true);
  });

  it("operational is SILENT — the one kind known to be routine", () => {
    assert.equal(wouldBuzz({ answered: false, kind: "operational" }), false);
  });

  it("MISSING kind BUZZES — fail toward waking them (pins the direction)", () => {
    assert.equal(wouldBuzz({ answered: false }), true);
    assert.equal(wouldBuzz({ answered: false, kind: null }), true);
    assert.equal(wouldBuzz({ answered: false, kind: "" }), true);
  });

  it("UNKNOWN kind BUZZES — fail toward waking them (pins the direction)", () => {
    assert.equal(wouldBuzz({ answered: false, kind: "telemetry" }), true);
    assert.equal(
      wouldBuzz({ answered: false, kind: "Operational" }),
      true,
      "a case variant is an unknown kind, not a looser match — it buzzes",
    );
  });
});

describe("workspace create_approval — the buzz is gated at the call site", () => {
  const block = WORKSPACE.slice(
    WORKSPACE.indexOf('action === "create_approval"'),
    WORKSPACE.indexOf('action === "os"'),
  );

  it("imports the queue's predicate — not a second, hand-rolled kind check", () => {
    assert.match(
      WORKSPACE,
      /import \{[\s\S]*?isFounderBlockingApproval[\s\S]*?\} from "\.\.\/_shared\/judgment\.ts"/,
      "the buzz must consult the same predicate the queue uses",
    );
  });

  it("pushApprovalToWorkspace is reached only inside the isFounderBlockingApproval guard", () => {
    const guardAt = block.indexOf("if (isFounderBlockingApproval(approval))");
    const pushAt = block.indexOf("pushApprovalToWorkspace(");
    assert.ok(guardAt >= 0, "create_approval push must be gated by isFounderBlockingApproval");
    assert.ok(pushAt >= 0, "create_approval must still push for a founder-blocking approval");
    assert.ok(
      guardAt < pushAt,
      "the guard must dominate the push — the fan-out cannot precede the kind check",
    );
  });

  it("a non-blocking approval reports not_founder_blocking, sent 0 (no silent fiction)", () => {
    assert.match(
      block,
      /reason: "not_founder_blocking"/,
      "the withheld buzz must be reported honestly, never omitted (§38)",
    );
  });

  it("the old unconditional buzz is gone", () => {
    // Pre-fix the block opened straight into `push = publicFanout(await push...)`
    // with no kind gate. If a bare push assignment reappears before the guard,
    // the defect is back.
    const guardAt = block.indexOf("isFounderBlockingApproval(approval)");
    const firstPushAssign = block.indexOf("push = publicFanout(await pushApprovalToWorkspace");
    assert.ok(firstPushAssign >= 0, "the real fan-out call must still exist");
    assert.ok(
      guardAt >= 0 && guardAt < firstPushAssign,
      "the fan-out must not run before the kind gate",
    );
  });
});

describe("notify send — the re-buzz door is gated too", () => {
  it("imports the queue's predicate", () => {
    assert.match(
      NOTIFY,
      /import \{ isFounderBlockingApproval \} from "\.\.\/_shared\/judgment\.ts"/,
      "notify must consult the same predicate, not a bespoke check",
    );
  });

  it("loads `kind` on the approval it may buzz about", () => {
    // A gate that reads kind is useless if the row never selected kind.
    assert.match(
      NOTIFY,
      /\.select\("id, workspace_id, question, kind, risk, answered"\)/,
      "the send approval must select kind for the gate to read",
    );
  });

  it("a non-blocking approval returns before pushApprovalToWorkspace is called", () => {
    const gateAt = NOTIFY.indexOf("if (!isFounderBlockingApproval(approval))");
    const pushAt = NOTIFY.indexOf("pushApprovalToWorkspace(sr, workspaceId, approval)");
    assert.ok(gateAt >= 0, "notify send must gate on isFounderBlockingApproval");
    assert.ok(pushAt >= 0, "notify send must still fan out for a founder-blocking approval");
    assert.ok(
      gateAt < pushAt,
      "the early return must precede the fan-out — an operational approval never reaches it",
    );
    // Between the gate and the fan-out there must be the honest early return.
    const between = NOTIFY.slice(gateAt, pushAt);
    assert.match(
      between,
      /reason: "not_founder_blocking"[\s\S]*?sent: 0|sent: 0[\s\S]*?reason: "not_founder_blocking"/,
      "the withheld buzz reports not_founder_blocking with sent 0",
    );
  });
});
