/**
 * A MACHINE ANSWER IS NOT THEIR JUDGEMENT.
 *
 * `functions/answer` wrote `answered_by: "human"` and `answered_by_email: email`
 * as literals. `resolveAuth` sets `email` to `ws.owner_email` for BOTH machine
 * modes (auth.ts:70 cli_token, :90 service_token), and `answer` accepts both,
 * so a worker token in the field wrote the FOUNDER into the one column that
 * separates their judgement from the machine's.
 *
 * Two readers consume that word as ground truth and both are exercised here for
 * real, not asserted about in prose:
 *   · `twin-edge.precedent` folds `answered_by === "human"` rows into the
 *     pattern the Twin offers to answer from next time — and `answer` feeds it
 *     the row it has just written.
 *   · `os-brief-edge.organizationMemory` counts the same rows as "founder
 *     decisions" and renders `answered_by_email` as `decided_by`, cited to the
 *     field it came from.
 *
 * The column's CHECK is a closed vocabulary (null | human | twin | policy) with
 * no word for a machine credential, so `null` — this column's UNKNOWN — is the
 * only value that asserts nothing false. The nullability that makes that legal
 * is pinned below, because a later NOT NULL would silently force the lie back.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const twin = await import(
  pathToFileURL(join(ROOT, "functions/_shared/twin-edge.ts")).href
);
const osBrief = await import(
  pathToFileURL(join(ROOT, "functions/_shared/os-brief-edge.ts")).href
);

/** The block that writes the answer — bounded to the statement, not to a count. */
function approvalWriteBlock() {
  const src = read("functions/answer/index.ts");
  const open = src.indexOf('.from("approvals")\n      .update({');
  assert.notEqual(open, -1, "the CAS update on approvals moved — re-anchor this guard");
  const close = src.indexOf('.eq("answered", false)', open);
  assert.notEqual(close, -1, "the CAS filter moved — re-anchor this guard");
  return src.slice(open, close);
}

describe("answer records the principal that actually answered", () => {
  it("does not write 'human' or an email as unconditional literals", () => {
    const block = approvalWriteBlock();
    assert.doesNotMatch(
      block,
      /answered_by:\s*["']human["']/,
      "a literal 'human' makes every machine answer read as the founder's",
    );
    assert.doesNotMatch(
      block,
      /answered_by_email:\s*email\s*,/,
      "`email` is the workspace OWNER for cli_token and service_token — "
        + "writing it unconditionally names them as the decider of a machine answer",
    );
  });

  it("derives both columns from the principal, and only a user JWT is human", () => {
    const src = read("functions/answer/index.ts");
    assert.match(
      src,
      /const byHuman = auth\.mode === "user_jwt";/,
      "the human test must be the principal itself, not a scope or a membership list",
    );
    const block = approvalWriteBlock();
    assert.match(block, /answered_by:\s*byHuman\s*\?\s*["']human["']\s*:\s*null/);
    assert.match(block, /answered_by_email:\s*byHuman\s*\?\s*email\s*:\s*null/);
  });

  it("hands the caller back what the ledger holds, not what it asked for", () => {
    const src = read("functions/answer/index.ts");
    assert.match(src, /answered_by:\s*updated\.answered_by\s*\?\?\s*null/);
    assert.match(src, /answered_by_email:\s*updated\.answered_by_email\s*\?\?\s*null/);
  });

  it("the column is still allowed to be null, which is what UNKNOWN needs", () => {
    const sql = read("migrations/20260813020000_approvals.sql");
    assert.match(
      sql,
      /answered_by text check \(answered_by is null or answered_by in \('human', 'twin', 'policy'\)\)/,
      "if answered_by becomes NOT NULL, or gains a machine word, this fix must be revisited",
    );
  });
});

describe("the readers treat a machine answer as not-them — executed", () => {
  const machineAnswer = (question, answer) => ({
    id: `m-${question}-${answer}`,
    question,
    answer,
    answered: true,
    answered_by: null,
    answered_by_email: null,
    answered_at: "2026-09-01T00:00:00.000Z",
    kind: "operational",
    risk: "medium",
  });
  const humanAnswer = (question, answer) => ({
    ...machineAnswer(question, answer),
    id: `h-${question}-${answer}`,
    answered_by: "human",
    answered_by_email: "founder@example.com",
  });

  it("the Twin does not learn a precedent from three machine answers", () => {
    const history = [
      machineAnswer("Approve the $400 payment?", "approve"),
      machineAnswer("Approve the $900 payment?", "approve"),
      machineAnswer("Approve the $50 payment?", "approve"),
    ];
    const out = twin.precedent("Approve the $12 payment?", history);
    assert.equal(out.confident, false, "a machine cannot make itself confident on their behalf");
    assert.equal(out.agreed, 0);
    assert.match(out.reason, /no precedent/);
  });

  it("the same three answers from them DO make a precedent (the guard is not vacuous)", () => {
    const history = [
      humanAnswer("Approve the $400 refund?", "approve"),
      humanAnswer("Approve the $900 refund?", "approve"),
      humanAnswer("Approve the $50 refund?", "approve"),
    ];
    const out = twin.precedent("Approve the $12 refund?", history);
    assert.equal(out.confident, true, "their own three unanimous answers must still fold");
    assert.equal(out.agreed, 3);
  });

  it("os brief does not count a machine answer as a founder decision", () => {
    const out = osBrief.organizationMemory([machineAnswer("Ship it?", "approve")]);
    const org = out.find((m) => m.type === "Organization");
    assert.equal(
      org,
      undefined,
      "'N founder decisions logged' must not be built out of answers the user never gave",
    );
    const precedent = out.find((m) => m.type === "Precedent");
    assert.ok(precedent, "the row is still answered — it belongs in the list, just not as theirs");
    assert.equal(
      precedent.provenance.decided_by,
      null,
      "decided_by must be Unknown, never the owner's address by default",
    );
    assert.equal(precedent.provenance.decided_by_source, null);
  });

  it("no Precedent row tells them the user answered what a machine answered, and each names who did", () => {
    const rows = [
      { ...machineAnswer("Plan proposed for: Ship pricing", "deny"), id: "p1", answered_by: "policy" },
      { ...machineAnswer("Run npm publish?", "approve"), id: "t1", answered_by: "twin" },
      { ...machineAnswer("Recovery exhausted — try again?", "deny"), id: "n1" },
      { ...machineAnswer("", "deny"), id: "n2" },
    ];
    const precedents = osBrief.organizationMemory(rows).filter((m) => m.type === "Precedent");
    assert.equal(precedents.length, 4, "a machine answer still belongs in the list");
    const lies = precedents.filter((m) => /^You answered/.test(String(m.description || "")));
    assert.deepEqual(lies.map((m) => `${m.title} :: ${m.description}`), []);
    const by = Object.fromEntries(precedents.map((m) => [m.citations[0].id, m]));
    assert.equal(by.p1.description, 'The declared default applied "deny".');
    assert.equal(by.t1.description, 'The Twin answered "approve".');
    assert.equal(by.n1.description, 'A machine credential answered "deny" (who: UNKNOWN).');
    assert.notEqual(by.n2.title, "A founder decision", "a machine row is titled as theirs");
  });

  it("their own answer is still quoted as theirs", () => {
    const [precedent] = osBrief.organizationMemory([humanAnswer("Ship it?", "approve")])
      .filter((m) => m.type === "Precedent");
    assert.equal(precedent.description, 'You answered "approve".');
  });

  it("os brief still counts and attributes their own answer", () => {
    const out = osBrief.organizationMemory([humanAnswer("Ship it?", "approve")]);
    const org = out.find((m) => m.type === "Organization");
    assert.ok(org, "a real founder decision must still be counted");
    assert.equal(org.provenance.decided_by, "founder@example.com");
    assert.equal(org.provenance.decided_by_source, "Approval.answered_by_email");
  });
});
