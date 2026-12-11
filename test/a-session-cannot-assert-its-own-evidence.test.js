/**
 * The cloud half of the observation edge.
 *
 * A `Belief` row is the company's knowledge: it rides to future workers, it is
 * counted on the Brain screen, and nothing downstream re-checks where it came
 * from. So the question this file asks of every field is "could a client have
 * chosen this?" — and for everything that decides whose company learned what,
 * the answer has to be no.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  validateSessionLearnings,
  sessionRecordedBy,
  SESSION_BELIEF_STANDING,
  SESSION_LEARNING_KINDS,
  MAX_LEARNINGS_PER_SESSION,
  MAX_STATEMENT_CHARS,
} from "../base44/shared/session-learnings.js";

const GOOD = "The rounding helper truncates rather than rounds when the input is a string.";

const CTX = {
  workspace_id: "ws-1",
  owner_email: "founder@example.com",
  workspace_member_emails: ["founder@example.com", "dev@example.com"],
  acl_epoch: 3,
  mission_id: "m-1",
  objective_id: "obj-1",
  repo: "acme/invoices",
  tool: "cli://claude-code",
  session_id: "m-1",
  digest: "abc123",
};

describe("a session asserts; it never evidences", () => {
  it("forces standing to asserted", () => {
    const { rows } = validateSessionLearnings([{ kind: "learning", statement: GOOD }], CTX);
    assert.equal(rows[0].standing, "asserted");
    assert.equal(SESSION_BELIEF_STANDING, "asserted");
  });

  it("a caller claiming evidenced does not get it", () => {
    /* THE ATTACK. `evidenced` means a row in this workspace says so, and the
     * only things that produce such rows are the ledger and the verifier. If a
     * POST could mint one, the word stops meaning anything for every belief in
     * the store — including the ones the Brain folded itself. */
    const { rows } = validateSessionLearnings(
      [{ kind: "learning", statement: GOOD, standing: "evidenced", valid: true }],
      CTX,
    );
    assert.equal(rows[0].standing, "asserted");
  });

  it("refuses the eight derived kinds and the two the wire does not carry", () => {
    const { rows, rejected } = validateSessionLearnings([
      { kind: "fact", statement: GOOD },
      { kind: "observation", statement: GOOD },
      { kind: "inference", statement: GOOD },
      { kind: "precedent", statement: GOOD },
      { kind: "policy", statement: GOOD },
      { kind: "uncertainty", statement: GOOD },
      { kind: "learning", statement: GOOD },
    ], CTX);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, "learning");
    assert.equal(rejected.length, 6);
    assert.deepEqual([...SESSION_LEARNING_KINDS].sort(), ["assumption", "failure", "learning"]);
  });
});

describe("provenance is read on this side, never accepted from the wire", () => {
  it("scopes every row to the mission's own workspace and owner", () => {
    const { rows } = validateSessionLearnings(
      [{
        kind: "learning",
        statement: GOOD,
        // all of these are attempts to choose where the belief lands
        workspace_id: "ws-someone-else",
        owner_email: "attacker@example.com",
        workspace_member_emails: ["attacker@example.com"],
      }],
      CTX,
    );
    assert.equal(rows[0].workspace_id, "ws-1");
    assert.equal(rows[0].owner_email, "founder@example.com");
    assert.deepEqual(rows[0].workspace_member_emails, CTX.workspace_member_emails);
    assert.equal(rows[0].acl_epoch, 3);
  });

  it("cites the session — which one, which repo, which tool, and a digest", () => {
    const { rows } = validateSessionLearnings([{ kind: "failure", statement: GOOD }], CTX);
    const [c] = rows[0].citations;
    assert.equal(c.type, "session");
    assert.equal(c.mission_id, "m-1");
    assert.equal(c.repo, "acme/invoices");
    assert.equal(c.tool, "cli://claude-code");
    assert.equal(c.digest, "abc123");
    /* Belief.json: an empty citations array means something other than the
     * Brain wrote the row. This edge is that something, so it must cite. */
    assert.ok(rows[0].citations.length >= 1);
  });

  it("records who wrote it as a session URI, sanitised", () => {
    assert.equal(sessionRecordedBy("cli://claude-code"), "session://cliclaude-code");
    assert.equal(sessionRecordedBy("../../etc/passwd"), "session://etcpasswd");
    assert.equal(sessionRecordedBy(""), "session://unknown");
    const { rows } = validateSessionLearnings([{ kind: "learning", statement: GOOD }], CTX);
    assert.match(rows[0].recorded_by, /^session:\/\//);
  });

  it("links the objective it was handed, so relevance can find it later", () => {
    const { rows } = validateSessionLearnings([{ kind: "learning", statement: GOOD }], CTX);
    assert.equal(rows[0].objective_id, "obj-1");
    const { rows: unlinked } = validateSessionLearnings(
      [{ kind: "learning", statement: GOOD }], { ...CTX, objective_id: null },
    );
    assert.ok(!("objective_id" in unlinked[0]), "no objective is absent, not empty-string");
  });
});

describe("the cap holds on this side too", () => {
  it("stores at most three however many are posted", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ kind: "learning", statement: `${GOOD} number ${i}` }));
    const { rows, rejected } = validateSessionLearnings(many, CTX);
    assert.equal(rows.length, MAX_LEARNINGS_PER_SESSION);
    assert.equal(rejected.length, 17);
  });

  it("refuses over-long and empty statements", () => {
    const { rows } = validateSessionLearnings([
      { kind: "learning", statement: "x".repeat(MAX_STATEMENT_CHARS + 1) },
      { kind: "learning", statement: "" },
      { kind: "learning", statement: "   " },
    ], CTX);
    assert.equal(rows.length, 0);
  });

  it("a non-array body is nothing, not a crash", () => {
    for (const junk of [null, undefined, "learnings", 42, { kind: "learning" }]) {
      const { rows } = validateSessionLearnings(junk, CTX);
      assert.deepEqual(rows, []);
    }
  });

  it("marks every row valid and timestamped so it can later be contradicted", () => {
    const { rows } = validateSessionLearnings([{ kind: "assumption", statement: GOOD }], CTX);
    assert.equal(rows[0].valid, true);
    assert.ok(Date.parse(rows[0].observed_at) > 0, "a belief with no observation time cannot be re-asked");
  });
});
